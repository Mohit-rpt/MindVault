# MindVault — Phase 4C.10B: Controlled Live Single-Job Replay Execution Report

**Replay Execution Timestamp:** 2026-11-22T06:08:55.221Z  
**Failure Timestamp:** 2026-11-22T06:09:55.898Z  
**Completion & Verification Timestamp:** 2026-11-22T06:10:07.567Z  
**Phase:** Phase 4C.10B (Controlled Live Single-Job Replay)  
**Execution Verdict:** **FAIL** (Partial Progress: Chunks 0 & 1 Succeeded; Chunk 2 Aborted on Uncovered Alias Defect)  

---

## 1. Executive Summary & Critical Findings

Under explicit operator authorization, exactly one controlled replay of failed graph extraction job `graph_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0a7f66fd-2b71-40a1-a034-f1692981bb53` was executed against production Upstash Redis and Neon PostgreSQL using a dedicated single-queue `GraphExtractionWorker` (concurrency = 1).

### Key Findings:
1. **Phase 4C.8 Remediation Fully Validated (Fix A, B & C):**
   - **Transaction Timeout Resolution:** The interactive transaction timeout of 60,000ms and maxWait of 15,000ms functioned flawlessly. Chunks 0 and 1 completed atomic transactions without timeout.
   - **Heartbeat Persistence Coordination:** Telemetry verified `GraphHeartbeatManager.beginPersistenceCoordination()` actively suppressed out-of-band PostgreSQL updates (`[DEBUG] Persistence transaction active; skipping out-of-band PostgreSQL document update to prevent lock contention`) while continuing Redis lease renewals every 15s.
   - **Zero Lock Contention on Neon:** The previous error (`Transaction API error: Transaction not found...`) **did not recur**.
   - **Real Knowledge Graph Data Persisted:** Chunks 0 and 1 successfully extracted and committed **9 graph entities**, **10 aliases**, **12 mentions**, **1 relation**, and **1 relation evidence row** into Neon PostgreSQL.
2. **Newly Uncovered Defect Discovered at Chunk 2:**
   - During Chunk 2 extraction, an extracted entity alias collided with an existing row in `graph_entity_aliases` (`@@unique([workspaceId, normalizedAlias])`).
   - `GraphRepository.createAlias` executed `this.client.graphEntityAlias.create(...)` which threw a Prisma Unique Constraint Violation (`P2002`).
   - Although `EntityResolver.attachDiscoveredAliases` wrapped the call in a JavaScript `try...catch`, this occurred **inside an active PostgreSQL interactive transaction block** (`tx`).
   - In PostgreSQL, any error inside a transaction block transitions the transaction into state `25P02: current transaction is aborted, commands ignored until end of transaction block`.
   - All subsequent SQL operations in Chunk 2 failed with `25P02`, causing the chunk's transaction to roll back and BullMQ to transition the job to `delayed` for backoff.
3. **Execution Safety Boundaries Strictly Preserved:**
   - Exactly **1** replay attempt was made.
   - Worker was immediately paused and stopped cleanly upon failure.
   - No automatic retries, no queue consumption, zero foreign workspace leakage.
   - All worker tokens and Redis leases were safely released.

---

## 2. Target Scope & Identifiers

| Parameter | Configured Value | Verification Status |
| :--- | :--- | :---: |
| **Document ID** | `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` | **MATCH** |
| **Workspace ID** | `374f2a69-0192-451a-868f-ad5bd1afd978` | **MATCH** |
| **Target Queue** | `graph-extraction--374f2a69-0192-451a-868f-ad5bd1afd978--cloud` | **MATCH** |
| **Target Job ID** | `graph_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0a7f66fd-2b71-40a1-a034-f1692981bb53` | **MATCH** |
| **Capability** | `cloud` (`requiresLocal: false`) | **MATCH** |
| **Worker Concurrency** | Strictly `1` | **MATCH** |

---

## 3. Mandatory Final Safety Gate Results

Immediately prior to replay invocation, the 10-point safety gate was evaluated:

