# MindVault — Phase 4C.0: Single-Job Production Recovery Authorization Gate Audit

**Document ID:** `DOC-AUDIT-2026-11-21-PHASE-4C-0-GATE`  
**Date:** November 21, 2026  
**Auditor / Diagnostic Agent:** Antigravity Autonomous Diagnostic Agent  
**Audit Mode:** STRICTLY READ-ONLY — STATIC REPOSITORY & CODEBASE INSPECTION  
**Target Protected Job:**  
- **Job ID:** `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`  
- **Document ID:** `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`  
- **Workspace ID:** `374f2a69-0192-451a-868f-ad5bd1afd978`  
- **Queue:** `document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud` (`document-processing:374f2a69-0192-451a-868f-ad5bd1afd978:cloud`)  
- **Target Document Name:** `Internship-Report.pdf`  
- **Current Reported State:** `FAILED` (attempts made = 3, untouched)  

---

## 1. Executive Verdict: `NOT READY (BLOCKED ON OPERATIONAL & SCRIPT GATES)`

While the worker-isolation remediation implemented in Phase 4B.3 is fully verified (82/82 tests passing, monorepo typecheck clean, AST validated), MindVault is **NOT READY** for immediate production recovery execution due to two pending gates:

1. **Gate A (Render Worker Suspension):** **`UNVERIFIED`**. Local tools cannot verify the remote cloud process state. The human operator has not yet provided explicit evidence confirming that the remote Render Background Worker service is in **Suspended** status. Calling `job.retry()` while a remote worker is running creates an immediate race condition where the cloud worker could claim the job.
2. **Gate B (Replay Script Availability):** **`MISSING ON DISK`**. While the replay mechanism (`job.retry('failed', { resetAttemptsMade: true })`) was designed and approved in Phase 4B.2, a standalone, safety-hardened CLI recovery script (`scripts/replay-failed-job.ts`) has **not yet been created in the repository**. Replay must not be performed via ad-hoc or interactive manual commands.

**Authorization Status:** Execution is **STRICTLY BLOCKED**. No recovery actions, job retries, database mutations, or worker startups may occur until all gates in Section 9 are satisfied and explicit human authorization is granted.

---

## 2. Scope and Safety Boundaries

Throughout this Phase 4C.0 authorization gate audit:
- **BullMQ Job Mutations:** **NO (Zero)** — No BullMQ jobs were retried, requeued, created, removed, paused, resumed, or altered.
- **PostgreSQL Mutations:** **NO (Zero)** — No SQL queries (`INSERT`, `UPDATE`, `DELETE`, etc.) were executed against Neon PostgreSQL.
- **Redis Mutations:** **NO (Zero)** — No keys, hashes, sets, or streams were modified in Upstash Redis.
- **Storage Modifications:** **NO (Zero)** — No document files were accessed, read, downloaded, uploaded, modified, or deleted in Tigris S3.
- **Worker / API Processes:** **NO (Zero)** — `pnpm worker:dev` was NOT executed. Zero worker processes, consumers, or API servers were started.
- **Source Code & Audit Modification:** **NO (Zero)** — Zero lines of application source code, configuration files, or prior audit documents were modified.
- **Git Operations:** **NO (Zero)** — No commits, pushes, stashes, or resets were performed. Working tree remains preserved.
- **Secret Disclosure:** **NO (Zero)** — Upstash tokens, Neon passwords, and Gemini keys remain masked in all diagnostic traces.
- **Independent Inspection:** Static inspection and existing verification records were utilized. Zero remote connections were made to production services.

---

## 3. Evidence-Backed Findings by Audit Dimension

### Task A: Render Worker Suspension Gate

#### 1. Rationale & Cloud Worker Risk
The MindVault production architecture consists of:
- **Cloud Web / API:** Hosted on Render / Cloudflare Pages.
- **Cloud Background Worker:** Hosted on Render as a Background Worker service.
- **Shared Upstash Redis:** Both cloud and local workers connect to the same remote Redis cluster.

