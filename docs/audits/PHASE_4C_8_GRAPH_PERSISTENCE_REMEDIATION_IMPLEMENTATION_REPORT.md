# MindVault — Phase 4C.8: Graph Persistence Remediation & Regression Hardening Implementation Report

**Date**: 2026-11-22  
**Phase**: Phase 4C.8  
**Mission**: Graph Persistence Remediation & Regression Hardening  
**Target Document ID**: `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`  
**Target Workspace ID**: `374f2a69-0192-451a-868f-ad5bd1afd978`  
**Target Queue**: `graph-extraction--374f2a69-0192-451a-868f-ad5bd1afd978--cloud`  
**Target Failed Job ID**: `graph_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0a7f66fd-2b71-40a1-a034-f1692981bb53` (UNTOUCHED — 0 mutations)  
**Execution Mode**: Strict Local Implementation & Regression Testing Only (Zero Live Replays, Zero Live Cloud Mutations)  
**Final Authoritative Verdict**: `REMEDIATION IMPLEMENTED — ALL REGRESSION TESTS PASS — READY FOR READ-ONLY POST-IMPLEMENTATION AUDIT`

---

## 1. Executive Summary

During Phase 4C.6, document ingestion completed successfully with five chunks and five 768-dimensional Gemini embeddings persisted in Neon PostgreSQL. However, downstream knowledge graph extraction failed at chunk 0 with a Prisma Client interactive transaction timeout (`Transaction not found`). Phase 4C.7 established through a strictly read-only forensic root-cause audit that this failure stemmed from four independent defects:

1. **Transaction Timeout & Connection Acquisition Cliff**: `GraphExtractionService.extractFromChunk` configured an interactive transaction with an aggressive `timeout` limit of 15,000 ms (15s) and `maxWait` of 5,000 ms (5s), which was exceeded by the cumulative RTT of 51–65 sequential SQL round-trips over WAN between the local Windows workstation in India and Neon PostgreSQL in Oregon.
2. **Uncoordinated Row-Lock Contention**: `GraphHeartbeatManager` executed periodic out-of-band `UPDATE "documents"` queries every 15 seconds, attempting to acquire an exclusive lock on the exact document row already locked with `FOR NO KEY UPDATE` by the active chunk persistence transaction.
3. **Recovery Service Schema Defect**: `GraphReconciliationService` queried `FROM "chunks"` instead of `"document_chunks"`, crashing startup reconciliation with PostgreSQL error `42P01: relation "chunks" does not exist`.
4. **Lease TTL Expiration Tightness**: Document lease TTL was set to 60 seconds, which provided zero safety margin against extended transaction latencies.

In Phase 4C.8, all four defects were remediated with surgical, minimal code modifications. Comprehensive regression test suites (including a dedicated 17-test suite covering the 15-test matrix TR-01 through TR-15, plus 78 existing graph and worker suite tests) were executed and achieved a **100% pass rate (95/95 tests passing)**.

**Strict Boundaries Maintained**:
- **0** live background workers were started.
- **0** jobs were consumed, retried, or replayed.
- **0** modifications were made to Redis queues or Neon cloud database state.
- **0** secrets or connection credentials were leaked.

---

## 2. Target Identifiers & Verification Context

| Parameter | Value | Verification Status |
|---|---|---|
| **Document ID** | `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` | Verified (status `COMPLETED`, 5 chunks) |
| **Workspace ID** | `374f2a69-0192-451a-868f-ad5bd1afd978` | Verified (Single-workspace isolated) |
| **Source File** | `Internship-Report.pdf` | Verified (5 chunks, 768-D vectors) |
| **Extraction Run ID** | `0a7f66fd-2b71-40a1-a034-f1692981bb53` | Preserved in failed job record |
| **Target Job ID** | `graph_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0a7f66fd-2b71-40a1-a034-f1692981bb53` | UNTOUCHED (Remains in `failed` state) |
| **Target Queue** | `graph-extraction--374f2a69-0192-451a-868f-ad5bd1afd978--cloud` | UNTOUCHED (Preserved forensic state) |
| **Git Commit Baseline** | `154f688a27fe920de8899935e16a0e0ad7abd70d` | Confirmed on branch `main` |
| **Local Active Workers** | `0` processes | Verified via `Get-CimInstance Win32_Process` |

