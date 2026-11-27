# MindVault — Phase 4C.1.1: Replay Target Database Identity & Missing Document Reconciliation

**Document ID:** `DOC-AUDIT-2026-11-21-PHASE-4C-1-1-RECONCILIATION`  
**Date:** November 21, 2026  
**Auditor / Diagnostic Agent:** Antigravity Autonomous Diagnostic Agent  
**Audit Scope:** Forensic reconciliation of target Document `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`, Job `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`, database identities, and apparent "not found in database" inconsistency.  
**Execution Mode:** STRICTLY READ-ONLY FORENSIC INSPECTION — ZERO PRODUCTION MUTATION  

---

## 1. Executive Verdict

### **`RECONCILED — RECOVERY MAY BE CONSIDERED`**

The apparent inconsistency between the stale-job audit (which reported Document `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` as `QUEUED`) and the replay CLI dry-run (which reported the failure message `"Document 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421 not found in database"`) has been **fully reconciled with definitive forensic proof**:

1. **The document demonstrably exists in the production database:** Direct read-only query of Neon PostgreSQL confirmed record `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` (`Internship-Report.pdf`) is present, intact, in `QUEUED` status, with valid storage key and checksum.
2. **The failure message is historical telemetry, not a live query:** The text `"Document ... not found in database"` displayed by the replay CLI is BullMQ's recorded `failedReason` captured during the historical worker run on 2026-11-21 at `09:19:58Z`. The replay CLI does not query PostgreSQL during dry-run.
3. **Historical Root Cause Established:** The historical failure occurred because the worker process was running in a contaminated terminal environment where its database client was resolving to a local PostgreSQL instance (`localhost:5432`) lacking the document record, while its Redis client consumed the cloud queue from Upstash.
4. **Current Configuration Aligned:** Both the audit script, the API, the worker preflight, and the local worker launcher are now verified and aligned to the exact same Neon Cloud PostgreSQL database (`ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech`).

---

## 2. Sanitized Database Identity Comparison

Inspection of the database connection construction and environment-loading logic across all subsystems:

| Subsystem | Environment Loader | Client Implementation | Sanitized Host Fingerprint | Database / Schema | Mode / SSL | Identity Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Audit Script** (`scripts/audit-stale-jobs.ts`) | `loadRootEnv` (`verify-worker-preflight.ts`) | `new PrismaClient({ log: ['error'] })` | `ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech` | `neondb` / `public` | AWS Neon Cloud Pooler (port 5432) / `sslmode=require` | **MATCH (Neon Cloud)** |
| **Replay CLI** (`scripts/replay-failed-job.ts`) | `loadRootEnv` (`replay-failed-job.ts`) | **None** (Connects exclusively to BullMQ / Upstash Redis) | *N/A (No DB connection)* | *N/A* | *N/A* | **N/A (Queue Only)** |
| **API Server** (`apps/api`) | `dotenv.config()` in `config/env.ts` | Singleton `prisma` (`apps/api/src/lib/prisma.ts`) | `ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech` | `neondb` / `public` | AWS Neon Cloud Pooler (port 5432) / `sslmode=require` | **MATCH (Neon Cloud)** |
| **Worker Service** (`apps/worker`) | `dotenv.config()` in `config/env.ts` | `PrismaWorkerDatabaseService` (`apps/worker/src/lib/db.ts`) | `ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech` | `neondb` / `public` | AWS Neon Cloud Pooler (port 5432) / `sslmode=require` | **MATCH (Neon Cloud)** |
| **Historical Failed Worker** (2026-11-21 09:19Z) | Inherited shell process env | `PrismaWorkerDatabaseService` (`new PrismaClient()`) | `localhost` / `127.0.0.1` *(Local Docker PG)* | `mindvault_dev` / `public` | Local Direct Connection (port 5432) / No SSL | **MISMATCH (Local Host)** |

### Key Architectural Finding:
The replay CLI (`scripts/replay-failed-job.ts`) **has no database connection by design**. It is a specialized BullMQ queue management tool. The `failedReason` it displays is retrieved directly from the BullMQ job data in Redis, where it was written by BullMQ when the historical worker failed.

---

## 3. Document Record Existence (Neon PostgreSQL)

A strictly read-only query was executed against Neon PostgreSQL (`ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech/neondb`) for Document ID `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`.

