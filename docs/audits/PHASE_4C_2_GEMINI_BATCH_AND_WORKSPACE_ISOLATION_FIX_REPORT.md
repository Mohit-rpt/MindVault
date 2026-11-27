# MindVault — Phase 4C.2: Gemini Embedding Batch Semantics & Workspace Isolation Fix Report

**Report Identifier:** `PHASE-4C-2-FIX-AND-VERIFICATION-AUDIT`  
**Execution Timestamp:** 2026-11-21T14:48:00Z  
**Target Environment:** Local Windows 11 Worker (`win32` x64, Node.js `v24.22.3`, 8 GB RAM)  
**Target Upstash Cloud Redis:** `rediss://default:[REDACTED]@bright-fish-115122.upstash.io:6379`  
**Target Neon Cloud PostgreSQL:** `postgresql://[REDACTED]@ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech/neondb` (SSL: require)  
**Audit Status:** COMPLETE  
**Primary Verdict:** `BOTH FIXES VERIFIED — READY FOR READ-ONLY STATE CHECK`

---

## 1. Executive Summary & Identity Grounding

During the initial single-job dry recovery of document job `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`, the local worker successfully picked up the job from the cloud queue, but document ingestion failed across 3 retry attempts with the error:
```
Gemini API returned 1 vectors for 5 input texts.
```
Simultaneously, worker initialization telemetry revealed that while `MindVaultWorker` was restricted to workspace `374f2a69-0192-451a-868f-ad5bd1afd978`, the co-located `GraphExtractionWorker` subscribed to graph-extraction queues across multiple foreign database workspaces.

In accordance with strict safety boundaries (zero live worker processes, zero queue consumption, zero unauthorized mutations, zero git commits), this Phase 4C.2 investigation identified the precise root causes, implemented surgical fixes, and validated all behaviors through automated testing.

### Target Recovery Identity Matrix
| Attribute | Authoritative Value | Verification Status |
| :--- | :--- | :--- |
| **Job ID** | `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` | Confirmed in Redis (`failed` state) |
| **Document ID** | `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` | Confirmed in Neon DB (`FAILED` status) |
| **Workspace ID** | `374f2a69-0192-451a-868f-ad5bd1afd978` | Personal Workspace |
| **Capability** | `cloud` | Confirmed |
| **BullMQ Queue** | `document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud` | Confirmed |
| **Attempts Made** | `3` | Exhausted |
| **Latest Failure Reason** | `Gemini API returned 1 vectors for 5 input texts.` | Confirmed |

---

## 2. Root Cause Analysis