If the remote Render Background Worker service is active, invoking `job.retry()` will immediately move `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` from the `failed` set to the `waiting` set in Redis. The remote worker—running with unrestricted queue discovery—will claim and pop the job within milliseconds, completely bypassing the local worker and defeating our controlled isolation test.

#### 2. Evidence Required for Verification
Local diagnostics cannot inspect Render's control plane without live API tokens. Therefore, the only deterministic verification is:
> [!IMPORTANT]
> **Operator Confirmation Required:** The human operator must navigate to the Render Dashboard (`dashboard.render.com`), locate the MindVault Background Worker service, and confirm that its status is explicitly **Suspended** (not "Live", "Deploying", or "Running").

#### 3. Status
**`UNVERIFIED`**. No operational evidence of suspension has been provided yet.

---

### Task B: Protected Job Identity

#### 1. Target Identity Specification
From forensic reports `WORKER_ORPHANED_JOB_INVESTIGATION.md` and `PHASE_4A_STALE_JOB_AUDIT_REPORT.json`:
- **Document UUID:** `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`
- **Job ID:** `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`
- **Workspace ID:** `374f2a69-0192-451a-868f-ad5bd1afd978`
- **Target Queue:** `document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud`
- **BullMQ Formatted Queue:** `document-processing:374f2a69-0192-451a-868f-ad5bd1afd978:cloud`
- **Filename:** `Internship-Report.pdf`
- **Recorded Storage Key:** `documents/374f2a69-0192-451a-868f-ad5bd1afd978/5d738b3c-cd31-4edb-b59d-3d6d4b0c9421/doc_1795245906493_6d458ff2fc9f77bfbcd2564e63821b42.pdf`

#### 2. Identification Safeguards
A compliant recovery execution must enforce:
1. Exact string equality check on `job.id === 'proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421'`.
2. Exact check on `job.data.documentId === '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421'`.
3. Exact check on `job.data.workspaceId === '374f2a69-0192-451a-868f-ad5bd1afd978'`.
4. State validation immediately before replay: `await job.getState() === 'failed'`.
5. Strict prohibition of wildcards, loops, or batch re-enqueuing (`queue.retryJobs()` is prohibited).

---

### Task C: Replay Script Safety Audit

#### 1. Repository Inventory Findings
Static inspection of the `scripts/` directory confirms the following files exist:
- `scripts/audit-stale-jobs.ts` (Read-only diagnostic)
- `scripts/verify-worker-preflight.ts` (Read-only preflight)
- `scripts/start-local-worker.ps1` (Launcher)
- `scripts/reingest-gemini-demo-docs.ts` (Demo script from Stage 1B.6)
- `scripts/migrate-documents-to-object-storage.ts` (Storage migration)

**Finding:** **No dedicated replay or single-job recovery script currently exists in `scripts/`.**

#### 2. Mandatory Specification for Future Replay Script
Before Phase 4C can be authorized, a dedicated, safety-hardened script (e.g. `scripts/replay-failed-job.ts`) must be created under explicit user instruction. The script must meet the following safety criteria:
1. **Single-Target Lock:** Must accept target parameters explicitly and reject any wildcard or omitted arguments:
   `--document-id 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421 --workspace-id 374f2a69-0192-451a-868f-ad5bd1afd978`
2. **Deterministic Queue Resolution:** Constructs the exact queue using `getDocumentQueueName(workspaceId, 'cloud')`.
3. **Dry-Run Mode by Default:** Must default to `--dry-run`, requiring an explicit `--execute` flag to mutate Redis.
4. **Pre-Replay Validation:**
   - Connects to BullMQ queue in read-only producer mode.
   - Retrieves job via `await queue.getJob(jobId)`.
   - Validates `job !== null`, `job.data.documentId === expectedDocId`, and `job.data.workspaceId === expectedWsId`.
   - Validates `await job.getState() === 'failed'`. If state is `active`, `waiting`, or `completed`, aborts immediately.
5. **Atomic Replay Execution:** Calls `await job.retry('failed', { resetAttemptsMade: true })`.
6. **No Automatic Worker Startup:** Must strictly exit immediately after retrying the job in BullMQ without starting worker listeners or processors.
7. **Clean Teardown:** Closes Redis connection in `finally` block with bounded timeout.