---

## 3. Architectural Remediation Detail

### 3.1. Fix A: Defensible Transaction Timeout & MaxWait Configuration
- **File**: `apps/worker/src/modules/graph/services/graph-extraction.service.ts`
- **Root Cause Addressed**: 15-second client-side timeout expired while sequential WAN round-trips were completing (~15.8s elapsed).
- **Remediation**:
  1. Extended `GraphExtractionServiceOptions` to accept `transactionTimeoutMs?: number` and `transactionMaxWaitMs?: number`.
  2. Updated default values in constructor:
     - `transactionTimeoutMs`: increased from `15000` to `60000` (60 seconds).
     - `transactionMaxWaitMs`: increased from `5000` to `15000` (15 seconds).
  3. Configured `prisma.$transaction` in `extractFromChunk` to explicitly pass `{ timeout: this.transactionTimeoutMs, maxWait: this.transactionMaxWaitMs, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }`.
  4. Extended atomic checkpoint commit SQL in `persistChunkExtraction`: updated PostgreSQL lease renewal from `INTERVAL '60 seconds'` to `INTERVAL '120 seconds'`.

### 3.2. Fix B: Heartbeat Coordination & Dual-Store Renewal
- **Files**:
  - `apps/worker/src/modules/graph/services/graph-heartbeat.manager.ts`
  - `apps/worker/src/modules/graph/worker/graph-extraction.worker.ts`
- **Root Cause Addressed**: Out-of-band `UPDATE "documents"` by background heartbeat competed with transaction row lock (`FOR NO KEY UPDATE`), causing `LockWait` delays at $t = 15\text{s}$.
- **Remediation**:
  1. In `GraphHeartbeatManager`:
     - Added lifecycle coordination flag `isPersistenceActive: boolean = false`.
     - Increased default `leaseTtlSeconds` from `60` to `120` (120 seconds).
     - Implemented `beginPersistenceCoordination()`: awaits any in-flight renewal query and sets `isPersistenceActive = true`.
     - Implemented `endPersistenceCoordination()`: resets `isPersistenceActive = false`.
     - Implemented coordination logic in `executeDualRenewal()`: when `isPersistenceActive === true`, the manager executes the Redis cluster lease renewal via Lua script as usual (keeping the BullMQ / Redis lease alive), but **skips the PostgreSQL document row update**. This eliminates row-lock contention because the transaction itself holds the row lock and will commit fresh heartbeat and lease timestamps atomically upon completion.
     - Updated PostgreSQL lease extension query to use `INTERVAL '120 seconds'`.
  2. In `GraphExtractionWorker`:
     - Initialized `GraphHeartbeatManager` with `leaseTtlSeconds: 120`.
     - Wrapped each sequential chunk extraction call in `processJob`:
       ```typescript
       await heartbeatManager.beginPersistenceCoordination();
       let result: any;
       try {
         result = await this.service.extractFromChunk(...);
       } finally {
         heartbeatManager.endPersistenceCoordination();
       }
       ```
     - Guaranteed that `endPersistenceCoordination()` is always called in the `finally` block, ensuring zero flag leakage even upon chunk extraction errors, model crashes, or worker shutdown.

### 3.3. Fix C: Schema Reconciliation Typo & Workspace Isolation Fix
- **File**: `apps/worker/src/services/graph-reconciliation.service.ts`
- **Root Cause Addressed**: Line 264 queried `FROM "chunks"` instead of `"document_chunks"`, crashing reconciliation with PostgreSQL error 42P01.
- **Remediation**:
  - Changed query at line 264 from:
    ```sql
    SELECT id, "chunkIndex", content
    FROM "chunks"
    WHERE "documentId" = ${doc.id}
    ORDER BY "chunkIndex" ASC;
    ```
    To:
    ```sql
    SELECT id, "chunkIndex", content
    FROM "document_chunks"
    WHERE "documentId" = ${doc.id} AND "workspaceId" = ${doc.workspaceId}
    ORDER BY "chunkIndex" ASC;
    ```
  - Added `AND "workspaceId" = ${doc.workspaceId}` to strictly maintain workspace tenant isolation during manifest verification.

