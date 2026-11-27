import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { DocumentStorageProvider, EmbeddingProvider, ProcessDocumentJobPayload } from '@mindvault/shared';
import { DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS, getDocumentQueueName, toBullQueueName } from '@mindvault/shared';
import {
  DocumentIngestionPipeline,
  type IngestionDatabaseService,
} from '../pipeline.js';
import { LeaseLostError, MaxRerouteHopsError } from '../errors.js';
import { UnrecoverableError } from 'bullmq';
import {
  BULLMQ_LOCK_DURATION_MS,
  BULLMQ_MAX_STALLED_COUNT,
  BULLMQ_STALLED_INTERVAL_MS,
} from '../../../lib/ingestion-lease.js';

const capturedWorkerInstances: Array<{
  queueName: string;
  processor: any;
  options: any;
  handlers: Record<string, Array<(...args: any[]) => void>>;
  emit: (event: string, ...args: any[]) => void;
}> = [];

vi.mock('bullmq', async () => {
  const actual = await vi.importActual<typeof import('bullmq')>('bullmq');
  return {
    ...actual,
    Worker: class MockBullWorker {
      public queueName: string;
      public processor: any;
      public options: any;
      public handlers: Record<string, Array<(...args: any[]) => void>> = {};

      constructor(queueName: string, processor: any, options: any) {
        this.queueName = queueName;
        this.processor = processor;
        this.options = options;
        capturedWorkerInstances.push(this as any);
      }

      on(event: string, handler: (...args: any[]) => void) {
        if (!this.handlers[event]) this.handlers[event] = [];
        this.handlers[event].push(handler);
        return this;
      }

      emit(event: string, ...args: any[]) {
        for (const h of this.handlers[event] ?? []) {
          h(...args);
        }
      }

      async pause() {}
      async close() {}
    },
  };
});

import { WorkerService, deferBullMQJobAtomically, isBullMQDelayedError } from '../../../worker.js';

