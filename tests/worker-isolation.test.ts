import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WorkerService } from '../apps/worker/src/worker.js';
import { DocumentIngestionPipeline, type IngestionDatabaseService } from '../apps/worker/src/modules/ingestion/pipeline.js';
import { GraphExtractionWorker } from '../apps/worker/src/modules/graph/worker/graph-extraction.worker.js';
import type { DispatchRecoveryService } from '../apps/worker/src/services/dispatch-recovery.service.js';
import type { GraphReconciliationService } from '../apps/worker/src/services/graph-reconciliation.service.js';
import type { WorkerHeartbeatService } from '../apps/worker/src/services/worker-heartbeat.service.js';
import type {
  DocumentStorageProvider,
  EmbeddingProvider,
  ProcessDocumentJobPayload,
} from '@mindvault/shared';

// Mock Prisma so no database connection is attempted
const mockWorkspaces = [
  { id: 'ws-alpha' },
  { id: 'ws-beta' },
  { id: 'ws-gamma' },
  { id: '374f2a69-0192-451a-868f-ad5bd1afd978' },
];
vi.mock('../apps/worker/src/lib/prisma.js', () => {
  return {
    prisma: {
      workspace: {
        findMany: vi.fn().mockImplementation(async () => mockWorkspaces),
      },
    },
  };
});

// Mock BullMQ completely so no Redis connection is attempted
interface MockBullWorker {
  queueName: string;
  paused: boolean;
  closed: boolean;
  pause: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
}

const mockBullWorkersCreated: MockBullWorker[] = [];

vi.mock('bullmq', () => {
  return {
    Worker: vi.fn().mockImplementation((queueName: string) => {
      const w: MockBullWorker = {
        queueName,
        paused: false,
        closed: false,
        pause: vi.fn().mockImplementation(async () => {
          w.paused = true;
        }),
        close: vi.fn().mockImplementation(async () => {
          w.closed = true;
        }),
        on: vi.fn(),
      };
      mockBullWorkersCreated.push(w);
      return w;
    }),
    Queue: vi.fn().mockImplementation((queueName: string) => {
      return {
        queueName,
        add: vi.fn().mockResolvedValue({ id: 'mock_job_id' }),
        close: vi.fn().mockResolvedValue(undefined),
      };
    }),
    UnrecoverableError: class extends Error {
      constructor(msg: string) {
        super(msg);
        this.name = 'UnrecoverableError';
      }
    },
  };
});