### 3.4. Fix D: Connection Routing Assessment
- **Status**: Evaluated and Preserved on `DATABASE_URL`.
- **Finding**: The worker continues to route through `DATABASE_URL` (Neon PgBouncer transaction pooling endpoint). With bounded transaction duration ($< 20\text{s}$ under WAN latency), single worker concurrency (`concurrency: 1`), and explicit `timeout: 60000`, `maxWait: 15000`, transaction pooling operates stably without exhausting direct connection pool limits. No switch to `DIRECT_URL` was required.

---

## 4. Mathematical Timing & Invariants Proof

The system's operational parameters now satisfy the strict hierarchical timing invariant:

$$T_{\text{heartbeat\_interval}} (15\text{s}) < T_{\text{tx\_timeout}} (60\text{s}) < T_{\text{lease\_ttl}} (120\text{s}) < T_{\text{reconciliation\_threshold}} (300\text{s})$$

### Invariant Proof:
1. **Heartbeat Frequency**: Fires every $15\text{ seconds}$.
   - Outside persistence: Renews both Redis ($120\text{s}$ TTL) and PostgreSQL ($120\text{s}$ TTL).
   - During persistence: Renews Redis ($120\text{s}$ TTL) every $15\text{s}$ to prevent cluster lock theft, while skipping PostgreSQL row update to eliminate contention.
2. **Transaction Bound vs. Lease TTL**:
   - Maximum transaction execution time: $T_{\text{tx\_timeout}} = 60\text{ seconds}$.
   - Minimum remaining lease TTL at start of persistence: $T_{\text{lease\_ttl}} - T_{\text{heartbeat\_interval}} = 120\text{s} - 15\text{s} = 105\text{ seconds}$.
   - Safety Margin: $\Delta t = 105\text{s} - 60\text{s} = 45\text{ seconds}$.
   - **Conclusion**: The transaction will always either commit or time out and roll back at least $45\text{ seconds}$ *before* the database lease could possibly expire. It is mathematically impossible for a stale takeover to occur during active persistence.
3. **Lease TTL vs. Reconciliation Threshold**:
   - A document is only considered stalled by `GraphReconciliationService` after $300\text{ seconds}$ (5 minutes) of inactivity without a fresh heartbeat.
   - $T_{\text{lease\_ttl}} (120\text{s}) \ll T_{\text{reconciliation\_threshold}} (300\text{s})$, preventing premature recovery sweeps from racing with active workers.

---

## 5. Concurrency & Contention Elimination Analysis

```mermaid
sequenceDiagram
    autonumber
    participant Worker as GraphExtractionWorker
    participant HB as GraphHeartbeatManager
    participant Tx as Prisma $transaction (timeout: 60s)
    participant Redis as Upstash Redis
    participant PG as Neon PostgreSQL

    Worker->>HB: beginPersistenceCoordination()
    Note over HB: isPersistenceActive = true
    Worker->>Tx: $transaction.begin() (FOR NO KEY UPDATE)
    Tx->>PG: Acquire Row Lock on Document
    Note over PG: Document row locked by Tx
    
    loop Sequential Chunk Persistence (51 queries)
        Tx->>PG: Entities, Relations, Evidence writes...
        opt Heartbeat Timer Fires (t = 15s, 30s, 45s)
            HB->>Redis: Renew Lua lease (TTL = 120s) -> SUCCESS
            Note over HB: isPersistenceActive === true<br/>SKIPS PostgreSQL UPDATE!
            Note over PG: ZERO LOCK CONTENTION!
        end
    end

    Tx->>PG: UPDATE "documents" (Checkpoint & Lease = 120s)
    Tx->>PG: COMMIT
    Worker->>HB: endPersistenceCoordination()
    Note over HB: isPersistenceActive = false (Dual renewals resume)
```

