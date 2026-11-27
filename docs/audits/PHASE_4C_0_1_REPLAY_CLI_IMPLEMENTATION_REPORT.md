# MindVault — Phase 4C.0.1: Single-Job Replay CLI Implementation Report

**Document ID:** `DOC-REPORT-2026-11-21-PHASE-4C-0-1-REPLAY-CLI`  
**Date:** November 21, 2026  
**Auditor / Implementer:** Antigravity Autonomous Diagnostic Agent  
**Execution Mode:** STRICTLY LOCAL — IN-MEMORY MOCKS & ISOLATED UNIT TESTS ONLY  
**Target Protected Job (Fixed Scope):**  
- **Job ID:** `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`  
- **Document ID:** `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`  
- **Workspace ID:** `374f2a69-0192-451a-868f-ad5bd1afd978`  
- **Target Queue:** `document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud` (`document-processing:374f2a69-0192-451a-868f-ad5bd1afd978:cloud`)  
**Verdict:** **`REPLAY CLI IMPLEMENTED & 100% VERIFIED — READY FOR FUTURE AUTHORIZATION`**

---

## 1. Executive Summary

In Phase 4C.0, the authorization gate audit determined that MindVault was blocked from recovery because a dedicated, hardened standalone replay CLI had not yet been implemented on disk.

In Phase 4C.0.1, the missing recovery CLI has been implemented and tested:
1. Created [`scripts/replay-failed-job.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/scripts/replay-failed-job.ts) with strict safety invariants (default dry-run, mandatory double confirmation, exact identity equality, pre-execution revalidation, single-job BullMQ API, zero worker startup).
2. Implemented isolated unit test suite [`tests/replay-failed-job.test.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/tests/replay-failed-job.test.ts) covering all 20 required verification scenarios plus CLI edge cases (**23 / 23 tests passed**).
3. Verified TypeScript static type safety:
   - Monorepo compilation (`pnpm typecheck`): 0 errors across all 5 packages.
   - Script compilation (`tsc --noEmit`): 0 errors.
4. Confirmed zero production connections and zero BullMQ mutations.

---

## 2. Files Created and Modified

| File Path | Action | Description |
| :--- | :--- | :--- |
| [`scripts/replay-failed-job.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/scripts/replay-failed-job.ts) | **Created** | Hardened standalone recovery CLI for single-job inspection and retry. |
| [`tests/replay-failed-job.test.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/tests/replay-failed-job.test.ts) | **Created** | 23 isolated unit tests with complete mock dependencies; zero network calls. |
| [`docs/audits/PHASE_4C_0_1_REPLAY_CLI_IMPLEMENTATION_REPORT.md`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/docs/audits/PHASE_4C_0_1_REPLAY_CLI_IMPLEMENTATION_REPORT.md) | **Created** | Complete implementation, compatibility, and verification report. |

*No production application logic, `.env` files, or existing audit reports were modified.*

---

## 3. Implementation Design & Safety Architecture

```mermaid
flowchart TD
    subgraph CLI["CLI Argument Safety Gate"]
        A["CLI Arguments (argv)"] --> B{"Contains unknown or conflicting flags?"}
        B -- Yes --> C["Reject immediately (exit 1)"]
        B -- No --> D{"Arbitrary ID substitution attempted?"}
        D -- Yes --> E["Reject immediately (exit 1)"]
        D -- No --> F{"Mode Determination"}
        F -- No flags or --dry-run --> G["DRY-RUN MODE"]
        F -- "--execute" without "--ack-job-id" --> H["Reject: Missing explicit confirmation (exit 1)"]
        F -- "--execute" with matching "--ack-job-id" --> I["EXECUTE MODE"]
    end

    subgraph Inspect["Connection & Identity Validation"]
        G --> J["Connect to Target Queue via Factory"]
        I --> J
        J --> K["Validate Queue Name === TARGET_BULL_QUEUE_NAME"]
        K --> L["Fetch Job via queue.getJob(TARGET_JOB_ID)"]
        L --> M{"Job exists & exact IDs match?"}
        M -- No --> N["Abort with identity mismatch error (exit 1)"]
        M -- Yes --> O{"job.getState() === 'failed'?"}
        O -- No --> P["Abort: Only 'failed' state eligible (exit 1)"]
    end

    subgraph Branch["Execution Branching"]
        O -- Yes --> Q{Active Mode?}
        Q -- "dry-run" --> R["Display Safe Job Metadata & State (Zero Mutation)"]
        R --> S["Close Queue Connection & Exit 0"]
        Q -- "execute" --> T["Immediate Pre-Execution Revalidation (Anti-Race)"]
        T --> U{"Fresh job.getState() === 'failed'?"}
        U -- No --> V["Abort: Job state transitioned right before retry (exit 1)"]
        U -- Yes --> W["Invoke job.retry('failed', { resetAttemptsMade: true })"]
        W --> X["Display Success & Close Queue Connection (Exit 0)"]
    end

    style CLI fill:#e1f5fe,stroke:#0288d1
    style Inspect fill:#fff3e0,stroke:#f57c00
    style Branch fill:#e8f5e9,stroke:#2e7d32
```

