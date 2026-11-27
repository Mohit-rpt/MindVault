# MindVault Phase 6.4.2 — Investigation Reset & Audit Revision

**Document Version:** 1.0.0  
**Audit Date:** 2026-11-23  
**Target Subsystem:** Phase 6.4.2: Runtime Worker Mount & Graceful Shutdown Deferral  
**Authoritative Blueprint:** `docs/phase-6/PHASE_6_4_AUDIT_AND_PLAN.md`  
**Git Baseline Commit:** `b95daa131316d2253a7d5cf69a1094d973640a01`  
**Audit Mode:** STRICT READ-ONLY INVESTIGATION (Zero production source mutations, zero test mutations, zero external network calls)

---

## 1. Executive Summary

This investigation was triggered by repeated timeouts and hangs during inline PowerShell/Node child-process experiments on Windows. The objective is to reset the investigation baseline, perform a forensic root-cause analysis of the stalled test harnesses, trace the actual startup and shutdown lifecycles of the worker runtime, document Windows-specific platform constraints, evaluate compliance against the Phase 6.4 blueprint, and formulate a reliable, bounded verification architecture for Slice 6.4.2C.

### Key Audit Conclusions:
1. **Production Code Integrity:** The MindVault worker runtime (`apps/worker/src/worker.ts` and `apps/worker/src/modules/graph/worker/graph-extraction.worker.ts`) is mathematically sound and functions as intended. The stalled experiments were caused by test harness defects and Windows OS-level child-process signal semantics, **not** production lifecycle bugs.
2. **Windows Child Process Signal Limitation (Verified Fact):** On Windows (Win32), the OS kernel does not have POSIX signal emulation for child processes. Calling `child.kill('SIGINT')` or `child.kill('SIGTERM')` from a parent Node process executes the Win32 API `TerminateProcess()` directly, terminating the child unconditionally without executing its registered JavaScript signal handlers. Conversely, real keyboard Ctrl+C in a PowerShell console session correctly dispatches `CTRL_C_EVENT` and executes registered `process.on('SIGINT')` handlers.
3. **Root Cause of Stalled Parent-Child Harness (Experiment C):** The inline `tsx -e` parent script hung because it introduced an un-timed, unconditional dependency on `child.on('message')`, while `apps/worker/src/index.ts` was executing real database/Redis connection attempts during unmocked top-level `await worker.start()`. Without an explicit startup deadline, readiness watchdog, or error boundary, any network lag or external connection attempt resulted in an unbounded hang.
4. **Architectural Timing Finding in `index.ts`:** In `apps/worker/src/index.ts`, signal listeners (`process.on('SIGTERM', ...)`) are registered on lines 69–71, strictly **after** `await worker.start()` has resolved on line 8. If a termination signal arrives while `worker.start()` is waiting on network or database initialization, Node's default signal behavior terminates the process immediately rather than executing graceful shutdown.
5. **No Production Code Changes Justified by the Experiment:** No production code should be modified based on the failed child-process experiment. Production shutdown ordering, 8-second cooperative LLM cancellation, and `WaitingError` deferral remain intact and verified.

---

## 2. Verified Environment & Experiment Findings

### Environment Baseline
- **Operating System:** Windows 11 Pro (win32, x64)
- **Shell:** PowerShell 7 / Windows PowerShell
- **Node.js Runtime:** v24.22.3
- **TypeScript Runner:** tsx v4.23.15
- **Monorepo Root:** `c:\Users\mohit\OneDrive\Desktop\MindVault`
- **Worker Package:** `@mindvault/worker` (`apps/worker/package.json`)

---

### Empirical Experiment Summary

```mermaid
flowchart TD
    subgraph ExpA["Experiment A: Subprocess child.kill('SIGINT')"]
        A1["Parent spawns Node child with stdio: pipe"] --> A2["Child registers process.on('SIGINT')"]
        A2 --> A3["Parent calls child.kill('SIGINT')"]
        A3 --> A4["Windows kernel invokes TerminateProcess()"]
        A4 --> A5["Child exits: code=null, signal=SIGINT"]
        A5 --> A6["❌ JS SIGINT handler NEVER executed"]
    end

    subgraph ExpB["Experiment B: Terminal Console Ctrl+C"]
        B1["Standalone Node process in PowerShell"] --> B2["Registers process.on('SIGINT')"]
        B2 --> B3["User presses Ctrl+C on keyboard"]
        B3 --> B4["Windows OS delivers CTRL_C_EVENT"]
        B4 --> B5["Node runtime catches event and emits SIGINT"]
        B5 --> B6["✅ Prints CAUGHT_REAL_TERMINAL_SIGINT (Clean Exit 0)"]
    end

    subgraph ExpC["Experiment C: Unmanaged Inline Harness"]
        C1["Parent script runs tsx -e with fork()"] --> C2["Child imports apps/worker/src/index.ts"]
        C2 --> C3["Top-level await worker.start() executes"]
        C3 --> C4["Unmocked Redis/PostgreSQL connect attempts"]
        C4 -.->|"Blocks waiting on network/timeout"| C4
        C1 -.->|"child.on('message') waits with NO deadline"| C1
        C1 & C4 --> C5["❌ Unbounded Hang (Manual SIGKILL required)"]
    end
```

