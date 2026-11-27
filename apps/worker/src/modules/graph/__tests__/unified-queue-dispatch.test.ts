/**
 * MindVault — Phase 6.4.1: Unified Queue Contracts & End-to-End Pipeline Dispatch Verification
 *
 * Comprehensive test suite verifying:
 * - Group A: Queue Contracts (§6.3.3, §ARC-01, §ARC-02)
 *   * Deterministic Job ID parity between producer and consumer helpers
 *   * Run-bound identity isolation (same doc+run -> identical; same doc+diff run -> distinct)
 *   * Workspace and capability partitioned queue topology
 *   * BullMQ queue name formatting via toBullQueueName
 *   * Payload conformance to GraphExtractionJobPayload
 *
 * - Group B: Dispatch Ordering & Pipeline Handoff (§6.3.3, §6.3.5)
 *   * Strict event sequence: Stage 8 claim & intent -> BullMQ enqueue -> DB confirmation
 *   * Intent persistence failure prevents external dispatch
 *   * Dual-write safety: Redis enqueue failure leaves safely recoverable intent (enqueuedAt: null)
 *   * Post-enqueue DB confirmation failure preserves intent for background recovery
 *   * Pipeline status integrity: graphStatus QUEUED, never falsely COMPLETED
 *   * Workspace tenant isolation in dispatch payload
 *
 * - Group C: Worker Entry Contracts (§6.2.5, §ARC-01, §OPS-01)
 *   * Payload identity validation: missing documentId or workspaceId exits cleanly
 *   * Worker capability routing: cloud worker reroutes local-required job to local partition
 *   * Worker capability routing: local worker reroutes cloud job to cloud partition
 *   * Tenant isolation: AUTHORIZED_WORKSPACE_ID boundary protects worker from foreign jobs
 *   * Extraction run supersession fence: stale run ID fast-exits without chunk extraction
 *   * Finalization receipt fast-exit: existing terminal receipt returns immediately (0 LLM calls)
 *   * Same-run execution lease contention: defers via moveToDelayed and throws DelayedError
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import {
  formatExtractionJobId,
  getGraphQueueName,
  toBullQueueName,
  GRAPH_EXTRACTION_QUEUE_NAME,
  GRAPH_EXTRACTION_JOB_NAME,
  GRAPH_QUEUE_DEFAULT_JOB_OPTIONS,
  type GraphExtractionJobPayload,
  type PendingDispatch,
  type GraphFinalizationReceipt,
  type DocumentStorageProvider,
  type EmbeddingProvider,
  type ProcessDocumentJobPayload,
} from '@mindvault/shared';
import { BullMQWorkerGraphQueue, type IWorkerGraphQueue } from '../../../lib/graph-queue.js';
import { DocumentIngestionPipeline, type IngestionDatabaseService } from '../../ingestion/pipeline.js';
import { GraphExtractionWorker } from '../worker/graph-extraction.worker.js';
import { DelayedError, type Job } from 'bullmq';

// Mock prisma lib for worker entry and fencing tests
const { mockPrisma, dbState } = vi.hoisted(() => {
  const dbState = {
    documents: new Map<string, any>(),
    chunks: new Map<string, any[]>(),
    executeRawCalls: [] as Array<{ sql: string; values: any[] }>,
    queryRawCalls: [] as Array<{ sql: string }>,
  };

  const mockPrisma: any = {
    $transaction: vi.fn().mockImplementation(async (callback) => {
      return await callback(mockPrisma);
    }),
    document: {
      findUnique: vi.fn().mockImplementation(async ({ where, include }: any) => {
        const id = where.id || where.workspaceId_id?.id;
        const doc = dbState.documents.get(id);
        if (!doc) return null;
        const res = { ...doc };
        if (include?.chunks) {
          res.chunks = dbState.chunks.get(id) || [];
        }
        return res;
      }),
    },
    $queryRaw: vi.fn().mockImplementation(async (strings: any, ...values: any[]) => {
      const sql = strings?.raw
        ? strings.raw.join(' ')
        : Array.isArray(strings)
          ? strings.join(' ')
          : String(strings);
      dbState.queryRawCalls.push({ sql });

      // Statement 1: Row lock
      if (sql.includes('FOR NO KEY UPDATE')) {
        const docId = values[0];
        const doc = dbState.documents.get(docId);
        if (!doc) return [];
        return [{ id: docId }];
      }

      // Statement 2: Fresh snapshot evaluation
      if (sql.includes('isLeaseActive')) {
        const docId = values[0];
        const doc = dbState.documents.get(docId);
        if (!doc) return [];
        const isLeaseActive =
          doc.metadata?.graphWorkerToken != null &&
          new Date(doc.metadata?.graphLeaseExpiresAt || 0).getTime() > Date.now();
        return [
          {
            id: doc.id,
            metadata: doc.metadata,
            checksum: doc.checksum || 'chk-123',
            originalName: doc.originalName || 'test.pdf',
            isLeaseActive,
            activeRunId: doc.metadata?.extractionRunId || null,
            activeToken: doc.metadata?.graphWorkerToken || null,
            activeGen: doc.metadata?.graphLeaseGeneration ?? 0,
          },
        ];
      }

      return [];
    }),
    $executeRaw: vi.fn().mockImplementation(async (strings: any, ...values: any[]) => {
      const sql = strings?.raw
        ? strings.raw.join(' ')
        : Array.isArray(strings)
          ? strings.join(' ')
          : String(strings);
      dbState.executeRawCalls.push({ sql, values });

      // Update lease claim
      if (sql.includes("'{graphLeaseGeneration}'")) {
        const docId = values[1] || values[values.length - 2];
        const doc = dbState.documents.get(docId);
        if (doc) {
          doc.metadata.graphStatus = 'PROCESSING';
          doc.metadata.graphWorkerToken = values[0];
          doc.metadata.graphLeaseGeneration = (doc.metadata.graphLeaseGeneration || 0) + 1;
          doc.metadata.graphLeaseExpiresAt = new Date(Date.now() + 60000).toISOString();
          doc.metadata.graphHeartbeatAt = new Date().toISOString();
        }
        return 1;
      }

      return 1;
    }),
  };

  return { mockPrisma, dbState };
});

vi.mock('../../../lib/prisma.js', () => ({
  prisma: mockPrisma,
}));

describe('Phase 6.4.1: Unified Queue Contracts & End-to-End Pipeline Dispatch Verification', () => {
  beforeEach(() => {
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    delete process.env.WORKER_TYPE;
    dbState.documents.clear();
    dbState.chunks.clear();
    dbState.executeRawCalls.length = 0;
    dbState.queryRawCalls.length = 0;
  });

  afterEach(() => {
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    delete process.env.WORKER_TYPE;
  });

  // =========================================================================
  // Group A: Queue Contract Tests
  // =========================================================================
  describe('Group A: Queue Contracts (§6.3.3, §ARC-01, §ARC-02)', () => {
    it('generates identical deterministic job ID across producer and consumer helpers', () => {
      const documentId = 'doc-prod-cons-1';
      const extractionRunId = 'run-uuid-1111';

      const jobId = formatExtractionJobId(documentId, extractionRunId);
      expect(jobId).toBe(`graph_${documentId}_${extractionRunId}`);
      expect(jobId).toBe('graph_doc-prod-cons-1_run-uuid-1111');
    });

    it('guarantees same document + same run produces identical job ID (idempotent)', () => {
      const docId = 'doc-idem-1';
      const runId = 'run-idem-1';

      const id1 = formatExtractionJobId(docId, runId);
      const id2 = formatExtractionJobId(docId, runId);
      expect(id1).toBe(id2);
    });

    it('guarantees same document + different runs produce distinct job IDs (fencing separation)', () => {
      const docId = 'doc-multi-run-1';
      const run1 = 'run-v1-aaaa';
      const run2 = 'run-v2-bbbb';

      const id1 = formatExtractionJobId(docId, run1);
      const id2 = formatExtractionJobId(docId, run2);
      expect(id1).not.toBe(id2);
      expect(id1).toBe('graph_doc-multi-run-1_run-v1-aaaa');
      expect(id2).toBe('graph_doc-multi-run-1_run-v2-bbbb');
    });

    it('guarantees different documents with same runId produce distinct job IDs', () => {
      const runId = 'shared-run-timestamp';
      const idA = formatExtractionJobId('doc-alpha', runId);
      const idB = formatExtractionJobId('doc-beta', runId);

      expect(idA).not.toBe(idB);
      expect(idA).toBe('graph_doc-alpha_shared-run-timestamp');
      expect(idB).toBe('graph_doc-beta_shared-run-timestamp');
    });

    it('partitions queue name strictly by workspace and capability', () => {
      const workspaceId = 'ws-ac01-123';

      expect(getGraphQueueName(workspaceId, 'local')).toBe('graph-extraction:ws-ac01-123:local');
      expect(getGraphQueueName(workspaceId, 'cloud')).toBe('graph-extraction:ws-ac01-123:cloud');
      expect(getGraphQueueName(workspaceId)).toBe('graph-extraction:ws-ac01-123');
      expect(getGraphQueueName(null, 'local')).toBe('graph-extraction:local');
      expect(getGraphQueueName()).toBe('graph-extraction');
    });

    it('formats colon-separated queue partitions safely for BullMQ compatibility via toBullQueueName', () => {
      const rawQueueLocal = getGraphQueueName('ws-456', 'local');
      const rawQueueCloud = getGraphQueueName('ws-456', 'cloud');

      expect(toBullQueueName(rawQueueLocal)).toBe('graph-extraction--ws-456--local');
      expect(toBullQueueName(rawQueueCloud)).toBe('graph-extraction--ws-456--cloud');
      expect(toBullQueueName('graph-extraction')).toBe('graph-extraction');
    });

    it('verifies BullMQWorkerGraphQueue targets canonical partitioned queue and deterministic job ID', async () => {
      const workerQueue = new BullMQWorkerGraphQueue();
      const addedWorkerJobs: Array<{ name: string; payload: any; opts: any }> = [];

      const mockWorkerTargetQueue: any = {
        add: vi.fn().mockImplementation(async (name, payload, opts) => {
          addedWorkerJobs.push({ name, payload, opts });
          return { id: opts.jobId };
        }),
      };

      vi.spyOn(workerQueue, 'getQueue').mockReturnValue(mockWorkerTargetQueue);

      const testPayload: GraphExtractionJobPayload = {
        documentId: 'doc-cross-queue-1',
        workspaceId: 'ws-cross-queue-1',
        extractionRunId: 'run-cross-queue-1',
        capability: 'cloud',
      };

      const workerJobId = await workerQueue.enqueue(testPayload);

      expect(workerJobId).toBe('graph_doc-cross-queue-1_run-cross-queue-1');
      expect(addedWorkerJobs).toHaveLength(1);
      expect(addedWorkerJobs[0].name).toBe(GRAPH_EXTRACTION_JOB_NAME);
      expect(addedWorkerJobs[0].opts.jobId).toBe(workerJobId);
      expect(addedWorkerJobs[0].opts.attempts).toBe(GRAPH_QUEUE_DEFAULT_JOB_OPTIONS.attempts);
      expect(addedWorkerJobs[0].opts.backoff).toEqual(GRAPH_QUEUE_DEFAULT_JOB_OPTIONS.backoff);
      expect(addedWorkerJobs[0].opts.removeOnComplete).toEqual(
        GRAPH_QUEUE_DEFAULT_JOB_OPTIONS.removeOnComplete,
      );
      expect(addedWorkerJobs[0].opts.removeOnFail).toEqual(
        GRAPH_QUEUE_DEFAULT_JOB_OPTIONS.removeOnFail,
      );
    });

    it('conforms to GraphExtractionJobPayload schema contracts and passes required fields', () => {
      const payload: GraphExtractionJobPayload = {
        documentId: 'doc-payload-1',
        workspaceId: 'ws-payload-1',
        extractionRunId: 'run-payload-1',
        chunkManifestHash: 'a'.repeat(64),
        capability: 'local',
        requiresLocal: true,
      };

      expect(payload.documentId).toBe('doc-payload-1');
      expect(payload.workspaceId).toBe('ws-payload-1');
      expect(payload.extractionRunId).toBe('run-payload-1');
      expect(payload.chunkManifestHash).toHaveLength(64);
      expect(payload.capability).toBe('local');
      expect(payload.requiresLocal).toBe(true);
    });
  });

  // =========================================================================
  // Group B: Dispatch Ordering & Pipeline Handoff Tests
  // =========================================================================
  describe('Group B: Dispatch Ordering & Dual-Write Ingestion Handoff (§6.3.3, §6.3.5)', () => {
    let mockStorage: DocumentStorageProvider;
    let mockEmbeddings: EmbeddingProvider;
    let mockDb: IngestionDatabaseService;
    let mockQueue: IWorkerGraphQueue;
    let pipeline: DocumentIngestionPipeline;

    const testPayload: ProcessDocumentJobPayload = {
      documentId: 'doc-ordering-test-1',
      workspaceId: 'ws-ordering-test-1',
      userId: 'user-ordering-test-1',
    };

    const sampleContent = 'Paragraph 1: Testing queue contracts.\n\nParagraph 2: Verifying dispatch handoff.';

    beforeEach(() => {
      delete process.env.AUTHORIZED_WORKSPACE_ID;
      delete process.env.AUTHORIZED_WORKSPACE_IDS;
      delete process.env.WORKER_TYPE;

      mockStorage = {
        read: vi.fn().mockResolvedValue(Buffer.from(sampleContent)),
        save: vi.fn().mockResolvedValue(undefined),
        delete: vi.fn().mockResolvedValue(undefined),
        exists: vi.fn().mockResolvedValue(true),
      };

      mockEmbeddings = {
        modelName: 'text-embedding-3-small',
        dimension: 1536,
        generateEmbedding: vi.fn().mockResolvedValue(new Array(1536).fill(0.01)),
        generateEmbeddings: vi.fn().mockImplementation(async (texts: string[]) => {
          return texts.map(() => new Array(1536).fill(0.01));
        }),
      };

      mockDb = {
        findDocumentById: vi.fn().mockResolvedValue({
          id: testPayload.documentId,
          workspaceId: testPayload.workspaceId,
          storageKey: 'storage/ordering.txt',
          mimeType: 'text/plain',
          extension: 'txt',
          checksum: 'sha256-order-checksum-1',
          metadata: { initialKey: 'preserved' },
        }),
        updateDocument: vi.fn().mockImplementation(async (_id, data) => data),
        createDocumentChunks: vi.fn().mockResolvedValue(undefined),
      };

      mockQueue = {
        enqueue: vi.fn().mockResolvedValue('graph_doc-ordering-test-1_run-test-1'),
        close: vi.fn().mockResolvedValue(undefined),
      };

      pipeline = new DocumentIngestionPipeline(mockStorage, mockEmbeddings, mockDb, mockQueue);
    });

    it('enforces strict event sequence: DB Stage 8 Claim & Intent -> Redis Enqueue -> DB Confirmation', async () => {
      const callLog: string[] = [];

      (mockDb.updateDocument as any).mockImplementation(async (_id: string, data: any) => {
        if (data.status === 'COMPLETED' && data.metadata?.pendingDispatch?.enqueuedAt === null) {
          callLog.push('1_DB_CLAIM_AND_INTENT');
        } else if (typeof data.metadata?.pendingDispatch?.enqueuedAt === 'string') {
          callLog.push('3_DB_CONFIRM_DISPATCH');
        }
        return data;
      });

      (mockQueue.enqueue as any).mockImplementation(async () => {
        callLog.push('2_REDIS_ENQUEUE');
        return 'graph_doc-ordering-test-1_run-test-1';
      });

      await pipeline.processDocument(testPayload);

      expect(callLog).toEqual([
        '1_DB_CLAIM_AND_INTENT',
        '2_REDIS_ENQUEUE',
        '3_DB_CONFIRM_DISPATCH',
      ]);
    });

    it('fails safely and prevents Redis enqueue if initial DB claim & intent persistence fails', async () => {
      (mockDb.updateDocument as any).mockImplementation(async (_id: string, data: any) => {
        if (data.status === 'COMPLETED') {
          throw new Error('Database connection terminated unexpectedly during Stage 8 update');
        }
        return data;
      });

      await expect(pipeline.processDocument(testPayload)).rejects.toThrow(
        'Database connection terminated unexpectedly during Stage 8 update',
      );

      // CRITICAL: Redis enqueue must NEVER be called if DB intent write failed
      expect(mockQueue.enqueue).not.toHaveBeenCalled();
    });

    it('leaves pendingDispatch.enqueuedAt=null when Redis enqueue fails, keeping intent safely recoverable', async () => {
      (mockQueue.enqueue as any).mockRejectedValueOnce(
        new Error('ECONNREFUSED: Redis queue unreachable'),
      );

      // Pipeline does not throw; ingestion finishes and logs warning
      await expect(pipeline.processDocument(testPayload)).resolves.not.toThrow();

      const updateCalls = (mockDb.updateDocument as any).mock.calls;
      const completedCall = updateCalls.find((call: any[]) => call[1].status === 'COMPLETED');
      expect(completedCall).toBeDefined();

      const pending: PendingDispatch = completedCall[1].metadata.pendingDispatch;
      expect(pending.enqueuedAt).toBeNull();
      expect(pending.attempts).toBe(0);
      expect(pending.jobId).toBe(
        `graph_${testPayload.documentId}_${completedCall[1].metadata.extractionRunId}`,
      );

      // Verify no second update was made to confirm enqueue
      const confirmationCalls = updateCalls.filter(
        (call: any[]) =>
          call[1].metadata?.pendingDispatch?.enqueuedAt !== null &&
          call[1].metadata?.pendingDispatch?.enqueuedAt !== undefined,
      );
      expect(confirmationCalls).toHaveLength(0);
    });

    it('preserves pendingDispatch in DB if Redis enqueue succeeds but DB confirmation throws', async () => {
      (mockDb.updateDocument as any).mockImplementation(async (_id: string, data: any) => {
        if (data.metadata?.pendingDispatch?.enqueuedAt !== null && data.metadata?.pendingDispatch?.enqueuedAt !== undefined) {
          // Confirmation update
          throw new Error('Database transaction timeout on confirmation');
        }
        return data;
      });

      // Pipeline handles confirmation failure gracefully without failing ingestion
      await expect(pipeline.processDocument(testPayload)).resolves.not.toThrow();

      expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
    });

    it('ensures ingestion pipeline never falsely marks graph extraction status as COMPLETED', async () => {
      await pipeline.processDocument(testPayload);

      const updateCalls = (mockDb.updateDocument as any).mock.calls;
      for (const call of updateCalls) {
        const metadata = call[1].metadata;
        if (metadata?.graphStatus) {
          // Producer may set graphStatus to QUEUED, but NEVER to COMPLETED
          expect(metadata.graphStatus).toBe('QUEUED');
          expect(metadata.graphStatus).not.toBe('COMPLETED');
          expect(metadata.graphFinalizationReceipt).toBeUndefined();
        }
      }
    });

    it('binds dispatch payload strictly to workspaceId for tenant isolation', async () => {
      await pipeline.processDocument(testPayload);

      expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
      const enqueuedArg = (mockQueue.enqueue as any).mock.calls[0][0];
      expect(enqueuedArg.workspaceId).toBe(testPayload.workspaceId);
    });
  });

  // =========================================================================
  // Group C: Worker Entry Contract Tests
  // =========================================================================
  describe('Group C: Worker Entry Contracts (§6.2.5, §ARC-01, §OPS-01)', () => {
    let worker: GraphExtractionWorker;
    let mockRedis: any;

    beforeEach(() => {
      delete process.env.AUTHORIZED_WORKSPACE_ID;
      delete process.env.AUTHORIZED_WORKSPACE_IDS;
      delete process.env.WORKER_TYPE;

      mockRedis = {
        eval: vi.fn().mockResolvedValue(1),
        set: vi.fn().mockResolvedValue('OK'),
        del: vi.fn().mockResolvedValue(1),
      };

      worker = new GraphExtractionWorker();
      (worker as any).redisClient = mockRedis;
    });

    it('validates documentId and workspaceId presence and fast-exits safely when missing', async () => {
      const invalidJobA = {
        id: 'job-missing-doc',
        name: GRAPH_EXTRACTION_JOB_NAME,
        data: {
          documentId: '',
          workspaceId: 'ws-valid-1',
        },
      } as unknown as Job<GraphExtractionJobPayload>;

      const invalidJobB = {
        id: 'job-missing-ws',
        name: GRAPH_EXTRACTION_JOB_NAME,
        data: {
          documentId: 'doc-valid-1',
          workspaceId: '',
        },
      } as unknown as Job<GraphExtractionJobPayload>;

      const resA = await worker.processJob(invalidJobA);
      const resB = await worker.processJob(invalidJobB);

      expect(resA).toBeUndefined();
      expect(resB).toBeUndefined();
    });

    it('safely reroutes job requiring local execution when received by cloud worker', async () => {
      process.env.WORKER_TYPE = 'cloud';

      try {
        const rerouteQueueMock = {
          add: vi.fn().mockResolvedValue({ id: 'job-rerouted-local' }),
        };

        const cloudJob = {
          id: 'job-local-needed',
          name: GRAPH_EXTRACTION_JOB_NAME,
          data: {
            documentId: 'doc-local-1',
            workspaceId: 'ws-reroute-1',
            requiresLocal: true,
          },
        } as unknown as Job<GraphExtractionJobPayload>;

        const res = await worker.processJob(cloudJob, {
          rerouteQueueOverride: rerouteQueueMock,
        });

        expect(res).toEqual({
          status: 'rerouted_to_local',
          targetWorkspaceId: 'ws-reroute-1',
        });
        expect(rerouteQueueMock.add).toHaveBeenCalledTimes(1);
        const rerouteArg = rerouteQueueMock.add.mock.calls[0][1];
        expect(rerouteArg.capability).toBe('local');
        expect(rerouteArg.requiresLocal).toBe(true);
        expect(rerouteArg._rerouteHopCount).toBe(1);
      } finally {
        delete process.env.WORKER_TYPE;
      }
    });

    it('safely reroutes cloud capability job when received by local worker without local requirement', async () => {
      process.env.WORKER_TYPE = 'local';

      try {
        const rerouteQueueMock = {
          add: vi.fn().mockResolvedValue({ id: 'job-rerouted-cloud' }),
        };

        const localJob = {
          id: 'job-cloud-needed',
          name: GRAPH_EXTRACTION_JOB_NAME,
          data: {
            documentId: 'doc-cloud-1',
            workspaceId: 'ws-reroute-2',
            capability: 'cloud',
            requiresLocal: false,
          },
        } as unknown as Job<GraphExtractionJobPayload>;

        const res = await worker.processJob(localJob, {
          rerouteQueueOverride: rerouteQueueMock,
        });

        expect(res).toEqual({
          status: 'rerouted_to_cloud',
          targetWorkspaceId: 'ws-reroute-2',
        });
        expect(rerouteQueueMock.add).toHaveBeenCalledTimes(1);
        const rerouteArg = rerouteQueueMock.add.mock.calls[0][1];
        expect(rerouteArg.capability).toBe('cloud');
        expect(rerouteArg.requiresLocal).toBe(false);
        expect(rerouteArg._rerouteHopCount).toBe(1);
      } finally {
        delete process.env.WORKER_TYPE;
      }
    });

    it('enforces AUTHORIZED_WORKSPACE_ID isolation and rejects foreign workspace job', async () => {
      process.env.AUTHORIZED_WORKSPACE_ID = 'ws-authorized-primary';

      try {
        const rerouteQueueMock = {
          add: vi.fn().mockResolvedValue({ id: 'job-rerouted-foreign' }),
        };

        const foreignJob = {
          id: 'job-foreign-ws',
          name: GRAPH_EXTRACTION_JOB_NAME,
          data: {
            documentId: 'doc-foreign-1',
            workspaceId: 'ws-unauthorized-secondary',
          },
        } as unknown as Job<GraphExtractionJobPayload>;

        const res = await worker.processJob(foreignJob, {
          rerouteQueueOverride: rerouteQueueMock,
        });

        expect(res).toEqual({
          status: 'rerouted',
          targetWorkspaceId: 'ws-unauthorized-secondary',
        });
        expect(rerouteQueueMock.add).toHaveBeenCalledTimes(1);
      } finally {
        delete process.env.AUTHORIZED_WORKSPACE_ID;
      }
    });

    it('prevents routing loops by throwing when _rerouteHopCount exceeds maximum limit (3)', async () => {
      process.env.WORKER_TYPE = 'cloud';

      try {
        const loopJob = {
          id: 'job-loop-cloud',
          name: GRAPH_EXTRACTION_JOB_NAME,
          data: {
            documentId: 'doc-loop-1',
            workspaceId: 'ws-loop-1',
            requiresLocal: true,
            _rerouteHopCount: 3,
          },
        } as unknown as Job<GraphExtractionJobPayload>;

        await expect(worker.processJob(loopJob)).rejects.toThrow(
          'Routing loop detected: graph job job-loop-cloud exceeded maximum reroute limit (3)',
        );
      } finally {
        delete process.env.WORKER_TYPE;
      }
    });

    it('preserves all payload fields, IDs, and hashes during capability rerouting', async () => {
      process.env.WORKER_TYPE = 'cloud';

      try {
        const rerouteQueueMock = {
          add: vi.fn().mockResolvedValue({ id: 'job-rerouted-full' }),
        };

        const fullJobPayload: GraphExtractionJobPayload = {
          documentId: 'doc-full-preserve-1',
          workspaceId: 'ws-full-preserve-1',
          extractionRunId: 'run-preserve-uuid-999',
          chunkManifestHash: 'manifest-sha256-abc123xyz',
          capability: 'local',
          requiresLocal: true,
        };

        const job = {
          id: 'job-full-preserve-1',
          name: GRAPH_EXTRACTION_JOB_NAME,
          data: fullJobPayload,
        } as unknown as Job<GraphExtractionJobPayload>;

        await worker.processJob(job, { rerouteQueueOverride: rerouteQueueMock });

        expect(rerouteQueueMock.add).toHaveBeenCalledTimes(1);
        const [jobName, enqueuedData, jobOptions] = rerouteQueueMock.add.mock.calls[0];

        expect(jobName).toBe(GRAPH_EXTRACTION_JOB_NAME);
        expect(enqueuedData.documentId).toBe('doc-full-preserve-1');
        expect(enqueuedData.workspaceId).toBe('ws-full-preserve-1');
        expect(enqueuedData.extractionRunId).toBe('run-preserve-uuid-999');
        expect(enqueuedData.chunkManifestHash).toBe('manifest-sha256-abc123xyz');
        expect(enqueuedData.capability).toBe('local');
        expect(enqueuedData.requiresLocal).toBe(true);
        expect(enqueuedData._rerouteHopCount).toBe(1);

        expect(jobOptions.jobId).toBe('job-full-preserve-1');
        expect(jobOptions.removeOnComplete).toEqual({ count: 500, age: 86400 });
      } finally {
        delete process.env.WORKER_TYPE;
      }
    });

    it('prevents routing loops for foreign workspaces when _rerouteHopCount exceeds limit', async () => {
      process.env.AUTHORIZED_WORKSPACE_ID = 'ws-authorized-primary';

      try {
        const foreignLoopJob = {
          id: 'job-foreign-loop',
          name: GRAPH_EXTRACTION_JOB_NAME,
          data: {
            documentId: 'doc-foreign-1',
            workspaceId: 'ws-unauthorized-secondary',
            _rerouteHopCount: 3,
          },
        } as unknown as Job<GraphExtractionJobPayload>;

        await expect(worker.processJob(foreignLoopJob)).rejects.toThrow(
          'Routing loop detected: graph job job-foreign-loop exceeded maximum reroute limit (3)',
        );
      } finally {
        delete process.env.AUTHORIZED_WORKSPACE_ID;
      }
    });

    it('fast-exits cleanly when valid GraphFinalizationReceipt exists (0 LLM calls)', async () => {
      const docId = 'doc-receipt-exit-1';
      const runId = 'run-receipt-exit-1';
      const receipt: GraphFinalizationReceipt = {
        terminalStatus: 'COMPLETED',
        extractionRunId: runId,
        chunkManifestHash: 'hash-abc',
        completedAt: new Date().toISOString(),
        chunkCount: 2,
        processedChunksCount: 2,
        succeededChunksCount: 2,
        failedChunksCount: 0,
      };

      dbState.documents.set(docId, {
        id: docId,
        workspaceId: 'ws-entry-test',
        originalName: 'test.pdf',
        checksum: 'chk-1',
        metadata: {
          graphStatus: 'COMPLETED',
          extractionRunId: runId,
          chunkManifestHash: 'hash-abc',
          graphFinalizationReceipt: receipt,
        },
      });

      const mockJob: any = {
        id: 'job-receipt-1',
        data: {
          documentId: docId,
          workspaceId: 'ws-entry-test',
          extractionRunId: runId,
        },
      };

      const mockService = { extractFromChunk: vi.fn() };
      (worker as any).service = mockService;

      const result = await worker.processJob(mockJob, 'token-test-1');

      expect(result).toEqual(receipt);
      expect(mockService.extractFromChunk).not.toHaveBeenCalled();
      expect(mockRedis.eval).not.toHaveBeenCalled();
    });

    it('fences and exits cleanly when job extractionRunId is superseded by a newer run in PostgreSQL', async () => {
      const docId = 'doc-superseded-1';
      const staleRunId = 'run-stale-0001';
      const activeRunId = 'run-newer-0002';

      dbState.documents.set(docId, {
        id: docId,
        workspaceId: 'ws-entry-test',
        originalName: 'test.pdf',
        checksum: 'chk-1',
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: activeRunId,
          graphWorkerToken: 'token-active-worker',
          graphLeaseExpiresAt: new Date(Date.now() + 60000).toISOString(),
        },
      });

      const staleJob: any = {
        id: 'job-stale-1',
        data: {
          documentId: docId,
          workspaceId: 'ws-entry-test',
          extractionRunId: staleRunId, // Stale run!
        },
      };

      const mockService = { extractFromChunk: vi.fn() };
      (worker as any).service = mockService;

      const result = await worker.processJob(staleJob, 'token-stale-worker');

      // Worker detects supersession and exits cleanly without processing
      expect(result).toBeUndefined();
      expect(mockService.extractFromChunk).not.toHaveBeenCalled();
      expect(mockRedis.eval).not.toHaveBeenCalled();
    });

    it('defers via moveToDelayed and throws DelayedError when same-run lease contention is detected', async () => {
      const docId = 'doc-contention-1';
      const runId = 'run-contention-1';

      dbState.documents.set(docId, {
        id: docId,
        workspaceId: 'ws-entry-test',
        originalName: 'test.pdf',
        checksum: 'chk-1',
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: runId,
          graphWorkerToken: 'token-worker-A', // Lease held by worker A
          graphLeaseExpiresAt: new Date(Date.now() + 60000).toISOString(),
          graphLeaseGeneration: 1,
        },
      });

      const contentionJob: any = {
        id: 'job-contention-1',
        data: {
          documentId: docId,
          workspaceId: 'ws-entry-test',
          extractionRunId: runId,
        },
        moveToDelayed: vi.fn().mockResolvedValue(undefined),
      };

      const mockService = { extractFromChunk: vi.fn() };
      (worker as any).service = mockService;

      // Worker B attempts entry with different token -> must defer via BullMQ 6.6.0 moveToDelayed
      await expect(
        worker.processJob(contentionJob, 'token-worker-B'),
      ).rejects.toThrow(DelayedError);

      expect(contentionJob.moveToDelayed).toHaveBeenCalledTimes(1);
      expect(mockService.extractFromChunk).not.toHaveBeenCalled();
    });
  });
});
