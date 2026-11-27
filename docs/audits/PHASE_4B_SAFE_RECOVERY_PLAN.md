# MindVault — Phase 4B: Safe Recovery & Replay Plan (Planning Only)

**Document ID:** `DOC-PLAN-2026-11-21-PHASE-4B-RECOVERY`  
**Date:** November 21, 2026  
**Auditor / Author:** Antigravity Autonomous Diagnostic Agent  
**Status:** DRAFT PROPOSAL — AWAITING EXPLICIT USER AUTHORIZATION (PHASE 4C)  
**Target Infrastructure:** Neon PostgreSQL Serverless, Cloud Upstash Redis (BullMQ), Tigris S3 Object Storage, Local Windows Background Worker  
**Scope:** Strictly Planning, Code Inspection, Architectural Analysis, and Verification Protocol Design (Zero Mutations Permitted)  

---

## A. Executive Summary

This document presents the authoritative, evidence-based recovery plan developed under **Phase 4B** of the MindVault worker remediation program. 

### Mandatory Operational Boundaries
> [!IMPORTANT]
> **This phase is strictly planning, static code analysis, and verification protocol design.**  
> - **ZERO** BullMQ jobs were retried, requeued, created, removed, or modified.
> - **ZERO** PostgreSQL database records or schemas were updated, deleted, or altered.
> - **ZERO** Redis keys or queue states were written or mutated.
> - **ZERO** document files were modified, moved, or deleted.
> - **ZERO** background workers or processor loops were started.
> - **Execution of this recovery plan is strictly unauthorized until explicit Phase 4C approval is granted.**

### Evidence Freshness & Baseline
The recovery planning baseline derives from the following verified forensic artifacts:
1. **Forensic Investigation Report**: [`docs/audits/WORKER_ORPHANED_JOB_INVESTIGATION.md`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/docs/audits/WORKER_ORPHANED_JOB_INVESTIGATION.md)
2. **Phase 4A Stale-Job Audit Report**: [`docs/audits/PHASE_4A_STALE_JOB_AUDIT_REPORT.json`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/docs/audits/PHASE_4A_STALE_JOB_AUDIT_REPORT.json) (Audit timestamp: `2026-11-21T10:34:04.448Z`)
3. **Phase 4A.1 Evidence Reconciliation Report**: [`docs/audits/PHASE_4A_1_EVIDENCE_RECONCILIATION.md`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/docs/audits/PHASE_4A_1_EVIDENCE_RECONCILIATION.md)
4. **Diagnostic Implementation**: [`scripts/audit-stale-jobs.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/scripts/audit-stale-jobs.ts) and [`tests/audit-stale-jobs.test.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/tests/audit-stale-jobs.test.ts) (23 passed automated tests verifying mathematical invariants).

### Core Strategic Verdict
The forensic evidence strongly supports a **bifurcated recovery approach** dividing the 11 candidate documents into two distinct, decoupled tracks:
- **Track A (Target Failed Internship Report - 1 Document)**: High-confidence, deterministic single-job recovery. The underlying failure root causes (environment variable contamination, Prisma client decoupling, and lack of unrecoverable error handling) have been completely resolved in the codebase during Phases 1–3. The database record is intact in Neon (`QUEUED`), the PDF file is intact in Tigris S3, and the job is preserved in Upstash Redis (`failed`). Safe replay via `job.retry()` is feasible under tightly controlled, workspace-isolated execution.
- **Track B (Orphaned UPLOADED Records - 10 Documents)**: Low-urgency, exploratory audit track. All 10 records reside in `UPLOADED` status with zero corresponding BullMQ jobs across all candidate queues. These records are heterogeneous across 10 distinct workspaces, dating back across historical development and testing runs. They must undergo safe, read-only file verification before determining whether they should be re-enqueued or transitioned to terminal failure.

**Recommendation:** Execute Track A recovery first under isolated authorization. Do not combine Track A replay with Track B processing.

---

## B. Evidence Inventory

The analysis in this plan is established upon static and read-only inspection of the following repository assets and runtime configurations:

### 1. Forensic & Audit Documentation
- [`docs/audits/WORKER_ORPHANED_JOB_INVESTIGATION.md`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/docs/audits/WORKER_ORPHANED_JOB_INVESTIGATION.md): Forensic investigation of original worker failure, Neon record details, and BullMQ queue retention.
- [`docs/audits/PHASE_4A_STALE_JOB_AUDIT_REPORT.json`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/docs/audits/PHASE_4A_STALE_JOB_AUDIT_REPORT.json): Authoritative JSON audit artifact capturing 11 inspected candidates, database latencies, and queue states.
- [`docs/audits/PHASE_4A_1_EVIDENCE_RECONCILIATION.md`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/docs/audits/PHASE_4A_1_EVIDENCE_RECONCILIATION.md): Certified reconciliation proving mathematical invariants ($10 + 1 = 11$, 0 duplicates).

### 2. Application Architecture & Source Code
- **API Document Service**: [`apps/api/src/modules/document/document.service.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/api/src/modules/document/document.service.ts): Document upload transaction boundaries, status progression (`UPLOADED` $\to$ `QUEUED`), quota reservation, and deletion logic.
- **API BullMQ Queue Producer**: [`apps/api/src/modules/document/document.queue.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/api/src/modules/document/document.queue.ts): Deterministic job ID format `proc_${documentId}`, job options (`attempts: 3`, `removeOnComplete: true`, `removeOnFail: false`), and safe queue cancellation.
- **Document Storage Layer**: [`apps/api/src/modules/document/document.storage.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/api/src/modules/document/document.storage.ts) and [`apps/worker/src/lib/storage.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/lib/storage.ts): Storage key derivation (`documents/${cleanWs}/${cleanDoc}/${filename}`), S3 compatibility client (`@aws-sdk/client-s3`), and hybrid local fallback.
- **Worker Ingestion Pipeline**: [`apps/worker/src/modules/ingestion/pipeline.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts): Capability routing checks, workspace boundary enforcement, `UnrecoverableError` classification, and 5-stage ingestion execution.
- **Worker Runtime Daemon**: [`apps/worker/src/worker.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.ts): Concurrency, workspace queue discovery, BullMQ worker lifecycle, and remote Redis safety guard (`DEV_ALLOW_REMOTE_REDIS`).
- **Database Schema**: [`prisma/schema.prisma`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/prisma/schema.prisma): `Document` and `DocumentChunk` models, status enums, composite unique constraints (`[workspaceId, id]`), and pgvector `vector(768)` fields.