---

### Task D: Workspace Isolation Implementation Audit

Static inspection of the Phase 4B.3 implementation in the local codebase confirms:

#### 1. PowerShell Launcher (`scripts/start-local-worker.ps1`)
- **Lines 35-58:** Accepts `-WorkspaceId <String>`. Enforces GUID validation via `[System.Guid]::TryParse`. Rejects invalid GUIDs with exit code `1`.
- **Lines 80-85, 156-163:** Sets `$env:AUTHORIZED_WORKSPACE_ID` strictly within a `try / finally` block, ensuring it is unlinked upon process exit:
  ```powershell
  try {
      if (-not [string]::IsNullOrWhiteSpace($WorkspaceId)) {
          $env:AUTHORIZED_WORKSPACE_ID = "$WorkspaceId"
      }
      ...
  } finally {
      Remove-Item env:AUTHORIZED_WORKSPACE_ID -ErrorAction SilentlyContinue
  }
  ```

#### 2. Worker Service Initialization (`apps/worker/src/worker.ts`)
- **Lines 88-105 ([`resolveWorkspaces`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.ts#L88)):** Validates `AUTHORIZED_WORKSPACE_ID` and `AUTHORIZED_WORKSPACE_IDS`. Rejects empty, whitespace, `'undefined'`, and `'null'` with descriptive errors. Initializes `this.restrictedWorkspaces = new Set([id])`.
- **Lines 106-125 ([`registerWorkspace`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.ts#L106)):** Defensively blocks foreign workspace registration:
  ```typescript
  if (this.restrictedWorkspaces && !this.restrictedWorkspaces.has(trimmed)) {
    this.logger.warn('Rejected registration of unauthorized workspace; worker is restricted to configured authorized workspace');
    return;
  }
  ```
- **Lines 225-235 ([`discoverWorkspaces`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.ts#L225)):** Suppresses dynamic discovery if restricted:
  ```typescript
  if (!this.isRunning || process.env.AUTHORIZED_WORKSPACE_ID || process.env.AUTHORIZED_WORKSPACE_IDS || this.restrictedWorkspaces) return;
  ```
- **Lines 345-355 ([`start`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.ts#L345)):** Discovery interval timer is strictly skipped when restricted:
  ```typescript
  if (
    (env.WORKER_TYPE === 'cloud' || env.WORKER_TYPE === 'all') &&
    !process.env.AUTHORIZED_WORKSPACE_ID &&
    !process.env.AUTHORIZED_WORKSPACE_IDS &&
    !this.restrictedWorkspaces &&
    env.NODE_ENV !== 'test'
  ) {
    this.discoveryIntervalTimer = setInterval(() => void this.discoverWorkspaces(), 30000);
  }
  ```

#### 3. Ingestion Pipeline Capability Bypass (`apps/worker/src/modules/ingestion/pipeline.ts`)
- **Lines 88-105 ([`processDocument`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts#L88)):** Narrow capability bypass allows local worker to process cloud jobs *only* for the authorized workspace:
  ```typescript
  const isAuthorizedTarget = Boolean(
    process.env.AUTHORIZED_WORKSPACE_ID &&
    process.env.AUTHORIZED_WORKSPACE_ID.trim() === workspaceId
  );
  if (
    process.env.WORKER_TYPE === 'local' &&
    payload.capability === 'cloud' &&
    !(payload as any).requiresLocal &&
    !isAuthorizedTarget
  ) { ... }
  ```

**Verdict:** Workspace isolation is **COMPLETE AND SEALED**.

---

### Task E: Database Identity / Preflight Audit

Static inspection of [`scripts/verify-worker-preflight.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/scripts/verify-worker-preflight.ts) confirms:

1. **RFC URL Parsing & Protocol Verification (Lines 105-122):** Parses `DATABASE_URL` via Node.js `URL` object; enforces `postgresql:` or `postgres:` protocol.
2. **Exact Hostname Enforcement (Lines 84-85, 128-133):**
   - Matches strictly against `ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech`.
   - Prevents substring spoofing (e.g. `fake-neon.tech.attacker.com`).
3. **Database Name Enforcement (Lines 86, 135-139):** Verifies database is strictly `neondb`.
4. **SSL Mode Enforcement (Lines 141-145):** Verifies query parameter `sslmode=require`.
5. **Shell Override Detection (Lines 147, 425-429):** Compares `process.env.DATABASE_URL` with `.env` file contents; warns if inherited shell environment variable overrides `.env`.
6. **Zero-Leak Redaction (Lines 46-61):** `sanitizeDatabaseUrl()` completely replaces username and password with `[REDACTED]`.
7. **Read-Only Operation (Lines 448-492):** Executes only `SELECT 1;` and queries `pg_extension` for `vector` extension version. Zero data mutations.
8. **Failure Behavior (Lines 580-582):** Halts preflight and exits with status code `1` upon any failure.

**Verdict:** Database preflight verification is **ROBUST AND COMPLETE**.

---

### Task F: Duplicate Processing / Idempotency Assessment

#### 1. Document Chunks & Embeddings Idempotency
Inspection of [`apps/worker/src/lib/db.ts#L25-L56`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/lib/db.ts#L25-L56):
```typescript
async createDocumentChunks(chunks: any[]): Promise<void> {
  if (chunks.length === 0) return;
  const documentId = chunks[0].documentId;

  await this.prisma.$transaction(async (tx) => {
    await tx.documentChunk.deleteMany({ where: { documentId } });
    for (const chunk of chunks) {
      const chunkId = chunk.id || `chk_${Math.random().toString(36).slice(2, 11)}`;
      ...
    }
  });
}
```
- **Idempotency Guarantee:** `createDocumentChunks` runs an atomic database transaction that **deletes all existing chunks for `documentId`** before inserting the new chunk set.
- **Deterministic Primary Keys:** In [`pipeline.ts#L274`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts#L274), chunk IDs follow deterministic naming: `chk_${documentId}_${c.chunkIndex}`.
- **Database Status Update:** [`pipeline.ts#L329`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts#L329) executes `prisma.document.update({ where: { id: documentId } })`. It updates the single existing record and does not create duplicate document entries.

#### 2. Non-Idempotent Resource Consumption (Quota & Graph)
> [!NOTE]
> While database mutations are completely idempotent, two downstream operations are **not idempotent**:
> 1. **Gemini API Embeddings:** During ingestion ([`pipeline.ts#L266`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts#L266)), embeddings are generated via Gemini API *prior* to database storage. Replaying the job will invoke the Gemini API for all chunks, consuming API quota.
> 2. **Knowledge Graph Extraction Dispatch:** Upon successful ingestion ([`pipeline.ts#L294-L352`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts#L294-L352)), a new `extractionRunId` is generated (`crypto.randomUUID()`) and an extraction job `extract_${documentId}_${extractionRunId}` is enqueued to `graph-extraction`. In Phase 6.4, graph extraction is guarded by Claim-First Intent and Receipt verification.

**Verdict:** PostgreSQL document and chunk state is **100% IDEMPOTENT**. API quota consumption is **IRREVERSIBLE**.

---

## 4. Post-Recovery Verification Plan (For Future Execution)

The following verification procedure is designed for post-execution verification:

### 1. BullMQ Job State Verification
- Inspect job `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` in queue `document-processing:374f2a69-0192-451a-868f-ad5bd1afd978:cloud`.
- Assert `await job.getState() === 'completed'`.
- Confirm `job.returnvalue` or completion timestamp exists.

### 2. Database Record State Verification
- Read document metadata via read-only query:
  ```sql
  SELECT id, status, "pageCount", "chunkCount", "embeddingModel", "processedAt", "errorMessage"
  FROM "documents"
  WHERE id = '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421';
  ```
- Assertions:
  - `status === 'COMPLETED'`
  - `errorMessage IS NULL`
  - `chunkCount > 0`
  - `pageCount > 0`
  - `processedAt IS NOT NULL`

### 3. Chunk & Vector Integrity Verification
- Read-only chunk query:
  ```sql
  SELECT count(*) as total_chunks, count("embedding") as embedded_chunks
  FROM "document_chunks"
  WHERE "documentId" = '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421';
  ```
- Assert `total_chunks === chunkCount` and `embedded_chunks === total_chunks` (zero un-embedded chunks).
- Verify zero duplicate chunk indexes:
  ```sql
  SELECT "chunkIndex", count(*)
  FROM "document_chunks"
  WHERE "documentId" = '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421'
  GROUP BY "chunkIndex"
  HAVING count(*) > 1;
  ```
  Must return 0 rows.

### 4. Tenant Boundary Verification
- Query `SELECT DISTINCT "workspaceId" FROM "document_chunks" WHERE "documentId" = '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421';`.
- Assert all rows belong strictly to `374f2a69-0192-451a-868f-ad5bd1afd978`.

### 5. Failure / Stall Handling & Strict Stop Condition
- **If job fails:** Capture `job.failedReason` and `document.errorMessage`. **DO NOT retry again.**
- **If job stalls:** Check worker logs for unhandled timeout or network partition.
- **Strict Stop Condition:** The recovery execution is authorized for **EXACTLY ONE JOB**. Once the worker finishes processing `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`, the worker must be shut down immediately (`Ctrl+C` or process termination).

---

## 5. Explicit Human Authorization Checklist

All of the following prerequisites must be verified and checked off before Phase 4C execution may begin:

- [ ] **Gate 1 (Remote Worker Suspension):** The human operator has logged into `dashboard.render.com`, inspected the Background Worker service, and confirmed its status is **Suspended**.
- [ ] **Gate 2 (Replay Script Implementation):** A dedicated, safety-hardened script `scripts/replay-failed-job.ts` has been implemented and verified via unit tests, incorporating `--dry-run`, exact job ID matching, exact document/workspace matching, and pre-replay state validation.
- [ ] **Gate 3 (Local Preflight Verification):** The preflight check has been executed in the active terminal:
  ```powershell
  powershell -ExecutionPolicy Bypass -File scripts/start-local-worker.ps1 -WorkspaceId 374f2a69-0192-451a-868f-ad5bd1afd978 -PreflightOnly
  ```
  Exits with code `0` (PREFLIGHT PASSED).
- [ ] **Gate 4 (Replay Dry-Run Inspection):** The replay script dry-run has confirmed the job exists in Upstash Redis and its current state is strictly `failed`.
- [ ] **Gate 5 (Explicit Operator Approval):** The operator has reviewed the preflight and dry-run outputs and explicitly typed authorization to proceed with Phase 4C replay and worker startup.

---

## 6. Outstanding Risks & Blockers

| Item | Severity | Current Status | Remediation Required |
| :--- | :---: | :---: | :--- |
| **Active Remote Cloud Worker** | **HIGH** | **UNVERIFIED** | Operator must confirm suspension in Render Dashboard. |
| **Missing Standalone Replay Script** | **MEDIUM** | **MISSING ON DISK** | Implement `scripts/replay-failed-job.ts` under separate authorization. |
| **Gemini Quota Consumption** | **LOW** | **ACCEPTABLE** | Normal consumption for single 260KB PDF document (~5-10 chunks). |
| **Worker Over-Processing** | **NONE** | **SEALED** | Sealed by Phase 4B.3 workspace lock (`AUTHORIZED_WORKSPACE_ID`). |
| **Database Corruption / Duplication** | **NONE** | **SEALED** | Sealed by atomic `deleteMany` transaction in `createDocumentChunks`. |

---

## 7. Final Safety Statement

I explicitly confirm that throughout this Phase 4C.0 authorization gate audit:
- **No production recovery was executed.**
- **No worker process was launched.**
- **No BullMQ jobs or queues were modified, retried, or requeued.**
- **No database records were created, updated, or deleted.**
- **No Redis keys or queues were written or altered.**
- **No document storage files were accessed, modified, or deleted.**
- **No source code, scripts, or configuration files were modified.**
- **No Git commits, pushes, stashes, or resets were performed.**
- **All credentials and secrets remain strictly redacted.**

**Phase 4C production recovery remains strictly blocked and unauthorized. Awaiting human operator review.**
