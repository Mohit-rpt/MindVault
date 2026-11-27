# MindVault — Phase 4B.2: Worker Isolation Remediation Design (Planning & Audit Only)

**Document ID:** `DOC-DESIGN-2026-11-21-PHASE-4B-2-ISOLATION`  
**Date:** November 21, 2026  
**Auditor / Architect:** Antigravity Autonomous Diagnostic Agent  
**Audit Mode:** STRICTLY READ-ONLY — SOURCE INSPECTION, ARCHITECTURAL DESIGN & TEST PLANNING  
**Target Recovery Job (Reference Only):**  
- **Document ID:** `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`  
- **Job ID:** `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`  
- **Workspace ID:** `374f2a69-0192-451a-868f-ad5bd1afd978`  
- **Queue:** `document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud`  
**Verdict:** **`REMEDIATION DESIGN READY`** (Comprehensive, minimal, non-invasive remediation design prepared; implementation deferred until explicit user authorization).

---

## 0. Absolute Safety Boundaries

Throughout this Phase 4B.2 architectural audit and remediation design:
- **Zero BullMQ Job Mutations:** No production job was retried, requeued, created, removed, paused, resumed, or altered.
- **Zero Database Mutations:** No SQL statements (`INSERT`, `UPDATE`, `DELETE`, `ALTER`, `DROP`, `TRUNCATE`) were executed against Neon PostgreSQL.
- **Zero Redis Mutations:** No keys, sets, hashes, or streams were written or modified in Upstash Redis.
- **Zero Storage Mutations:** No document files were uploaded, downloaded, modified, moved, or deleted.
- **Zero Worker Startup:** No background worker processes, schedulers, queue consumers, or API servers were started.
- **Zero Code Modifications:** No source files or tests were modified during this phase. This document serves as the design blueprint for future authorized implementation.
- **Zero Secret Exposure:** Credentials, database passwords, Upstash tokens, and Gemini API keys remain strictly masked.
- **Zero Git Actions:** No commits, pushes, stashes, resets, or checkouts were performed.

---

## 1. Reproduce and Trace the Workspace Discovery Leak

### 1.1 Complete Worker Lifecycle Trace

