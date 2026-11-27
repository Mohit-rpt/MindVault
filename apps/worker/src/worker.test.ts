import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WorkerService } from './worker.js';
import type { GraphExtractionWorker } from './modules/graph/worker/graph-extraction.worker.js';
import type { DispatchRecoveryService } from './services/dispatch-recovery.service.js';
import type { GraphReconciliationService } from './services/graph-reconciliation.service.js';

const { mockBullMQState } = vi.hoisted(() => ({
  mockBullMQState: {
    throwOnQueue: null as string | null,
    createdWorkers: [] as any[],
  },
}));

vi.mock('bullmq', async (importOriginal) => {
  const actual: any = await importOriginal();
  class MockBullWorker {
    name: string;
    processor: any;
    opts: any;
    paused = false;
    closed = false;
    eventHandlers: Map<string, ((...args: unknown[]) => void)[]> = new Map();

    constructor(name: string, processor: any, opts: any) {
      if (mockBullMQState.throwOnQueue && name.includes(mockBullMQState.throwOnQueue)) {
        throw new Error(`Simulated BullMQ Worker construction failure on queue "${name}"`);
      }
      this.name = name;
      this.processor = processor;
      this.opts = opts;
      mockBullMQState.createdWorkers.push(this);
    }

    on(event: string, handler: (...args: unknown[]) => void) {
      const handlers = this.eventHandlers.get(event) || [];
      handlers.push(handler);
      this.eventHandlers.set(event, handlers);
      return this;
    }

    async pause(_doNotWaitActive?: boolean) {
      this.paused = true;
    }

    async close(_force?: boolean) {
      this.closed = true;
    }
  }

  return {
    ...actual,
    Worker: MockBullWorker,
  };
});

