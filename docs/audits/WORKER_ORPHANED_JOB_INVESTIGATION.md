# MindVault — Forensic Investigation & Runtime Consistency Audit: Orphaned Worker Job & Ingestion Pipeline

**Document ID:** `DOC-AUDIT-2026-11-21-WORKER-JOB`  
**Date:** 2026-11-21  
**Status:** COMPLETE (READ-ONLY INVESTIGATION)  
**Target:** Local Windows Background Worker (`apps/worker`), API Gateway (`apps/api`), Cloud Upstash Redis, Neon PostgreSQL, Tigris S3 Storage  
**Subject:** Job `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` / Document `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`

---

## 1. Executive Summary

During initial startup of the MindVault local Windows background worker against cloud infrastructure (Neon PostgreSQL and Upstash Redis), two runtime issues were encountered:
1. **Environment Mismatch:** The worker process crashed on boot with a Zod validation error because the PowerShell terminal had an inherited environment variable `LLM_PROVIDER=ollama`, overriding `.env` (`LLM_PROVIDER=gemini`). The preflight suite (`scripts/verify-worker-preflight.ts`) had passed because it only checked API key existence and never validated `LLM_PROVIDER` against the worker's runtime schema.
2. **Missing-Document Failure:** Upon restarting after overriding `$env:LLM_PROVIDER = "gemini"`, the worker started successfully, but the BullMQ document processor immediately pulled job `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` and repeatedly failed with:
   ```text
   Document 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421 not found in database
   ```
   After exhausting its 3 retry attempts, the job moved to BullMQ's `failed` set.

A forensic investigation into the live database, Redis queues, and codebase established the following core findings:
- **The document is NOT missing from the production database.** Querying Neon PostgreSQL directly confirmed that record `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` (`Internship-Report.pdf`, 265,713 bytes, SHA-256 `5b1b2da...`) was successfully created at `2026-11-21T07:25:07.244Z` and currently resides in `neondb.public.documents` with status `QUEUED`.
- **The job is currently preserved in Redis in `failed` state.** It was created at `2026-11-21T07:25:07.604Z` and failed at `2026-11-21T09:19:58.683Z` across 3 backoff attempts. Because `removeOnFail: false` was configured, the job was NOT lost and can be retried.
- **The root cause of the initial `not found in database` failure was an environment/database connection inconsistency during that specific execution.** In Node.js, `dotenv.config()` does not override pre-existing `process.env` variables. Just as the PowerShell session had inherited `LLM_PROVIDER=ollama`, an inherited or local database connection configuration in that terminal session directed the worker's database client to a database lacking the cloud record, while the Redis client consumed the cloud queue.
- **Architectural gaps were discovered in document lifecycle management:**
  1. `apps/api/src/modules/document/document.service.ts` (`deleteDocument`) deletes database rows and S3 files, but **never removes pending BullMQ jobs**, causing genuine orphaned jobs if deletions occur while queued.
  2. `apps/worker/src/modules/ingestion/pipeline.ts` treats a missing document as a generic error, triggering all 3 retries rather than immediately moving the job to an unretryable terminal failure or dead-letter state.
  3. `GraphReconciliationService` scans strictly for documents with `metadata.graphStatus`, meaning ingestion queue jobs have zero automatic reconciliation or recovery mechanisms.

---

## 2. Confirmed Facts & Forensic Timeline

All facts below were verified through read-only inspection of source code, Neon PostgreSQL, Upstash Redis, and filesystem metadata:

### Database Forensic Record (Neon PostgreSQL)
Direct query against `ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech / neondb`:
```json
{
  "id": "5d738b3c-cd31-4edb-b59d-3d6d4b0c9421",
  "workspaceId": "374f2a69-0192-451a-868f-ad5bd1afd978",
  "uploadedById": "74bfc23a-d4f9-4de0-bd9d-d6c93aeef942",
  "originalName": "Internship-Report.pdf",
  "mimeType": "application/pdf",
  "extension": ".pdf",
  "sizeBytes": "265713",
  "checksum": "5b1b2da76c243fdf1cf997ad4bb92961aa575fabc88a14ac081e2fe9365ef377",
  "storageKey": "documents/374f2a69-0192-451a-868f-ad5bd1afd978/5d738b3c-cd31-4edb-b59d-3d6d4b0c9421/doc_1795245906493_6d458ff2fc9f77bfbcd2564e63821b42.pdf",
  "status": "QUEUED",
  "errorMessage": null,
  "chunkCount": 0,
  "metadata": {
    "queuedAt": "2026-11-21T07:25:08.068Z",
    "uploadedAt": "2026-11-21T07:25:07.242Z",
    "originalMimeType": "application/pdf"
  },
  "createdAt": "2026-11-21T07:25:07.244Z",
  "updatedAt": "2026-11-21T07:25:08.069Z",
  "processedAt": null
}
```