describe('Phase A — Worker Wiring, DB-First Rerouting Guards, & Storage Compensation', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    capturedWorkerInstances.length = 0;
    process.env = { ...originalEnv, NODE_ENV: 'test', WORKER_TYPE: 'cloud' };
    delete process.env.AUTHORIZED_WORKSPACE_ID;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('14. WorkerService configures 90s lockDuration, 30s stalledInterval, maxStalledCount=3, and wires locksRenewed/lockRenewalFailed events to active job callbacks', async () => {
    const mockGraphWorker: any = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      registerWorkspace: vi.fn().mockResolvedValue(undefined),
      getRegisteredQueues: vi.fn().mockReturnValue([]),
      getRegisteredWorkspaces: vi.fn().mockReturnValue([]),
      getBullWorkers: vi.fn().mockReturnValue([]),
      discoverWorkspaces: vi.fn().mockResolvedValue(undefined),
    };
    const mockRecovery: any = { start: vi.fn(), stop: vi.fn().mockResolvedValue(undefined) };
    const mockReconcile: any = {
      start: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
      runStartupReconciliation: vi.fn().mockResolvedValue({}),
    };
    const mockHeartbeat: any = {
      start: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
      recordJobActivity: vi.fn(),
    };

    const workerService = new WorkerService(
      undefined,
      mockGraphWorker,
      mockRecovery,
      mockReconcile,
      mockHeartbeat,
    );

    const processSpy = vi.fn().mockImplementation(async (_payload, opts) => {
      const renewedFn = vi.fn();
      const failedFn = vi.fn();
      const unregister = opts.jobContext.registerLockCallbacks({
        onLockRenewed: renewedFn,
        onLockRenewalFailed: failedFn,
      });

      const wInst = capturedWorkerInstances[0];
      wInst.emit('locksRenewed', { count: 1, jobIds: ['proc_wire_1'] });
      wInst.emit('lockRenewalFailed', ['proc_wire_1']);

      expect(renewedFn).toHaveBeenCalledTimes(1);
      expect(failedFn).toHaveBeenCalledTimes(1);
      unregister();
    });

    (workerService as any).pipeline = { processDocument: processSpy };
    (workerService as any).forceLiveBullMQ = true;
    (workerService as any).workerOptions = {
      concurrency: 1,
      connection: {},
      lockDuration: BULLMQ_LOCK_DURATION_MS,
      stalledInterval: BULLMQ_STALLED_INTERVAL_MS,
      maxStalledCount: BULLMQ_MAX_STALLED_COUNT,
    };

    await workerService.registerWorkspace('ws-wire-1');

    expect(capturedWorkerInstances.length).toBe(1);
    const wInst = capturedWorkerInstances[0];
    expect(wInst.options.lockDuration).toBe(90_000);
    expect(wInst.options.stalledInterval).toBe(30_000);
    expect(wInst.options.maxStalledCount).toBe(3);
    expect(wInst.handlers.locksRenewed?.length).toBeGreaterThan(0);
    expect(wInst.handlers.lockRenewalFailed?.length).toBeGreaterThan(0);

    await wInst.processor(
      {
        id: 'proc_wire_1',
        queueName: toBullQueueName(getDocumentQueueName('ws-wire-1', 'cloud')),
        data: { documentId: 'doc-w-1', workspaceId: 'ws-wire-1', userId: 'u1', capability: 'cloud' },
        attemptsMade: 1,
        opts: { attempts: 3 },
        processedOn: Date.now(),
      },
      'lock-tok-1',
    );

    expect(processSpy).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc-w-1' }),
      expect.objectContaining({
        jobContext: expect.objectContaining({
          jobId: 'proc_wire_1',
          token: 'lock-tok-1',
          attemptsMade: 1,
          maxAttempts: 3,
          lockDurationMs: 90_000,
        }),
      }),
    );

    await workerService.stop('SIGTERM');
  });

  it('15. DB-first reroute exits on DELETING/COMPLETED, defers on active DB lease, cleans stale terminal target jobs, aligns retention, and enforces 1-hop & self-queue bounds', async () => {
    process.env.WORKER_TYPE = 'cloud';

    const createDbWithSnapshot = (snap: any): IngestionDatabaseService => ({
      findDocumentById: vi.fn(),
      updateDocument: vi.fn(),
      createDocumentChunks: vi.fn(),
      findDocumentByIdAndWorkspace: vi.fn().mockResolvedValue(snap),
      claimDocumentIngestionAttempt: vi.fn(),
    });

    const storage: DocumentStorageProvider = {
      exists: vi.fn(),
      read: vi.fn(),
      save: vi.fn(),
      delete: vi.fn(),
    };
    const embeddings: EmbeddingProvider = {
      modelName: 'gemini-embedding-001',
      dimension: 3,
      generateEmbedding: vi.fn(),
      generateEmbeddings: vi.fn(),
    };

    const localPayload: ProcessDocumentJobPayload = {
      documentId: 'doc-rr-1',
      workspaceId: 'ws-rr-1',
      userId: 'u1',
      capability: 'local',
      requiresLocal: true,
    };

    // 15a. DELETING exits cleanly without calling reroute queue
    const addSpyDeleting = vi.fn();
    const pipelineDeleting = new DocumentIngestionPipeline(
      storage,
      embeddings,
      createDbWithSnapshot({
        id: 'doc-rr-1',
        workspaceId: 'ws-rr-1',
        status: 'DELETING',
        storageKey: 'k',
        extension: '.txt',
        mimeType: 'text/plain',
        checksum: 'c',
        metadata: {},
        isLeaseActive: false,
        activeOwner: null,
        remainingLeaseMs: 0,
        leaseGeneration: 0,
      }),
    );
    const resDel = await pipelineDeleting.processDocument(localPayload, {
      rerouteQueueOverride: { add: addSpyDeleting },
    });
    expect(resDel).toEqual({ status: 'cancelled_deleted' });
    expect(addSpyDeleting).not.toHaveBeenCalled();

    // 15b. COMPLETED exits idempotently without calling reroute queue
    const addSpyCompleted = vi.fn();
    const pipelineCompleted = new DocumentIngestionPipeline(
      storage,
      embeddings,
      createDbWithSnapshot({
        id: 'doc-rr-1',
        workspaceId: 'ws-rr-1',
        status: 'COMPLETED',
        storageKey: 'k',
        extension: '.txt',
        mimeType: 'text/plain',
        checksum: 'c',
        metadata: {},
        isLeaseActive: false,
        activeOwner: null,
        remainingLeaseMs: 0,
        leaseGeneration: 1,
      }),
    );
    const resComp = await pipelineCompleted.processDocument(localPayload, {
      rerouteQueueOverride: { add: addSpyCompleted },
    });
    expect(resComp).toEqual({ status: 'already_completed' });
    expect(addSpyCompleted).not.toHaveBeenCalled();

    // 15c. Active DB lease defers instead of double-enqueueing
    const addSpyActiveLease = vi.fn();
    const mockJob: any = {
      id: 'proc_doc-rr-1',
      data: { ...localPayload },
      delay: 0,
      backend: { moveToDelayed: vi.fn().mockResolvedValue(undefined) },
    };
    const pipelineActiveLease = new DocumentIngestionPipeline(
      storage,
      embeddings,
      createDbWithSnapshot({
        id: 'doc-rr-1',
        workspaceId: 'ws-rr-1',
        status: 'PROCESSING',
        storageKey: 'k',
        extension: '.txt',
        mimeType: 'text/plain',
        checksum: 'c',
        metadata: {},
        isLeaseActive: true,
        activeOwner: { workspaceId: 'ws-rr-1', queueName: 'other-q', jobId: 'other-job' },
        remainingLeaseMs: 25_000,
        leaseGeneration: 1,
      }),
    );
    let caughtActiveLease: unknown;
    try {
      await pipelineActiveLease.processDocument(localPayload, {
        rerouteQueueOverride: { add: addSpyActiveLease },
        jobContext: {
          jobId: 'proc_doc-rr-1',
          queueName: 'doc_ingest--ws-rr-1--cloud',
          token: 'tok-rr',
          attemptsMade: 0,
          maxAttempts: 3,
          deferJob: async (d, u) => deferBullMQJobAtomically(mockJob, 'tok-rr', d, u),
        },
      });
    } catch (e) {
      caughtActiveLease = e;
    }
    expect(isBullMQDelayedError(caughtActiveLease)).toBe(true);
    expect(addSpyActiveLease).not.toHaveBeenCalled();

    // 15d. Stale terminal failed target job is removed and re-added with aligned retention & _rerouteCount=1
    let addedPayload: any = null;
    let removed = false;
    const removeSpy = vi.fn().mockResolvedValue(undefined);
    const rerouteQueue = {
      getJob: vi.fn(async () => {
        if (addedPayload) {
          return {
            getState: vi.fn().mockResolvedValue('waiting'),
            data: addedPayload,
            remove: removeSpy,
          };
        }
        if (removed) {
          return null;
        }
        return {
          getState: vi.fn().mockResolvedValue('failed'),
          remove: vi.fn(async () => {
            removed = true;
            return removeSpy();
          }),
        };
      }),
      add: vi.fn(async (_name: string, payload: any) => {
        addedPayload = payload;
        return { id: 'proc_doc-rr-1' };
      }),
    };
    const pipelineReady = new DocumentIngestionPipeline(
      storage,
      embeddings,
      createDbWithSnapshot({
        id: 'doc-rr-1',
        workspaceId: 'ws-rr-1',
        status: 'QUEUED',
        storageKey: 'k',
        extension: '.txt',
        mimeType: 'text/plain',
        checksum: 'c',
        metadata: {},
        isLeaseActive: false,
        activeOwner: null,
        remainingLeaseMs: 0,
        leaseGeneration: 0,
      }),
    );
    const resOk = await pipelineReady.processDocument(localPayload, {
      rerouteQueueOverride: rerouteQueue,
    });
    expect(resOk).toEqual({ status: 'rerouted_to_local', targetWorkspaceId: 'ws-rr-1' });
    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(rerouteQueue.add).toHaveBeenCalledWith(
      'process-document',
      expect.objectContaining({
        documentId: 'doc-rr-1',
        capability: 'local',
        requiresLocal: true,
        _rerouteCount: 1,
      }),
      expect.objectContaining({
        jobId: 'proc_doc-rr-1',
        ...DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
        removeOnComplete: true,
        removeOnFail: false,
      }),
    );

    // 15e. Second hop (_rerouteCount=1) throws MaxRerouteHopsError; self-queue throws MaxRerouteHopsError
    await expect(
      pipelineReady.processDocument(
        { ...localPayload, _rerouteCount: 1 },
        { rerouteQueueOverride: rerouteQueue },
      ),
    ).rejects.toThrow(MaxRerouteHopsError);

    await expect(
      pipelineReady.processDocument(localPayload, {
        rerouteQueueOverride: rerouteQueue,
        jobContext: {
          jobId: 'proc_doc-rr-1',
          queueName: toBullQueueName(getDocumentQueueName('ws-rr-1', 'local')),
          attemptsMade: 0,
          maxAttempts: 3,
        },
      }),
    ).rejects.toThrow(MaxRerouteHopsError);
  });

  it('16. Storage caching performs pre-write DELETING bailout and post-write DELETING / LeaseLostError compensating storage.delete()', async () => {
    const rawBuf = Buffer.from('Cloud-uploaded payload for local cache bridge.\n'.repeat(5), 'utf8');
    const storage: DocumentStorageProvider = {
      exists: vi.fn().mockResolvedValue(false),
      read: vi.fn(),
      save: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    const embeddings: EmbeddingProvider = {
      modelName: 'gemini-embedding-001',
      dimension: 3,
      generateEmbedding: vi.fn(),
      generateEmbeddings: vi.fn().mockResolvedValue([]),
    };

    const makeBaseClaimedDb = (checkSequence: Array<{ exists: boolean; status: string | null; leaseValid: boolean }>): IngestionDatabaseService => {
      let idx = 0;
      const lease = {
        documentId: 'doc-st-1',
        workspaceId: 'ws-st-1',
        owner: { workspaceId: 'ws-st-1', queueName: 'doc_ingest--ws-st-1--local', jobId: 'proc_st_1' },
        attemptToken: 'tok-st-1',
        leaseGeneration: 1,
        leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
        ttlMs: 90_000,
      };
      return {
        findDocumentById: vi.fn(),
        updateDocument: vi.fn(),
        createDocumentChunks: vi.fn(),
        findDocumentByIdAndWorkspace: vi.fn(),
        claimDocumentIngestionAttempt: vi.fn().mockResolvedValue({
          kind: 'CLAIMED',
          lease,
          document: {
            id: 'doc-st-1',
            workspaceId: 'ws-st-1',
            status: 'PROCESSING',
            storageKey: 'ws-st-1/doc-st-1/file.txt',
            extension: '.txt',
            mimeType: 'text/plain',
            checksum: 'chk',
            metadata: { rawContentBase64: rawBuf.toString('base64') },
            isLeaseActive: true,
            activeOwner: lease.owner,
            remainingLeaseMs: 90_000,
            leaseGeneration: 1,
          },
        }),
        renewDocumentIngestionLease: vi.fn().mockResolvedValue({ renewed: true }),
        checkDocumentLeaseAndActiveStatus: vi.fn().mockImplementation(async () => {
          return checkSequence[Math.min(idx++, checkSequence.length - 1)];
        }),
        failDocumentIngestionAttempt: vi.fn(),
        releaseDocumentIngestionLease: vi.fn(),
      };
    };

    process.env.WORKER_TYPE = 'local';

    // Case A: Pre-write DELETING avoids storage.save completely
    const preDeletingDb = makeBaseClaimedDb([{ exists: true, status: 'DELETING', leaseValid: false }]);
    const pipelinePre = new DocumentIngestionPipeline(storage, embeddings, preDeletingDb);
    const resPre = await pipelinePre.processDocument(
      { documentId: 'doc-st-1', workspaceId: 'ws-st-1', userId: 'u1', capability: 'local', requiresLocal: true },
      { jobContext: { jobId: 'proc_st_1', queueName: 'doc_ingest--ws-st-1--local', attemptsMade: 0, maxAttempts: 3 } },
    );
    expect(resPre).toEqual({ status: 'cancelled_deleted' });
    expect(storage.save).not.toHaveBeenCalled();

    // Case B: Post-write DELETING triggers compensating storage.delete()
    const postDeletingDb = makeBaseClaimedDb([
      { exists: true, status: 'PROCESSING', leaseValid: true },
      { exists: true, status: 'DELETING', leaseValid: false },
    ]);
    const pipelinePostDel = new DocumentIngestionPipeline(storage, embeddings, postDeletingDb);
    const resPost = await pipelinePostDel.processDocument(
      { documentId: 'doc-st-1', workspaceId: 'ws-st-1', userId: 'u1', capability: 'local', requiresLocal: true },
      { jobContext: { jobId: 'proc_st_1', queueName: 'doc_ingest--ws-st-1--local', attemptsMade: 0, maxAttempts: 3 } },
    );
    expect(resPost).toEqual({ status: 'cancelled_deleted' });
    expect(storage.save).toHaveBeenCalledTimes(1);
    expect(storage.delete).toHaveBeenCalledWith('ws-st-1/doc-st-1/file.txt');

    // Case C: Post-write lease lost does NOT trigger storage.delete() and throws LeaseLostError
    (storage.delete as any).mockClear();
    const postLostDb = makeBaseClaimedDb([
      { exists: true, status: 'PROCESSING', leaseValid: true },
      { exists: true, status: 'PROCESSING', leaseValid: false },
    ]);
    const pipelinePostLost = new DocumentIngestionPipeline(storage, embeddings, postLostDb);
    await expect(
      pipelinePostLost.processDocument(
        { documentId: 'doc-st-1', workspaceId: 'ws-st-1', userId: 'u1', capability: 'local', requiresLocal: true },
        { jobContext: { jobId: 'proc_st_1', queueName: 'doc_ingest--ws-st-1--local', attemptsMade: 0, maxAttempts: 3 } },
      ),
    ).rejects.toThrow(LeaseLostError);
    expect(storage.delete).not.toHaveBeenCalled();
    expect(postLostDb.failDocumentIngestionAttempt).not.toHaveBeenCalled();

    // Case D: Post-write document removed triggers compensating storage.delete() and throws UnrecoverableError
    (storage.delete as any).mockClear();
    const postRemovedDb = makeBaseClaimedDb([
      { exists: true, status: 'PROCESSING', leaseValid: true },
      { exists: false, status: null, leaseValid: false },
    ]);
    const pipelinePostRemoved = new DocumentIngestionPipeline(storage, embeddings, postRemovedDb);
    await expect(
      pipelinePostRemoved.processDocument(
        { documentId: 'doc-st-1', workspaceId: 'ws-st-1', userId: 'u1', capability: 'local', requiresLocal: true },
        { jobContext: { jobId: 'proc_st_1', queueName: 'doc_ingest--ws-st-1--local', attemptsMade: 0, maxAttempts: 3 } },
      ),
    ).rejects.toThrow(UnrecoverableError);
    expect(storage.delete).toHaveBeenCalledWith('ws-st-1/doc-st-1/file.txt');

    // Case E: Post-write DB check error fails closed without deleting storage
    (storage.delete as any).mockClear();
    let checkCallCount = 0;
    const postDbErrorDb = makeBaseClaimedDb([]);
    postDbErrorDb.checkDocumentLeaseAndActiveStatus = vi.fn().mockImplementation(async () => {
      checkCallCount++;
      if (checkCallCount === 1) {
        return { exists: true, status: 'PROCESSING', leaseValid: true };
      }
      throw new Error('Database connection reset during post-write check');
    });
    const pipelinePostDbError = new DocumentIngestionPipeline(storage, embeddings, postDbErrorDb);
    await expect(
      pipelinePostDbError.processDocument(
        { documentId: 'doc-st-1', workspaceId: 'ws-st-1', userId: 'u1', capability: 'local', requiresLocal: true },
        { jobContext: { jobId: 'proc_st_1', queueName: 'doc_ingest--ws-st-1--local', attemptsMade: 0, maxAttempts: 3 } },
      ),
    ).rejects.toThrow('Database connection reset during post-write check');
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('17. Storage compensation concurrency regression: Stale Worker A losing lease must never delete shared storageKey written/owned by Worker B', async () => {
    process.env.WORKER_TYPE = 'local';

    // Step 1: Storage initially has no object
    const storageMap = new Map<string, Buffer>();
    const storageDeleteSpy = vi.fn().mockImplementation(async (key: string) => {
      storageMap.delete(key);
    });
    const storageSaveSpy = vi.fn().mockImplementation(async (key: string, data: Buffer) => {
      storageMap.set(key, data);
    });
    const storageReadSpy = vi.fn().mockImplementation(async (key: string) => {
      const data = storageMap.get(key);
      if (!data) throw new Error('Object not found in storage');
      return data;
    });
    const storageExistsSpy = vi.fn().mockImplementation(async (key: string) => {
      return storageMap.has(key);
    });

    const sharedStorage: DocumentStorageProvider = {
      exists: storageExistsSpy,
      read: storageReadSpy,
      save: storageSaveSpy,
      delete: storageDeleteSpy,
    };

    const embeddings: EmbeddingProvider = {
      modelName: 'gemini-embedding-001',
      dimension: 3,
      generateEmbedding: vi.fn(),
      generateEmbeddings: vi.fn().mockResolvedValue([]),
    };

    const sharedStorageKey = 'ws-race-1/doc-race-1/file.txt';
    const workerAContent = Buffer.from('Worker A initial content\n'.repeat(3), 'utf8');
    const workerBValidContent = Buffer.from('Worker B valid content\n'.repeat(3), 'utf8');

    // Verify Step 1: Storage initially has no object
    expect(await sharedStorage.exists(sharedStorageKey)).toBe(false);

    // Setup Worker A DB mocks
    const leaseA = {
      documentId: 'doc-race-1',
      workspaceId: 'ws-race-1',
      owner: { workspaceId: 'ws-race-1', queueName: 'doc_ingest--ws-race-1--local', jobId: 'proc_worker_a' },
      attemptToken: 'tok-worker-a',
      leaseGeneration: 1,
      leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
      ttlMs: 90_000,
    };

    const dbAUpdateStageSpy = vi.fn();
    const dbACreateChunksSpy = vi.fn();
    const dbAFailAttemptSpy = vi.fn();

    let workerAPostWriteExecuted = false;

    const dbA: IngestionDatabaseService = {
      findDocumentById: vi.fn(),
      updateDocument: vi.fn(),
      createDocumentChunks: dbACreateChunksSpy,
      findDocumentByIdAndWorkspace: vi.fn(),
      claimDocumentIngestionAttempt: vi.fn().mockResolvedValue({
        kind: 'CLAIMED',
        lease: leaseA,
        document: {
          id: 'doc-race-1',
          workspaceId: 'ws-race-1',
          status: 'PROCESSING',
          storageKey: sharedStorageKey,
          extension: '.txt',
          mimeType: 'text/plain',
          checksum: 'chk-a',
          metadata: { rawContentBase64: workerAContent.toString('base64') },
          isLeaseActive: true,
          activeOwner: leaseA.owner,
          remainingLeaseMs: 90_000,
          leaseGeneration: 1,
        },
      }),
      renewDocumentIngestionLease: vi.fn().mockResolvedValue({ renewed: true }),
      checkDocumentLeaseAndActiveStatus: vi.fn()
        // Pre-write check for Worker A succeeds
        .mockResolvedValueOnce({ exists: true, status: 'PROCESSING', leaseValid: true })
        // Step 3 & 4: Worker A's post-write check runs with leaseValid: false.
        // Before A can compensate, Worker B writes valid new content to the SAME doc.storageKey.
        .mockImplementationOnce(async () => {
          workerAPostWriteExecuted = true;
          // Step 4: Worker B writes valid new content to the SAME doc.storageKey
          await sharedStorage.save(sharedStorageKey, workerBValidContent);
          // Return post-write check: doc exists, is PROCESSING, but Worker A lost its lease
          return { exists: true, status: 'PROCESSING', leaseValid: false };
        }),
      failDocumentIngestionAttempt: dbAFailAttemptSpy,
      releaseDocumentIngestionLease: vi.fn(),
      updateDocumentIngestionStage: dbAUpdateStageSpy,
    };

    const pipelineWorkerA = new DocumentIngestionPipeline(sharedStorage, embeddings, dbA);

    // Step 2 & 5: Worker A executes processDocument
    // Step 9: Assert Worker A rejects with LeaseLostError
    await expect(
      pipelineWorkerA.processDocument(
        {
          documentId: 'doc-race-1',
          workspaceId: 'ws-race-1',
          userId: 'u1',
          capability: 'local',
          requiresLocal: true,
        },
        {
          jobContext: {
            jobId: 'proc_worker_a',
            queueName: 'doc_ingest--ws-race-1--local',
            attemptsMade: 0,
            maxAttempts: 3,
          },
        },
      ),
    ).rejects.toThrow(LeaseLostError);

    // Verify post-write check ran
    expect(workerAPostWriteExecuted).toBe(true);

    // Step 6: Assert B's object is still present in storage
    expect(await sharedStorage.exists(sharedStorageKey)).toBe(true);

    // Step 7: Assert storage.read(doc.storageKey) equals B's exact content
    const actualStoredContent = await sharedStorage.read(sharedStorageKey);
    expect(actualStoredContent.toString('utf8')).toBe(workerBValidContent.toString('utf8'));

    // Step 8: Assert Worker A did not call storage.delete
    expect(storageDeleteSpy).not.toHaveBeenCalled();

    // Step 9 verification: Worker A must not proceed to extraction/chunking/completion or mark terminal failure
    expect(dbAUpdateStageSpy).not.toHaveBeenCalled();
    expect(dbACreateChunksSpy).not.toHaveBeenCalled();
    expect(dbAFailAttemptSpy).not.toHaveBeenCalled();
  });
});