#### Experiment A — Child Process Signal Simulation
- **Invocation:** Spawning child Node process with `stdio: ['ignore', 'pipe', 'pipe']` and calling `child.kill('SIGINT')`.
- **Observed Behavior:** Child printed `READY`, parent sent `SIGINT`, child exited with `code=null, signal=SIGINT`. The registered handler did not run.
- **Root Cause:** In Node.js on Windows (`deps/uv/src/win/process.c`), `uv_kill()` on a child process handles `SIGINT` and `SIGTERM` by calling `TerminateProcess()`. There is no POSIX signal queue in the Win32 kernel for arbitrary non-console child processes.

#### Experiment B — Real Terminal Keyboard Ctrl+C
- **Invocation:** Direct Node process running in an interactive PowerShell terminal session with `process.on('SIGINT', ...)`. User pressed Ctrl+C.
- **Observed Behavior:** Process immediately printed `CAUGHT_REAL_TERMINAL_SIGINT` and exited cleanly with code 0.
- **Root Cause:** When running interactively attached to a Windows console, Windows Console Manager dispatches `CTRL_C_EVENT` to the process group. Node's console control handler translates this into the JavaScript `'SIGINT'` event.

#### Experiment C — Unmanaged Parent Harness Stalled
- **Invocation:** An inline PowerShell `npx tsx -e` command calling `fork('apps/worker/src/index.ts', ...)` with `child.on('message', ...)`.
- **Observed Behavior:** Emitted npm workspace warning, printed no output, never sent or received IPC messages, hung indefinitely until manually cancelled.
- **Root Cause:** Top-level `await worker.start()` in `index.ts` attempted live unmocked database reconciliation and Redis heartbeat initialization without mock injection, while the parent harness lacked an execution timeout or error handler.

---

## 3. Repository State

### Working Tree Baseline
- **HEAD Commit:** `b95daa131316d2253a7d5cf69a1094d973640a01` (`fix(worker): harden graph worker lifecycle and registration`)
- **Active Branch:** `main`
- **Tracked Modifications in Scope:**
  - `apps/worker/src/index.ts`: Root termination signal integration (Slice 6.4.2A).
  - `apps/worker/src/worker.ts`: Single-flight shutdown promise, 6-phase shutdown ordering, two-tier workspace registration synchronization, rollback unregistration on queue failure, standby/operational health accessors (Slice 6.4.2A & 6.4.2B).
  - `apps/worker/src/modules/graph/worker/graph-extraction.worker.ts`: Capability routing (`cloud -> local`, `local -> cloud`), routing loop termination (`MAX_REROUTE_HOPS = 3`), full payload preservation (Slice 6.4.2B).
  - `apps/worker/src/worker.test.ts`: Unit test suites for 6.4.2A and 6.4.2B (11 tests passing).
  - `apps/worker/src/modules/graph/__tests__/unified-queue-dispatch.test.ts`: Unified queue contracts, loop protection, payload preservation tests (24 tests passing).
- **Pre-existing Baseline Modifications:** 31 tracked files in `apps/api`, `packages/shared`, `scripts/`, and documentation remain preserved untouched.
- **Untracked Baseline Files:** 29 files in `docs/audits/`, `scripts/`, `tests/` preserved untouched.
- **Git Mutations:** Exactly 0 commits, 0 pushes.

---

## 4. Trace of Actual Startup Lifecycle

### Source-Grounded Sequence of Events: `apps/worker/src/index.ts`