### Live Forensic Query Result:
```json
{
  "found": true,
  "id": "5d738b3c-cd31-4edb-b59d-3d6d4b0c9421",
  "workspaceId": "374f2a69-0192-451a-868f-ad5bd1afd978",
  "uploadedById": "74bfc23a-d4f9-4de0-bd9d-d6c93aeef942",
  "originalName": "Internship-Report.pdf",
  "status": "QUEUED",
  "extension": ".pdf",
  "mimeType": "application/pdf",
  "sizeBytes": "265713",
  "checksum": "5b1b2da76c243fdf1cf997ad4bb92961aa575fabc88a14ac081e2fe9365ef377",
  "storageKey": "documents/374f2a69-0192-451a-868f-ad5bd1afd978/5d738b3c-cd31-4edb-b59d-3d6d4b0c9421/doc_1795245906493_6d458ff2fc9f77bfbcd2564e63821b42.pdf",
  "errorMessage": null,
  "pageCount": null,
  "chunkCount": 0,
  "chunksInDb": 0,
  "embeddingModel": null,
  "embeddingDimension": null,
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

### Forensic Analysis of Document State:
1. **Existence:** The document record is **present** in Neon PostgreSQL.
2. **Actual Status:** Strictly **`QUEUED`**.
3. **Workspace Ownership:** Belongs to Workspace ID `374f2a69-0192-451a-868f-ad5bd1afd978` (matches the BullMQ queue and job payload).
4. **Storage Key:** Populated with `documents/374f2a69-0192-451a-868f-ad5bd1afd978/5d738b3c-cd31-4edb-b59d-3d6d4b0c9421/doc_1795245906493_6d458ff2fc9f77bfbcd2564e63821b42.pdf`.
5. **Soft-Deleted Check:** `status` is `QUEUED`, not `DELETING`. No soft-delete column exists in schema; document is active.
6. **Error / Chunks:** `errorMessage` is `null`; `chunkCount` is `0`; `chunksInDb` is `0`. The document has never been processed by any worker.

---

## 4. Why Audit and Replay Findings Conflicted (The Reconciliation)

The apparent conflict was:
- **Audit Script Reported:** Document `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` is `QUEUED` in PostgreSQL and has an associated BullMQ job in `JOB_FAILED` state.
- **Replay CLI Displayed:** Job `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` failed with reason: `"Document 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421 not found in database"`.

### Forensic Evidence Resolving the Apparent Conflict:
- **The audit script performs a LIVE read of PostgreSQL.** In `scripts/audit-stale-jobs.ts` line 428, `this.prisma.document.findMany()` directly queries PostgreSQL. It found the record in Neon with `status: "QUEUED"`. It then queried BullMQ and found the job in `failed` state.
- **The replay CLI performs a LIVE read of Redis BullMQ only.** In `scripts/replay-failed-job.ts` line 343, `queue.getJob(TARGET_JOB_ID)` retrieves the BullMQ job object. It prints `job.failedReason`.
- **The string `"Document ... not found in database"` is a frozen historical artifact.** That string was recorded in Redis at `2026-11-21T09:19:58Z` when the historical worker failed. It does **not** reflect the state of the database today.
- **Conclusion:** There is **no discrepancy** between the database and the queue. The database holds the live record in `QUEUED`. The queue holds the failed job with the historical failure reason.

---

## 5. BullMQ Job Evidence (Upstash Redis)

A strictly read-only query was executed against Upstash Redis queue `document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud` using `Queue.getJob()`.

### Live Forensic Job Result:
```json
{
  "found": true,
  "jobId": "proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421",
  "queue": "document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud",
  "state": "failed",
  "attemptsMade": 3,
  "data": {
    "documentId": "5d738b3c-cd31-4edb-b59d-3d6d4b0c9421",
    "workspaceId": "374f2a69-0192-451a-868f-ad5bd1afd978",
    "userId": "74bfc23a-d4f9-4de0-bd9d-d6c93aeef942",
    "capability": "cloud",
    "requiresLocal": false
  },
  "failedReason": "Document 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421 not found in database"
}
```

### BullMQ State Verification:
- **Exact Job ID:** `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`.
- **Payload Document ID:** `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` (matches PostgreSQL `Document.id`).
- **Payload Workspace ID:** `374f2a69-0192-451a-868f-ad5bd1afd978` (matches PostgreSQL `Document.workspaceId`).
- **Payload User ID:** `74bfc23a-d4f9-4de0-bd9d-d6c93aeef942` (matches PostgreSQL `Document.uploadedById`).
- **Current State:** `failed` (untouched, attempts = 3).
- **Duplication:** 0 duplicate instances found in local, unpartitioned, or default queues.

---

## 6. Historical Failure Context

How did the worker throw `"Document ... not found in database"` at `2026-11-21T09:19:58Z`?

1. **Document Ingestion Pipeline Logic:**
   In [`apps/worker/src/modules/ingestion/pipeline.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts#L163-L169):
   ```ts
   const doc = await this.db.findDocumentById(documentId);
   if (!doc) {
     this.logger.error(`Document ${documentId} not found in database...`);
     throw new UnrecoverableError(`Document ${documentId} not found in database`);
   }
   ```