describe('MindVault Phase 4B.3 — Worker Isolation Verification Suite', () => {
  const originalEnv = { ...process.env };

  const createMockServices = () => {
    const mockGraphWorker = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      registerWorkspace: vi.fn().mockResolvedValue(undefined),
      unregisterWorkspace: vi.fn().mockResolvedValue(undefined),
    } as unknown as GraphExtractionWorker;

    const mockRecoveryService = {
      start: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
    } as unknown as DispatchRecoveryService;

    const mockReconciliationService = {
      executeStartupReconciliation: vi.fn().mockResolvedValue({
        locked: true,
        reconciledCount: 0,
        adoptedReceiptCount: 0,
        exhaustedRecoveredCount: 0,
        untrustedRecoveredCount: 0,
        presenceRecoveredCount: 0,
        ceilingReachedCount: 0,
        errors: [],
      }),
      start: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
    } as unknown as GraphReconciliationService;

    const mockHeartbeatService = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      recordJobActivity: vi.fn(),
    } as unknown as WorkerHeartbeatService;

    return {
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
      mockHeartbeatService,
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockBullWorkersCreated.length = 0;
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    process.env.WORKER_TYPE = 'cloud';
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.useRealTimers();
  });

  // =========================================================================
  // Test A — Authorized startup
  // =========================================================================
  it('Test A: With an authorized workspace configured, only that workspace and its queues are registered', async () => {
    const targetWorkspace = '374f2a69-0192-451a-868f-ad5bd1afd978';
    process.env.AUTHORIZED_WORKSPACE_ID = targetWorkspace;

    const { mockGraphWorker, mockRecoveryService, mockReconciliationService, mockHeartbeatService } =
      createMockServices();

    const worker = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
      mockHeartbeatService,
    );

    await worker.start({ forceLiveBullMQ: true });

    // Verify workspace registration
    const registered = worker.getRegisteredWorkspaces();
    expect(registered).toEqual([targetWorkspace]);

    // Verify queue registrations are strictly for targetWorkspace
    const registeredQueues = worker.getRegisteredQueues();
    expect(registeredQueues.length).toBeGreaterThan(0);
    for (const q of registeredQueues) {
      expect(q).toContain(targetWorkspace);
      expect(q).not.toContain('ws-alpha');
      expect(q).not.toContain('ws-beta');
      expect(q).not.toContain('ws-gamma');
    }

    for (const w of worker.getBullWorkers()) {
      vi.spyOn(w, 'pause').mockResolvedValue(undefined as any);
      vi.spyOn(w, 'close').mockResolvedValue(undefined as any);
    }
    await worker.stop();
  });

  // =========================================================================
  // Test B — Periodic discovery suppression
  // =========================================================================
  it('Test B: Periodic discovery does not expand authorized workspace set when advancing fake timers by 60s', async () => {
    vi.useFakeTimers();

    const targetWorkspace = '374f2a69-0192-451a-868f-ad5bd1afd978';
    process.env.AUTHORIZED_WORKSPACE_ID = targetWorkspace;

    const { mockGraphWorker, mockRecoveryService, mockReconciliationService, mockHeartbeatService } =
      createMockServices();

    const worker = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
      mockHeartbeatService,
    );
    (worker as any).forceLiveBullMQ = true;

    await worker.start({ enableDiscoveryTimer: true });

    expect(worker.getRegisteredWorkspaces()).toEqual([targetWorkspace]);
    expect(worker.isDiscoveryTimerActive()).toBe(false); // Must NOT be scheduled when restricted

    // Advance timers by 60 seconds (two potential 30s ticks)
    await vi.advanceTimersByTimeAsync(60000);

    // Verify workspace set is still strictly isolated
    expect(worker.getRegisteredWorkspaces()).toEqual([targetWorkspace]);
    expect(worker.getRegisteredQueues().every((q) => q.includes(targetWorkspace))).toBe(true);

    await worker.stop();
  });

  // =========================================================================
  // Test C — Defensive discovery guard
  // =========================================================================
  it('Test C: Directly invoking discoverWorkspaces() in restricted mode returns early and cannot expand workspace set', async () => {
    const targetWorkspace = '374f2a69-0192-451a-868f-ad5bd1afd978';
    process.env.AUTHORIZED_WORKSPACE_ID = targetWorkspace;

    const { mockGraphWorker, mockRecoveryService, mockReconciliationService, mockHeartbeatService } =
      createMockServices();

    const worker = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
      mockHeartbeatService,
    );
    (worker as any).forceLiveBullMQ = true;

    await worker.start();
    expect(worker.getRegisteredWorkspaces()).toEqual([targetWorkspace]);

    // Directly invoke discoverWorkspaces()
    await worker.discoverWorkspaces();

    // Confirm registered workspaces still strictly equal targetWorkspace
    expect(worker.getRegisteredWorkspaces()).toEqual([targetWorkspace]);

    await worker.stop();
  });

  // =========================================================================
  // Test D — Queue registration guard
  // =========================================================================
  it('Test D: Attempting to register a foreign workspace queue is defensively rejected', async () => {
    const targetWorkspace = '374f2a69-0192-451a-868f-ad5bd1afd978';
    process.env.AUTHORIZED_WORKSPACE_ID = targetWorkspace;

    const { mockGraphWorker, mockRecoveryService, mockReconciliationService, mockHeartbeatService } =
      createMockServices();

    const worker = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
      mockHeartbeatService,
    );
    (worker as any).forceLiveBullMQ = true;

    await worker.start();

    // Attempt to register foreign workspace
    await worker.registerWorkspace('foreign-workspace-999');

    // Verify foreign workspace was rejected
    const registered = worker.getRegisteredWorkspaces();
    expect(registered).toEqual([targetWorkspace]);
    expect(registered).not.toContain('foreign-workspace-999');

    const queues = worker.getRegisteredQueues();
    expect(queues.every((q) => !q.includes('foreign-workspace-999'))).toBe(true);

    await worker.stop();
  });

  // =========================================================================
  // Test E — Cloud capability compatibility
  // =========================================================================
  it('Test E: Authorized single-workspace cloud-capability job passes the capability gate without rerouting', async () => {
    const targetWorkspace = '374f2a69-0192-451a-868f-ad5bd1afd978';
    process.env.AUTHORIZED_WORKSPACE_ID = targetWorkspace;
    process.env.WORKER_TYPE = 'local';

    const mockStorage: DocumentStorageProvider = {
      read: vi.fn().mockResolvedValue(Buffer.from('test content')),
      save: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
      exists: vi.fn().mockResolvedValue(true),
    };

    const mockEmbeddings: EmbeddingProvider = {
      modelName: 'gemini-embedding-2',
      dimension: 768,
      generateEmbedding: vi.fn().mockResolvedValue(new Array(768).fill(0.01)),
      generateEmbeddings: vi.fn().mockImplementation(async (texts: string[]) => {
        return texts.map(() => new Array(768).fill(0.01));
      }),
    };

    const mockDb: IngestionDatabaseService = {
      findDocumentById: vi.fn().mockResolvedValue({
        id: '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421',
        workspaceId: targetWorkspace,
        status: 'PROCESSING',
        storageKey: `documents/${targetWorkspace}/5d738b3c-cd31-4edb-b59d-3d6d4b0c9421/test.txt`,
        extension: 'txt',
        mimeType: 'text/plain',
      }),
      updateDocument: vi.fn().mockImplementation(async (_id, data) => data),
      createDocumentChunks: vi.fn().mockResolvedValue(undefined),
    };

    const pipeline = new DocumentIngestionPipeline(mockStorage, mockEmbeddings, mockDb);

    const cloudPayload: ProcessDocumentJobPayload = {
      documentId: '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421',
      workspaceId: targetWorkspace,
      userId: 'user-recovery-operator',
      capability: 'cloud',
    };

    const result = await pipeline.processDocument(cloudPayload);

    // Should NOT be rerouted or skipped because workspace matches AUTHORIZED_WORKSPACE_ID
    expect(result).toBeUndefined();
    expect(mockStorage.read).toHaveBeenCalled();
    expect(mockDb.findDocumentById).toHaveBeenCalledWith(cloudPayload.documentId);
    expect(mockDb.updateDocument).toHaveBeenCalled();
  });

  // =========================================================================
  // Test F — Foreign workspace rejection
  // =========================================================================
  it('Test F: Foreign workspace job is rejected/rerouted even when capability matches', async () => {
    const targetWorkspace = '374f2a69-0192-451a-868f-ad5bd1afd978';
    process.env.AUTHORIZED_WORKSPACE_ID = targetWorkspace;
    process.env.WORKER_TYPE = 'local';

    const mockStorage: DocumentStorageProvider = {
      read: vi.fn(),
      save: vi.fn(),
      delete: vi.fn(),
      exists: vi.fn(),
    };

    const mockEmbeddings: EmbeddingProvider = {
      modelName: 'gemini-embedding-2',
      dimension: 768,
      generateEmbedding: vi.fn(),
      generateEmbeddings: vi.fn(),
    };

    const mockDb: IngestionDatabaseService = {
      findDocumentById: vi.fn(),
      updateDocument: vi.fn(),
      createDocumentChunks: vi.fn(),
    };

    const pipeline = new DocumentIngestionPipeline(mockStorage, mockEmbeddings, mockDb);

    const foreignPayload: ProcessDocumentJobPayload = {
      documentId: 'foreign-doc-id',
      workspaceId: 'foreign-workspace-id',
      userId: 'foreign-user-id',
      capability: 'cloud',
    };

    const mockRerouteQueue = {
      add: vi.fn().mockResolvedValue({ id: 'rerouted_job' }),
    } as any;

    const result = await pipeline.processDocument(foreignPayload, {
      rerouteQueueOverride: mockRerouteQueue,
    });

    // Foreign workspace job must NOT be processed locally
    expect(result.status).toBe('rerouted_to_cloud');
    expect(mockStorage.read).not.toHaveBeenCalled();
    expect(mockDb.findDocumentById).not.toHaveBeenCalled();
  });

  // =========================================================================
  // Test G — Queue subscription boundary
  // =========================================================================
  it('Test G: Exact registered queue set is strictly limited to authorized workspace queues', async () => {
    const targetWorkspace = '374f2a69-0192-451a-868f-ad5bd1afd978';
    process.env.AUTHORIZED_WORKSPACE_ID = targetWorkspace;
    process.env.WORKER_TYPE = 'all';

    const { mockGraphWorker, mockRecoveryService, mockReconciliationService, mockHeartbeatService } =
      createMockServices();

    const worker = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
      mockHeartbeatService,
    );

    await worker.start({ forceLiveBullMQ: true });

    const registeredQueues = worker.getRegisteredQueues();

    // Verify all registered queues contain targetWorkspace and no other
    expect(registeredQueues.length).toBe(3); // local, cloud, default
    for (const q of registeredQueues) {
      expect(q).toContain(targetWorkspace);
      expect(q).not.toContain('ws-alpha');
      expect(q).not.toContain('ws-beta');
    }

    for (const w of worker.getBullWorkers()) {
      vi.spyOn(w, 'pause').mockResolvedValue(undefined as any);
      vi.spyOn(w, 'close').mockResolvedValue(undefined as any);
    }

    await worker.stop();
  });

  // =========================================================================
  // Test H — Clean shutdown
  // =========================================================================
  it('Test H: Clean shutdown clears all timers and closes BullMQ worker resources', async () => {
    const targetWorkspace = '374f2a69-0192-451a-868f-ad5bd1afd978';
    process.env.AUTHORIZED_WORKSPACE_ID = targetWorkspace;

    const { mockGraphWorker, mockRecoveryService, mockReconciliationService, mockHeartbeatService } =
      createMockServices();

    const worker = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
      mockHeartbeatService,
    );

    await worker.start({ forceLiveBullMQ: true });
    expect(worker.getActiveStatus()).toBe(true);

    const createdBullWorkers = worker.getBullWorkers();
    expect(createdBullWorkers.length).toBeGreaterThan(0);

    const pauseSpies = createdBullWorkers.map((w) =>
      vi.spyOn(w, 'pause').mockResolvedValue(undefined as any),
    );
    const closeSpies = createdBullWorkers.map((w) =>
      vi.spyOn(w, 'close').mockResolvedValue(undefined as any),
    );

    await worker.stop();

    expect(worker.getActiveStatus()).toBe(false);
    expect(worker.isDiscoveryTimerActive()).toBe(false);

    // Verify all created BullMQ workers were paused and closed
    for (const spy of pauseSpies) {
      expect(spy).toHaveBeenCalled();
    }
    for (const spy of closeSpies) {
      expect(spy).toHaveBeenCalled();
    }
  });

  // =========================================================================
  // Test I — Unrestricted mode regression
  // =========================================================================
  it('Test I: Without AUTHORIZED_WORKSPACE_ID, unrestricted cloud worker discovers database workspaces', async () => {
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    process.env.WORKER_TYPE = 'cloud';

    const { mockGraphWorker, mockRecoveryService, mockReconciliationService, mockHeartbeatService } =
      createMockServices();

    const worker = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
      mockHeartbeatService,
    );
    (worker as any).forceLiveBullMQ = true;

    await worker.start({ enableDiscoveryTimer: true });

    // In unrestricted mode, startup discovers workspaces from Prisma
    const registered = worker.getRegisteredWorkspaces();
    expect(registered).toContain('ws-alpha');
    expect(registered).toContain('ws-beta');
    expect(registered).toContain('ws-gamma');
    expect(worker.isDiscoveryTimerActive()).toBe(true); // Scheduled in unrestricted mode

    await worker.stop();
    expect(worker.isDiscoveryTimerActive()).toBe(false);
  });

  // =========================================================================
  // Test J — Invalid configuration
  // =========================================================================
  it('Test J: Malformed and conflicting workspace configurations fail safely before registration', async () => {
    const worker = new WorkerService();

    // 1. Empty string AUTHORIZED_WORKSPACE_ID
    process.env.AUTHORIZED_WORKSPACE_ID = '';
    await expect(worker.resolveWorkspaces()).rejects.toThrow(
      /Invalid AUTHORIZED_WORKSPACE_ID: must be a non-empty string/,
    );

    // 2. Whitespace-only AUTHORIZED_WORKSPACE_ID
    process.env.AUTHORIZED_WORKSPACE_ID = '   ';
    await expect(worker.resolveWorkspaces()).rejects.toThrow(
      /Invalid AUTHORIZED_WORKSPACE_ID: must be a non-empty string/,
    );

    // 3. String 'undefined'
    process.env.AUTHORIZED_WORKSPACE_ID = 'undefined';
    await expect(worker.resolveWorkspaces()).rejects.toThrow(
      /Invalid AUTHORIZED_WORKSPACE_ID: must be a non-empty string/,
    );

    // 4. String 'null'
    process.env.AUTHORIZED_WORKSPACE_ID = 'null';
    await expect(worker.resolveWorkspaces()).rejects.toThrow(
      /Invalid AUTHORIZED_WORKSPACE_ID: must be a non-empty string/,
    );

    // 5. Conflicting configurations (AUTHORIZED_WORKSPACE_ID not in AUTHORIZED_WORKSPACE_IDS)
    process.env.AUTHORIZED_WORKSPACE_ID = 'ws-single';
    process.env.AUTHORIZED_WORKSPACE_IDS = 'ws-1,ws-2';
    await expect(worker.resolveWorkspaces()).rejects.toThrow(
      /Conflicting workspace configuration/,
    );

    // 6. options.workspaceIds with only whitespace/invalid elements
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    await expect(worker.resolveWorkspaces({ workspaceIds: ['  ', 'undefined'] })).rejects.toThrow(
      /options.workspaceIds was provided but contains no valid workspace IDs/,
    );
  });
});