| # | Safety Condition | Measured Telemetry | Verdict |
| :-: | :--- | :--- | :-: |
| **1** | Target Job ID, Document ID, Workspace ID, Queue name | Exact match on all 4 identifiers | **PASS** |
| **2** | Target job in `failed` state with attempts = 3 | `failed`, `attemptsMade = 3`, exact Phase 4C.6 failure reason | **PASS** |
| **3** | No active background worker processes | Host query confirmed 0 active worker processes | **PASS** |
| **4** | Queue state contains no other waiting, active, or delayed jobs | waiting: 0, active: 0, delayed: 0, failed: 1 | **PASS** |
| **5** | Worker concurrency configured to 1 | `WORKER_CONCURRENCY=1` in environment and runtime | **PASS** |
| **6** | Shared package build fingerprint matches audited build | `66dd8afbfa62...` verified against source | **PASS** |
| **7** | Document graph baseline remains clean | entities=0, relations=0, mentions=0, evidence=0 | **PASS** |
| **8** | No lease or worker token held | Redis lease key = null, document token = null | **PASS** |
| **9** | Upstash Redis and Neon PostgreSQL accessibility | Redis PONG received, Neon PostgreSQL connection warm | **PASS** |
| **10** | BullMQ replay method validated | `job.retry('failed', { resetAttemptsMade: true })` validated | **PASS** |

---

## 4. Replay Execution & Telemetry Log

- **2026-11-22T06:08:55.202Z**: `GraphExtractionWorker` started, subscribed strictly to queue `graph-extraction--374f2a69-0192-451a-868f-ad5bd1afd978--cloud`.
- **2026-11-22T06:08:55.221Z**: Replay triggered: `await targetJob.retry('failed', { resetAttemptsMade: true })`.
- **2026-11-22T06:08:55.297Z**: Target job moved to `waiting`, picked up by worker under lock token.
- **2026-11-22T06:09:01.518Z**: Worker processed Job Entry Protocol under `READ COMMITTED`:
  - Statement 1: `SELECT id FROM "documents" ... FOR NO KEY UPDATE` acquired.
  - Statement 2: Fresh snapshot evaluated. Lease claimed: generation `4`.
  - Redis cluster lease acquired: `mindvault:graph:lease:5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`.
- **2026-11-22T06:09:05Z – 06:09:24Z (Chunk 0 Processing)**:
  - Gemini inference: `gemini-3.5-flash-lite` extracted entities and relations.
  - `beginPersistenceCoordination()` engaged.
  - Interactive transaction committed atomically:
    - Extracted entities resolved and persisted.
    - Lease extended to +120s. Checkpoint committed: `lastCompletedChunkIndex: 0`.
- **2026-11-22T06:09:24.332Z**: Heartbeat renewal fired:
  - Log: `[DEBUG] [HeartbeatManager] Persistence transaction active; skipping out-of-band PostgreSQL document update to prevent lock contention`.
  - Redis TTL renewed; PostgreSQL update suppressed.
- **2026-11-22T06:09:25Z – 06:09:40Z (Chunk 1 Processing)**:
  - Gemini inference completed.
  - Interactive transaction committed atomically:
    - Additional entities and relations persisted.
    - Checkpoint committed: `lastCompletedChunkIndex: 1`, `lastCompletedChunkId: "chk_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_1"`.
- **2026-11-22T06:09:39.344Z**: Heartbeat renewal fired:
  - PostgreSQL update suppressed; Redis TTL renewed.
- **2026-11-22T06:09:41Z – 06:09:55Z (Chunk 2 Failure)**:
  - Gemini inference completed.
  - Entity alias creation triggered unique constraint violation:
    ```text
    prisma:error
    Invalid `this.client.graphEntityAlias.create()` invocation in
    apps/worker/src/modules/graph/repositories/graph.repository.ts:128:54
    Unique constraint failed on the (workspace_id, normalized_alias)
    ```
  - PostgreSQL aborted transaction:
    ```text
    PostgresError { code: "25P02", message: "current transaction is aborted, commands ignored until end of transaction block" }
    ```
  - Subsequent SQL statements in `persistChunkExtraction` failed with `25P02`.
  - Chunk 2 transaction rolled back.
  - Worker caught `ExtractionTransientError` and propagated to BullMQ.
  - BullMQ scheduled job into `delayed` state for retry with attemptsMade = 1.
