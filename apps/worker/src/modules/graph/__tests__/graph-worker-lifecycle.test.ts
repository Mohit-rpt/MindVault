import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Redis from 'ioredis';
import { GraphExtractionWorker } from '../worker/graph-extraction.worker.js';
import { WorkerService } from '../../../worker.js';
import type { GraphExtractionService } from '../services/graph-extraction.service.js';
import type { DispatchRecoveryService } from '../../../services/dispatch-recovery.service.js';
import type { GraphReconciliationService } from '../../../services/graph-reconciliation.service.js';
import type { WorkerHeartbeatService } from '../../../services/worker-heartbeat.service.js';

// ---------------------------------------------------------------------------
// Hoisted Test Doubles & State
// ---------------------------------------------------------------------------
const { mockRedisState, mockBullMQState, mockPrismaState } = vi.hoisted(() => ({
  mockRedisState: {
    throwOnConnect: false,
    connectError: new Error('connect ECONNREFUSED 127.0.0.1:6379 (Redis connection failed)'),
    createdClients: [] as any[],
  },
  mockBullMQState: {
    throwOnQueueSubstring: null as string | null,
    throwAll: false,
    createdWorkers: [] as any[],
  },
  mockPrismaState: {
    workspaces: [{ id: 'ws-mock-1' }, { id: 'ws-mock-2' }],
  },
}));

// Mock ioredis
vi.mock('ioredis', () => {
  class MockRedisClient {
    quit = vi.fn().mockResolvedValue('OK');
    disconnect = vi.fn();
    eval = vi.fn().mockResolvedValue(1);
    set = vi.fn().mockResolvedValue('OK');
    on = vi.fn();

    constructor(public options: any) {
      if (mockRedisState.throwOnConnect) {
        throw mockRedisState.connectError;
      }
      mockRedisState.createdClients.push(this);
    }
  }

  return {
    default: MockRedisClient,
    Redis: MockRedisClient,
  };
});

// Mock bullmq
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
      if (
        mockBullMQState.throwAll ||
        (mockBullMQState.throwOnQueueSubstring &&
          name.includes(mockBullMQState.throwOnQueueSubstring))
      ) {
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

    async pause(doNotWaitActive?: boolean) {
      this.paused = true;
    }

    async close(force?: boolean) {
      this.closed = true;
    }
  }

  return {
    ...actual,
    Worker: MockBullWorker,
  };
});

// Mock Prisma
vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    workspace: {
      findMany: vi.fn().mockImplementation(async () => mockPrismaState.workspaces),
    },
  },
}));