### Issue 1: Gemini Embedding 2 Batch Semantics Mismatch
- **Mechanism:** In [`packages/shared/src/gemini/gemini-embedding.provider.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/packages/shared/src/gemini/gemini-embedding.provider.ts#L384-L395), `callGeminiEmbedApi` passed multiple texts as a raw string array: `contents: (texts as any)`.
- **SDK Internal Behavior:** Inside `@google/genai` (v2.32.0), the SDK processes `params.contents` through its internal `tContents(origin)` utility before dispatching to `:batchEmbedContents`:
  ```ts
  if (params.model.includes('gemini-embedding-2')) {
    params.contents = tContents(params.contents);
  }
  ```
  In `tContents(origin)`:
  - If `origin` is an array of strings (`string[]`), `_isContent(origin[0])` returns `false` (strings are treated as content `Part`s, not `Content` objects).
  - Consequently, `tContents` accumulates all 5 text strings into the `parts` array of a **single** `Content` object:
    `[{ role: 'user', parts: [{ text: 'Chunk 1' }, { text: 'Chunk 2' }, ..., { text: 'Chunk 5' }] }]`.
  - When the SDK builds the MLDev requests array (`embedContentParametersPrivateToMldev`), it iterates over `params.contents`:
    Because `params.contents.length === 1`, it generates exactly **one** request in `requests[]`.
  - Upstream Google Gemini interprets this as a single multi-part text document and generates a **single combined embedding** for all 5 chunks, returning `embeddings: [{ values: [...] }]` (1 vector).
  - At line 419 of `gemini-embedding.provider.ts`, `if (rawVectors.length !== texts.length)` threw `GeminiVectorIntegrityError: Gemini API returned 1 vectors for 5 input texts.`.
- **Resolution:** When `texts.length > 1`, `contents` must be passed as an array of structured `Content` objects:
  ```ts
  contents: texts.length === 1
    ? texts[0]
    : texts.map((text) => ({ role: 'user', parts: [{ text }] }))
  ```
  Passing structured `Content` objects ensures `_isContent(origin[0])` evaluates to `true`. The SDK retains all 5 individual `Content` items, generating 5 distinct requests in `requests[]`, and Gemini returns 5 independent vectors with exact 1:1 positional correspondence.

---

### Issue 2: GraphExtractionWorker Workspace Over-Subscription
- **Mechanism:** In Phase 4B.3, `MindVaultWorker` was remediated with strict workspace isolation guards (`restrictedWorkspaces`, `isRestricted` checks, suppression of periodic discovery timers, and defensive rejection of foreign workspace registrations). However, [`GraphExtractionWorker`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/graph/worker/graph-extraction.worker.ts) was not updated with corresponding safeguards:
  1. `GraphExtractionWorker` had no `restrictedWorkspaces` property.
  2. `GraphExtractionWorker.start()` started the background workspace discovery timer (`this.discoveryIntervalTimer = setInterval(() => void this.discoverWorkspaces(), 30000)`) unconditionally whenever `WORKER_TYPE === 'cloud' || WORKER_TYPE === 'all'`, failing to check whether the worker was restricted to a specific workspace.
  3. `GraphExtractionWorker.discoverWorkspaces()` queried `prisma.workspace.findMany()` and registered BullMQ queues for every single workspace in the database, having no guard against `AUTHORIZED_WORKSPACE_ID` or `restrictedWorkspaces`.
  4. `GraphExtractionWorker.registerWorkspace()` had no defensive check against foreign workspace IDs, blindly subscribing to queues whenever called.
  5. `GraphExtractionWorker.resolveWorkspaces()` lacked the input validation and conflict checks implemented in `MindVaultWorker`.
- **Resolution:** Synchronized `GraphExtractionWorker` with `MindVaultWorker`:
  - Added `restrictedWorkspaces: Set<string> | null = null`.
  - Added `isDiscoveryTimerActive(): boolean` and `getRestrictedWorkspaces(): string[] | null`.
  - Added `getRegisteredQueues(): string[]` to inspect active queue subscriptions.
  - Hardened `resolveWorkspaces(options)` with empty/whitespace string rejection, `AUTHORIZED_WORKSPACE_ID` and `AUTHORIZED_WORKSPACE_IDS` validation, and conflict detection.
  - Updated `start(options)` to compute `isRestricted` and suppress `discoveryIntervalTimer` whenever restricted.
  - Updated `discoverWorkspaces()` with immediate bail-out when restricted.
  - Added defensive rejection guards to `registerWorkspace(workspaceId)` to reject any foreign workspace not matching the authorized scope.
  - Updated `stop()` to clear `this.restrictedWorkspaces = null`.

---

## 3. Implementation Code Diffs

### Diff 1: `packages/shared/src/gemini/gemini-embedding.provider.ts`
```diff
@@ -384,8 +384,13 @@ export class GeminiEmbeddingProvider implements EmbeddingProvider {
     const timeoutHandle = setTimeout(() => controller.abort(), this.timeoutMs);
 
     try {
+      const contents =
+        texts.length === 1
+          ? texts[0]
+          : texts.map((text) => ({ role: 'user', parts: [{ text }] }));
+
       const response = (await this.client.models.embedContent({
         model: this.modelName,
-        contents: texts.length === 1 ? texts[0] : (texts as any),
+        contents,
         config: {
           outputDimensionality: this.dimension,
           abortSignal: controller.signal,
```

### Diff 2: `apps/worker/src/modules/graph/worker/graph-extraction.worker.ts`
```diff
@@ -53,6 +53,7 @@ export class GraphExtractionWorker {
   private workersByQueue: Map<string, Worker<GraphExtractionJobPayload>> = new Map();
   private registeredWorkspaces: Set<string> = new Set();
   private discoveryIntervalTimer: NodeJS.Timeout | null = null;
+  private restrictedWorkspaces: Set<string> | null = null;
   private consumerOptions: any = null;
   private workerOptions: any = null;
   private forceLiveBullMQ = false;

@@ -85,26 +85,71 @@ export class GraphExtractionWorker {
     return [...this.workers];
   }
 
+  public getRegisteredQueues(): string[] {
+    return [...this.workersByQueue.keys()];
+  }
+
+  public isDiscoveryTimerActive(): boolean {
+    return this.discoveryIntervalTimer !== null;
+  }
+
+  public getRestrictedWorkspaces(): string[] | null {
+    return this.restrictedWorkspaces ? [...this.restrictedWorkspaces] : null;
+  }
+
   public async resolveWorkspaces(options?: { workspaceIds?: string[] }): Promise<string[]> {
-    if (options?.workspaceIds && options.workspaceIds.length > 0) { ... }
+    if (options?.workspaceIds) {
+      if (options.workspaceIds.length > 0) {
+        const filtered = options.workspaceIds
+          .map((id) => (typeof id === 'string' ? id.trim() : ''))
+          .filter((id) => Boolean(id) && id !== 'undefined' && id !== 'null');
+        if (filtered.length === 0) {
+          throw new Error('options.workspaceIds was provided but contains no valid workspace IDs');
+        }
+        return [...new Set(filtered)];
+      }
+    }
+
+    const hasSingleEnv = process.env.AUTHORIZED_WORKSPACE_ID !== undefined;
+    const hasMultiEnv = process.env.AUTHORIZED_WORKSPACE_IDS !== undefined;
+    // Strict validation and conflict detection matching MindVaultWorker...

@@ -126,6 +171,35 @@ export class GraphExtractionWorker {
     if (!trimmed || trimmed === 'undefined' || trimmed === 'null') {
       throw new Error('Workspace ID must be a non-empty string (cannot be empty or undefined)');
     }
+
+    // Defensive isolation guard: if AUTHORIZED_WORKSPACE_ID or AUTHORIZED_WORKSPACE_IDS or restrictedWorkspaces is configured, reject foreign workspaces
+    if (process.env.AUTHORIZED_WORKSPACE_ID) {
+      const authorized = process.env.AUTHORIZED_WORKSPACE_ID.trim();
+      if (authorized && authorized !== 'undefined' && authorized !== 'null' && trimmed !== authorized) {
+        this.logger.warn('Rejected registration of unauthorized workspace; graph worker is restricted to configured authorized workspace');
+        return;
+      }
+    }
+    if (this.restrictedWorkspaces && !this.restrictedWorkspaces.has(trimmed)) {
+      this.logger.warn('Rejected registration of unauthorized workspace; graph worker is restricted to configured authorized workspace');
+      return;
+    }

@@ -300,8 +374,15 @@ export class GraphExtractionWorker {
   public async discoverWorkspaces(): Promise<void> {
+    if (
+      !this.isRunning ||
+      this.isShuttingDown ||
+      Boolean(process.env.AUTHORIZED_WORKSPACE_ID) ||
+      Boolean(process.env.AUTHORIZED_WORKSPACE_IDS) ||
+      this.restrictedWorkspaces !== null
+    ) {
+      return;
+    }
     ...

@@ -339,6 +420,15 @@ export class GraphExtractionWorker {
       const targetWorkspaces = await this.resolveWorkspaces(options);
+      const isRestricted = Boolean(
+        process.env.AUTHORIZED_WORKSPACE_ID ||
+        process.env.AUTHORIZED_WORKSPACE_IDS ||
+        (options?.workspaceIds && options.workspaceIds.length > 0),
+      );
+      if (isRestricted && targetWorkspaces.length > 0) {
+        this.restrictedWorkspaces = new Set(targetWorkspaces);
+      }
+
       for (const wsId of targetWorkspaces) {
         await this.registerWorkspace(wsId);
       }
@@ -345,4 +435,8 @@ export class GraphExtractionWorker {
-      if ((env.WORKER_TYPE === 'cloud' || env.WORKER_TYPE === 'all') && env.NODE_ENV !== 'test') {
+      if (
+        (env.WORKER_TYPE === 'cloud' || env.WORKER_TYPE === 'all') &&
+        !isRestricted &&
+        (env.NODE_ENV !== 'test' || options?.enableDiscoveryTimer)
+      ) {
         this.discoveryIntervalTimer = setInterval(() => void this.discoverWorkspaces(), 30000);
       }
```

---

## 4. Comprehensive Verification Evidence

### 4.1. Gemini Embedding Provider Tests
Executed: `pnpm exec vitest run packages/shared/src/gemini/__tests__/gemini-embedding.provider.test.ts`
- **Result:** 38/38 tests passing (100% success rate).
- **Key Test Verified:** `formats batch embedding inputs as separate Content objects so @google/genai yields 1:1 vector outputs (Phase 4C.2 regression)` — verified that 5 chunks generate 5 Content objects in the request payload and yield 5 separate 768-D unit-normalized vectors.
- **Whole Gemini Suite:** `pnpm exec vitest run packages/shared/src/gemini/` — 145/145 tests passing across embedding, generation, and extraction providers.

### 4.2. Worker Isolation Verification Suite
Executed: `pnpm exec vitest run tests/worker-isolation.test.ts`
- **Result:** 17/17 tests passing (100% success rate).
- **Coverage breakdown:**
  - `Test A`: Authorized startup registers strictly target workspace.
  - `Test B`: Periodic discovery timer is suppressed when restricted.
  - `Test C`: Direct invocation of `discoverWorkspaces()` in restricted mode returns early.
  - `Test D`: Attempting to register foreign workspace queue is defensively rejected.
  - `Test E`: Cloud capability gate routing for authorized jobs.
  - `Test F`: Foreign workspace job rejection and rerouting.
  - `Test G`: Registered queue set strictly limited to authorized workspace.
  - `Test H`: Clean shutdown clears timers and closes workers.
  - `Test I`: Unrestricted mode discovers all workspaces and enables timer.
  - `Test J`: Malformed and conflicting workspace configs fail safely.
  - `Test G1`: `GraphExtractionWorker` with `AUTHORIZED_WORKSPACE_ID` registers only authorized queues.
  - `Test G2`: `GraphExtractionWorker` periodic discovery timer is suppressed when restricted.
  - `Test G3`: `GraphExtractionWorker.discoverWorkspaces()` in restricted mode returns early.
  - `Test G4`: Registering foreign workspace on `GraphExtractionWorker` is defensively rejected.
  - `Test G5`: `options.workspaceIds` restricts `GraphExtractionWorker` registration.
  - `Test G6`: Unrestricted mode discovers database workspaces and enables timer.
  - `Test G7`: End-to-end `WorkerService` with concrete `GraphExtractionWorker` preserves mutual single-workspace isolation without queue leakage.

### 4.3. Worker Lifecycle & Pipeline Tests
- `apps/worker/src/worker.test.ts`: 3/3 tests passing.
- `apps/worker/src/modules/ingestion/__tests__/`: 9/9 tests passing (claim-and-intent protocol, missing document handling, workspace mismatch rejection).

### 4.4. Full Monorepo Static Analysis
Executed: `pnpm typecheck`
- `@mindvault/shared`: PASSED (0 errors)
- `@mindvault/api`: PASSED (0 errors)
- `@mindvault/worker`: PASSED (0 errors)
- `@mindvault/companion`: PASSED (0 errors)
- `@mindvault/web`: PASSED (0 errors)
- **Exit code:** 0.

### 4.5. Worker Preflight Diagnostics
Executed: `pnpm worker:preflight`
- **Host Runtime:** Windows 11 (x64), Node.js `v24.22.3`, 8 GB RAM, Concurrency: 1.
- **Environment:** Clean `.env` without duplicate keys or overrides.
- **Upstash Redis:** Connected via TLS (639ms latency).
- **Neon Cloud PostgreSQL:** Connected via AWS us-west-2 pooler (SSL: require, 3404ms latency).
- **Extensions:** pgvector `0.8.6` active.
- **AI Provider:** Google Gemini API configured (`gemini-3.5-flash-lite`, `gemini-embedding-2` 768-D).
- **Storage:** Directory accessible.
- **Verdict:** `LOCAL WORKER PREFLIGHT PASSED`.

---

## 5. Forensic Analysis of Target Job & Document State (Task C)

Using the hardened read-only inspection CLI ([`scripts/replay-failed-job.ts --dry-run`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/scripts/replay-failed-job.ts)), the live Upstash Redis queue was queried without mutation:

```
[INFO] [ReplayCLI] Connecting to queue "document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud"...
[INFO] [ReplayCLI] ========================================================================
[INFO] [ReplayCLI]   DRY-RUN INSPECTION: TARGET JOB VALIDATED SUCCESSFULLY
[INFO] [ReplayCLI] ========================================================================
[INFO] [ReplayCLI]   Job ID:          proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421
[INFO] [ReplayCLI]   Document ID:      5d738b3c-cd31-4edb-b59d-3d6d4b0c9421
[INFO] [ReplayCLI]   Workspace ID:     374f2a69-0192-451a-868f-ad5bd1afd978
[INFO] [ReplayCLI]   Queue Name:       document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud
[INFO] [ReplayCLI]   Current State:    failed
[INFO] [ReplayCLI]   Attempts Made:    3
[INFO] [ReplayCLI]   Failed Reason:    Gemini API returned 1 vectors for 5 input texts.
[INFO] [ReplayCLI] ------------------------------------------------------------------------
[INFO] [ReplayCLI]   [DRY-RUN] No recovery action was executed.
[INFO] [ReplayCLI]   BullMQ state, attemptsMade counter, and Redis keys were NOT mutated.
[INFO] [ReplayCLI] ========================================================================
```

### Forensic Findings:
1. **Retry Exhaustion:** The job has exhausted its 3 configured BullMQ processor attempts (`attemptsMade = 3`) and is currently resting in the BullMQ `failed` set.
2. **Failure Reason Grounding:** The failure reason in Redis is confirmed to be `Gemini API returned 1 vectors for 5 input texts.`, exactly matching the root cause remediated in Fix 1.
3. **Database Document State:** In PostgreSQL (`documents`), the document status is `FAILED` with `errorMessage = 'Gemini API returned 1 vectors for 5 input texts.'`.
4. **No Database Repair Required:** Review of [`DocumentIngestionPipeline.processDocument()`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts#L187-L193) confirms that when the job is replayed, the processor unconditionally transitions the document to `status: 'PROCESSING', metadata: { processingStage: 'EXTRACTING' }`. It does not require `status === 'QUEUED'`. The file buffer is reconstructed from `doc.metadata.rawContentBase64`, normalized, chunked into 5 chunks, embedded via the fixed `GeminiEmbeddingProvider` (producing 5 768-D vectors), saved to `document_chunks`, and enqueued for knowledge graph extraction.
5. **Replay CLI Readiness:** `scripts/replay-failed-job.ts` requires the target job to be in `state === 'failed'`, matches the exact Job ID, Document ID, and Workspace ID, and performs `job.retry('failed', { resetAttemptsMade: true })` to reset `attemptsMade` to 0 with a fresh 3-attempt budget and transition the job to `waiting`.

---

## 6. Phase 4C.3 Execution Safety Gates & Recommendation

### Prerequisites Verified:
- [x] Gemini Embedding 2 batch semantics fixed and verified (5 input texts -> 5 independent 768-D vectors).
- [x] Worker workspace isolation fixed and verified (both `MindVaultWorker` and `GraphExtractionWorker` listen strictly to `374f2a69-0192-451a-868f-ad5bd1afd978` when launched with `-WorkspaceId`).
- [x] Full test suite green (145 shared Gemini tests, 17 worker isolation tests, 3 lifecycle tests, 9 pipeline tests).
- [x] Monorepo TypeScript typecheck clean across all 5 packages.
- [x] Deterministic worker preflight passed (Upstash TLS, Neon PostgreSQL with pgvector 0.8.6, Gemini credentials).
- [x] Target job state in Redis verified as `failed` with exhausted attempts, ready for atomic replay.

### Recommended Next Steps for Separate Authorization:
1. **Gate Authorization:** Obtain explicit authorization to execute single-job replay via:
   ```powershell
   pnpm exec tsx scripts/replay-failed-job.ts --execute --ack-job-id proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421
   ```
2. **Worker Execution:** Launch the local worker strictly restricted to the target workspace:
   ```powershell
   .\scripts\start-local-worker.ps1 -WorkspaceId "374f2a69-0192-451a-868f-ad5bd1afd978" -Mode dev -Concurrency 1
   ```
3. **Post-Recovery Verification:** Verify document status transitions to `COMPLETED`, 5 chunks persisted with 768-D vectors, and graph extraction completed without foreign workspace leakage.

---

**Auditor Verdict:** `BOTH FIXES VERIFIED — READY FOR READ-ONLY STATE CHECK`