- **2026-11-22T06:09:55.899Z**: Controlled worker shutdown engaged:
  - BullMQ worker polling paused immediately (`bullWorker.pause(true)`).
  - Worker stopped cleanly (`await worker.stop()`).
  - Redis lease lock and PostgreSQL worker token released.

---

## 5. Post-Execution 18-Point Verification Matrix

| # | Verification Dimension | Post-Replay State | Verdict |
| :-: | :--- | :--- | :-: |
| **1** | **Target Job Final State** | `delayed` (transient error retry scheduled) | **FAIL** (Not completed) |
| **2** | **Actual Attempt Count** | Attempts made: `1` (single replay execution verified) | **PASS** |
| **3** | **Target Document & Workspace IDs** | Document: `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`, Workspace: `374f2a69-0192-451a-868f-ad5bd1afd978` | **PASS** |
| **4** | **Extraction Run ID & Idempotency** | Run ID: `0a7f66fd-2b71-40a1-a034-f1692981bb53`. Receipt not written (in-flight). | **PASS** |
| **5** | **Graph Entities Persisted** | **9 entities** persisted in `graph_entities` from Chunks 0 & 1 | **PASS** |
| **6** | **Graph Entity Aliases Persisted** | **10 aliases** persisted in `graph_entity_aliases` | **PASS** |
| **7** | **Chunk Entity Mentions Persisted** | **12 mentions** persisted in `chunk_entity_mentions` | **PASS** |
| **8** | **Graph Relations Persisted** | **1 relation** persisted in `graph_relations` | **PASS** |
| **9** | **Relation Evidence Persisted** | **1 evidence row** in `relation_evidence` | **PASS** |
| **10** | **Checkpoint & Processing State** | Checkpoint: `lastCompletedChunkIndex: 1`, `succeededChunksCount: 1`, `failedChunksCount: 0` | **PASS** |
| **11** | **Transaction Atomicity** | Chunks 0 and 1 committed atomically. Chunk 2 rolled back atomically. | **PASS** |
| **12** | **No Duplicate Entities Created** | 9 unique normalized entities verified (`hasDuplicateEntities: false`) | **PASS** |
| **13** | **Workspace Isolation** | 100% of newly created records belong strictly to `374f2a69-0192-451a-868f-ad5bd1afd978` | **PASS** |
| **14** | **Lease & Worker Token Release** | Redis lease key: `null`, `graphWorkerToken`: `null`, `graphLeaseExpiresAt`: `null` | **PASS** |
| **15** | **Queue State After Execution** | waiting: `0`, active: `0`, delayed: `1`, failed: `0`, completed: `0` | **PASS** |
| **16** | **Worker Process Count** | Background workers on host: `0` (clean shutdown verified) | **PASS** |
| **17** | **Document Status** | Document status remains `COMPLETED` | **PASS** |
| **18** | **Downstream Retrieval Path** | `GraphRepository.findEntityByName()` successfully retrieved entities | **PASS** |

---

## 6. Persisted Knowledge Graph Inventory (From Chunks 0 & 1)