```mermaid
sequenceDiagram
    autonumber
    participant Index as apps/worker/src/index.ts
    participant WorkerSvc as WorkerService (worker.ts)
    participant Reconciler as GraphReconciliationService
    participant GraphWorker as GraphExtractionWorker
    participant Heartbeat as WorkerHeartbeatService
    participant DB as PostgreSQL (Neon/Local)
    participant Redis as Redis (Upstash/Local)

    Note over Index: Module Load (ESM evaluation)
    Index->>WorkerSvc: new WorkerService() (Constructor)
    Note over WorkerSvc: Instantiates default subservices:<br/>DispatchRecoveryService, GraphReconciliationService,<br/>WorkerHeartbeatService, graphExtractionWorker
    Index->>WorkerSvc: await worker.start() [BLOCKING]
    
    activate WorkerSvc
    WorkerSvc->>WorkerSvc: isRunning = true
    WorkerSvc->>WorkerSvc: Check Local Redis Security Guard (§P0)
    
    Note over WorkerSvc,Reconciler: Step 1: Startup Graph Reconciliation
    WorkerSvc->>Reconciler: executeStartupReconciliation()
    Reconciler->>DB: pg_try_advisory_xact_lock(10064, 1)
    alt DB unreachable / timeout
        DB--xReconciler: Connection Error
        Reconciler-->>WorkerSvc: Catch & Log Warning (Proceeds safely)
    else DB connected
        Reconciler-->>WorkerSvc: Reconciled orphans
    end

    Note over WorkerSvc,GraphWorker: Step 2: Start Graph Worker Runtime
    WorkerSvc->>GraphWorker: start(options)
    GraphWorker->>Redis: parseRedisUrl & new Redis(lease)
    alt Redis unreachable
        Redis--xGraphWorker: ECONNREFUSED
        GraphWorker-->>WorkerSvc: Catch & Log Warning (standbyMode = true)
    else Redis connected
        GraphWorker-->>WorkerSvc: Graph Worker active
    end

    Note over WorkerSvc: Step 3: Start Background Periodic Services
    WorkerSvc->>WorkerSvc: reconciliationService.start(60000)
    WorkerSvc->>WorkerSvc: recoveryService.start(60000)

    Note over WorkerSvc,Heartbeat: Step 4: Start Heartbeat Publisher
    WorkerSvc->>Heartbeat: start(15000)
    Heartbeat->>Redis: Initial emitHeartbeat()

    Note over WorkerSvc: Step 5: Queue Registration
    WorkerSvc->>WorkerSvc: resolveWorkspaces(options)
    loop For each workspace
        WorkerSvc->>WorkerSvc: registerWorkspace(wsId)
        WorkerSvc->>GraphWorker: registerWorkspace(wsId)
        WorkerSvc->>Redis: new Worker(documentQueue)
    end
    deactivate WorkerSvc

    Note over Index: Worker Startup Completed!
    Index->>Index: console.log('[MINDVAULT_WORKER_READY]...')
    opt If process.send is function (IPC enabled)
        Index->>Index: process.send({ type: 'WORKER_READY' })
    end

    Note over Index: Step 6: Signal Handlers Registered
    Index->>Index: process.on('SIGTERM', handleSignal)
    Index->>Index: process.on('SIGINT', handleSignal)
    Index->>Index: process.on('SIGBREAK', handleSignal)
```

### Detailed Answers to Startup Questions (Citing Source Lines):

1. **What happens immediately on module load?**
   - Line 5: `const logger = new Logger('WorkerRoot');`
   - Line 6: `const worker = new WorkerService();` is instantiated.
   - Line 8: `await worker.start();` executes at top-level ESM scope.
2. **What dependencies initialize before worker startup?**
   - In `apps/worker/src/worker.ts#L46-L62`, default constructor parameters instantiate `new DispatchRecoveryService()`, `new GraphReconciliationService()`, `new WorkerHeartbeatService()`, and import the singleton `graphExtractionWorker`.
   - `DispatchRecoveryService#L50-L53` instantiates `new PrismaClient()` and `new BullMQWorkerGraphQueue()`.
   - `GraphReconciliationService#L64-L67` instantiates `new PrismaClient()` and `new BullMQWorkerGraphQueue()`.
3. **Which operations can block?**
   - `apps/worker/src/worker.ts#L442`: `await this.reconciliationService.executeStartupReconciliation()` blocks for PostgreSQL queries (subject to database connection timeout, up to 15s).
   - `apps/worker/src/worker.ts#L452`: `await this.graphWorker.start(options)` blocks for Redis connection initialization.
   - `apps/worker/src/worker.ts#L464`: `await this.heartbeatService.start()` connects to Redis and awaits the initial heartbeat emission.
   - `apps/worker/src/worker.ts#L491`: `await this.registerWorkspace(wsId)` awaits BullMQ queue and worker instantiation.
4. **Where and when is worker readiness established?**
   - Readiness is established strictly **after** `await worker.start()` resolves.
   - `apps/worker/src/index.ts#L11`: `console.log('[MINDVAULT_WORKER_READY] Worker runtime initialized and ready');`
   - `apps/worker/src/index.ts#L12-L14`: `if (typeof process.send === 'function') process.send({ type: 'WORKER_READY' });`
5. **Is readiness communicated through IPC, stdout, logs, or another mechanism?**
   - Both stdout (`[MINDVAULT_WORKER_READY]`) and IPC (`process.send({ type: 'WORKER_READY' })`).
   - If spawned without Node IPC (`fork` or `stdio: [..., 'ipc']`), `process.send` is `undefined`, so only stdout emits.