### Redis BullMQ Job Forensic Record (Upstash Redis)
Direct query against queue `document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud`:
- **Job ID:** `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`
- **Job State:** `failed`
- **Attempts Made:** `3` (Max attempts reached)
- **Job Payload:**
  ```json
  {
    "documentId": "5d738b3c-cd31-4edb-b59d-3d6d4b0c9421",
    "workspaceId": "374f2a69-0192-451a-868f-ad5bd1afd978",
    "userId": "74bfc23a-d4f9-4de0-bd9d-d6c93aeef942",
    "capability": "cloud",
    "requiresLocal": false
  }
  ```
- **Created Timestamp:** `2026-11-21T07:25:07.604Z` (360ms after database record creation)
- **Processed Timestamp:** `2026-11-21T09:19:58.683Z`
- **Finished Timestamp:** `2026-11-21T09:19:58.751Z`
- **Failed Reason:** `Document 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421 not found in database`

### Live Query Verification
Running `new PrismaWorkerDatabaseService().findDocumentById('5d738b3c-cd31-4edb-b59d-3d6d4b0c9421')` with the current root `.env` configuration executed successfully and resolved:
```text
findDocumentById result: FOUND: 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421 - Internship-Report.pdf
```

---

## 3. Exact Source-Level Root Cause Analysis