### Extracted Entities (9 Total):
1. **Mohit** (`PERSON`, ID: `682ceae6-7be8-43b3-975b-ffc9e337a0fc`)
2. **Galgotias University** (`ORGANIZATION`, ID: `3fd0f982-2adf-4221-bb70-a832fe853ee6`)
3. **Web Foundations** (`CONCEPT`, ID: `58d9a5a0-85c4-4eed-ba52-e67749c7c0f0`)
4. **Understand Systems and AI** (`CONCEPT`, ID: `2da9b4f3-562a-43c9-acec-f8bd44fb421b`)
5. **Skill Nexis** (`ORGANIZATION`, ID: `6334ae48-6387-4a5e-90f0-543bdef45a78`)
6. **Python** (`TECHNOLOGY`, ID: `aa4758b6-605d-4fd4-ae99-a351030e8639`)
7. **Machine Learning & AI Intern** (`CUSTOM`, ID: `1916775c-dadd-45dd-8dc7-6b387e4df97c`)
8. **Rakesh Soni** (`PERSON`, ID: `da3f9116-9981-475e-b0b1-ad6e59e034bb`)
9. **Kolkata** (`LOCATION`, ID: `af4fb70f-5b0c-4123-a1dc-4aa232beb74b`)

### Extracted Relations (1 Total):
- **LOCATED_IN**: Entity `Skill Nexis` → Entity `Kolkata` (Confidence: `0.95`, Weight: `1.0`, Evidence row created).

---

## 7. Forensic Root-Cause Analysis of Chunk 2 Failure

### Mechanism of Failure:
1. **Interactive Transaction Context**: In `GraphExtractionService.extractFromChunk()`, all entity, mention, relation, and evidence operations for a chunk run inside a Prisma interactive transaction:
   ```typescript
   await prisma.$transaction(async (tx) => this.persistChunkExtraction(tx, ...), { timeout: 60000, maxWait: 15000 });
   ```
2. **Entity Alias Insertion**: During `txEntityResolver.resolve()`, `attachDiscoveredAliases` attempts to insert aliases into `graph_entity_aliases`:
   ```typescript
   // apps/worker/src/modules/graph/resolvers/entity.resolver.ts:367
   try {
     await this.graphRepo.createAlias({ workspaceId, entityId, alias, normalizedAlias });
   } catch {
     // Ignored: If alias already exists or collides, do not fail entity resolution
   }
   ```
3. **The Flaw**: `GraphRepository.createAlias` uses `this.client.graphEntityAlias.create({ data: ... })`.
   - The table `graph_entity_aliases` has a unique constraint: `@@unique([workspaceId, normalizedAlias])`.
   - When an alias already exists in the workspace, PostgreSQL issues:
     `ERROR: duplicate key value violates unique constraint "graph_entity_aliases_workspace_id_normalized_alias_key" (code 23505)`.
   - Under PostgreSQL's transactional semantics, **any statement failure inside a transaction puts the entire transaction into an aborted state (`code 25P02`)**.
   - Even though JavaScript caught the exception with `try...catch`, the underlying PostgreSQL connection is aborted:
     `ERROR: current transaction is aborted, commands ignored until end of transaction block`.
   - All subsequent queries in Chunk 2 (`findFirst`, `findUnique`, `$executeRaw`) failed with `25P02`.
   - The interactive transaction rolled back Chunk 2 completely.

### Contrast with Phase 4C.6 / 4C.7 Failure:
- In Phase 4C.6, the failure was a **transaction timeout (5,000ms)** and **heartbeat row lock contention** on `documents` during Chunk 0, preventing any data from being persisted.
- In Phase 4C.10B, Phase 4C.8's remediation (60s timeout, heartbeat persistence coordination flag, and table typo correction) **worked completely**: Chunk 0 and Chunk 1 committed cleanly.
- The failure at Chunk 2 is an application logic defect in alias insertion (`create` instead of `upsert` / conflict suppression) inside an interactive transaction.

---

## 8. Conclusion & Next Steps

- **Replay Outcome:** Single controlled replay completed. Chunks 0 & 1 succeeded, persisting 9 entities and 1 relation. Chunk 2 aborted due to the `graphEntityAlias.create` unique constraint error inside the interactive transaction.
- **Worker State:** Cleanly shut down with 0 running processes on host.
- **Job State:** Safely held in `delayed` state (attempts = 1).
- **Lease State:** Fully released; zero orphaned locks.
- **Strict Boundary Preserved:** No further retries were attempted. System state preserved for engineering review.

**Final Verdict:** **FAIL** (Stopped at Chunk 2 due to newly uncovered alias transaction conflict).