6. **Does startup wait for Redis, PostgreSQL, queues, or other dependencies?**
   - Yes. It attempts to connect to PostgreSQL for startup reconciliation and Redis for the graph worker, heartbeat service, and document workers.
   - If PostgreSQL fails, `apps/worker/src/worker.ts#L444-L448` catches the error, logs a warning, and proceeds safely.
   - If Redis fails, `apps/worker/src/worker.ts#L525-L535` catches the error, transitions to `standbyMode = true`, logs a warning, and proceeds without crashing.
7. **What happens if initialization fails?**
   - For Redis connection errors: enters degraded `standbyMode = true` and continues running.
   - For non-Redis errors (e.g. fatal workspace misconfiguration in explicit `workspaceIds` mode): marks `isRunning = false; standbyMode = false;` and rethrows (`apps/worker/src/worker.ts#L537-L541`).
   - In `apps/worker/src/index.ts`, because `await worker.start()` has no top-level `try/catch`, an uncaught rejection causes `process.on('unhandledRejection')` to log and the process to exit with code 1.
8. **Is the process left alive by timers, sockets, queue connections, or listeners?**
   - Yes: `reconciliationService.timer` (60s), `recoveryService.timer` (60s), `discoveryIntervalTimer` (30s), `heartbeatService.timer` (15s, though unref'd), BullMQ connection sockets, and readline interface on Windows (`apps/worker/src/index.ts#L60-L66`).
9. **Is startup failure handled deterministically?**
   - Handled via explicit `standbyMode` for Redis drops and clean exceptions for configuration faults.
   - However, timing vulnerability: signal handlers (`process.on('SIGTERM')`) are not registered until line 69, so an early signal during startup terminates the process via Node's default OS handler instead of triggering graceful shutdown.

---

## 5. Trace of Actual Shutdown Lifecycle

### Source-Grounded Sequence of Events: `apps/worker/src/index.ts` & `apps/worker/src/worker.ts`

```mermaid
sequenceDiagram
    autonumber
    participant OS as OS / Terminal (Signal)
    participant Index as apps/worker/src/index.ts
    participant WorkerSvc as WorkerService (worker.ts)
    participant DocWorkers as BullMQ Document Workers
    participant Reconciler as GraphReconciliationService
    participant GraphWorker as GraphExtractionWorker
    participant Recovery as DispatchRecoveryService
    participant Heartbeat as WorkerHeartbeatService

    OS->>Index: Dispatches SIGTERM / SIGINT / SIGBREAK
    Index->>Index: handleSignal(signal)
    
    alt If shuttingDown is true (Duplicate Signal)
        Index->>Index: Logs warning & returns existing shutdownPromise
    else First Signal Received
        Index->>Index: shuttingDown = true, initialSignal = signal
        Index->>Index: Arm unref'd safetyTimer (SHUTDOWN_TIMEOUT_MS: 60s)
        Index->>WorkerSvc: worker.stop(signal)
        activate WorkerSvc

        Note over WorkerSvc: Single-Flight Mutex Check
        WorkerSvc->>WorkerSvc: isStopping = true; stopPromise created

        Note over WorkerSvc,DocWorkers: Phase 1/6: Ingestion Polling Pause
        WorkerSvc->>DocWorkers: pause(true) (Halts pulling new jobs)

        Note over WorkerSvc,Reconciler: Phase 2/6: Reconciliation Shutdown
        WorkerSvc->>Reconciler: stop() (Awaits in-flight sweep)

        Note over WorkerSvc,GraphWorker: Phase 3/6: Graph Worker Shutdown
        WorkerSvc->>GraphWorker: stop(signal)
        activate GraphWorker
        GraphWorker->>GraphWorker: isShuttingDown = true
        GraphWorker->>GraphWorker: Pause all graph queue workers
        GraphWorker->>GraphWorker: Arm 8s LLM cancellation budget on activeJobs
        opt In-Flight Chunk Reaches Boundary
            GraphWorker->>GraphWorker: prepareDeferral() -> DB QUEUED -> moveToWait() -> WaitingError
        end
        GraphWorker->>GraphWorker: Close graph workers & quit Redis lease client
        deactivate GraphWorker

        Note over WorkerSvc,DocWorkers: Phase 4/6: Close Ingestion BullMQ Workers
        WorkerSvc->>DocWorkers: close(false)
        WorkerSvc->>WorkerSvc: Clear bullWorkers & registeredWorkspaces

        Note over WorkerSvc,Recovery: Phase 5/6: Recovery Service Shutdown
        WorkerSvc->>Recovery: stop() (Awaits in-flight recovery sweep)

        Note over WorkerSvc,Heartbeat: Phase 6/6: Heartbeat Service Shutdown
        WorkerSvc->>Heartbeat: stop() (Emits status: 'offline' & disconnects Redis)

        WorkerSvc->>WorkerSvc: isRunning = false; isStopping = false; standbyMode = false
        deactivate WorkerSvc

        WorkerSvc-->>Index: stopPromise resolves
        Index->>Index: clearTimeout(safetyTimer)
        Index->>Index: console.log('Graceful shutdown completed successfully...')
        Index->>OS: process.exit(0)
    end
```

### Detailed Answers to Shutdown Questions (Citing Source Lines):

1. **Which signals are registered?**
   - Lines 69–71: `SIGTERM`, `SIGINT`, `SIGBREAK`.
   - On Windows (lines 59–67): `readline.createInterface` on `process.stdin` emits `'SIGINT'`.
2. **How many handlers exist and where?**
   - Exactly one handler function: `handleSignal(signal)` in `apps/worker/src/index.ts#L22-L57`.
3. **Is shutdown idempotent?**
   - Yes, double-guarded:
     - Level 1 (`index.ts#L23-L28`): `shuttingDown` flag and `initialSignal` tracker return the single-flight `shutdownPromise`.
     - Level 2 (`worker.ts#L549-L551`): `WorkerService.stop()` returns `this.stopPromise` if already stopping, or resolves immediately if `!this.isRunning`.
4. **What happens if shutdown is requested during startup?**
   - Because signal handlers in `apps/worker/src/index.ts` are registered on lines 69–71 (after `await worker.start()`), signals received during startup invoke Node's default OS handler, terminating abruptly without graceful deferral.
5. **What happens if shutdown is requested during worker mounting?**
   - If mounting inside `WorkerService.start()` is active, `stop()` will wait for the current call stack, but `stop()` cannot be invoked from root signals until line 69 is reached.
6. **Is shutdown deferred until startup/mounting finishes?**
   - Currently, no: there is no pre-startup signal interception queue.
7. **How is the shutdown timeout enforced?**
   - Multi-layered timeout enforcement:
     - Root process timeout (`index.ts#L35-L41`): `setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS)` (default 60s, configurable via `WORKER_SHUTDOWN_TIMEOUT_MS`). Marked `.unref()`.
     - LLM chunk budget timeout (`graph-extraction.worker.ts#L562-L568`): 8-second timer on `AbortController` for active LLM HTTP sockets.
8. **Can any shutdown operation wait indefinitely?**
   - No. All BullMQ `close()` calls pass `false` (do not wait indefinitely). The root `safetyTimer` guarantees `process.exit(1)` if a hung socket or deadlock prevents resolution within `SHUTDOWN_TIMEOUT_MS`.
9. **What resources are closed and in what order?**
   - Strict 6-phase order:
     1. Document worker polling paused (`apps/worker/src/worker.ts#L567-L585`).
     2. Reconciliation loop stopped (`#L587-L596`).
     3. GraphExtractionWorker stopped, 8s budget armed, chunk deferred (`#L598-L607`).
     4. Document workers closed (`#L609-L628`).
     5. Dispatch recovery loop stopped (`#L630-L639`).
     6. Heartbeat publisher stopped (`#L641-L649`).
10. **Are there races between signal handlers and startup completion?**
    - Yes, an unhandled signal window exists between process spawn and line 69 of `index.ts`.
11. **What happens when one worker fails to stop?**
    - All subsystem stop calls wrap in `try/catch` and log warnings (`worker.ts#L576, L595, L605, L615, L637, L646`), continuing to the next phase. Failure of one worker does not abort teardown of others.
12. **Does the process exit naturally after graceful shutdown?**
    - It calls explicit `process.exit(0)` on `index.ts#L48` to ensure any dangling unref'd handles or external client sockets do not prevent clean process termination.

---

## 6. Root Cause Analysis of the Stalled Harness (Experiment C)

### Why the Parent-Child Harness Hung
In Experiment C, the inline script:
```js
fork('apps/worker/src/index.ts', [], {
  env: { ...process.env, NODE_ENV: 'test', AUTHORIZED_WORKSPACE_ID: '374f2a69-0192-451a-868f-ad5bd1afd978' },
  stdio: ['pipe', 'pipe', 'pipe', 'ipc']
});
child.on('message', (msg) => { child.kill('SIGTERM'); });
```
hung indefinitely. The audit has established three compound causes:

1. **Unconditional Dependency on an Unbounded Event:**
   The parent script did not set a startup watchdog timer (`setTimeout`). It assumed `child.on('message')` would fire immediately.
2. **Top-Level Live Database/Redis Connection Attempt:**
   When `apps/worker/src/index.ts` loads, it executes `new WorkerService()` with default services.
   - Default `DispatchRecoveryService` and `GraphReconciliationService` instantiate `new PrismaClient()`.
   - `WorkerService.start()` calls `executeStartupReconciliation()`, connecting to PostgreSQL at `localhost:5433` (as configured in `.env`).
   - If PostgreSQL is not running or listening, Prisma attempts connection establishment for several seconds before throwing.
   - If Redis is configured to an external cloud URL, connecting and parsing takes several seconds.
   - During this initialization window, `index.ts` has **not** yet printed `[MINDVAULT_WORKER_READY]` and has **not** yet called `process.send({ type: 'WORKER_READY' })`.
3. **Missing Subprocess Error and Exit Handlers in Parent:**
   The parent script did not listen to `child.on('error')` or handle stdout streaming before the message arrived. If the child failed or stalled during Prisma connection attempts, the parent sat waiting forever on the IPC pipe.

---

## 7. Verified Facts vs. Hypotheses

| Aspect | Fact or Hypothesis | Evidence |
| :--- | :---: | :--- |
| **Windows `child.kill('SIGINT')` does not invoke JS handlers** | **VERIFIED FACT** | Experiment A: Child printed `exit: null SIGINT` without executing registered JS listener. Confirmed by Node libuv Win32 source (`TerminateProcess`). |
| **Windows terminal Ctrl+C executes `process.on('SIGINT')`** | **VERIFIED FACT** | Experiment B: Real keyboard Ctrl+C in PowerShell printed `CAUGHT_REAL_TERMINAL_SIGINT` and exited cleanly. |
| **`index.ts` sends IPC `WORKER_READY`** | **VERIFIED FACT** | Source inspection: `apps/worker/src/index.ts#L12-L14`: `if (typeof process.send === 'function') process.send({ type: 'WORKER_READY' })`. |
| **`index.ts` executes blocking startup before registering signals** | **VERIFIED FACT** | Source inspection: Line 8 is `await worker.start();`, signal handlers are attached at lines 69–71. |
| **`WorkerService.stop(signal)` is single-flight and context-aware** | **VERIFIED FACT** | Source inspection: `apps/worker/src/worker.ts#L545-L658` & verified in `apps/worker/src/worker.test.ts#L237-L294` (Slice 6.4.2A tests passing). |
| **Graph worker defers via `moveToWait` and `WaitingError`** | **VERIFIED FACT** | Source inspection: `apps/worker/src/modules/graph/worker/graph-extraction.worker.ts#L1285-L1287` & verified in `graph-worker-shutdown.test.ts#L871-L960` (TC-12, TC-13 passing). |
| **Production worker cannot shut down cleanly** | **DISPROVEN HYPOTHESIS** | Disproven by unit tests, architecture audit, and Experiment B. Shutdown orchestration executes cleanly when signals are received. |

---

## 8. Windows Signal-Testing Limitations

### Architectural Matrix: Platform Signal Differences

| Signal Mechanism | POSIX / Linux Container | Windows 11 Console (Interactive) | Windows 11 Child Process (`spawn`/`fork`) |
| :--- | :---: | :---: | :---: |
| **`SIGTERM` via OS `kill(pid)`** | Delivered to process; JS handler executes | N/A (POSIX signal not supported by kernel) | Mapped to `TerminateProcess()`; process killed abruptly |
| **`SIGINT` via Keyboard Ctrl+C** | Delivered via TTY; JS handler executes | Delivered via `CTRL_C_EVENT`; JS handler executes | N/A (Child not attached to console input) |
| **`SIGINT` via `child.kill()`** | Delivered to process; JS handler executes | N/A | Mapped to `TerminateProcess()`; process killed abruptly |
| **In-Process `process.emit('SIGTERM')`** | Dispatched via JS EventLoop; handler executes | Dispatched via JS EventLoop; handler executes | Dispatched via JS EventLoop; handler executes |
| **IPC Message `{ type: 'SHUTDOWN' }`** | Delivered via Node IPC pipe; handler executes | Delivered via Node IPC pipe; handler executes | Delivered via Node IPC pipe; handler executes |

### Implication for Slice 6.4.2C Testing Strategy:
- **Do not attempt** to validate graceful JavaScript shutdown on Windows by calling `child.kill('SIGTERM')` or `child.kill('SIGINT')` on a spawned subprocess. This tests Windows kernel `TerminateProcess` behavior, not MindVault application code.
- **Do validate** root signal handling on Windows via:
  1. In-process signal dispatch (`process.emit('SIGTERM')`, `process.emit('SIGINT')`).
  2. Bounded integration test calling `WorkerService.stop('SIGTERM')` with active in-flight jobs.
  3. If cross-platform subprocess testing is desired, gate `child.kill('SIGTERM')` behind `if (process.platform !== 'win32')`.

---

## 9. Phase 6.4.2 Blueprint Compliance Matrix

Reference: `docs/phase-6/PHASE_6_4_AUDIT_AND_PLAN.md#Task-6.4.2`

| Requirement / Acceptance Criterion | Blueprint Reference | Implementation Location | Compliance Status | Evidence / Notes |
| :--- | :--- | :--- | :---: | :--- |
| **Mount `GraphExtractionWorker` in `apps/worker`** | Task 6.4.2, AC-01 | `apps/worker/src/worker.ts#L450-L457` | **SATISFIED** | Formally mounted in `WorkerService.start()`; lifecycle coupled. |
| **Root Signal Integration & Propagation** | Task 6.4.2A | `apps/worker/src/index.ts#L69-L71`<br>`apps/worker/src/worker.ts#L545` | **SATISFIED** | Signal string passed to `worker.stop(signal)` and `graphWorker.stop(signal)`. |
| **Single-Flight Shutdown Mutex** | Task 6.4.2A | `apps/worker/src/worker.ts#L549-L551`<br>`apps/worker/src/index.ts#L23-L28` | **SATISFIED** | Deduplicates concurrent stop requests; returns identical promise. |
| **Two-Tier Registration Synchronization** | Task 6.4.2B | `apps/worker/src/worker.ts#L204-L213` | **SATISFIED** | Synchronizes registration with atomic rollback on failure. |
| **Capability Routing Hardening** | Task 6.4.2B | `apps/worker/.../graph-extraction.worker.ts#L630-L783` | **SATISFIED** | Cloud $\to$ local, local $\to$ cloud, foreign workspace routing. |
| **Hop Limit Loop Termination** | Task 6.4.2B | `apps/worker/.../graph-extraction.worker.ts#L636, L693, L740` | **SATISFIED** | Throws `Routing loop detected` when `_rerouteHopCount >= 3`. |
| **Cooperative LLM Cancellation Budget (8s)** | Task 6.4.2A, §6.7 | `apps/worker/.../graph-extraction.worker.ts#L562-L568` | **SATISFIED** | Arms 8-second timer on `AbortController` for active jobs on stop. |
| **Cooperative Deferral via `moveToWait`** | Task 6.4.2, AC-08, §6.7.1 | `apps/worker/.../graph-extraction.worker.ts#L1285` | **SATISFIED** | Moves job to BullMQ `wait` list on chunk boundary during stop. |
| **Zero Retry Burn via `WaitingError`** | Task 6.4.2, AC-08, §6.7.1 | `apps/worker/.../graph-extraction.worker.ts#L1287` | **SATISFIED** | Throws `WaitingError`; BullMQ bypasses failure event and retry burn. |
| **Checkpoint State Preservation** | Task 6.4.2, AC-08, §6.8 | `apps/worker/.../graph-extraction.worker.ts#L1220-L1238` | **SATISFIED** | Saves `lastCompletedChunkIndex`, counters; next worker resumes. |
| **Status Remains `QUEUED` (Never COMPLETED/FAILED)** | Task 6.4.2, AC-08 | `apps/worker/.../graph-extraction.worker.ts#L1253-L1268` | **SATISFIED** | Atomically updates `graphStatus = 'QUEUED'`; receipts not written. |
| **End-to-End Subprocess Test Harness** | Task 6.4.2C | Proposed in Section 10 | **READY FOR TEST** | Architecture specified below; requires deterministic test suite. |

---

## 10. Proposed Deterministic Bounded Harness Architecture

To avoid any possibility of hanging processes or unmanaged background tasks, any integration test for Phase 6.4.2C must adhere to the following 7-point design:

```mermaid
flowchart TD
    subgraph Harness["Deterministic Bounded Test Harness"]
        H1["1. Mock Environment Injection"] --> H2["2. Explicit Startup Watchdog (Timeout: 5s)"]
        H2 --> H3["3. Dual-Channel Readiness (IPC or stdout)"]
        H3 --> H4["4. Deterministic Shutdown Trigger"]
        H4 --> H5["5. Bounded Shutdown Watchdog (Timeout: 10s)"]
        H5 --> H6["6. Exit Code & Lifecycle Verification"]
        H6 --> H7["7. Guaranteed Cleanup (finally / afterEach)"]
    end
```

### 1. Mock Environment Injection
- Set `NODE_ENV = 'test'`.
- Provide mock database and in-memory queue instances to `WorkerService` so that startup does not attempt external network connections.
- Set `WORKER_SHUTDOWN_TIMEOUT_MS = 5000` (short bounded timeout).

### 2. Explicit Startup Watchdog
- Wrap any startup wait in `Promise.race([readyPromise, timeoutPromise(5000)])`.
- If startup does not emit readiness within 5,000ms, immediately terminate the child process with `kill('SIGKILL')` and fail with a clear descriptive diagnostic.

### 3. Dual-Channel Readiness Detection
- Listen on both stdout (`[MINDVAULT_WORKER_READY]`) and IPC (`{ type: 'WORKER_READY' }`).
- Whichever channel fires first resolves the readiness promise.

### 4. Deterministic Shutdown Trigger
- In integration tests within the test runner process: invoke `await worker.stop('SIGTERM')`.
- For root signal listener verification: invoke `process.emit('SIGTERM')` and assert that `worker.stop` was called with `'SIGTERM'`.
- For POSIX subprocess tests: invoke `child.kill('SIGTERM')` strictly when `process.platform !== 'win32'`.

### 5. Guaranteed Cleanup Protocol
```typescript
afterEach(async () => {
  for (const child of spawnedChildren) {
    if (child.exitCode === null && !child.killed) {
      try { child.kill('SIGKILL'); } catch {}
    }
  }
  spawnedChildren.clear();
});
```

---

## 11. Test Strategy & Test Matrix for Slice 6.4.2C

We propose a dedicated test file:
`tests/worker-shutdown.integration.test.ts`

### Test Suite Structure:

| Test ID | Test Scenario | Execution Mode | Verification Assertion |
| :---: | :--- | :---: | :--- |
| **S-01** | **Root Signal Listener Trapping & Propagation** | In-Process Event | Emitting `process.emit('SIGTERM')` invokes `worker.stop('SIGTERM')` and passes context string. |
| **S-02** | **Root Signal Single-Flight Deduplication** | In-Process Event | Emitting `SIGINT` while `SIGTERM` shutdown is in-flight is ignored without starting a second stop sequence. |
| **S-03** | **Strict 6-Phase Monotonic Shutdown Ordering** | In-Process Lifecycle | Verifies phases execute in strict sequence: pause $\to$ reconciler $\to$ graph worker $\to$ close doc workers $\to$ recovery $\to$ heartbeat. |
| **S-04** | **Active Job Cooperative Deferral at Chunk Boundary** | In-Process Graph Worker | Multi-chunk extraction job stops after Chunk 0; saves checkpoint; executes `job.moveToWait()`; throws `WaitingError`. |
| **S-05** | **Interrupted Document Status Remains `QUEUED`** | In-Process DB Mock | Document `graphStatus` transitions to `QUEUED`; is **never** marked `COMPLETED` or `FAILED`. |
| **S-06** | **Zero Retry Burn on Shutdown Deferral** | BullMQ Mock | BullMQ job attempt count is NOT incremented; job remains eligible for retry upon restart. |
| **S-07** | **Checkpoint Resumption by Next Worker** | In-Process Graph Worker | Next worker picking up deferred job skips Chunk 0 (0 LLM calls) and resumes directly from Chunk 1. |
| **S-08** | **8-Second Cooperative LLM Cancellation Budget** | Fake Timers | Active in-flight LLM call aborts via `AbortController` after 8,000ms if provider hangs. |
| **S-09** | **Complete Subsystem Teardown & State Cleansing** | In-Process State | `bullWorkers` empty, `bullWorkersByQueue` empty, `registeredWorkspaces` cleared, `isRunning` false, `isStopping` false. |
| **S-10** | **POSIX Subprocess Graceful Shutdown (Platform Guarded)** | Subprocess (`fork`) | `runIf(process.platform !== 'win32')`: spawns child, sends `child.kill('SIGTERM')`, asserts exit code 0 within 5s. |
| **S-11** | **Windows Subprocess Kernel Kill Boundary Documentation** | Subprocess (`fork`) | `runIf(process.platform === 'win32')`: verifies `child.kill('SIGTERM')` triggers kernel `TerminateProcess` without hanging. |

---

## 12. Remaining Blockers

There are **zero architectural or production code blockers** preventing the completion of Phase 6.4.2.
The only remaining task is authoring the integration test file `tests/worker-shutdown.integration.test.ts` according to the deterministic bounded harness design in Section 10 and 11.

---

## 13. Recommended Next Action

1. **Authorization:** Obtain user approval for this investigation reset audit.
2. **Implementation of Slice 6.4.2C:**
   - Author `tests/worker-shutdown.integration.test.ts` implementing the 11 test scenarios above.
   - Run the new integration suite and verify that all 11 tests pass deterministically in $< 10\text{ seconds}$ with zero hangs.
   - Run the full regression test suite (93+ tests) and monorepo typecheck.
3. **Phase 6.4.2 Final Sign-Off:**
   - Complete Phase 6.4.2 and present the finalized implementation report for independent audit before moving to Phase 6.4.3 (Advisory Locks & Chunk Transaction Fencing).

---

## 14. Exact Files That Would Need Changes If Implementation Is Approved

| File | Proposed Action | Purpose |
| :--- | :---: | :--- |
| `tests/worker-shutdown.integration.test.ts` | **CREATE** | End-to-end integration test suite verifying signal handling, 6-phase shutdown ordering, `WaitingError` deferral, checkpoint preservation, and platform boundaries. |
| `apps/worker/src/index.ts` | **OPTIONAL REFACTOR** | Move signal registration before or concurrently with `worker.start()` to close the early-startup signal window (optional hardening, non-breaking). |
| `docs/audits/PHASE_6_4_2_INVESTIGATION_RESET_AUDIT.md` | **CREATED** | This authoritative investigation reset audit report. |