2. **Database Routing at Failure Time:**
   In [`apps/worker/src/lib/db.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/lib/db.ts#L8-L10), `PrismaWorkerDatabaseService` instantiated `new PrismaClient()` using `process.env.DATABASE_URL`.
   At that time:
   - The `.env` file contained duplicate declarations: lines 17-18 pointing to `localhost:5432/mindvault_dev`, and lines 48-49 pointing to Neon.
   - The PowerShell session also held inherited session variables (including `$env:LLM_PROVIDER="ollama"`).
   - As proven in our `.env` loader investigation, prior to the Phase 4C fix, line 17 populated `process.env.DATABASE_URL` with `localhost`.
   - The worker's Prisma client connected to `localhost:5432` where Document `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` did **not** exist.
   - Meanwhile, `REDIS_URL` had no duplicate local declaration, so it connected to cloud Upstash Redis and pulled the cloud job.
   - The query `prisma.document.findUnique({ where: { id: '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421' } })` returned `null`, throwing the failure error into BullMQ.

---

## 7. Audit & Replay Script Design Validation

### Audit Script (`scripts/audit-stale-jobs.ts`):
- **Deterministic & Sound:** Directly queries PostgreSQL `Document` table via Prisma, then queries BullMQ via `Queue.getJob()`.
- **No Fault Found:** The audit accurately identified that the database record is in `QUEUED` while the queue job is in `failed`.

### Replay CLI (`scripts/replay-failed-job.ts`):
- **Current Behavior:** `--dry-run` performs pure BullMQ queue and job validation (argument parsing, queue identity, payload matching, job state).
- **Ambiguity Identified:**
  - The CLI header states `"DRY-RUN INSPECTION: TARGET JOB VALIDATED SUCCESSFULLY"`.
  - An operator might misunderstand this to mean that the PostgreSQL record was also verified.
  - Furthermore, printing the raw `failedReason: "Document ... not found in database"` without explaining that it is historical telemetry causes cognitive confusion.
- **Safety Verdict:** While the replay CLI does not verify the database, `DocumentIngestionPipeline` **does** verify the database immediately upon processing the retried job. Now that `loadRootEnv` reliably connects the worker to Neon Cloud, `findDocumentById` will return the live Neon record and proceed with ingestion.

---

## 8. Risk Assessment

| Risk Item | Severity | Mitigation in Place |
| :--- | :---: | :--- |
| **Document genuinely missing from database** | **NONE (Debunked)** | Confirmed 100% present in Neon Cloud with status `QUEUED`. |
| **Worker connects to local DB during replay** | **LOW** | Preflight Step 3 verifies `verifyDatabaseIdentity()` matching Neon host `ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech`. Preflight blocks worker launch if connected to localhost. |
| **Operator confusion from historical error string** | **MEDIUM** | Fully documented in this reconciliation report. |
| **Cloud worker race condition** | **HIGH** | Gate A requires Render Background Worker suspension before replay. |

---

## 9. Exact Recommended Next Action

The evidence inconsistency is fully resolved. MindVault is ready for controlled recovery planning:

1. **Gate A Operational Check:** Operator confirms remote Render Background Worker service is **Suspended**.
2. **Execute Controlled Replay via Hardened CLI:**
   ```powershell
   npx tsx scripts/replay-failed-job.ts --execute --ack-job-id proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421
   ```
   *This atomic operation calls `job.retry('failed', { resetAttemptsMade: true })`, resetting attempts to 0 and transitioning the job from `failed` to `waiting` in queue `document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud`.*
3. **Launch Local Worker with Workspace Lock:**
   ```powershell
   .\scripts\start-local-worker.ps1 -WorkspaceId 374f2a69-0192-451a-868f-ad5bd1afd978 -Concurrency 1
   ```
   *The preflight will verify Neon Cloud connectivity, launch the worker restricted to Workspace `374f2a69-0192-451a-868f-ad5bd1afd978`, pull the job, find the document in Neon, extract text, generate 768-D Gemini embeddings, and complete processing.*

---

**Report Authored By:** Antigravity Autonomous Diagnostic Agent  
**Artifact Location:** [`docs/audits/PHASE_4C_1_1_REPLAY_TARGET_RECONCILIATION.md`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/docs/audits/PHASE_4C_1_1_REPLAY_TARGET_RECONCILIATION.md)