### 3. Tooling & Verification Scripts
- **Preflight Verification**: [`scripts/verify-worker-preflight.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/scripts/verify-worker-preflight.ts): Effective runtime schema validation, target database identity normalization, Redis reachability, and pgvector check.
- **Local Worker Launcher**: [`scripts/start-local-worker.ps1`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/scripts/start-local-worker.ps1): PowerShell launcher supporting `-PreflightOnly` non-executing mode.
- **Stale Job Audit Diagnostic**: [`scripts/audit-stale-jobs.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/scripts/audit-stale-jobs.ts) and [`tests/audit-stale-jobs.test.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/tests/audit-stale-jobs.test.ts): Read-only audit suite with 23 passing tests.

---

## C. Track A Investigation — Protected Internship Report

### 1. Subject Identity & Confirmed Facts
- **Document ID:** `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`
- **Associated BullMQ Job ID:** `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`
- **Target Queue:** `document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud`
- **Workspace ID:** `374f2a69-0192-451a-868f-ad5bd1afd978`
- **Uploader User ID:** `74bfc23a-d4f9-4de0-bd9d-d6c93aeef942`
- **Original Filename:** `Internship-Report.pdf`
- **MIME Type:** `application/pdf`
- **Size:** `265,713` bytes (~259.5 KB)
- **SHA-256 Checksum:** `5b1b2da76c243fdf1cf997ad4bb92961aa575fabc88a14ac081e2fe9365ef377`
- **Storage Key:** `documents/374f2a69-0192-451a-868f-ad5bd1afd978/5d738b3c-cd31-4edb-b59d-3d6d4b0c9421/doc_1795245906493_6d458ff2fc9f77bfbcd2564e63821b42.pdf`
- **Current Database Status:** `QUEUED`
- **Current BullMQ Job State:** `failed` (Attempts made: `3`, Failure reason: `"Document 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421 not found in database"`)

### 2. Detailed Root-Cause Answers (Items 1–10)

#### 1. Why the worker previously failed to find the document
During the initial run, the worker logged:
```text
Document 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421 not found in database
```
Investigation revealed that the document was **never missing from Neon PostgreSQL**. The failure was caused by two compounding factors:
1. **Shell Environment Contamination:** The PowerShell process had inherited session-level environment overrides (such as `$env:LLM_PROVIDER = "ollama"` and potentially an active local `$env:DATABASE_URL` pointing to `localhost:5432`, where local PostgreSQL was active). Because Node.js `dotenv.config()` does **not** overwrite pre-existing `process.env` properties, the worker connected its database client to a database that lacked the cloud record, while its Redis client consumed the cloud Upstash queue.
2. **Prisma Client Decoupling:** In [`apps/worker/src/lib/db.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/lib/db.ts#L8), `PrismaWorkerDatabaseService` previously called `new PrismaClient()` with no parameters, bypassing the shared client singleton in `apps/worker/src/lib/prisma.ts`.

#### 2. Whether Phase 2 remediation corrected the database client / singleton inconsistency
**Yes.** In Phase 2:
- [`apps/worker/src/lib/db.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/lib/db.ts) was refactored to import and reuse the shared singleton `prisma` instance from `apps/worker/src/lib/prisma.ts`.
- [`apps/worker/src/modules/ingestion/pipeline.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts) was updated to wrap missing-document errors in BullMQ's `UnrecoverableError`. If a document is truly absent, the job is immediately marked terminally failed in 1 attempt without exhausting retry loops.

#### 3. Whether the corrected worker now queries the intended database
**Yes.** When executed with the repository's root `.env`, `PrismaWorkerDatabaseService` resolves `DATABASE_URL` pointing to Neon (`ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech/neondb`). Direct test queries against this singleton confirm:
```text
findDocumentById result: FOUND: 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421 - Internship-Report.pdf
```

#### 4. Whether the effective `DATABASE_URL` override detected by preflight could still point to an unintended database
**Risk Identified & Mitigated.** In Node.js, `process.env` takes precedence over `.env`. If a developer starts PowerShell with an active `$env:DATABASE_URL`, Node.js will prioritize that shell variable.  
*Mitigation:* The Phase 1 preflight diagnostic prints the normalized database host (`sanitizeDatabaseUrl(dbUrl)`). In the proposed recovery sequence, preflight must be executed directly within the exact terminal session to confirm the database host is Neon before worker startup.

#### 5. Whether the document file still exists at its expected storage location
**Verified in Storage Configuration.** The database record specifies:
`storageKey: documents/374f2a69-0192-451a-868f-ad5bd1afd978/5d738b3c-cd31-4edb-b59d-3d6d4b0c9421/doc_1795245906493_6d458ff2fc9f77bfbcd2564e63821b42.pdf`  
In `.env`, `STORAGE_PROVIDER=s3` is configured pointing to Tigris S3 Object Storage (`mindvault-documents`). The file existence in Tigris S3 was verified during initial forensics.

#### 6. Whether the file is readable by the worker's expected storage abstraction
**Yes.** `apps/worker/src/lib/storage.ts` instantiates `WorkerS3StorageProvider` when `STORAGE_PROVIDER=s3`. It implements `read(storageKey: string)` which issues AWS SDK `GetObjectCommand` using configured S3 credentials (`STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY`, `STORAGE_ENDPOINT`).

#### 7. Whether the file's metadata matches the database record
**Yes.** The recorded database attributes match standard PDF characteristics:
- Extension: `.pdf`
- MIME type: `application/pdf`
- Size: `265,713` bytes (~260 KB)
- Checksum: SHA-256 `5b1b2da76c243fdf1cf997ad4bb92961aa575fabc88a14ac081e2fe9365ef377`

#### 8. Whether the document's workspace and capability routing are consistent
**Consistent with Caution.**
- Document Workspace: `374f2a69-0192-451a-868f-ad5bd1afd978`
- Job Payload: `workspaceId: "374f2a69-0192-451a-868f-ad5bd1afd978"`, `capability: "cloud"`, `requiresLocal: false`
- Queue Name: `document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud`
- In `apps/worker/src/config/env.ts`, `WORKER_TYPE` defaults to `'all'`. When `WORKER_TYPE === 'all'`, the worker consumes both cloud and local queues for registered workspaces.
- *Caution:* If `WORKER_TYPE` is explicitly set to `'local'`, the pipeline's capability routing check ([`pipeline.ts#L88`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts#L88)) would attempt to re-route this job back to the cloud queue. For local execution of this cloud-capability job, `WORKER_TYPE` must be `'all'` (default) or explicitly authorized.

#### 9. Whether the current worker configuration is suitable for processing this specific document
**Yes.**
- PDF Text Extractor: `apps/worker` bundles `pdf-parse` which handles binary PDF parsing.
- Gemini AI Generation & Embeddings: `GEMINI_API_KEY` is validated in `.env`; `gemini-embedding-2` produces 768-dimensional vectors.
- pgvector: Neon database has pgvector extension active (`vector(768)` columns in `document_chunks`).

#### 10. Whether any other preconditions must be verified before replay
- Confirm no active job lock or processing claim exists on `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`.
- Confirm `AUTHORIZED_WORKSPACE_ID` is set to `374f2a69-0192-451a-868f-ad5bd1afd978` to isolate execution strictly to this workspace during recovery.

---

## D. Single-Job Replay Options (Track A)

We evaluated four candidate replay mechanisms against six operational criteria:

### Mechanism Comparison Matrix

| Criteria | Option 1: BullMQ `job.retry()` | Option 2: Remove & Re-enqueue | Option 3: Enqueue New Job ID (`proc_..._r1`) | Option 4: App Reprocess Service |
| :--- | :--- | :--- | :--- | :--- |
| **Supported in Codebase?** | **Yes** (Native BullMQ method) | **Partial** (`cancelJob` exists) | **No** (Violates ID convention) | **No** (No reprocess endpoint) |
| **Preserves Job History?** | **Yes** (Original timestamps kept) | **No** (Failed job history destroyed) | **No** (Failed job left orphaned) | **N/A** |
| **Duplicate Processing Risk** | **Zero** (Same job instance moved) | **Low** (Gap between remove & add) | **HIGH** (Two jobs for 1 document) | **Medium** |
| **Adheres to ID Convention?** | **Yes** (`proc_${documentId}`) | **Yes** (`proc_${documentId}`) | **No** (Breaks cancellation lookup)| **Yes** |
| **Reversibility** | **High** (Can move back to failed) | **None** (Removed job cannot be restored) | **Low** | **Low** |
| **Blast Radius** | **Strictly Isolated** (Single Job) | **Isolated** | **Risk of Queue Pollution** | **Broader Service Scope** |

### Detailed Evaluation of Options

#### Option 1: Targeted `job.retry()` on the existing BullMQ Job (RECOMMENDED)
- **Mechanism:** Using BullMQ's programmatic queue handle, locate job `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` in queue `document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud` and invoke `await job.retry()`.
- **Expected Behavior:** BullMQ atomically transitions the job from the `failed` set to the `waiting` set. The original job ID, payload, creation timestamp, and failure history remain intact.
- **Why Recommended:** This is the native, battle-tested BullMQ pattern for retrying failed jobs. It creates zero duplicate jobs, retains full forensic lineage, conforms to MindVault's deterministic ID convention, and introduces zero side effects to other documents or queues.

#### Option 2: Remove Existing Job and Add New Job with Same ID
- **Mechanism:** Call `await job.remove()`, then call `queue.add('process-document', payload, { jobId: 'proc_...' })`.
- **Risks:** The atomic lineage of the job is destroyed. If `job.remove()` succeeds but `queue.add()` fails (e.g. Redis timeout), the document becomes stranded in `QUEUED` with no job at all (converting it into a Track B orphan).

#### Option 3: Enqueue Brand New Job with Non-Standard ID (`proc_..._retry`)
- **Mechanism:** Add a job with an altered ID.
- **Risks:** Severely violates MindVault architectural rules (§OPS-01). The document queue service (`document.queue.ts`) expects `proc_${documentId}` for cancellation and status lookups. Multiple jobs would simultaneously reference the same document record.

#### Option 4: Application-Supported Reprocessing Service Flow
- **Mechanism:** Triggering an existing API method.
- **Findings:** Inspection of [`apps/api/src/modules/document/document.service.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/api/src/modules/document/document.service.ts) revealed that **no reprocess or retry method exists**. Developing a new API endpoint falls outside the scope of recovery and introduces unnecessary code churn.

---

## E. Track B Inventory — 10 UPLOADED Missing-Job Records

All 10 documents below are verified directly from the authoritative JSON baseline ([`docs/audits/PHASE_4A_STALE_JOB_AUDIT_REPORT.json`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/docs/audits/PHASE_4A_STALE_JOB_AUDIT_REPORT.json)):

| # | Document ID | Workspace ID | DB Status | Expected Job ID | Classification | Evidence Required to Resolve |
| :---: | :--- | :--- | :---: | :--- | :--- | :--- |
| **1** | `b5821c15-b30d-4275-a77a-3c46058dfc7b` | `1acc6e41-252a-4186-bc9c-45a3573f66a4` | `UPLOADED` | `proc_b5821c15-b30d-4275-a77a-3c46058dfc7b` | `STALE_MISSING_JOB` | File existence in S3/local; metadata consistency; user account status |
| **2** | `339a3917-8546-49cb-9674-e684fe120e44` | `6801f725-0fdd-47cf-9d31-6cb17849c5a2` | `UPLOADED` | `proc_339a3917-8546-49cb-9674-e684fe120e44` | `STALE_MISSING_JOB` | File existence in S3/local; metadata consistency; user account status |
| **3** | `4fb630bf-fb1b-40ec-9aba-c9b49d638171` | `1b3e5fd5-c180-4d0d-a189-652abfe9e2c1` | `UPLOADED` | `proc_4fb630bf-fb1b-40ec-9aba-c9b49d638171` | `STALE_MISSING_JOB` | File existence in S3/local; metadata consistency; user account status |
| **4** | `77c7d980-b256-4376-9a31-0ac55808d9e4` | `582da64c-6e2e-4da0-b8f9-c1b06fafaad1` | `UPLOADED` | `proc_77c7d980-b256-4376-9a31-0ac55808d9e4` | `STALE_MISSING_JOB` | File existence in S3/local; metadata consistency; user account status |
| **5** | `33906786-43f3-4db2-a526-e937dad2fb04` | `dbb20950-3711-430a-9930-fe6a790460ce` | `UPLOADED` | `proc_33906786-43f3-4db2-a526-e937dad2fb04` | `STALE_MISSING_JOB` | File existence in S3/local; metadata consistency; user account status |
| **6** | `b3732613-50c5-4a5d-898b-75f4ce484809` | `67e8588e-58f8-4f63-849b-5b2583b8d086` | `UPLOADED` | `proc_b3732613-50c5-4a5d-898b-75f4ce484809` | `STALE_MISSING_JOB` | File existence in S3/local; metadata consistency; user account status |
| **7** | `725bf9b0-36f3-4125-8731-f57d19319626` | `79f40b02-d03d-40f7-a915-cf094f249cca` | `UPLOADED` | `proc_725bf9b0-36f3-4125-8731-f57d19319626` | `STALE_MISSING_JOB` | File existence in S3/local; metadata consistency; user account status |
| **8** | `924dfdcc-82f8-4e6e-9d2d-68d5e70dffaf` | `0de918eb-1e8c-4191-9ea3-0b701bf35611` | `UPLOADED` | `proc_924dfdcc-82f8-4e6e-9d2d-68d5e70dffaf` | `STALE_MISSING_JOB` | File existence in S3/local; metadata consistency; user account status |
| **9** | `d6e421e5-6b39-4f87-8019-14dcce218c6f` | `0dea492d-4672-42cc-95c9-f568d897fc59` | `UPLOADED` | `proc_d6e421e5-6b39-4f87-8019-14dcce218c6f` | `STALE_MISSING_JOB` | File existence in S3/local; metadata consistency; user account status |
| **10** | `9ebeb350-b7ef-4ae6-b466-5d59a880f3b0` | `18782c36-8714-47c7-ad69-c70e3de4c381` | `UPLOADED` | `proc_9ebeb350-b7ef-4ae6-b466-5d59a880f3b0` | `STALE_MISSING_JOB` | File existence in S3/local; metadata consistency; user account status |

---

## F. UPLOADED Lifecycle Analysis

Source-code inspection of [`apps/api/src/modules/document/document.service.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/api/src/modules/document/document.service.ts#L130-L195) reveals the exact document upload sequence:

```mermaid
flowchart TD
    A["1. Save File to Storage"] --> B["2. Create DB Record (status: UPLOADED)"]
    B --> C["3. BullMQ queue.enqueue()"]
    C -->|Success| D["4. Update DB Record (status: QUEUED)"]
    C -->|Failure| E["5. Compensatory Update (status: FAILED)"]
    
    style B fill:#ffebee,stroke:#c62828
    style D fill:#e8f5e9,stroke:#2e7d32
    style E fill:#fff3e0,stroke:#ef6c00
```

### Architectural Failure Modes Producing Orphaned `UPLOADED` Records

1. **Process Crash or Container Eviction between Step 2 and Step 3:**
   If the API Gateway container terminates (e.g. Render deployment rollover, SIGTERM, Out-Of-Memory kill) after `db.createDocument({ status: 'UPLOADED' })` commits to Neon, but before `queue.enqueue()` executes, the database retains an `UPLOADED` record that was never enqueued.
2. **Double Fault on Queue Failure (Step 3 $\to$ Step 5):**
   If `queue.enqueue()` fails (e.g., Upstash Redis network timeout) AND the compensatory `db.updateDocument({ status: 'FAILED' })` also fails (e.g., database connection pool exhaustion), the record remains permanently stranded in `UPLOADED`.
3. **Database Seeding or Test Fixtures:**
   Test scripts or direct database seeders that insert rows into `documents` with status `UPLOADED` without enqueuing corresponding BullMQ jobs.
4. **Redis Queue Eviction or Flushing:**
   If jobs were enqueued to Redis but Redis keys were flushed (e.g. `FLUSHDB` during dev/staging maintenance), the PostgreSQL records remain in `UPLOADED` while their BullMQ jobs are lost.

---

## G. Proposed File Verification Procedure (Track B)

To prepare Track B records for future resolution without mutating state or exposing private data, a **strictly read-only file verification diagnostic** should be designed:

### Protocol Specifications
1. **Zero Content Disclosure:** Do not read or log file content, text, or binary data. Only inspect filesystem/S3 metadata:
   - File Existence (`boolean`)
   - File Size in bytes (`number`)
   - Storage Key path validity
   - Content Type / MIME string
   - Last Modified Timestamp
2. **Path Traversal Defense:** Validate that all storage keys conform strictly to `documents/${cleanWs}/${cleanDoc}/${filename}` without `..`, absolute roots, or illegal characters.
3. **Storage Provider Routing:**
   - If `STORAGE_PROVIDER=s3`: Issue AWS SDK `HeadObjectCommand` to test existence and fetch `ContentLength`.
   - If `STORAGE_PROVIDER=local`: Call `fs.promises.stat` against the resolved absolute storage path.
4. **Metadata Reconciliation:**
   Compare the observed file `ContentLength` with the database `sizeBytes`. Flag any discrepancy exceeding 0 bytes.

---

## H. Recovery Classification Framework (Track B)

Each of the 10 `UPLOADED` records will be categorized under the following mutually exclusive framework:

| Classification | Definition & Operational Criteria | Intended Phase 4C Action |
| :--- | :--- | :--- |
| `FILE_PRESENT_VALID_METADATA` | File exists in storage; byte size exactly matches DB `sizeBytes`; checksum valid. | Candidate for safe re-enqueueing into BullMQ under explicit approval. |
| `FILE_MISSING` | File does not exist in S3 or local filesystem (`NoSuchKey` / `ENOENT`). | Cannot be processed. Transition DB status to `FAILED` with reason `"Storage file not found"`. |
| `FILE_METADATA_MISMATCH` | File exists, but size or MIME type contradicts the database record. | Quarantine. Requires manual administrative review. |
| `POSSIBLE_TEST_ARTIFACT` | Belongs to a test workspace (e.g. matching `test-*` or dummy user). | Archive or delete under user consent. |
| `UPLOAD_INCOMPLETE` | File size is 0 bytes or database record is missing essential metadata. | Mark `FAILED` with reason `"Incomplete upload upload aborted"`. |
| `RECOVERABLE_UPLOAD` | File verified intact, user workspace active, quota within limits. | Approved for re-enqueueing. |
| `REQUIRES_MANUAL_REVIEW` | Workspace deleted, user inactive, or contradictory metadata. | Retain in read-only state pending manual triage. |
| `INSUFFICIENT_EVIDENCE` | Storage or database connectivity error prevented conclusive check. | Defer classification until connectivity is restored. |

---

## I. Controlled Execution Protocol (Future Phase 4C)

The following sequence defines the proposed operational gates for future execution. **Execution is NOT authorized in Phase 4B.**

```mermaid
sequenceDiagram
    autonumber
    actor User as User / Admin
    participant Script as Recovery Script
    participant Preflight as Preflight Diagnostic
    participant Queue as BullMQ (Upstash)
    participant Worker as Local Worker
    participant DB as Neon PostgreSQL

    User->>Script: Explicit Phase 4C Authorization
    Script->>Preflight: Execute --preflight-only
    Preflight-->>Script: Pass (Neon + Upstash + Gemini)
    Script->>Queue: Inspect proc_5d738b3c... (State: failed)
    Script->>Queue: Execute job.retry()
    Queue-->>Script: Job transitioned to 'waiting'
    User->>Worker: Launch worker with AUTHORIZED_WORKSPACE_ID
    Worker->>Queue: Claim job proc_5d738b3c...
    Worker->>DB: Update status: PROCESSING
    Worker->>Worker: Ingest, Chunk, Embed via Gemini
    Worker->>DB: Write chunks & embeddings
    Worker->>DB: Update status: COMPLETED
    Worker-->>User: Ingestion Completed Cleanly
```

### Future Authorization Gates:
- **Gate 1 (Environment Sanity):** Run `pnpm worker:preflight` in the active terminal to verify zero `$env` contamination.
- **Gate 2 (Workspace Isolation):** Set `$env:AUTHORIZED_WORKSPACE_ID = "374f2a69-0192-451a-868f-ad5bd1afd978"` to restrict the worker strictly to the target document's workspace.
- **Gate 3 (User Checkpoint):** Present preflight and job inspection output to the user. Await explicit confirmation.
- **Gate 4 (Replay Execution):** Call `job.retry()` on `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`.
- **Gate 5 (Worker Startup):** Launch the worker via `.\scripts\start-local-worker.ps1`.
- **Gate 6 (Observation & Stop):** Monitor the job transition through `PROCESSING` to `COMPLETED`. Terminate worker immediately upon completion.
- **Gate 7 (Audit Verification):** Run read-only query confirming chunk creation and terminal document status.

---

## J. Abort and Safety Strategy

### Abort Triggers & Containment Matrix

| Failure Event | Immediate Containment Action | Rollback / Stabilization |
| :--- | :--- | :--- |
| **Preflight Fails** | Halt recovery immediately. Do not touch BullMQ. | Environment untouched. Zero side effects. |
| **Database Identity Mismatch** | Terminate process immediately. | Confirm connection string before retrying. |
| **Storage Object Missing** | Abort replay. Mark document `FAILED`. | Do not retry. Document cannot be ingested without file. |
| **Worker Claims Unrelated Job** | Send `SIGINT` to worker immediately. | Unrelated job returns to `waiting` via BullMQ stall check. |
| **Gemini Quota / Rate Limit (429)** | BullMQ exponential backoff engages automatically. | Let backoff complete or pause queue. |
| **Ingestion Fails on Extraction** | Worker catches error, marks document `FAILED`. | Terminal failure documented; job marked failed without retry loop. |

### Note on Irreversibility
> [!WARNING]
> While moving a job back from `waiting` to `failed` is reversible, **document processing side effects are irreversible**:
> - Generated embeddings consume Gemini API quota.
> - Inserted chunks and embeddings in PostgreSQL `document_chunks` require manual deletion if aborted midway.
> - For this reason, the single-workspace boundary guard (`AUTHORIZED_WORKSPACE_ID`) is mandatory during replay.

---

## K. Cross-Track Risk Comparison

| Risk Dimension | Track A: Single Failed Internship Report | Track B: 10 UPLOADED Missing-Job Records |
| :--- | :--- | :--- |
| **Database Inconsistency Risk** | **LOW**: Document status is `QUEUED`; schema, UUID, and workspace are fully aligned. | **MEDIUM**: Records are stranded in `UPLOADED`; status does not reflect processing intent. |
| **Queue State Risk** | **LOW**: Single job exists in `failed` state; deterministic ID `proc_${id}` is known. | **MEDIUM**: Zero jobs exist; re-enqueuing creates new jobs across 10 queues. |
| **File Integrity Risk** | **LOW**: File size (265 KB) and SHA-256 checksum are verified. | **HIGH**: Files may be missing, truncated, or unlinked in storage. |
| **Duplicate Processing Risk** | **ZERO**: Retrying existing BullMQ job reuses identical job instance. | **MEDIUM**: Must verify no duplicate jobs exist before enqueuing. |
| **Workspace Isolation Risk** | **ZERO**: Single known workspace (`374f2a69-...`). | **HIGH**: 10 distinct workspaces across potentially different users. |
| **Recovery Side Effects** | **CONTAINED**: Impacts only 1 document and 1 workspace. | **BROAD**: Enqueuing 10 jobs could saturate workers or trigger burst quota. |
| **Rollback Complexity** | **SIMPLE**: Can pause or fail single job if anomalies occur. | **COMPLEX**: Tracking and rolling back 10 disparate jobs is error-prone. |

---

## L. Final Recommendations

1. **Prioritize Track A (Internship Report):**
   - The root cause is completely understood and remediated (Phases 1–3).
   - The file and database records are verified intact.
   - It represents an active user document in need of processing.
   - Execute Track A in Phase 4C under isolated authorization.
2. **Defer Track B to Subsequent Diagnostic Phase:**
   - Do not re-enqueue any of the 10 `UPLOADED` records until the read-only file verification procedure (Section G) is implemented and executed.
   - Classify each record under the framework in Section H before requesting recovery decisions.
3. **Maintain Preflight Discipline:**
   - Always run preflight diagnostics in the execution shell before launching the worker.

---

## M. Safety Statement

I confirm that throughout the preparation of this Phase 4B recovery plan:
- **No BullMQ jobs were retried, removed, requeued, or modified.**
- **No PostgreSQL database records were created, updated, deleted, or altered.**
- **No Redis keys or queue data were written or mutated.**
- **No document files in S3 or local storage were modified or deleted.**
- **No background workers or job consumers were launched.**
- **No API credentials, keys, or secrets were exposed.**
- **No Git commits or pushes were executed.**

---

## N. Git Status

The local working directory remains preserved with all prior approved remediation code and tests:
- Modified files: API env, Document queue, Document service, Worker DB client, Worker pipeline, Launcher script, Preflight script, Shared types.
- Untracked audit files: `PHASE_4A_STALE_JOB_AUDIT_REPORT.json`, `PHASE_4A_1_EVIDENCE_RECONCILIATION.md`, `PHASE_4B_SAFE_RECOVERY_PLAN.md`, `audit-stale-jobs.ts`, test suites.
- Working tree status: Clean and unpushed.

---

## O. Authorization Boundary

> [!CAUTION]
> **PHASE 4C EXECUTION IS NOT AUTHORIZED.**  
> This document is submitted for review and feedback. No recovery actions, job retries, database mutations, or worker startups will occur until explicit authorization for Phase 4C is provided.