describe('MindVault — Graph Worker Lifecycle & Resilience Test Suite', () => {
  beforeEach(() => {
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    delete process.env.WORKER_TYPE;
    mockRedisState.throwOnConnect = false;
    mockRedisState.createdClients.length = 0;
    mockBullMQState.throwOnQueueSubstring = null;
    mockBullMQState.throwAll = false;
    mockBullMQState.createdWorkers.length = 0;
    mockPrismaState.workspaces = [{ id: 'ws-mock-1' }, { id: 'ws-mock-2' }];
  });

  afterEach(async () => {
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    delete process.env.WORKER_TYPE;
  });

  // =========================================================================
  // Group 1: Startup Lifecycle Integrity (L-01 to L-07)
  // =========================================================================
  describe('Group 1: Startup Lifecycle Integrity', () => {
    it('L-01: Redis initialization fails -> worker transitions to standby mode and degraded state', async () => {
      mockRedisState.throwOnConnect = true;
      const worker = new GraphExtractionWorker();

      await worker.start({ workspaceIds: ['ws-mock-1'] });

      expect(worker.getIsRunning()).toBe(true);
      expect(worker.isStandby()).toBe(true);
      expect(worker.isDegraded()).toBe(true);
      expect(worker.isOperational()).toBe(false);

      await worker.stop();
    });

    it('L-02: Workspace resolution fails -> throws, resets state without lingering connections', async () => {
      process.env.AUTHORIZED_WORKSPACE_ID = '   '; // Invalid whitespace string
      const worker = new GraphExtractionWorker();

      await expect(worker.start()).rejects.toThrow(/Invalid AUTHORIZED_WORKSPACE_ID/);

      expect(worker.getIsRunning()).toBe(false);
      expect(worker.isStandby()).toBe(false);
      expect(worker.isOperational()).toBe(false);
      expect(worker.isDegraded()).toBe(false);
    });

    it('L-03: Startup failure followed by successful retry -> transitions from standby to operational', async () => {
      mockRedisState.throwOnConnect = true;
      const worker = new GraphExtractionWorker();

      // First attempt fails to connect to Redis
      await worker.start({ workspaceIds: ['ws-mock-1'] });
      expect(worker.isStandby()).toBe(true);
      expect(worker.isOperational()).toBe(false);

      // Fix Redis connectivity and retry start
      mockRedisState.throwOnConnect = false;
      await worker.start({ workspaceIds: ['ws-mock-1'] });

      expect(worker.isOperational()).toBe(true);
      expect(worker.isStandby()).toBe(false);
      expect(worker.isDegraded()).toBe(false);
      expect(worker.getRegisteredWorkspaces()).toContain('ws-mock-1');

      await worker.stop();
    });

    it('L-04: Failed startup followed by shutdown -> clean exit and state reset', async () => {
      mockRedisState.throwOnConnect = true;
      const worker = new GraphExtractionWorker();

      await worker.start({ workspaceIds: ['ws-mock-1'] });
      expect(worker.isStandby()).toBe(true);

      await worker.stop();

      expect(worker.getIsRunning()).toBe(false);
      expect(worker.isStandby()).toBe(false);
      expect(worker.isOperational()).toBe(false);
    });

    it('L-05: Repeated successful start remains idempotent without duplicating workers', async () => {
      const worker = new GraphExtractionWorker();

      await worker.start({ workspaceIds: ['ws-mock-1'], forceLiveBullMQ: true });
      const initialWorkersCount = worker.getWorkers().length;
      expect(initialWorkersCount).toBeGreaterThan(0);

      // Repeated start call
      await worker.start({ workspaceIds: ['ws-mock-1'], forceLiveBullMQ: true });

      expect(worker.getWorkers().length).toBe(initialWorkersCount);
      expect(worker.getRegisteredWorkspaces()).toEqual(['ws-mock-1']);
      expect(worker.isOperational()).toBe(true);

      await worker.stop();
    });

    it('L-06: Concurrent start calls do not duplicate initialization via single-flight mutex', async () => {
      const worker = new GraphExtractionWorker();

      await Promise.all([
        worker.start({ workspaceIds: ['ws-mock-1'], forceLiveBullMQ: true }),
        worker.start({ workspaceIds: ['ws-mock-1'], forceLiveBullMQ: true }),
      ]);

      expect(worker.isOperational()).toBe(true);
      expect(worker.getRegisteredWorkspaces()).toEqual(['ws-mock-1']);
      expect(worker.getWorkers().length).toBe(mockBullMQState.createdWorkers.length);

      await worker.stop();
    });

    it('L-07: Partial startup resources cleaned safely on fatal non-Redis error', async () => {
      const worker = new GraphExtractionWorker();
      const mockClient = new (Redis as any)({} as any);
      worker.setRedisClient(mockClient as any);

      // Trigger fatal error during resolveWorkspaces
      await expect(
        worker.start({ workspaceIds: ['   '] }),
      ).rejects.toThrow(/options.workspaceIds was provided but contains no valid workspace IDs/);

      expect(mockClient.quit).toHaveBeenCalled();
      expect(worker.getIsRunning()).toBe(false);
      expect(worker.isStandby()).toBe(false);
    });
  });

  // =========================================================================
  // Group 2: Workspace Registration Atomicity & Cleanup (L-08 to L-16)
  // =========================================================================
  describe('Group 2: Workspace Registration Atomicity & Cleanup', () => {
    it('L-08: Required queue Worker constructor failure -> triggers rollback and throws', async () => {
      const worker = new GraphExtractionWorker();
      (worker as any).forceLiveBullMQ = true;
      (worker as any).workerOptions = { concurrency: 1 };

      process.env.WORKER_TYPE = 'cloud';
      mockBullMQState.throwOnQueueSubstring = 'cloud';

      await expect(worker.registerWorkspace('ws-fail')).rejects.toThrow(
        /Simulated BullMQ Worker construction failure/,
      );

      expect(worker.getRegisteredWorkspaces()).not.toContain('ws-fail');
      expect(worker.getRegisteredQueues().some((q) => q.includes('ws-fail'))).toBe(false);
    });

    it('L-09: All required queue constructors fail -> rollback and empty registeredWorkspaces', async () => {
      const worker = new GraphExtractionWorker();
      (worker as any).forceLiveBullMQ = true;
      (worker as any).workerOptions = { concurrency: 1 };

      mockBullMQState.throwAll = true;

      await expect(worker.registerWorkspace('ws-all-fail')).rejects.toThrow();

      expect(worker.getRegisteredWorkspaces()).toHaveLength(0);
      expect(worker.getWorkers()).toHaveLength(0);
    });

    it('L-10: Partial queue creation failure -> rollback and uncommitted with workers paused and closed', async () => {
      const worker = new GraphExtractionWorker();
      (worker as any).forceLiveBullMQ = true;
      (worker as any).workerOptions = { concurrency: 1 };

      process.env.WORKER_TYPE = 'all'; // 3 queues: local, cloud, default
      mockBullMQState.throwOnQueueSubstring = 'cloud'; // local succeeds, cloud throws

      await expect(worker.registerWorkspace('ws-partial')).rejects.toThrow();

      const localWorker = mockBullMQState.createdWorkers.find((w) => w.name.includes('local'));
      expect(localWorker).toBeDefined();
      expect(localWorker?.paused).toBe(true);
      expect(localWorker?.closed).toBe(true);

      expect(worker.getRegisteredWorkspaces()).not.toContain('ws-partial');
      expect(worker.getWorkers()).toHaveLength(0);
      expect(worker.getRegisteredQueues()).toHaveLength(0);
    });

    it('L-11: Registration state not falsely committed after failure', async () => {
      const worker = new GraphExtractionWorker();
      (worker as any).forceLiveBullMQ = true;
      (worker as any).workerOptions = { concurrency: 1 };

      mockBullMQState.throwAll = true;

      try {
        await worker.registerWorkspace('ws-check');
      } catch {
        // Expected
      }

      expect(worker.getRegisteredWorkspaces().includes('ws-check')).toBe(false);
      expect(worker.getWorkersByQueue().size).toBe(0);
    });

    it('L-12: Retry after registration failure succeeds and commits cleanly', async () => {
      const worker = new GraphExtractionWorker();
      (worker as any).forceLiveBullMQ = true;
      (worker as any).workerOptions = { concurrency: 1 };

      mockBullMQState.throwOnQueueSubstring = 'ws-retry';
      await expect(worker.registerWorkspace('ws-retry')).rejects.toThrow();
      expect(worker.getRegisteredWorkspaces()).not.toContain('ws-retry');

      // Clear condition and retry
      mockBullMQState.throwOnQueueSubstring = null;
      await worker.registerWorkspace('ws-retry');

      expect(worker.getRegisteredWorkspaces()).toContain('ws-retry');
      expect(worker.getWorkers().length).toBeGreaterThan(0);
    });

    it('L-13: Successful repeated registration creates no duplicates', async () => {
      const worker = new GraphExtractionWorker();
      (worker as any).forceLiveBullMQ = true;
      (worker as any).workerOptions = { concurrency: 1 };

      await worker.registerWorkspace('ws-dup');
      const count = worker.getWorkers().length;

      // Second registration of same workspace
      await worker.registerWorkspace('ws-dup');

      expect(worker.getWorkers().length).toBe(count);
      expect(worker.getRegisteredWorkspaces().filter((id) => id === 'ws-dup')).toHaveLength(1);
    });

    it('L-14: Cleanup of failing workspace does not affect another workspace’s active workers', async () => {
      const worker = new GraphExtractionWorker();
      (worker as any).forceLiveBullMQ = true;
      (worker as any).workerOptions = { concurrency: 1 };

      // Register healthy workspace
      await worker.registerWorkspace('ws-healthy');
      const healthyWorkers = [...worker.getWorkers()];
      expect(healthyWorkers.length).toBeGreaterThan(0);

      // Attempt to register failing workspace
      mockBullMQState.throwOnQueueSubstring = 'ws-failing';
      await expect(worker.registerWorkspace('ws-failing')).rejects.toThrow();

      // Healthy workspace remains completely intact and unaffected
      expect(worker.getRegisteredWorkspaces()).toEqual(['ws-healthy']);
      expect(worker.getWorkers()).toEqual(healthyWorkers);
      for (const hw of healthyWorkers) {
        expect((hw as any).closed).toBe(false);
      }
    });

    it('L-15: Discovery retries failed registrations automatically', async () => {
      process.env.WORKER_TYPE = 'cloud';
      mockPrismaState.workspaces = [{ id: 'ws-mock-1' }];
      const worker = new GraphExtractionWorker();
      await worker.start();

      expect(worker.getRegisteredWorkspaces()).toEqual(['ws-mock-1']);

      // New workspace appears in DB or previously failed workspace is retried
      mockPrismaState.workspaces = [{ id: 'ws-mock-1' }, { id: 'ws-unregistered' }];

      // discoverWorkspaces should find and register ws-unregistered
      await worker.discoverWorkspaces();

      expect(worker.getRegisteredWorkspaces()).toContain('ws-unregistered');

      await worker.stop();
    });

    it('L-16: Concurrent registration attempts serialize cleanly using single-flight mutex', async () => {
      const worker = new GraphExtractionWorker();
      (worker as any).forceLiveBullMQ = true;
      (worker as any).workerOptions = { concurrency: 1 };

      await Promise.all([
        worker.registerWorkspace('ws-concurrent'),
        worker.registerWorkspace('ws-concurrent'),
      ]);

      expect(worker.getRegisteredWorkspaces()).toEqual(['ws-concurrent']);
      const wsWorkers = worker.getWorkers();
      expect(wsWorkers.length).toBe(mockBullMQState.createdWorkers.length);
    });
  });

  // =========================================================================
  // Group 3: Parent Ingestion Worker Integration (L-17 to L-21)
  // =========================================================================
  describe('Group 3: Parent Ingestion Worker Integration', () => {
    it('L-17: Parent WorkerService handles graph worker startup failure without crashing', async () => {
      const mockGraphWorker = {
        start: vi.fn().mockRejectedValue(new Error('Broker connection refused')),
        stop: vi.fn().mockResolvedValue(undefined),
        registerWorkspace: vi.fn().mockResolvedValue(undefined),
        isOperational: vi.fn().mockReturnValue(false),
        isDegraded: vi.fn().mockReturnValue(true),
        isStandby: vi.fn().mockReturnValue(true),
      } as unknown as GraphExtractionWorker;

      const mockReconciliationService = {
        executeStartupReconciliation: vi.fn().mockResolvedValue({ locked: true, errors: [] }),
        start: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
      } as unknown as GraphReconciliationService;

      const mockRecoveryService = {
        start: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
      } as unknown as DispatchRecoveryService;

      const mockHeartbeatService = {
        start: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn().mockResolvedValue(undefined),
      } as unknown as WorkerHeartbeatService;

      const workerService = new WorkerService(
        undefined,
        mockGraphWorker,
        mockRecoveryService,
        mockReconciliationService,
        mockHeartbeatService,
      );

      // Must not crash
      await workerService.start();

      expect(workerService.getActiveStatus()).toBe(true);
      expect(mockGraphWorker.start).toHaveBeenCalled();

      await workerService.stop();
    });

    it('L-18: Graph degraded and standby state is accurately observable on WorkerService', async () => {
      const mockGraphWorker = {
        start: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn().mockResolvedValue(undefined),
        registerWorkspace: vi.fn().mockResolvedValue(undefined),
        isOperational: vi.fn().mockReturnValue(false),
        isDegraded: vi.fn().mockReturnValue(true),
        isStandby: vi.fn().mockReturnValue(true),
      } as unknown as GraphExtractionWorker;

      const mockReconciliationService = {
        executeStartupReconciliation: vi.fn().mockResolvedValue({ locked: true, errors: [] }),
        start: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
      } as unknown as GraphReconciliationService;

      const mockRecoveryService = {
        start: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
      } as unknown as DispatchRecoveryService;

      const mockHeartbeatService = {
        start: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn().mockResolvedValue(undefined),
      } as unknown as WorkerHeartbeatService;

      const workerService = new WorkerService(
        undefined,
        mockGraphWorker,
        mockRecoveryService,
        mockReconciliationService,
        mockHeartbeatService,
      );

      await workerService.start();

      expect(workerService.isGraphDegraded()).toBe(true);
      expect(workerService.isGraphOperational()).toBe(false);

      await workerService.stop();
    });

    it('L-19: Start -> failure -> retry -> success transitions parent service graph state', async () => {
      let operational = false;
      let degraded = true;

      const mockGraphWorker = {
        start: vi.fn().mockImplementation(async () => {
          if (!operational) {
            throw new Error('Graph worker broker down');
          }
        }),
        stop: vi.fn().mockResolvedValue(undefined),
        registerWorkspace: vi.fn().mockResolvedValue(undefined),
        isOperational: vi.fn().mockImplementation(() => operational),
        isDegraded: vi.fn().mockImplementation(() => degraded),
      } as unknown as GraphExtractionWorker;

      const mockReconciliationService = {
        executeStartupReconciliation: vi.fn().mockResolvedValue({ locked: true, errors: [] }),
        start: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
      } as unknown as GraphReconciliationService;

      const mockRecoveryService = {
        start: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
      } as unknown as DispatchRecoveryService;

      const mockHeartbeatService = {
        start: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn().mockResolvedValue(undefined),
      } as unknown as WorkerHeartbeatService;

      const workerService = new WorkerService(
        undefined,
        mockGraphWorker,
        mockRecoveryService,
        mockReconciliationService,
        mockHeartbeatService,
      );

      await workerService.start();
      expect(workerService.isGraphOperational()).toBe(false);
      expect(workerService.isGraphDegraded()).toBe(true);

      // Now recovery occurs: retry succeeds
      operational = true;
      degraded = false;
      await mockGraphWorker.start();

      expect(workerService.isGraphOperational()).toBe(true);
      expect(workerService.isGraphDegraded()).toBe(false);

      await workerService.stop();
    });

    it('L-20: Start -> partial failure -> stop -> restart operates cleanly', async () => {
      let shouldFail = true;

      const mockGraphWorker = {
        start: vi.fn().mockImplementation(async () => {
          if (shouldFail) {
            throw new Error('Graph worker startup failed');
          }
        }),
        stop: vi.fn().mockResolvedValue(undefined),
        registerWorkspace: vi.fn().mockResolvedValue(undefined),
        isOperational: vi.fn().mockImplementation(() => !shouldFail),
        isDegraded: vi.fn().mockImplementation(() => shouldFail),
      } as unknown as GraphExtractionWorker;

      const mockReconciliationService = {
        executeStartupReconciliation: vi.fn().mockResolvedValue({ locked: true, errors: [] }),
        start: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
      } as unknown as GraphReconciliationService;

      const mockRecoveryService = {
        start: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
      } as unknown as DispatchRecoveryService;

      const mockHeartbeatService = {
        start: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn().mockResolvedValue(undefined),
      } as unknown as WorkerHeartbeatService;

      const workerService = new WorkerService(
        undefined,
        mockGraphWorker,
        mockRecoveryService,
        mockReconciliationService,
        mockHeartbeatService,
      );

      // Start in degraded state
      await workerService.start();
      expect(workerService.getActiveStatus()).toBe(true);
      expect(workerService.isGraphDegraded()).toBe(true);

      // Clean shutdown
      await workerService.stop();
      expect(workerService.getActiveStatus()).toBe(false);

      // Restart with condition resolved
      shouldFail = false;
      await workerService.start();
      expect(workerService.getActiveStatus()).toBe(true);
      expect(workerService.isGraphOperational()).toBe(true);
      expect(workerService.isGraphDegraded()).toBe(false);

      await workerService.stop();
    });

    it('L-21: Workspace authorization is strictly preserved across retries', async () => {
      process.env.AUTHORIZED_WORKSPACE_ID = 'ws-authorized';

      const worker = new GraphExtractionWorker();
      (worker as any).forceLiveBullMQ = true;
      (worker as any).workerOptions = { concurrency: 1 };

      // Attempt foreign workspace registration
      await worker.registerWorkspace('ws-foreign');
      expect(worker.getRegisteredWorkspaces()).not.toContain('ws-foreign');

      // Retry foreign workspace registration
      await worker.registerWorkspace('ws-foreign');
      expect(worker.getRegisteredWorkspaces()).not.toContain('ws-foreign');

      // Authorized workspace registration succeeds
      await worker.registerWorkspace('ws-authorized');
      expect(worker.getRegisteredWorkspaces()).toContain('ws-authorized');
    });
  });
});