### Key Architectural Safeguards:

1. **Fixed Recovery Scope Constants (§Immutable):**
   ```typescript
   export const TARGET_JOB_ID = 'proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421';
   export const TARGET_DOCUMENT_ID = '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421';
   export const TARGET_WORKSPACE_ID = '374f2a69-0192-451a-868f-ad5bd1afd978';
   export const TARGET_CAPABILITY = 'cloud';
   export const TARGET_LOGICAL_QUEUE_NAME = getDocumentQueueName(TARGET_WORKSPACE_ID, TARGET_CAPABILITY);
   export const TARGET_BULL_QUEUE_NAME = toBullQueueName(TARGET_LOGICAL_QUEUE_NAME);
   ```
2. **Default Dry-Run Mode:**
   Running without flags defaults strictly to `--dry-run`. It reads the job, verifies state and identity, outputs diagnostic metadata without leaking passwords, and terminates without modifying Redis or BullMQ.
3. **Mandatory Dual-Flag Execution Gate:**
   Execution mode strictly requires:
   `tsx scripts/replay-failed-job.ts --execute --ack-job-id proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`
   If `--ack-job-id` is missing, malformed, or references any other ID, execution is blocked immediately.
4. **Anti-Substitution Protection:**
   Explicit CLI arguments `--job-id`, `--document-id`, or `--workspace-id` cannot be used to target any other entity. Any argument other than the target constants throws an error.
5. **Anti-Race Pre-Execution Revalidation:**
   Immediately before invoking `job.retry()`, the script re-evaluates `job.getState()`. If the job transitioned to `active`, `waiting`, or `completed` during the execution window (e.g., claimed by a competing consumer), the retry is aborted.
6. **Isolated Single-Job BullMQ API:**
   Uses only `job.retry('failed', { resetAttemptsMade: true })`. Bulk operations (`queue.retryJobs()`, `queue.promote()`, `queue.drain()`) are not imported, exposed, or called.
7. **Zero Worker Invocation:**
   No BullMQ `Worker` class, consumer processor, or scheduler loop is imported or started.
8. **Connection Teardown Invariant:**
   Queue connection is cleanly closed in a `finally` block in all execution paths (success, error, or dry-run).

---

## 4. BullMQ Version & API Compatibility Evidence

Prior to implementation, BullMQ package declarations and compiled TypeScript definitions were inspected locally:

- **Installed Version:** BullMQ `6.7.2` (declared in `package.json#L52`).
- **Target Method Definition (`node_modules/bullmq/dist/esm/classes/job.d.ts#L456-L464`):**
  ```typescript
  /**
   * Attempts to retry the job. Only a job that has failed or completed can be retried.
   *
   * @param state - completed / failed
   * @param opts - options to retry a job
   * @returns A promise that resolves when the job has been successfully moved to the wait queue.
   */
  retry(state?: FinishedStatus, opts?: RetryOptions): Promise<void>;
  ```
- **Option Contract (`node_modules/bullmq/dist/esm/interfaces/retry-options.d.ts#L4-L13`):**
  ```typescript
  export interface RetryOptions {
      /**
       * Attempts made counter is reset to zero when retrying the job.
       */
      resetAttemptsMade?: boolean;
      resetAttemptsStarted?: boolean;
  }
  ```
- **Compatibility Confirmation:** Invoking `job.retry('failed', { resetAttemptsMade: true })` matches the exact type signatures and Redis Lua script expectations (`ARGV[5] = "1"`, deleting the `"atm"` hash field to give the job a fresh failure budget).

---

## 5. Test Results

The isolated unit test suite was executed via Vitest:

```text
RUN  v3.2.7 C:/Users/mohit/OneDrive/Desktop/MindVault

✓ tests/replay-failed-job.test.ts (23 tests) 73ms
  1. CLI Safety Defaults & Argument Parsing
    ✓ 1. defaults to dry-run mode when no flags are supplied
    ✓ 2. dry-run does not call any mutation method on the target job
    ✓ 3. execution mode requires both --execute and --ack-job-id flags
    ✓ rejects unknown CLI arguments, wildcards, and bulk flags
    ✓ rejects conflicting --dry-run and --execute flags
    ✓ rejects substitution of arbitrary job, document, or workspace IDs
  2. Exact Identity Validation
    ✓ 4. rejects execution if retrieved Job ID does not match exact target
    ✓ 5. rejects execution if Document ID in payload does not match exact target
    ✓ 6. rejects execution if Workspace ID in payload does not match exact target
    ✓ 7. rejects execution if connected queue identity does not match exact target queue
    ✓ 8. rejects execution cleanly if target job is not found in queue
  3. State Validation
    ✓ 9. accepts failed state for validation and dry-run inspection
    ✓ 10. rejects jobs in waiting state
    ✓ 11. rejects jobs in active state
    ✓ 12. rejects jobs in completed state
    ✓ 13. rejects jobs in delayed, paused, or unknown states
  4. Anti-Race Pre-Execution Revalidation & Retry Execution
    ✓ 14. performs revalidation immediately before invoking retry
    ✓ 15. aborts retry if job state changes between inspection and execution
    ✓ 16. invokes retry operation at most once during a successful run
    ✓ 17. retry failure does not cause a second retry attempt (no auto-retry loop)
  5. Operational Safety & Teardown Guarantees
    ✓ 18. verifies that no worker or queue consumer is created
    ✓ 19. verifies that no bulk queue APIs (retryJobs, promote) are ever invoked
    ✓ 20. closes queue connection cleanly on success, failure, and dry-run

Test Files  1 passed (1)
     Tests  23 passed (23)
```

**Result: 23 / 23 Tests Passed (100% Pass Rate).**

---

## 6. Typecheck Verification

Static type safety was verified across two dimensions:

1. **CLI Script Direct Typecheck:**
   ```bash
   pnpm exec tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --esModuleInterop scripts/replay-failed-job.ts tests/replay-failed-job.test.ts
   ```
   **Result:** Clean compilation (0 errors).

2. **Monorepo Compilation (`pnpm typecheck`):**
   ```text
   @mindvault/shared ................................ 0 errors (PASSED)
   @mindvault/api ................................... 0 errors (PASSED)
   @mindvault/worker ................................ 0 errors (PASSED)
   @mindvault/companion ............................. 0 errors (PASSED)
   @mindvault/web ................................... 0 errors (PASSED)
   ```
   **Result:** Monorepo remains 100% error-free.

---

## 7. Safety Boundaries Verification

| Safety Boundary | Status | Evidence |
| :--- | :--- | :--- |
| **No Remote Network Access** | **VERIFIED** | Unit tests injected `mockQueueFactory`; `defaultProductionQueueFactory` was never invoked. |
| **No BullMQ Job Mutation** | **VERIFIED** | Zero jobs in Upstash Redis were touched. |
| **No Worker Launched** | **VERIFIED** | `pnpm worker:dev` was not executed. `Worker` class was not imported in CLI script. |
| **No Bulk Queue Operations** | **VERIFIED** | Unit test 19 proved zero calls to `retryJobs`, `promote`, `drain`, or `clean`. |
| **No Production Application Changes**| **VERIFIED** | Zero changes made to `apps/api` or `apps/worker`. |
| **Zero Credential Exposure** | **VERIFIED** | Passwords and connection URLs sanitized via `sanitizeRedisUrl` and `sanitizeErrorMessage`. |
| **Git Working Tree Preserved** | **VERIFIED** | No commits, pushes, stashes, or resets performed. |

---

## 8. Outstanding Blockers Before Future Phase 4C Execution

With the replay CLI implemented and verified, Gate B from Phase 4C.0 is now satisfied. However, one operational gate remains open:

> [!IMPORTANT]
> **Gate A (Render Cloud Worker Suspension): `PENDING HUMAN OPERATOR CONFIRMATION`**  
> Before any execution can occur in a future phase, the human operator must independently inspect `dashboard.render.com` and confirm that the Background Worker service is in **Suspended** status.

---

## 9. Final Safety Statement

I explicitly certify that throughout this Phase 4C.0.1 session:
- **No production recovery was executed.**
- **No worker process was launched.**
- **No BullMQ jobs or queues were modified, retried, or requeued.**
- **No database records were created, updated, or deleted.**
- **No Redis keys or queues were written or altered.**
- **No document storage files were accessed, modified, or deleted.**
- **No application source code was modified.**
- **No Git commits or pushes were performed.**
- **All credentials and secrets remain strictly redacted.**

**Phase 4C production recovery remains strictly blocked and unauthorized. Awaiting human review.**