Inspection of [`apps/worker/src/worker.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.ts) traces the exact lifecycle from startup to queue subscription and periodic expansion:

```mermaid
sequenceDiagram
    autonumber
    participant Env as Environment Variables
    participant Start as WorkerService.start()
    participant Resolve as resolveWorkspaces()
    participant Reg as registerWorkspace()
    participant Timer as 30s Discovery Interval
    participant Discover as discoverWorkspaces()
    participant Prisma as Neon PostgreSQL (Prisma)
    participant Redis as Upstash Redis (BullMQ)

    Env->>Start: AUTHORIZED_WORKSPACE_ID = "374f2a69..."
    Start->>Resolve: resolveWorkspaces()
    Note over Resolve: Checks AUTHORIZED_WORKSPACE_ID (worker.ts#L88)
    Resolve-->>Start: Returns ["374f2a69..."] (ISOLATED)
    Start->>Reg: registerWorkspace("374f2a69...")
    Reg->>Redis: BullMQ Worker created for 374f2a69 queues
    Start->>Timer: If WORKER_TYPE in ['cloud','all'], schedule setInterval(30000)
    Note over Timer: 30 Seconds Elapse...
    Timer->>Discover: discoverWorkspaces()
    Discover->>Prisma: prisma.workspace.findMany({ select: { id: true } })
    Prisma-->>Discover: Returns ALL workspaces in DB (e.g. 10+ workspaces)
    Note over Discover: ZERO workspace filter applied! (worker.ts#L225)
    loop For Every Discovered Foreign Workspace
        Discover->>Reg: registerWorkspace(foreignWsId)
        Reg->>Redis: BullMQ Worker created for foreignWsId queues!
    end
    Note over Redis: LEAK COMPLETE: Worker now listens to ALL workspaces!
```

### 1.2 Step-by-Step Code Path Analysis

#### Step 1: Initial Startup & Authorization Filtering
In [`apps/worker/src/worker.ts#L88-L91`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.ts#L88-L91):
```typescript
if (process.env.AUTHORIZED_WORKSPACE_ID) {
  const single = process.env.AUTHORIZED_WORKSPACE_ID.trim();
  if (single && single !== 'undefined' && single !== 'null') return [single];
}
```
On boot, `resolveWorkspaces()` successfully limits `targetWorkspaces` to the single authorized workspace.

#### Step 2: Queue Registration for Authorized Workspace
In [`apps/worker/src/worker.ts#L106-L177`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.ts#L106-L177):
The worker creates BullMQ `Worker` instances for the queues of `374f2a69-0192-451a-868f-ad5bd1afd978`. At this moment ($t = 0\text{s}$), the worker is properly isolated.

#### Step 3: Discovery Interval Scheduling
In [`apps/worker/src/worker.ts#L344-L347`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.ts#L344-L347):
```typescript
// In cloud mode, periodically discover newly added workspaces at runtime
if ((env.WORKER_TYPE === 'cloud' || env.WORKER_TYPE === 'all') && env.NODE_ENV !== 'test') {
  this.discoveryIntervalTimer = setInterval(() => void this.discoverWorkspaces(), 30000);
}
```
Notice that scheduling this timer **only checks `env.WORKER_TYPE` and `env.NODE_ENV !== 'test'`**. It completely ignores whether `AUTHORIZED_WORKSPACE_ID` was supplied!

#### Step 4: The Discovery Leak
In [`apps/worker/src/worker.ts#L220-L235`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.ts#L220-L235):
```typescript
private async discoverWorkspaces(): Promise<void> {
  if (!this.isRunning) return;
  try {
    const { prisma } = await import('./lib/prisma.js');
    if (prisma.workspace?.findMany) {
      const workspaces = await prisma.workspace.findMany({ select: { id: true } });
      for (const w of workspaces) {
        if (!this.registeredWorkspaces.has(w.id)) {
          await this.registerWorkspace(w.id);
        }
      }
    }
  } catch {
    // Non-blocking discovery
  }
}
```
**Exact Root Cause:**
`prisma.workspace.findMany({ select: { id: true } })` is executed without any `where` clause. Every workspace registered in the database is retrieved. Because `registeredWorkspaces` only contains `374f2a69-...`, every other workspace in the database evaluates `!this.registeredWorkspaces.has(w.id) === true`, triggering `registerWorkspace(w.id)`.  
Within 30 seconds of launching, the local worker creates active BullMQ queue consumers for **all workspaces in production Neon PostgreSQL**, completely defeating the workspace boundary.

---

## 2. Design a Persistent Workspace Restriction

We evaluated three potential designs to achieve permanent, testable workspace isolation:

### Design Comparison Matrix

| Design | Isolation Strength | Implementation Complexity | Operational Risks | Recommendation |
| :--- | :--- | :--- | :--- | :--- |
| **Option A: Strict Authorized-Workspace Mode** | **MAXIMUM (Sealed)**<br/>Disables multi-workspace discovery entirely when `AUTHORIZED_WORKSPACE_ID` is set; guards both startup and runtime. | **MINIMAL**<br/>~10 lines across `worker.ts`. | **VERY LOW**<br/>Zero effect on unrestricted cloud workers (`AUTHORIZED_WORKSPACE_ID` is unset in production). | **RECOMMENDED** |
| **Option B: Scoped Discovery Query** | **MODERATE**<br/>Scopes `discoverWorkspaces()` SQL query to `where: { id: authorizedWorkspaceId }`. | **LOW**<br/>~15 lines. | **LOW**<br/>Redundant database query running every 30s for an immutable single ID. | Not recommended (redundant overhead). |
| **Option C: Explicit Dedicated Worker Class** | **HIGH**<br/>Creates a separate `RestrictedWorkerService` subclass. | **HIGH**<br/>~150 lines, duplicating worker startup and shutdown lifecycle. | **MEDIUM**<br/>Code drift and duplication between standard and recovery workers. | Not recommended (over-engineering). |

### Recommended Design (Option A: Strict Authorized-Workspace Mode)

The optimal remediation is **Option A**. When `process.env.AUTHORIZED_WORKSPACE_ID` (or `options.workspaceIds`) is provided:
1. **Disable Timer Scheduling:** In [`worker.ts#L345`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.ts#L345), do not schedule `discoveryIntervalTimer` if `process.env.AUTHORIZED_WORKSPACE_ID` or `options.workspaceIds` is active.
2. **Defensive Guard in `discoverWorkspaces()`:** In [`worker.ts#L220`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.ts#L220), add an immediate return guard:
   ```typescript
   if (!this.isRunning || process.env.AUTHORIZED_WORKSPACE_ID) return;
   ```
3. **Defensive Guard in `registerWorkspace()`:** If `process.env.AUTHORIZED_WORKSPACE_ID` is set and does not match `workspaceId`, throw an error or abort registration immediately.

This provides **three concentric layers of isolation** that guarantee the worker's queue subscriptions can never expand beyond the authorized workspace.

---

## 3. Resolve Cloud Capability Routing

### 3.1 The Capability Deadlock Explained
Inspection of [`apps/worker/src/modules/ingestion/pipeline.ts#L88-L124`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts#L88-L124) reveals the deadlock:
```typescript
if (
  process.env.WORKER_TYPE === 'local' &&
  payload.capability === 'cloud' &&
  !(payload as any).requiresLocal
) {
  const targetQueueName = getDocumentQueueName(workspaceId, 'cloud');
  this.logger.warn(
    `Job ${documentId} has cloud capability but was received by local worker. Re-routing safely to '${targetQueueName}'.`,
  );
  // Re-routes back to cloud queue without processing...
  return { status: 'rerouted_to_cloud', targetWorkspaceId: workspaceId };
}
```

- Target Job `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` has `capability: 'cloud'`, `requiresLocal: false`.
- If a developer sets `WORKER_TYPE=local` to avoid cloud queues, `pipeline.ts` detects that the job has cloud capability and **refuses to process it**, re-routing it back to the cloud queue in an infinite loop!
- If the developer sets `WORKER_TYPE=all` (the default) so the worker can process cloud jobs, it activates the 30-second discovery leak!

### 3.2 Orthogonality of Workspace Authorization vs Worker Capability
Workspace authorization and task capability are fundamentally orthogonal:
- **Workspace Authorization (`AUTHORIZED_WORKSPACE_ID`):** Security boundary controlling *which tenant's data* the worker may touch.
- **Worker Capability (`WORKER_TYPE`):** Resource capability controlling *what types of processing* the worker can execute (e.g. cloud AI vs local heavy OCR/GPU).

### 3.3 Proposed Minimal Remediation for Capability Routing
Under Option A, once `discoverWorkspaces()` is suppressed by `AUTHORIZED_WORKSPACE_ID`:
1. The local worker running in restricted recovery mode can safely run with **`WORKER_TYPE=all`** (or `WORKER_TYPE=cloud`). Because the discovery timer is disabled, running in `all` or `cloud` mode will **never** subscribe to foreign workspaces!
2. Additionally, in [`pipeline.ts#L88`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts#L88), capability re-routing should be bypassed when the job's workspace matches the authorized single workspace:
   ```typescript
   const isAuthorizedTarget = process.env.AUTHORIZED_WORKSPACE_ID && process.env.AUTHORIZED_WORKSPACE_ID === workspaceId;
   if (
     process.env.WORKER_TYPE === 'local' &&
     payload.capability === 'cloud' &&
     !(payload as any).requiresLocal &&
     !isAuthorizedTarget // Allow local worker to process authorized cloud recovery jobs
   )
   ```
This completely eliminates the deadlock and allows a restricted worker to process the target internship report without re-routing loops.

---

## 4. Worker Subscription and Claim Isolation

### 4.1 5-Layer Defense-in-Depth Architecture

```mermaid
flowchart TD
    subgraph Layer1["Layer 1: Queue-Selection Boundary"]
        L1["resolveWorkspaces() restricts startup to AUTHORIZED_WORKSPACE_ID"]
    end
    subgraph Layer2["Layer 2: Worker Subscription Boundary"]
        L2["registerWorkspace() & discoverWorkspaces() strictly reject non-matching workspaces"]
    end
    subgraph Layer3["Layer 3: Job Validation Boundary"]
        L3["pipeline.ts checks payload.workspaceId === AUTHORIZED_WORKSPACE_ID"]
    end
    subgraph Layer4["Layer 4: Database Ownership Boundary"]
        L4["pipeline.ts verifies DB document.workspaceId === payload.workspaceId"]
    end
    subgraph Layer5["Layer 5: Storage Ownership Boundary"]
        L5["storageKey enforces documents/{workspaceId}/{documentId} path isolation"]
    end

    Layer1 --> Layer2 --> Layer3 --> Layer4 --> Layer5
    
    style Layer1 fill:#e8f5e9,stroke:#2e7d32
    style Layer2 fill:#fff3e0,stroke:#ef6c00
    style Layer3 fill:#e8f5e9,stroke:#2e7d32
    style Layer4 fill:#e8f5e9,stroke:#2e7d32
    style Layer5 fill:#e8f5e9,stroke:#2e7d32
```

### 4.2 Status of Each Boundary Layer
- **Layer 1 (Queue Selection):** Exists today; enforced on startup.
- **Layer 2 (Subscription Boundary):** **GAP (Leak after 30s).** Remediation in Section 2 seals this boundary.
- **Layer 3 (Job Validation):** Exists today in [`pipeline.ts#L126`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts#L126).
- **Layer 4 (Database Ownership):** Exists today in [`pipeline.ts#L172-L179`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts#L172-L179) (`if (doc.workspaceId !== workspaceId) throw new UnrecoverableError(...)`).
- **Layer 5 (Storage Ownership):** Exists today in [`document.storage.ts#L183-L187`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/api/src/modules/document/document.storage.ts#L183-L187) (path includes `cleanWs`).

---

## 5. Test Design — Safe Local Verification Plan

To verify the isolation fix without connecting to production databases or queues, a dedicated test suite [`tests/worker-isolation.test.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/tests/worker-isolation.test.ts) will be planned:

### Proposed Test Cases (A through H)

| Test ID | Test Name | Validation Objective | Test Methodology (No Production Network) |
| :--- | :--- | :--- | :--- |
| **Test A** | Authorized Startup Queue Registration | Verify that when `AUTHORIZED_WORKSPACE_ID="ws-123"` is set, only `ws-123` queues are registered. | Mock `PrismaClient` and BullMQ `Worker`. Inspect `workerService.getRegisteredWorkspaces()`. |
| **Test B** | Periodic Discovery Suppression | Verify that advancing fake timers by 60,000ms does NOT invoke `registerWorkspace` for other database workspaces. | Use Vitest fake timers (`vi.useFakeTimers()`). Mock DB returning `['ws-123', 'ws-456', 'ws-789']`. Assert `registeredWorkspaces` remains `['ws-123']`. |
| **Test C** | Capability Compatibility for Authorized Target | Verify that an authorized cloud-capability job is accepted and processed by the worker without re-routing. | Call `pipeline.processDocument` with payload `{ workspaceId: 'ws-123', capability: 'cloud' }` when `AUTHORIZED_WORKSPACE_ID='ws-123'`. Assert status is not `rerouted_to_cloud`. |
| **Test D** | Foreign Workspace Job Rejection | Verify that if a foreign job arrives, the pipeline rejects it with an unrecoverable tenant mismatch error. | Pass foreign payload `{ workspaceId: 'ws-foreign' }`. Assert `UnrecoverableError` or re-route occurs without touching document storage. |
| **Test E** | Exact Queue Subscription Set | Verify that the worker creates BullMQ instances strictly for the target workspace queue names. | Inspect `bullWorkersByQueue.keys()`. Assert zero foreign queue names exist. |
| **Test F** | Clean Shutdown & Interval Clearance | Verify that `workerService.stop()` terminates all timers and pauses/closes all registered workers. | Invoke `worker.stop()`. Verify discovery timer is cleared and BullMQ workers are closed. |
| **Test G** | Default Unrestricted Mode Preservation | Verify that when `AUTHORIZED_WORKSPACE_ID` is NOT set, the worker retains its default multi-workspace discovery behavior. | Omit `AUTHORIZED_WORKSPACE_ID`. Advance fake timers. Verify newly added workspaces are discovered as expected in production cloud mode. |
| **Test H** | Invalid Configuration Guardrails | Verify that invalid workspace formats (empty, whitespace, `null`, `'undefined'`) throw descriptive configuration errors. | Set `AUTHORIZED_WORKSPACE_ID=" "`. Assert `resolveWorkspaces()` rejects with `Error`. |

---

## 6. Retry Attempt Counter & Failure Budget Analysis

### 6.1 Target Job Configuration & BullMQ Semantics
From historical BullMQ queue observations:
- Target Job: `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`
- Original options: `attempts: 3`, `backoff: { type: 'exponential', delay: 1000 }`
- Current state: `failed`
- Current `attemptsMade`: `3`

### 6.2 Comparison of Retry Strategies

| Strategy | Preserves Audit History? | Failure Budget on Replay | Duplicate Job Risk | Operational Verdict |
| :--- | :--- | :--- | :--- | :--- |
| **Strategy 1: `job.retry()` (Default)** | **YES** (`attemptsMade=3` preserved) | **0 Attempts (Zero Budget)**<br/>If any transient error occurs (e.g. 503 from Gemini), it immediately fails permanently without retrying. | **ZERO** | High risk of premature failure on transient glitch. |
| **Strategy 2: `job.retry('failed', { resetAttemptsMade: true })`** | **YES** (Job ID, payload, timestamp, and stacktrace preserved; `atm` reset) | **3 Attempts (Full Budget)**<br/>Provides 3 exponential backoff attempts for transient errors. Phase 2's `UnrecoverableError` prevents infinite loops on true fatal errors. | **ZERO** | **RECOMMENDED** |
| **Strategy 3: Delete & Create New Job** | **NO** (Destroys failed job history and original timestamp) | 3 Attempts | **LOW-MEDIUM** (Gap between remove and add) | Not recommended. |

**Recommendation:** Use **Strategy 2 (`job.retry('failed', { resetAttemptsMade: true })`)**. It gives the recovery job its legitimate retry budget for transient API/network spikes while preserving the deterministic job ID and historical stacktrace in Redis.

---

## 7. Competing Consumer Verification Design

### 7.1 Analysis of Available Inspection Mechanisms

1. **`Queue.prototype.getWorkers()` (BullMQ 6.7.2):**
   - Source: [`queue-getters.js#L452`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/node_modules/bullmq/dist/esm/classes/queue-getters.js#L452).
   - Mechanism: Issues Redis `CLIENT LIST`, filtering by `name.startsWith(clientName)`.
   - **Reliability Limitation:** Upstash Redis is a serverless proxy. It restricts or synthesizes `CLIENT LIST` output. Furthermore, `CLIENT LIST` does not prevent race conditions where a remote worker connects 100ms after the check.
2. **Worker Heartbeat Keys:**
   - Source: [`worker-heartbeat.service.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/services/worker-heartbeat.service.ts).
   - Mechanism: Workers write `worker:heartbeat:<workerId>` with TTL.
   - **Reliability:** Reliable for MindVault workers, but only if they are running current codebase.
3. **Operational Administrative Confirmation:**
   - Render Dashboard verification: Confirming that the Render Background Worker service is in **Suspended** status.
   - **Reliability:** **100% Deterministic**. If the Render worker service is suspended, zero remote workers can connect to Upstash Redis.

### 7.2 Approved Operational Containment Procedure
Because automated Redis inspection alone cannot guarantee against unobservable or racing consumers on shared cloud infrastructure:
> [!IMPORTANT]
> **Pre-Replay Gate:** Phase 4C authorization must require **explicit administrative confirmation that the Render Background Worker service is suspended** in the cloud dashboard before `job.retry()` is executed. This completely eliminates competing consumer collisions.

---

## 8. Database Identity Verification Hardening

### 8.1 Vulnerabilities in Simple Regex / Substring Checks
The preliminary check in Phase 4B.1 used simple string matching (`*neon.tech*`), which has several weaknesses:
- Substring vulnerability: Could match `fake-neon.tech.attacker.com`.
- Ignores database name: Does not verify if it connects to `neondb` or a development branch database.
- Ignores SSL mode: Does not verify `sslmode=require`.
- Shell override ignorance: Does not flag if `$env:DATABASE_URL` is secretly overriding a clean `.env`.

### 8.2 Hardened, Credential-Safe Identity Verification Protocol
We design an exact protocol using Node.js's standard `URL` parser:

```typescript
import { URL } from 'node:url';

export interface DatabaseIdentityVerification {
  valid: boolean;
  normalizedHost: string;
  databaseName: string;
  sslMode: string;
  isProductionNeon: boolean;
  shellOverrideDetected: boolean;
  errors: string[];
}

export function verifyDatabaseIdentity(
  effectiveUrl: string | undefined,
  envFileUrl: string | undefined,
): DatabaseIdentityVerification {
  const errors: string[] = [];
  if (!effectiveUrl) {
    return { valid: false, normalizedHost: '', databaseName: '', sslMode: '', isProductionNeon: false, shellOverrideDetected: false, errors: ['DATABASE_URL is not set'] };
  }

  let parsed: URL;
  try {
    parsed = new URL(effectiveUrl);
  } catch (err: any) {
    return { valid: false, normalizedHost: '', databaseName: '', sslMode: '', isProductionNeon: false, shellOverrideDetected: false, errors: [`Invalid DATABASE_URL format: ${err.message}`] };
  }

  const normalizedHost = parsed.hostname.toLowerCase();
  const databaseName = parsed.pathname.replace(/^\//, '');
  const sslMode = parsed.searchParams.get('sslmode') || 'unknown';

  // Strict Hostname Validation
  const EXPECTED_NEON_HOST = 'ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech';
  const isProductionNeon = normalizedHost === EXPECTED_NEON_HOST;
  if (!isProductionNeon) {
    errors.push(`Target database host '${normalizedHost}' does not match expected Neon host '${EXPECTED_NEON_HOST}'`);
  }

  if (databaseName !== 'neondb') {
    errors.push(`Target database name '${databaseName}' does not match expected 'neondb'`);
  }

  // Shell Override Detection
  const shellOverrideDetected = Boolean(envFileUrl && effectiveUrl !== envFileUrl);

  return {
    valid: errors.length === 0,
    normalizedHost,
    databaseName,
    sslMode,
    isProductionNeon,
    shellOverrideDetected,
    errors,
  };
}
```
**Safety Guarantee:** This function never logs or returns `parsed.password`, `parsed.username`, or the full URL. It displays only hostname, database name, and SSL mode.

---

## 9. Proposed Minimal Remediation Scope

The following table summarizes the minimum code modifications required to remediate all blockers. **Zero changes will be implemented during this phase.**

| File | Existing Function | Proposed Minimal Change | Affected Modes | Rollback Mechanism |
| :--- | :--- | :--- | :--- | :--- |
| [`apps/worker/src/worker.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.ts) | `discoverWorkspaces()` | Add guard: `if (process.env.AUTHORIZED_WORKSPACE_ID) return;` | Restricted worker only. Cloud mode unaffected. | Revert lines. |
| [`apps/worker/src/worker.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/worker.ts) | `start()` | Guard timer: `if ((env.WORKER_TYPE === 'cloud' \|\| env.WORKER_TYPE === 'all') && !process.env.AUTHORIZED_WORKSPACE_ID && env.NODE_ENV !== 'test')` | Restricted worker only. | Revert lines. |
| [`apps/worker/src/modules/ingestion/pipeline.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/src/modules/ingestion/pipeline.ts) | `processDocument()` | Relax capability re-routing check if `authorizedWorkspaceId === workspaceId`. | Restricted worker only. | Revert condition. |
| [`scripts/verify-worker-preflight.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/scripts/verify-worker-preflight.ts) | `verifyDatabase()` | Integrate URL-based database host verification protocol from Section 8. | Preflight diagnostics only. | Revert function. |
| [`scripts/start-local-worker.ps1`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/scripts/start-local-worker.ps1) | Environment setup | Add `-WorkspaceId <guid>` parameter that sets `$env:AUTHORIZED_WORKSPACE_ID`. | Launcher script only. | Revert parameter. |

---

## 10. Future Implementation Phase Plan (Phase 4B.3)

Before proceeding to Phase 4C (Production Recovery), a separate **Phase 4B.3 (Worker Isolation Implementation & Test Verification)** should be authorized to implement and verify the code changes:

### Phase 4B.3 Execution Sequence
1. **Test-First Implementation:**
   - Create [`tests/worker-isolation.test.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/tests/worker-isolation.test.ts) covering Tests A through H (Section 5) using mocked dependencies.
   - Run tests to confirm reproduction of the 30-second leak (Tests B & E fail).
2. **Apply Minimal Fixes:**
   - Apply the scoped changes from Section 9 to `worker.ts`, `pipeline.ts`, and `verify-worker-preflight.ts`.
3. **Verify Test Suite:**
   - Re-run `tests/worker-isolation.test.ts` to confirm all 8 tests pass.
   - Run monorepo typecheck (`pnpm typecheck`) to ensure 0 TypeScript errors.
4. **Readiness Certification:**
   - Once all unit tests pass, transition Track A execution readiness from **BLOCKED** to **READY FOR AUTHORIZATION**.

---

## 11. Final Report & Strategic Decision

### Architectural Verdict: **`REMEDIATION DESIGN READY`**

- The root causes of all three Phase 4B.1 execution blockers have been identified and traced to exact source lines.
- A minimal, non-invasive remediation design (Option A) has been produced that permanently seals workspace boundaries without altering unrestricted cloud production behavior.
- An 8-part unit test suite has been designed to prove the fix with zero production infrastructure access.
- An operational containment protocol for remote competing consumers has been defined.

---

## 12. Final Safety Confirmation

I explicitly confirm that throughout this Phase 4B.2 design session:
- **BullMQ jobs mutated:** **NO** (0 production jobs touched).
- **PostgreSQL mutated:** **NO** (0 SQL queries executed).
- **Redis mutated:** **NO** (0 keys or queue entries written).
- **Storage mutated:** **NO** (0 files uploaded, downloaded, or deleted).
- **API or worker started:** **NO** (0 processes launched).
- **Document processing executed:** **NO** (0 ingestion pipelines executed).
- **Recovery implemented:** **NO** (No production retry scripts created).
- **Worker remediation implemented:** **NO** (Zero source code edits made).
- **Secrets exposed:** **NO** (All credentials and tokens remain masked).
- **Git commit/push:** **NO** (Local working tree preserved).

The complete remediation design is documented at [`docs/audits/PHASE_4B_2_WORKER_ISOLATION_REMEDIATION_PLAN.md`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/docs/audits/PHASE_4B_2_WORKER_ISOLATION_REMEDIATION_PLAN.md).  
**Phase 4C production recovery remains strictly unauthorized. Awaiting your review and explicit instructions.**