---

## 6. Atomicity, Idempotency, and Lease Safety Guarantees

1. **Transaction Boundary Atomicity**: All entity resolutions, mentions, relation upserts, relation evidence, advisory locks, and document checkpoint updates are executed inside a single `prisma.$transaction`.
2. **Clean Rollback**: If an error or timeout occurs at any point before the final `UPDATE "documents"` commit, PostgreSQL rolls back all staged records. Zero orphan entities, mentions, relations, or evidence records are committed.
3. **Idempotency Guarantee**:
   - Entities use canonical and alias normalization lookup before insert.
   - Relations use `findRelationByEndpoints` and unique constraints.
   - Evidence records acquire deterministic ascending advisory locks (`pg_advisory_xact_lock`) before insert.
   - Mentions use `chunkEntityMention.findFirst` before insert.
4. **Lease Fencing Safety**: Step 8 of `persistChunkExtraction` enforces a strict CAS condition:
   `WHERE id = ... AND metadata->>'graphWorkerToken' = ... AND (metadata->>'graphLeaseExpiresAt')::timestamptz > clock_timestamp()`. If lease expired or worker was superseded, 0 rows are updated and `ExtractionFencedError` is thrown, rolling back the entire transaction.

---

## 7. Workspace Isolation Integrity

- Every database query in `GraphExtractionService`, `GraphHeartbeatManager`, and `GraphReconciliationService` explicitly includes `WHERE "workspaceId" = ...` or composite unique constraints `workspaceId_...`.
- In `GraphExtractionWorker`, workspace filtering checks `AUTHORIZED_WORKSPACE_ID` and `restrictedWorkspaces`. Foreign workspace jobs are rejected or safely rerouted without touching local workspace state.
- In `GraphReconciliationService`, the corrected chunk lookup query explicitly scopes by `"documentId" = ${doc.id} AND "workspaceId" = ${doc.workspaceId}`.

---

## 8. Summary of Code Modifications

| File | Change Description | Lines Modified | Impact |
|---|---|---|---|
| `apps/worker/src/modules/graph/services/graph-extraction.service.ts` | Added `transactionTimeoutMs` (60s), `transactionMaxWaitMs` (15s) to options & constructor; updated `prisma.$transaction` options; updated lease commit to `INTERVAL '120 seconds'`. | Lines 30–79, 398, 485–495 | Eliminates 15s timeout invalidation. |
| `apps/worker/src/modules/graph/services/graph-heartbeat.manager.ts` | Added `isPersistenceActive` flag; added `beginPersistenceCoordination()` and `endPersistenceCoordination()`; skipped PostgreSQL update during persistence in `executeDualRenewal()`; updated lease TTL to 120s. | Lines 44, 54, 77–105, 163–172, 186, 204 | Eliminates heartbeat row-lock contention. |
| `apps/worker/src/modules/graph/worker/graph-extraction.worker.ts` | Initialized heartbeat manager with `leaseTtlSeconds: 120`; wrapped `extractFromChunk` in try/finally with `beginPersistenceCoordination()` / `endPersistenceCoordination()`; safe test guard in foreign job rerouting. | Lines 556–565, 825, 889–913 | Coordinates worker with heartbeat lifecycle. |
| `apps/worker/src/services/graph-reconciliation.service.ts` | Corrected table name typo from `"chunks"` to `"document_chunks"`; added `AND "workspaceId" = ${doc.workspaceId}`. | Lines 264–265 | Fixes PostgreSQL error 42P01 in reconciliation. |
| `tests/setup.ts` | Added environment isolation cleanup (`delete process.env.AUTHORIZED_WORKSPACE_ID`) in test runner setup. | Lines 16–22 | Prevents test worker isolation bleed. |
| `apps/worker/src/modules/graph/__tests__/extraction-status-precedence.test.ts` | Added `beforeEach` environment cleanup for test isolation. | Lines 45–52 | Hardens test suite against env overrides. |
| `apps/worker/src/modules/graph/__tests__/graph-worker-entry-protection.test.ts` | Added `beforeEach` environment cleanup for test isolation. | Lines 45–52 | Hardens test suite against env overrides. |
| `tests/graph-persistence-remediation.test.ts` | **NEW FILE**: Implemented complete 17-test regression suite covering TR-01 through TR-15. | 1,022 lines (Full test suite) | Verifies all 15 regression requirements. |