describe('WorkerService lifecycle', () => {
  let origAuthWsId: string | undefined;
  let origAuthWsIds: string | undefined;

  beforeEach(() => {
    origAuthWsId = process.env.AUTHORIZED_WORKSPACE_ID;
    origAuthWsIds = process.env.AUTHORIZED_WORKSPACE_IDS;
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    mockBullMQState.throwOnQueue = null;
    mockBullMQState.createdWorkers.length = 0;
  });

  afterEach(() => {
    if (origAuthWsId !== undefined) {
      process.env.AUTHORIZED_WORKSPACE_ID = origAuthWsId;
    } else {
      delete process.env.AUTHORIZED_WORKSPACE_ID;
    }
    if (origAuthWsIds !== undefined) {
      process.env.AUTHORIZED_WORKSPACE_IDS = origAuthWsIds;
    } else {
      delete process.env.AUTHORIZED_WORKSPACE_IDS;
    }
  });
  it('should initialize, report active status, and shut down gracefully', async () => {
    const worker = new WorkerService();
    expect(worker.getActiveStatus()).toBe(false);

    await worker.start();
    expect(worker.getActiveStatus()).toBe(true);

    await worker.stop();
    expect(worker.getActiveStatus()).toBe(false);
  });

  it('should execute startup reconciliation before starting graph worker and start periodic loops', async () => {
    const callOrder: string[] = [];

    const mockReconciliationService = {
      executeStartupReconciliation: vi.fn(async () => {
        callOrder.push('reconciliation.executeStartupReconciliation');
        return {
          locked: true,
          reconciledCount: 0,
          adoptedReceiptCount: 0,
          exhaustedRecoveredCount: 0,
          untrustedRecoveredCount: 0,
          presenceRecoveredCount: 0,
          ceilingReachedCount: 0,
          errors: [],
        };
      }),
      start: vi.fn((intervalMs?: number) => {
        callOrder.push(`reconciliation.start:${intervalMs}`);
      }),
      stop: vi.fn(async () => {
        callOrder.push('reconciliation.stop');
      }),
    } as unknown as GraphReconciliationService;

    const mockGraphWorker = {
      start: vi.fn(async () => {
        callOrder.push('graphWorker.start');
      }),
      stop: vi.fn(async () => {
        callOrder.push('graphWorker.stop');
      }),
    } as unknown as GraphExtractionWorker;

    const mockRecoveryService = {
      start: vi.fn((intervalMs?: number) => {
        callOrder.push(`recovery.start:${intervalMs}`);
      }),
      stop: vi.fn(async () => {
        callOrder.push('recovery.stop');
      }),
    } as unknown as DispatchRecoveryService;

    const worker = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
    );

    await worker.start();
    expect(worker.getActiveStatus()).toBe(true);

    // Verify ordering: startup reconciliation strictly before graphWorker.start
    expect(callOrder[0]).toBe('reconciliation.executeStartupReconciliation');
    expect(callOrder[1]).toBe('graphWorker.start');
    expect(callOrder).toContain('reconciliation.start:60000');
    expect(callOrder).toContain('recovery.start:60000');

    await worker.stop();
    expect(worker.getActiveStatus()).toBe(false);

    // Verify shutdown order: reconciliation.stop -> graphWorker.stop -> recovery.stop
    const stopReconciliationIdx = callOrder.indexOf('reconciliation.stop');
    const stopGraphWorkerIdx = callOrder.indexOf('graphWorker.stop');
    const stopRecoveryIdx = callOrder.indexOf('recovery.stop');

    expect(stopReconciliationIdx).toBeGreaterThan(-1);
    expect(stopGraphWorkerIdx).toBeGreaterThan(stopReconciliationIdx);
    expect(stopRecoveryIdx).toBeGreaterThan(stopGraphWorkerIdx);
  });

  it('should not crash worker if startup reconciliation throws an unhandled error', async () => {
    const mockReconciliationService = {
      executeStartupReconciliation: vi.fn(async () => {
        throw new Error('Database connection refused');
      }),
      start: vi.fn(),
      stop: vi.fn(async () => {}),
    } as unknown as GraphReconciliationService;

    const mockGraphWorker = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    } as unknown as GraphExtractionWorker;

    const mockRecoveryService = {
      start: vi.fn(),
      stop: vi.fn(async () => {}),
    } as unknown as DispatchRecoveryService;

    const worker = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
    );

    // Should not throw
    await expect(worker.start()).resolves.not.toThrow();
    expect(worker.getActiveStatus()).toBe(true);
    expect(mockGraphWorker.start).toHaveBeenCalled();

    await worker.stop();
    expect(worker.getActiveStatus()).toBe(false);
  });

  describe('Slice 6.4.2A: Runtime Worker Mount & Root Signal Integration', () => {
    it('should propagate termination signal context to graphWorker and subsystems during stop(signal)', async () => {
      let receivedSignal: string | undefined;

      const mockGraphWorker = {
        start: vi.fn(async () => {}),
        stop: vi.fn(async (sig?: string) => {
          receivedSignal = sig;
        }),
      } as unknown as GraphExtractionWorker;

      const mockReconciliationService = {
        executeStartupReconciliation: vi.fn(async () => ({ locked: true, errors: [] })),
        start: vi.fn(),
        stop: vi.fn(async () => {}),
      } as unknown as GraphReconciliationService;

      const mockRecoveryService = {
        start: vi.fn(),
        stop: vi.fn(async () => {}),
      } as unknown as DispatchRecoveryService;

      const worker = new WorkerService(
        undefined,
        mockGraphWorker,
        mockRecoveryService,
        mockReconciliationService,
      );

      await worker.start();
      expect(worker.getActiveStatus()).toBe(true);

      await worker.stop('SIGTERM');
      expect(worker.getActiveStatus()).toBe(false);
      expect(mockGraphWorker.stop).toHaveBeenCalledWith('SIGTERM');
      expect(receivedSignal).toBe('SIGTERM');
    });

    it('should deduplicate concurrent stop() calls and return the exact same promise (single-flight mutex)', async () => {
      let stopCallCount = 0;
      let delayedStopResolve: () => void;
      const delayedStopPromise = new Promise<void>((resolve) => {
        delayedStopResolve = resolve;
      });

      const mockGraphWorker = {
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {
          stopCallCount++;
          await delayedStopPromise;
        }),
      } as unknown as GraphExtractionWorker;

      const mockReconciliationService = {
        executeStartupReconciliation: vi.fn(async () => ({ locked: true, errors: [] })),
        start: vi.fn(),
        stop: vi.fn(async () => {}),
      } as unknown as GraphReconciliationService;

      const mockRecoveryService = {
        start: vi.fn(),
        stop: vi.fn(async () => {}),
      } as unknown as DispatchRecoveryService;

      const worker = new WorkerService(
        undefined,
        mockGraphWorker,
        mockRecoveryService,
        mockReconciliationService,
      );

      await worker.start();
      expect(worker.getActiveStatus()).toBe(true);
      expect(worker.getIsStopping()).toBe(false);

      // Trigger first stop()
      const p1 = worker.stop('SIGTERM');
      expect(worker.getIsStopping()).toBe(true);

      // Trigger second and third concurrent stop() calls with different/duplicate signals
      const p2 = worker.stop('SIGINT');
      const p3 = worker.stop('SIGBREAK');

      // All returned promises must be the exact same promise reference
      expect(p1).toBe(p2);
      expect(p2).toBe(p3);

      // Resolve the in-flight graphWorker stop
      delayedStopResolve!();
      await Promise.all([p1, p2, p3]);

      // Subsystem stop must have only been invoked once!
      expect(stopCallCount).toBe(1);
      expect(worker.getActiveStatus()).toBe(false);
      expect(worker.getIsStopping()).toBe(false);
    });

    it('should safely no-op on subsequent stop() calls after worker is already stopped', async () => {
      const mockGraphWorker = {
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
      } as unknown as GraphExtractionWorker;

      const mockReconciliationService = {
        executeStartupReconciliation: vi.fn(async () => ({ locked: true, errors: [] })),
        start: vi.fn(),
        stop: vi.fn(async () => {}),
      } as unknown as GraphReconciliationService;

      const mockRecoveryService = {
        start: vi.fn(),
        stop: vi.fn(async () => {}),
      } as unknown as DispatchRecoveryService;

      const worker = new WorkerService(
        undefined,
        mockGraphWorker,
        mockRecoveryService,
        mockReconciliationService,
      );

      await worker.start();
      await worker.stop('SIGTERM');
      expect(worker.getActiveStatus()).toBe(false);
      expect(mockGraphWorker.stop).toHaveBeenCalledTimes(1);

      // Second stop() call when already stopped
      await worker.stop('SIGINT');
      expect(worker.getActiveStatus()).toBe(false);
      // Still called only once
      expect(mockGraphWorker.stop).toHaveBeenCalledTimes(1);
    });
  });

  describe('Slice 6.4.2B: Two-Tier Queue Registration & Capability Routing Hardening', () => {
    const createMockRecovery = () =>
      ({
        start: vi.fn(),
        stop: vi.fn(async () => {}),
      }) as unknown as DispatchRecoveryService;

    const createMockReconciliation = () =>
      ({
        executeStartupReconciliation: vi.fn(async () => ({ locked: true, errors: [] })),
        start: vi.fn(),
        stop: vi.fn(async () => {}),
      }) as unknown as GraphReconciliationService;

    it('should propagate error when graphWorker.registerWorkspace fails and not mark workspace as registered', async () => {
      const mockGraphWorker = {
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
        registerWorkspace: vi.fn(async (wsId: string) => {
          throw new Error(`Graph registration error for ${wsId}`);
        }),
      } as unknown as GraphExtractionWorker;

      const worker = new WorkerService(
        undefined,
        mockGraphWorker,
        createMockRecovery(),
        createMockReconciliation(),
      );

      await expect(worker.registerWorkspace('ws-fail-sync')).rejects.toThrow(
        'Graph registration error for ws-fail-sync',
      );

      // Verify workspace was not marked registered
      expect((worker as any).registeredWorkspaces.has('ws-fail-sync')).toBe(false);
    });

    it('should be idempotent and not re-register an already registered workspace', async () => {
      let callCount = 0;
      const mockGraphWorker = {
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
        registerWorkspace: vi.fn(async () => {
          callCount++;
        }),
      } as unknown as GraphExtractionWorker;

      const worker = new WorkerService(
        undefined,
        mockGraphWorker,
        createMockRecovery(),
        createMockReconciliation(),
      );

      await worker.registerWorkspace('ws-idempotent');
      expect(callCount).toBe(1);
      expect((worker as any).registeredWorkspaces.has('ws-idempotent')).toBe(true);

      // Second registration of same workspace
      await worker.registerWorkspace('ws-idempotent');
      expect(callCount).toBe(1);
    });

    it('should rollback and unregister from graphWorker if document worker queue creation fails', async () => {
      const unregisterCalls: string[] = [];
      const mockGraphWorker = {
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
        registerWorkspace: vi.fn(async () => {}),
        unregisterWorkspace: vi.fn(async (wsId: string) => {
          unregisterCalls.push(wsId);
        }),
      } as unknown as GraphExtractionWorker;

      const worker = new WorkerService(
        undefined,
        mockGraphWorker,
        createMockRecovery(),
        createMockReconciliation(),
      );
      // Force live BullMQ mode so it tries to instantiate Workers
      (worker as any).forceLiveBullMQ = true;

      // Configure mockBullMQ to fail when constructing a worker for ws-rollback-test
      mockBullMQState.throwOnQueue = 'ws-rollback-test';

      await expect(worker.registerWorkspace('ws-rollback-test')).rejects.toThrow(
        'Simulated BullMQ Worker construction failure on queue',
      );

      expect(mockGraphWorker.registerWorkspace).toHaveBeenCalledWith('ws-rollback-test');
      expect(mockGraphWorker.unregisterWorkspace).toHaveBeenCalledWith('ws-rollback-test');
      expect(unregisterCalls).toContain('ws-rollback-test');
      expect((worker as any).registeredWorkspaces.has('ws-rollback-test')).toBe(false);
    });

    it('should throw immediately during start() if explicit workspaceIds registration fails', async () => {
      const mockGraphWorker = {
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
        registerWorkspace: vi.fn(async (wsId: string) => {
          if (wsId === 'ws-explicit-fail') {
            throw new Error('Explicit target workspace registration failed');
          }
        }),
      } as unknown as GraphExtractionWorker;

      const mockReconciliationService = {
        executeStartupReconciliation: vi.fn(async () => ({ locked: true, errors: [] })),
        start: vi.fn(),
        stop: vi.fn(async () => {}),
      } as unknown as GraphReconciliationService;

      const mockRecoveryService = {
        start: vi.fn(),
        stop: vi.fn(async () => {}),
      } as unknown as DispatchRecoveryService;

      const worker = new WorkerService(
        undefined,
        mockGraphWorker,
        mockRecoveryService,
        mockReconciliationService,
      );

      await expect(
        worker.start({ workspaceIds: ['ws-explicit-fail'] }),
      ).rejects.toThrow('Explicit target workspace registration failed');

      expect(worker.getActiveStatus()).toBe(false);
    });

    it('should report operational, standby, and degraded health correctly', async () => {
      let isGraphOperationalFlag = true;
      let isGraphDegradedFlag = false;

      const mockGraphWorker = {
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
        registerWorkspace: vi.fn(async () => {}),
        isOperational: vi.fn(() => isGraphOperationalFlag),
        isDegraded: vi.fn(() => isGraphDegradedFlag),
      } as unknown as GraphExtractionWorker;

      const mockReconciliationService = {
        executeStartupReconciliation: vi.fn(async () => ({ locked: true, errors: [] })),
        start: vi.fn(),
        stop: vi.fn(async () => {}),
      } as unknown as GraphReconciliationService;

      const mockRecoveryService = {
        start: vi.fn(),
        stop: vi.fn(async () => {}),
      } as unknown as DispatchRecoveryService;

      const worker = new WorkerService(
        undefined,
        mockGraphWorker,
        mockRecoveryService,
        mockReconciliationService,
      );

      // Before start
      expect(worker.isOperational()).toBe(false);
      expect(worker.isStandby()).toBe(false);
      expect(worker.isDegraded()).toBe(false);

      await worker.start();
      // Operational state
      expect(worker.isOperational()).toBe(true);
      expect(worker.isStandby()).toBe(false);
      expect(worker.isDegraded()).toBe(false);

      // When graph worker becomes degraded
      isGraphOperationalFlag = false;
      isGraphDegradedFlag = true;
      expect(worker.isOperational()).toBe(false);
      expect(worker.isDegraded()).toBe(true);

      // Standby mode
      (worker as any).standbyMode = true;
      expect(worker.isStandby()).toBe(true);
      expect(worker.isOperational()).toBe(false);
      expect(worker.isDegraded()).toBe(true);

      await worker.stop();
      expect(worker.isStandby()).toBe(false);
      expect(worker.isOperational()).toBe(false);
    });
  });
});