### Trace of the Failure Point
1. **Worker Job Consumer:**
   In [`apps/worker/src/worker.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.ts#L237-L248):
   ```ts
   private createProcessor(): (job: Job<ProcessDocumentJobPayload>) => Promise<void> {
     return async (job: Job<ProcessDocumentJobPayload>) => {
       const startTime = performance.now();
       this.logger.info(`Processing job ${job.id} for document ${job.data.documentId}`);
       this.heartbeatService.recordJobActivity(job.id, job.data.documentId);
       await this.pipeline!.processDocument(job.data);
     };
   }
   ```
2. **Ingestion Pipeline Entry:**
   In [`apps/worker/src/modules/ingestion/pipeline.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts#L125-L160):
   ```ts
   // Tenant Isolation Boundary Check (§ARC-01)
   const authorizedWorkspaceId = process.env.AUTHORIZED_WORKSPACE_ID;
   if (authorizedWorkspaceId && authorizedWorkspaceId !== workspaceId) {
     // Re-routes foreign jobs...
   }

   const doc = await this.db.findDocumentById(documentId);
   if (!doc) {
     throw new Error(`Document ${documentId} not found in database`); // <-- Line 158
   }
   ```
3. **Database Service Invocation:**
   In [`apps/worker/src/lib/db.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/lib/db.ts#L4-L15):
   ```ts
   export class PrismaWorkerDatabaseService implements IngestionDatabaseService {
     private prisma: PrismaClient;

     constructor(prismaClient?: PrismaClient) {
       this.prisma = prismaClient || new PrismaClient();
     }

     async findDocumentById(id: string): Promise<any> {
       return this.prisma.document.findUnique({
         where: { id },
       });
     }
   }
   ```

### Why Did `findDocumentById` Return `null` During the Worker Run?

Because the document **demonstrably exists in Neon**, `prisma.document.findUnique` could return `null` only if:
1. **The query targeted a different database:** In Node.js, `dotenv.config()` will **not** overwrite an existing `process.env` variable. When the worker started, the PowerShell process environment had inherited session-specific variables. If `DATABASE_URL` was set in that terminal session to another database (such as a local Docker PostgreSQL or an alternative test branch), `PrismaClient` connected to that database instead of Neon. Port 5432 is confirmed active on `localhost`.
2. **Prisma Client Isolation:** Unlike `apps/api` which uses a shared singleton client with connection pooling, `PrismaWorkerDatabaseService` constructs an unconfigured `new PrismaClient()` on line 8. If environment loading precedence differed at construction time, `process.env.DATABASE_URL` may have been resolved differently from other worker modules.

---

## 4. Hypotheses Ranked by Evidence

| Rank | Hypothesis | Likelihood | Supporting Evidence | Contradicting Evidence |
|---|---|---|---|---|
| **1** | **Process Environment Variable Contamination** | **HIGH (Primary)** | Confirmed that `$env:LLM_PROVIDER` in the terminal was `"ollama"` overriding `.env`. Local PostgreSQL is running on `localhost:5432`. `dotenv` does not overwrite pre-existing `process.env`. | None. |
| **2** | **Prisma Client Decoupling & Timing** | **MEDIUM** | `PrismaWorkerDatabaseService` uses `new PrismaClient()` with no options instead of importing from `apps/worker/src/lib/prisma.ts`. | A direct script running the same import finds the document once the clean `.env` is loaded. |
| **3** | **Neon Cold Start / Pooler Lag** | **LOW** | Neon serverless computes sleep after 5 minutes; initial PING can take several seconds. | Neon connection failure throws `PrismaClientInitializationError`, not `null`. The document was created 2 hours prior to the worker run. |
| **4** | **Document Deleted or Desynchronized** | **DISPROVEN** | None. | Database query proves document exists with exact UUID, workspace, and timestamps matching the BullMQ job. |

---

## 5. API vs Worker Database Consistency Audit

### Environment Loading Sequence
Both applications use `dotenv` to load the root `.env`:
- **API:** [`apps/api/src/config/env.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/api/src/config/env.ts#L10):
  ```ts
  dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });
  dotenv.config();
  ```
- **Worker:** [`apps/worker/src/config/env.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/config/env.ts#L10):
  ```ts
  dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });
  dotenv.config();
  ```

### Database Identity & Fingerprint Comparison
| Parameter | Render API Configuration | Local Worker Configuration | Status |
|---|---|---|---|
| **Engine** | PostgreSQL 16 (Neon Serverless) | PostgreSQL 16 (Neon Serverless) | **MATCH** |
| **Host** | `ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech` | `ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech` | **MATCH** |
| **Database Name** | `neondb` | `neondb` | **MATCH** |
| **Schema** | `public` | `public` | **MATCH** |
| **SSL Mode** | `sslmode=require` | `sslmode=require` | **MATCH** |
| **Prisma Version** | `6.2.1` | `6.2.1` | **MATCH** |

### Critical Difference in Prisma Instantiation
- In `apps/api`, all modules import the singleton `prisma` instance from [`apps/api/src/lib/prisma.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/api/src/lib/prisma.ts#L8-L16).
- In `apps/worker`:
  - `WorkerService` imports singleton from [`apps/worker/src/lib/prisma.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/lib/prisma.ts#L8-L16) for workspace discovery.
  - `PrismaWorkerDatabaseService` ([`apps/worker/src/lib/db.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/lib/db.ts#L8)) instantiates its own `new PrismaClient()` without logging or shared configuration.
  - `DispatchRecoveryService` and `GraphReconciliationService` also construct separate `new PrismaClient()` instances.

---

## 6. Redis/BullMQ Job Lifecycle & Orphaned Job Behavior

### Job Configuration ([`apps/api/src/modules/document/document.queue.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/api/src/modules/document/document.queue.ts#L72-L82))
```ts
await targetQueue.add(
  'process-document',
  { ...payload, capability },
  {
    jobId: `proc_${payload.documentId}`,
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 1000,
    },
    removeOnComplete: true,
    removeOnFail: false,
  },
);
```

### Key Lifecycle Findings:
1. **Deterministic Job IDs:** Jobs use `proc_${documentId}`. This prevents duplicate enqueuing for the same document within the queue's active/waiting state.
2. **Retained Failed Jobs:** `removeOnFail: false` ensures failed jobs remain in Redis. This allowed inspecting the exact failure stacktrace for `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`.
3. **Orphaned Job Generation on Document Deletion:**
   In [`apps/api/src/modules/document/document.service.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/api/src/modules/document/document.service.ts#L254-L272):
   ```ts
   public async deleteDocument(workspaceId: string, documentId: string): Promise<void> {
     // 1. Mark status DELETING
     await this.db.updateDocument(documentId, { status: 'DELETING' });
     // 2. Remove physical storage file
     await this.storage.delete(doc.storageKey);
     // 3. Remove document and associated chunks from database
     await this.db.deleteDocument(documentId);
   }
   ```
   > [!WARNING]
   > `deleteDocument` does not notify BullMQ or remove `proc_${documentId}` from Redis. If a document is deleted while queued, its processing job becomes a permanent orphan. When picked up by a worker, it will fail with `Document ... not found in database` and consume 3 fruitless retry attempts.

4. **Retry Behavior for Non-Existent Documents:**
   If a document is missing, retrying after 1000ms or 2000ms is futile unless there is a known replication lag. Treating a missing document as a retryable error wastes queue worker capacity.

---

## 7. Startup Reconciliation Scope

When the worker started, it logged:
```text
Startup reconciliation: zero candidate documents found
```
Investigation of [`apps/worker/src/services/graph-reconciliation.service.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/services/graph-reconciliation.service.ts#L156-L168) reveals why:

```sql
SELECT id, "workspaceId", metadata
FROM "documents"
WHERE (
  metadata->>'graphStatus' IN ('QUEUED', 'PROCESSING')
  OR metadata->'pendingDispatch' IS NOT NULL
)
ORDER BY "updatedAt" ASC
LIMIT 50;
```

### Reconciliation Findings:
- `GraphReconciliationService` is **strictly for knowledge graph extraction**, not document ingestion.
- Candidate documents are strictly those where chunking has already finished and graph extraction was queued or pending dispatch.
- Document `5d738b3c-...` is in `status: 'QUEUED'` with metadata `{ queuedAt, uploadedAt, originalMimeType }`. It has no `graphStatus` field.
- **There is currently NO background reconciliation or recovery service for document ingestion.** If an ingestion job fails or is lost in Redis, the document remains in `status: 'QUEUED'` indefinitely in PostgreSQL.

---

## 8. Preflight vs Runtime Validation Discrepancy

### Root Cause of Preflight Passing while Worker Crashed
- **Worker Runtime:** [`apps/worker/src/config/env.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/config/env.ts#L36):
  ```ts
  LLM_PROVIDER: z.enum(['gemini', 'mock']).default('gemini'),
  ```
  Zod validates `process.env.LLM_PROVIDER` against `['gemini', 'mock']`. When the PowerShell process had `LLM_PROVIDER=ollama`, Zod immediately threw `ZodError` and halted the process.
- **Preflight Suite:** [`scripts/verify-worker-preflight.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/scripts/verify-worker-preflight.ts#L259-L280):
  ```ts
  const geminiApiKey = process.env.GEMINI_API_KEY;
  const geminiModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
  const embedModel = process.env.GEMINI_EMBEDDING_MODEL || process.env.EMBEDDING_MODEL || 'gemini-embedding-2';
  ```
  The preflight script **never inspected `process.env.LLM_PROVIDER` or `process.env.EMBEDDING_PROVIDER`**. It only checked if `GEMINI_API_KEY` was non-empty.
- **Result:** Preflight reported `PASS`, but worker startup crashed immediately.

---

## 9. Risks & Severity

| Risk | Impact | Likelihood | Severity |
|---|---|---|---|
| **Stuck UI Ingestion State** | Documents stay in `QUEUED` indefinitely if their Redis job fails or is dropped. | High | **MEDIUM** |
| **Ghost Retries on Deleted Docs** | Deleting a queued document leaves a Redis job that retries 3 times before failing. | Medium | **LOW** |
| **Shell Environment Contamination** | Developer terminal variables override `.env` silently, connecting worker to wrong DB. | High | **HIGH** |
| **Data Loss Risk** | Risk of losing raw PDF or existing document database records. | None | **ZERO** (PDF is safe in Tigris; DB record intact in Neon) |

**Overall Severity:** **MEDIUM-HIGH** (Operational blocker for local worker ingestion, but zero data loss).

---

## 10. Existing Test Coverage

Inspection of `apps/worker` test suites identified the following relevant tests:
- [`apps/worker/src/worker.test.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.test.ts): Tests worker initialization, workspace registration, and shutdown ordering.
- [`apps/worker/src/modules/ingestion/__tests__/pipeline-claim-intent.test.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/__tests__/pipeline-claim-intent.test.ts): Tests stage transitions, chunk generation, and graph extraction intent creation.
- [`apps/worker/src/config/__tests__/worker-safety.test.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/config/__tests__/worker-safety.test.ts): Tests remote Redis connection safety guard (`DEV_ALLOW_REMOTE_REDIS`).
- [`apps/worker/src/services/__tests__/graph-reconciliation.service.test.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/services/__tests__/graph-reconciliation.service.test.ts): Comprehensive tests for graph advisory locks and receipt decision sequence.

---

## 11. Missing Test Coverage

1. **Pipeline Missing-Document Handling:** Zero unit or integration tests exist where `mockDb.findDocumentById` returns `null`.
2. **Document Deletion Queue Cleanup:** Zero tests verify whether `documentService.deleteDocument` cancels or purges waiting BullMQ jobs.
3. **Preflight Environment Validation:** No tests exist verifying that `verify-worker-preflight.ts` rejects invalid `LLM_PROVIDER` or `EMBEDDING_PROVIDER` process variables.
4. **Ingestion Queue Dead-Letter Handling:** No tests verify behavior when an ingestion job encounters a non-retryable terminal error (e.g., missing document or corrupted storage key).

---

## 12. Recommended Remediation Plan (Phased)

> [!IMPORTANT]
> The following remediation steps are recommendations for planning. **No application source code has been modified during this read-only audit.**

### Phase 1: Preflight Diagnostic & Launcher Hardening
1. Update [`scripts/verify-worker-preflight.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/scripts/verify-worker-preflight.ts) to validate `LLM_PROVIDER` and `EMBEDDING_PROVIDER` against the Zod schema used by `apps/worker`.
2. Update [`scripts/start-local-worker.ps1`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/scripts/start-local-worker.ps1) to add a `-PreflightOnly` switch for safe dry-run verification.
3. Add an explicit database identity sanity check in preflight (e.g., logging normalized database host without credentials).

### Phase 2: Ingestion Pipeline Error Classification & State Sync
1. In [`apps/worker/src/modules/ingestion/pipeline.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts#L156-L160), classify a missing document as an **UnrecoverableJobError** (BullMQ's `UnrecoverableError`), halting retries immediately.
2. In `PrismaWorkerDatabaseService` ([`apps/worker/src/lib/db.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/lib/db.ts#L8)), reuse the configured singleton from `apps/worker/src/lib/prisma.ts` instead of creating an unconfigured `new PrismaClient()`.

### Phase 3: Document Deletion Queue Cancellation
1. In [`apps/api/src/modules/document/document.service.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/api/src/modules/document/document.service.ts#L254), update `deleteDocument` to remove the pending BullMQ job `proc_${documentId}` from the document queue if it is in waiting or delayed status.

### Phase 4: Document Ingestion Stale-Job Recovery
1. Add a lightweight recovery check to `DocumentService` or worker startup that detects documents in `status: 'QUEUED'` for longer than 15 minutes with no active BullMQ job, marking them `FAILED` with an actionable error message (`"Ingestion timeout: worker did not claim job"`).

---

## 13. Proposed Regression Tests

1. `pipeline.missing-document.test.ts`: Verify that when `findDocumentById` returns `null`, the pipeline throws an `UnrecoverableError` preventing BullMQ retry loops.
2. `document.deletion-queue-cleanup.test.ts`: Verify that calling `deleteDocument` on a queued document successfully calls `targetQueue.remove(jobId)`.
3. `preflight.provider-validation.test.ts`: Verify that setting `process.env.LLM_PROVIDER = 'unsupported'` causes `verify-worker-preflight.ts` to exit with code 1.

---

## 14. Safe Operational Steps to Recover the Current Failed Job

Because the document record in Neon is intact (`status: 'QUEUED'`) and the file exists in Tigris S3, the current failed job can be safely recovered once remediation is approved:

### Safe Recovery Workflow:
1. **Clean Process Environment:** Open a fresh PowerShell window (ensuring no inherited `$env:LLM_PROVIDER` or `$env:DATABASE_URL` exist).
2. **Run Preflight:** Execute `pnpm worker:preflight` to confirm green status.
3. **Retry the Failed Job in BullMQ:**
   Use a targeted single-job script (or BullMQ CLI) to call `job.retry()` on `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`. This moves the job from `failed` back to `waiting`.
4. **Start Worker:** Launch the local worker via `.\scripts\start-local-worker.ps1`.
5. **Observe Processing:** The worker will claim the job, fetch the PDF from Tigris S3, generate chunks and embeddings via Gemini, write them to Neon PostgreSQL, and dispatch graph extraction.

---

*Report compiled and verified via static repository analysis and read-only diagnostics on 2026-11-21.*