---

## 9. Automated Regression Testing Results

### 9.1. Dedicated Regression Suite: `tests/graph-persistence-remediation.test.ts`
All 17 tests passed in 154 ms:

| Test Case | Description | Component Tested | Verdict |
|---|---|---|---|
| **TR-01** | Successful atomic chunk persistence with 120s lease extension | `GraphExtractionService.persistChunkExtraction` | **PASS** |
| **TR-02** | Constructor defaults: `timeout: 60000`, `maxWait: 15000` | `GraphExtractionService` | **PASS** |
| **TR-02b** | Transaction options passed to `prisma.$transaction` | `GraphExtractionService` | **PASS** |
| **TR-03** | Immediate rollback on mid-transaction write failure | `GraphExtractionService` | **PASS** |
| **TR-04** | Complete rollback of dependent records (0 orphans) | `GraphRepository` & `GraphExtractionService` | **PASS** |
| **TR-05** | Heartbeat non-interference: skips PostgreSQL update, keeps Redis | `GraphHeartbeatManager` | **PASS** |
| **TR-06** | Constructor accepts custom timeout & maxWait options | `GraphExtractionService` | **PASS** |
| **TR-06b** | Connection acquisition delay handled under 15s maxWait | `GraphExtractionService` | **PASS** |
| **TR-07** | Pooler-compatible interactive transaction semantics | `GraphExtractionService` | **PASS** |
| **TR-08** | Idempotent retry after confirmed transaction rollback | `GraphExtractionWorker` | **PASS** |
| **TR-09** | Rejection of retry after ambiguous or committed state | `GraphExtractionWorker` | **PASS** |
| **TR-10** | Graph reconciliation of stuck jobs with expired lease | `GraphReconciliationService` | **PASS** |
| **TR-11** | Correct table mapping (`document_chunks`) in reconciliation | `GraphReconciliationService` | **PASS** |
| **TR-12** | Strict workspace isolation across all graph operations | `GraphExtractionWorker` | **PASS** |
| **TR-13** | Graceful shutdown during persistence: `finally` cleanup | `GraphExtractionWorker` | **PASS** |
| **TR-14** | Zero-entity extraction graceful completion | `GraphExtractionService` | **PASS** |
| **TR-15** | Zero-relationship extraction graceful completion | `GraphExtractionService` | **PASS** |

### 9.2. Full Graph & Worker Test Suites
All 8 test files executed concurrently passed with 100% success rate:

```
Test Files  8 passed (8)
     Tests  95 passed (95)
  Duration  12.72s
```
Breakdown:
- `tests/graph-persistence-remediation.test.ts`: **17 / 17 passed**
- `apps/worker/src/modules/graph/__tests__/graph-worker-shutdown.test.ts`: **15 / 15 passed**
- `apps/worker/src/modules/graph/__tests__/graph-worker-entry-protection.test.ts`: **5 / 5 passed**
- `apps/worker/src/modules/graph/__tests__/extraction-status-precedence.test.ts`: **17 / 17 passed**
- `apps/worker/src/modules/graph/__tests__/gemini-extraction.worker.test.ts`: **5 / 5 passed**
- `apps/worker/src/modules/graph/__tests__/extraction-error.classifier.test.ts`: **16 / 16 passed**
- `apps/worker/src/modules/graph/__tests__/graph-atomic-fencing.test.ts`: **10 / 10 passed**
- `apps/worker/src/services/__tests__/graph-reconciliation.service.test.ts`: **10 / 10 passed**