describe('MindVault Phase 4C.2 — GraphExtractionWorker Isolation Verification Suite', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    mockBullWorkersCreated.length = 0;
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    process.env.WORKER_TYPE = 'cloud';
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.useRealTimers();
  });

  it('Test G1: GraphExtractionWorker with AUTHORIZED_WORKSPACE_ID registers only authorized queues', async () => {
    const targetWorkspace = '374f2a69-0192-451a-868f-ad5bd1afd978';
    process.env.AUTHORIZED_WORKSPACE_ID = targetWorkspace;

    const graphWorker = new GraphExtractionWorker();
    await graphWorker.start({ forceLiveBullMQ: true });

    expect(graphWorker.getRegisteredWorkspaces()).toEqual([targetWorkspace]);
    expect(graphWorker.getRestrictedWorkspaces()).toEqual([targetWorkspace]);
    expect(graphWorker.isDiscoveryTimerActive()).toBe(false);

    // Verify created BullMQ workers are strictly for targetWorkspace
    const registeredQueues = graphWorker.getRegisteredQueues();
    expect(registeredQueues.length).toBeGreaterThan(0);
    expect(graphWorker.getWorkers().length).toBeGreaterThan(0);
    for (const q of registeredQueues) {
      expect(q).toContain(targetWorkspace);
      expect(q).not.toContain('ws-alpha');
      expect(q).not.toContain('ws-beta');
      expect(q).not.toContain('ws-gamma');
    }

    await graphWorker.stop();
  });

  it('Test G2: GraphExtractionWorker periodic discovery timer is suppressed when restricted', async () => {
    vi.useFakeTimers();
    const targetWorkspace = '374f2a69-0192-451a-868f-ad5bd1afd978';
    process.env.AUTHORIZED_WORKSPACE_ID = targetWorkspace;

    const graphWorker = new GraphExtractionWorker();
    await graphWorker.start({ forceLiveBullMQ: true, enableDiscoveryTimer: true });

    expect(graphWorker.getRegisteredWorkspaces()).toEqual([targetWorkspace]);
    expect(graphWorker.isDiscoveryTimerActive()).toBe(false);

    await vi.advanceTimersByTimeAsync(60000);

    // Assert workspace set is still strictly isolated
    expect(graphWorker.getRegisteredWorkspaces()).toEqual([targetWorkspace]);
    await graphWorker.stop();
  });

  it('Test G3: Direct invocation of discoverWorkspaces() in restricted mode returns early', async () => {
    const targetWorkspace = '374f2a69-0192-451a-868f-ad5bd1afd978';
    process.env.AUTHORIZED_WORKSPACE_ID = targetWorkspace;

    const graphWorker = new GraphExtractionWorker();
    await graphWorker.start({ forceLiveBullMQ: true });

    expect(graphWorker.getRegisteredWorkspaces()).toEqual([targetWorkspace]);

    await graphWorker.discoverWorkspaces();

    expect(graphWorker.getRegisteredWorkspaces()).toEqual([targetWorkspace]);
    await graphWorker.stop();
  });

  it('Test G4: Attempting to register foreign workspace on GraphExtractionWorker is defensively rejected', async () => {
    const targetWorkspace = '374f2a69-0192-451a-868f-ad5bd1afd978';
    process.env.AUTHORIZED_WORKSPACE_ID = targetWorkspace;

    const graphWorker = new GraphExtractionWorker();
    await graphWorker.start({ forceLiveBullMQ: true });

    // Attempt foreign registration
    await graphWorker.registerWorkspace('foreign-workspace-guid');

    expect(graphWorker.getRegisteredWorkspaces()).toEqual([targetWorkspace]);
    expect(graphWorker.getRegisteredWorkspaces()).not.toContain('foreign-workspace-guid');

    await graphWorker.stop();
  });

  it('Test G5: options.workspaceIds restricts GraphExtractionWorker registration', async () => {
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;

    const graphWorker = new GraphExtractionWorker();
    await graphWorker.start({
      forceLiveBullMQ: true,
      workspaceIds: ['ws-isolated-custom'],
    });

    expect(graphWorker.getRegisteredWorkspaces()).toEqual(['ws-isolated-custom']);
    expect(graphWorker.getRestrictedWorkspaces()).toEqual(['ws-isolated-custom']);
    expect(graphWorker.isDiscoveryTimerActive()).toBe(false);

    await graphWorker.stop();
  });

  it('Test G6: In unrestricted mode, GraphExtractionWorker discovers database workspaces and enables timer', async () => {
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    process.env.WORKER_TYPE = 'cloud';

    const graphWorker = new GraphExtractionWorker();
    await graphWorker.start({ forceLiveBullMQ: true, enableDiscoveryTimer: true });

    const registered = graphWorker.getRegisteredWorkspaces();
    expect(registered).toContain('ws-alpha');
    expect(registered).toContain('ws-beta');
    expect(registered).toContain('ws-gamma');
    expect(graphWorker.isDiscoveryTimerActive()).toBe(true);

    await graphWorker.stop();
    expect(graphWorker.isDiscoveryTimerActive()).toBe(false);
  });

  it(
    'Test G7: End-to-end WorkerService with concrete GraphExtractionWorker preserves mutual single-workspace isolation',
    async () => {
      const targetWorkspace = '374f2a69-0192-451a-868f-ad5bd1afd978';
    process.env.AUTHORIZED_WORKSPACE_ID = targetWorkspace;

    const realGraphWorker = new GraphExtractionWorker();
    const mockRecoveryService = {
      start: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
    } as any;
    const mockReconciliationService = {
      executeStartupReconciliation: vi.fn().mockResolvedValue({
        locked: true,
        reconciledCount: 0,
        adoptedReceiptCount: 0,
        exhaustedRecoveredCount: 0,
        untrustedRecoveredCount: 0,
        presenceRecoveredCount: 0,
        ceilingReachedCount: 0,
        errors: [],
      }),
      start: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
    } as any;
    const mockHeartbeatService = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      recordJobActivity: vi.fn(),
    } as any;

    const worker = new WorkerService(
      undefined,
      realGraphWorker,
      mockRecoveryService,
      mockReconciliationService,
      mockHeartbeatService,
    );

    await worker.start({ forceLiveBullMQ: true });

    // Both document worker and graph worker must register strictly targetWorkspace
    expect(worker.getRegisteredWorkspaces()).toEqual([targetWorkspace]);
    expect(realGraphWorker.getRegisteredWorkspaces()).toEqual([targetWorkspace]);
    expect(realGraphWorker.getRestrictedWorkspaces()).toEqual([targetWorkspace]);
    expect(worker.isDiscoveryTimerActive()).toBe(false);
    expect(realGraphWorker.isDiscoveryTimerActive()).toBe(false);

    // Verify all created BullMQ queues strictly belong to targetWorkspace
    const docQueues = worker.getRegisteredQueues();
    const graphQueues = realGraphWorker.getRegisteredQueues();
    expect(docQueues.length).toBeGreaterThan(0);
    expect(graphQueues.length).toBeGreaterThan(0);

    for (const q of docQueues) {
      expect(q).toContain(targetWorkspace);
      expect(q).not.toContain('ws-alpha');
      expect(q).not.toContain('ws-beta');
      expect(q).not.toContain('ws-gamma');
    }
    for (const q of graphQueues) {
      expect(q).toContain(targetWorkspace);
      expect(q).not.toContain('ws-alpha');
      expect(q).not.toContain('ws-beta');
      expect(q).not.toContain('ws-gamma');
    }

    await worker.stop();
  }, 60000);
});