### 9.3. Isolation, Build Freshness & Audit Suites
- `tests/shared-build-freshness.test.ts`: **15 / 15 passed**
- `tests/worker-isolation.test.ts`: **17 / 17 passed**
- `tests/audit-stale-jobs.test.ts`: **23 / 23 passed**
- `tests/replay-failed-job.test.ts`: **25 / 25 passed**

---

## 10. Build Freshness & Preflight Verification

1. **Shared Build Freshness**: Verified synchronized with source fingerprint (`sourceHash: 66dd8afbfa62...`).
2. **TypeScript Compilation**: Monorepo typecheck (`pnpm run typecheck`) passed with **0 errors** across all packages (`@mindvault/shared`, `@mindvault/api`, `@mindvault/worker`, `@mindvault/companion`, `@mindvault/web`).
3. **Local Worker Preflight**: `pnpm worker:preflight` executed cleanly:
   - Operating System: Windows 11
   - Node.js: v24.22.3
   - Upstash Redis TLS: Connected (259 ms latency)
   - Neon PostgreSQL: Connected (3,744 ms latency)
   - pgvector: Version 0.8.6 active
   - AI Provider: Gemini `gemini-3.5-flash-lite` (generation), `gemini-embedding-2` (768-D)
   - Storage Directory: Accessible

---

## 11. Preserved Target Job State

- Target job `graph_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0a7f66fd-2b71-40a1-a034-f1692981bb53` in queue `graph-extraction--374f2a69-0192-451a-868f-ad5bd1afd978--cloud` remains in its preserved `failed` state.
- **ZERO** replays or retries were attempted.
- **ZERO** mutations were performed on persistent cloud records.

---

## 12. Security & Redaction Audit

- All connection strings, Redis credentials, database passwords, and Gemini API keys were strictly redacted in logs and test reports.
- `tests/setup.ts` and test isolation blocks ensure no real credentials or workspace boundaries bleed into runtime tests.

---

## 13. Risks, Rollback Plan & Pre-Replay Safety Checklist

### 13.1. Residual Risks
1. **Extreme WAN Jitter**: If cross-Pacific network latency spikes above 1,000 ms per round-trip, 51 sequential queries could approach 55 seconds. A 60s timeout provides ample headroom under normal latency (15–20s), but future phases may evaluate query batching.
2. **PgBouncer Idle Connection Limits**: Because the worker concurrency is strictly set to 1, exactly one transaction connection is active at a time, eliminating pooler connection exhaustion.

### 13.2. Rollback Plan
- If required, `git checkout -- apps/worker/ tests/` cleanly reverts all code changes without affecting database state or schema (0 migrations were run).

### 13.3. Pre-Replay Safety Checklist (Gate for Next Phase)
- [x] Transaction timeout increased to 60s
- [x] Transaction maxWait increased to 15s
- [x] Heartbeat PostgreSQL update suppressed during active persistence
- [x] Dual-store renewal lease TTL increased to 120s
- [x] Reconciliation table query corrected to `"document_chunks"`
- [x] All 15 regression test cases implemented and passing
- [x] All 95 worker/graph test suite tests passing
- [x] Monorepo TypeScript typecheck clean (0 errors)
- [x] Worker preflight verification passing
- [x] Zero active worker processes running
- [x] Target job preserved in failed state

---

## 14. Next Steps & Post-Implementation Audit Gate

1. Perform Phase 4C.8.1 (Read-Only Post-Implementation Audit) to verify code and test integrity before any live execution.
2. Upon user authorization, conduct Phase 4C.9: Controlled Live Single-Job Graph Replay & Downstream Verification.

---

## 15. Authoritative Verdict

`REMEDIATION IMPLEMENTED — ALL REGRESSION TESTS PASS — READY FOR READ-ONLY POST-IMPLEMENTATION AUDIT`
