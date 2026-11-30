/**
 * MindVault — Phase 6.4.2C: Subprocess Shutdown & End-to-End Integration Verification Suite
 *
 * Implements authoritative integration verification specified in Phase 6.4 Blueprint §6.7,
 * Task 6.4.2, and Investigation Reset Audit `docs/audits/PHASE_6_4_2_INVESTIGATION_RESET_AUDIT.md`.
 *
 * Verification Areas:
 * 1. Root signal trapping, signal context propagation, and single-flight deduplication.
 * 2. Strict 6-phase monotonic shutdown ordering and complete subsystem state teardown.
 * 3. Active graph extraction cooperative deferral at chunk boundaries via moveToWait(token) and WaitingError.
 * 4. Preservation of document checkpoint state (graphProgress) and QUEUED status without retry attempt burn.
 * 5. Checkpoint resumption: subsequent worker skips completed chunks (0 LLM calls) and resumes from lastCompletedChunkIndex + 1.
 * 6. Cooperative 8-second LLM cancellation budget arming and timeout abort.
 * 7. Bounded subprocess execution with dual-channel readiness, explicit startup/shutdown watchdogs, and platform isolation.
 * 8. Strict dependency isolation: zero external network connections to PostgreSQL, Redis, or LLM providers.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ============================================================================
// Hoisted In-Memory Prisma Mock for Complete Dependency Isolation
// ============================================================================

const { mockPrisma, dbState } = vi.hoisted(() => {
  const dbState = {
    workspaces: new Map<string, any>(),
    users: new Map<string, any>(),
    documents: new Map<string, any>(),
    chunks: new Map<string, any[]>(),
    casResultOverride: null as number | null,
    queryRawResultOverride: null as any,
  };

  const getDocId = (where: any): string | null => {
    if (!where) return null;
    if (where.id) return where.id;
    if (where.workspaceId_id?.id) return where.workspaceId_id.id;
    return null;
  };

  const mockPrisma: any = {
    workspace: {
      create: vi.fn().mockImplementation(async ({ data }: any) => {
        const ws = { id: `ws-${Date.now()}-${Math.random()}`, ...data };
        dbState.workspaces.set(ws.id, ws);
        return ws;
      }),
      deleteMany: vi.fn().mockImplementation(async () => {
        dbState.workspaces.clear();
        return { count: 0 };
      }),
      delete: vi.fn().mockImplementation(async ({ where }: any) => {
        dbState.workspaces.delete(where.id);
        return { id: where.id };
      }),
      findMany: vi.fn().mockImplementation(async () => Array.from(dbState.workspaces.values())),
    },
    user: {
      create: vi.fn().mockImplementation(async ({ data }: any) => {
        const u = { id: `user-${Date.now()}-${Math.random()}`, ...data };
        dbState.users.set(u.id, u);
        return u;
      }),
      deleteMany: vi.fn().mockImplementation(async () => {
        dbState.users.clear();
        return { count: 0 };
      }),
    },
    document: {
      create: vi.fn().mockImplementation(async ({ data }: any) => {
        const doc = { id: data.id || `doc-${Date.now()}`, ...data };
        dbState.documents.set(doc.id, doc);
        return doc;
      }),
      findUnique: vi.fn().mockImplementation(async ({ where, include }: any) => {
        const docId = getDocId(where);
        const doc = docId ? dbState.documents.get(docId) : null;
        if (!doc) return null;
        const res = { ...doc };
        if (include?.chunks) {
          let chunks = dbState.chunks.get(docId!) || [];
          if (include.chunks.orderBy?.chunkIndex === 'asc') {
            chunks = [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex);
          }
          res.chunks = chunks;
        }
        return res;
      }),
      findUniqueOrThrow: vi.fn().mockImplementation(async ({ where, include }: any) => {
        const docId = getDocId(where);
        const doc = docId ? dbState.documents.get(docId) : null;
        if (!doc) throw new Error(`Document ${docId} not found`);
        const res = { ...doc };
        if (include?.chunks) {
          let chunks = dbState.chunks.get(docId!) || [];
          if (include.chunks.orderBy?.chunkIndex === 'asc') {
            chunks = [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex);
          }
          res.chunks = chunks;
        }
        return res;
      }),
      findMany: vi.fn().mockImplementation(async () => Array.from(dbState.documents.values())),
      update: vi.fn().mockImplementation(async ({ where, data }: any) => {
        const docId = getDocId(where);
        const doc = docId ? dbState.documents.get(docId) : null;
        if (!doc) throw new Error(`Document ${docId} not found`);
        if (data.metadata) {
          doc.metadata = { ...doc.metadata, ...data.metadata };
        }
        Object.assign(doc, { ...data, metadata: doc.metadata });
        return doc;
      }),
      deleteMany: vi.fn().mockImplementation(async ({ where }: any) => {
        if (where?.workspaceId) {
          for (const [id, doc] of dbState.documents.entries()) {
            if (doc.workspaceId === where.workspaceId) {
              dbState.documents.delete(id);
            }
          }
        } else {
          dbState.documents.clear();
        }
        return { count: 0 };
      }),
    },
    documentChunk: {
      create: vi.fn().mockImplementation(async ({ data }: any) => {
        const chunk = { id: `chunk-${Date.now()}-${Math.random()}`, ...data };
        const existing = dbState.chunks.get(data.documentId) || [];
        existing.push(chunk);
        dbState.chunks.set(data.documentId, existing);
        return chunk;
      }),
      findMany: vi.fn().mockImplementation(async ({ where, orderBy }: any) => {
        let list = dbState.chunks.get(where.documentId) || [];
        if (orderBy?.chunkIndex === 'asc') {
          list = [...list].sort((a, b) => a.chunkIndex - b.chunkIndex);
        }
        return list;
      }),
      findUnique: vi.fn().mockImplementation(async ({ where }: any) => {
        for (const list of dbState.chunks.values()) {
          const found = list.find((c: any) => c.id === where.id);
          if (found) return found;
        }
        return null;
      }),
      deleteMany: vi.fn().mockImplementation(async ({ where }: any) => {
        if (where?.documentId) {
          dbState.chunks.delete(where.documentId);
        } else {
          dbState.chunks.clear();
        }
        return { count: 0 };
      }),
    },
    $executeRaw: vi.fn().mockImplementation(async (strings: any, ...values: any[]) => {
      if (dbState.casResultOverride !== null) {
        const override = dbState.casResultOverride;
        dbState.casResultOverride = null;
        return override;
      }

      const sql = strings?.raw
        ? strings.raw.join(' ')
        : Array.isArray(strings)
          ? strings.join(' ')
          : String(strings);

      let doc: any = null;
      for (const val of values) {
        if (typeof val === 'string' && dbState.documents.has(val)) {
          doc = dbState.documents.get(val);
          break;
        }
      }

      // Checkpoint update
      if (sql.includes("'{graphCheckpoint}'")) {
        if (doc) {
          try {
            doc.metadata.graphCheckpoint =
              typeof values[0] === 'string' ? JSON.parse(values[0]) : values[0];
          } catch {
            doc.metadata.graphCheckpoint = values[0];
          }
          doc.metadata.graphHeartbeatAt = new Date().toISOString();
        }
        return 1;
      }

      // Pending dispatch update
      if (sql.includes("'{pendingDispatch}'") && !sql.includes("'{graphFinalizationReceipt}'")) {
        if (doc) {
          try {
            doc.metadata.pendingDispatch =
              typeof values[0] === 'string' ? JSON.parse(values[0]) : values[0];
          } catch {
            doc.metadata.pendingDispatch = values[0];
          }
        }
        return 1;
      }

      // Terminal completion receipt update
      if (sql.includes("'{graphFinalizationReceipt}'")) {
        if (!doc) return 1;
        const targetRunId = values[2];
        const targetWorkerToken = values[3];
        if (targetRunId && doc.metadata?.extractionRunId !== targetRunId) {
          return 0;
        }
        if (targetWorkerToken && doc.metadata?.graphWorkerToken !== targetWorkerToken) {
          return 0;
        }
        try {
          doc.metadata.graphFinalizationReceipt =
            typeof values[0] === 'string' ? JSON.parse(values[0]) : values[0];
        } catch {
          doc.metadata.graphFinalizationReceipt = values[0];
        }
        doc.metadata.graphStatus = 'COMPLETED';
        doc.metadata.graphWorkerToken = null;
        return 1;
      }

      // Deferral update
      if (
        sql.includes("'{graphStatus}'") &&
        sql.includes('"QUEUED"') &&
        sql.includes("'{graphWorkerToken}'")
      ) {
        if (!doc) return 1;
        const targetRunId = values[1];
        const targetWorkerToken = values[2];
        if (targetRunId && doc.metadata?.extractionRunId !== targetRunId) {
          return 0;
        }
        if (targetWorkerToken && doc.metadata?.graphWorkerToken !== targetWorkerToken) {
          return 0;
        }
        doc.metadata.graphStatus = 'QUEUED';
        doc.metadata.graphWorkerToken = null;
        return 1;
      }

      // Claim update
      if (
        sql.includes("'{graphStatus}'") &&
        sql.includes('"PROCESSING"') &&
        sql.includes("'{graphWorkerToken}'")
      ) {
        if (!doc) return 1;
        const targetWorkerToken = values[0];
        const targetRunId = values[2];
        if (targetRunId && doc.metadata?.extractionRunId !== targetRunId) {
          return 0;
        }
        doc.metadata.graphStatus = 'PROCESSING';
        doc.metadata.graphWorkerToken = targetWorkerToken;
        doc.metadata.graphHeartbeatAt = new Date().toISOString();
        return 1;
      }

      // Heartbeat renewal update
      if (sql.includes("'{graphHeartbeatAt}'") && sql.includes("'{graphLeaseExpiresAt}'")) {
        if (!doc) return 1;
        const targetRunId = values[2];
        const targetWorkerToken = values[3];
        if (targetRunId && doc.metadata?.extractionRunId !== targetRunId) {
          return 0;
        }
        if (targetWorkerToken && doc.metadata?.graphWorkerToken !== targetWorkerToken) {
          return 0;
        }
        doc.metadata.graphHeartbeatAt = new Date().toISOString();
        doc.metadata.graphLeaseExpiresAt = new Date(Date.now() + 60000).toISOString();
        return 1;
      }

      return 1;
    }),
    $executeRawUnsafe: vi.fn().mockResolvedValue(1),
    $queryRaw: vi.fn().mockImplementation(async (strings: any, ...values: any[]) => {
      if (dbState.queryRawResultOverride !== null) {
        const override = dbState.queryRawResultOverride;
        dbState.queryRawResultOverride = null;
        return override;
      }

      const sql = strings?.raw
        ? strings.raw.join(' ')
        : Array.isArray(strings)
          ? strings.join(' ')
          : String(strings);

      if (sql.includes('pg_try_advisory_xact_lock')) {
        return [{ locked: true }];
      }

      if (sql.includes('FOR NO KEY UPDATE')) {
        let doc: any = null;
        for (const val of values) {
          if (typeof val === 'string' && dbState.documents.has(val)) {
            doc = dbState.documents.get(val);
            break;
          }
        }
        if (doc) {
          const wsIdVal = values.find(
            (v: any) => typeof v === 'string' && v.startsWith('ws-') && v !== doc.id,
          );
          if (wsIdVal && doc.workspaceId && doc.workspaceId !== wsIdVal) {
            return [];
          }
          return [{ id: doc.id }];
        }
        return [];
      }

      if (sql.includes('graphFinalizationReceipt')) {
        let doc: any = null;
        for (const val of values) {
          if (typeof val === 'string' && dbState.documents.has(val)) {
            doc = dbState.documents.get(val);
            break;
          }
        }
        if (doc?.metadata?.graphFinalizationReceipt) {
          return [{ receipt: doc.metadata.graphFinalizationReceipt }];
        }
        return [];
      }

      return [];
    }),
    $transaction: vi.fn(),
  };

  mockPrisma.$transaction.mockImplementation(async (callback: any) => {
    return await callback(mockPrisma);
  });

  return { mockPrisma, dbState };
});

vi.mock('../apps/worker/src/lib/prisma.js', () => ({
  prisma: mockPrisma,
}));

import { WorkerService } from '../apps/worker/src/worker.js';
import { GraphExtractionWorker } from '../apps/worker/src/modules/graph/worker/graph-extraction.worker.js';
import { GraphExtractionService } from '../apps/worker/src/modules/graph/services/graph-extraction.service.js';
import type { DispatchRecoveryService } from '../apps/worker/src/services/dispatch-recovery.service.js';
import type { GraphReconciliationService } from '../apps/worker/src/services/graph-reconciliation.service.js';
import type { WorkerHeartbeatService } from '../apps/worker/src/services/worker-heartbeat.service.js';
import {
  type GraphExtractionJobPayload,
  type GraphChunkCheckpoint,
  GRAPH_EXTRACTION_JOB_NAME,
  getDocumentQueueName,
  getGraphQueueName,
  toBullQueueName,
  computeChunkManifestHash,
} from '@mindvault/shared';
import { WaitingError } from 'bullmq';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

// ============================================================================
// Shared Test Doubles & Subsystem Factory
// ============================================================================

function createMockSubsystems(callOrder: string[] = []) {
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
    stop: vi.fn(async (sig?: string) => {
      callOrder.push(`graphWorker.stop:${sig || 'none'}`);
    }),
    registerWorkspace: vi.fn(async (wsId: string) => {
      callOrder.push(`graphWorker.registerWorkspace:${wsId}`);
    }),
    unregisterWorkspace: vi.fn(async (wsId: string) => {
      callOrder.push(`graphWorker.unregisterWorkspace:${wsId}`);
    }),
    isOperational: vi.fn(() => true),
    isDegraded: vi.fn(() => false),
    isStandby: vi.fn(() => false),
  } as unknown as GraphExtractionWorker;

  const mockRecoveryService = {
    start: vi.fn((intervalMs?: number) => {
      callOrder.push(`recovery.start:${intervalMs}`);
    }),
    stop: vi.fn(async () => {
      callOrder.push('recovery.stop');
    }),
  } as unknown as DispatchRecoveryService;

  const mockHeartbeatService = {
    start: vi.fn(async () => {
      callOrder.push('heartbeat.start');
    }),
    stop: vi.fn(async () => {
      callOrder.push('heartbeat.stop');
    }),
    recordJobActivity: vi.fn((jobId?: string, docId?: string) => {
      callOrder.push(`heartbeat.recordJobActivity:${jobId}:${docId}`);
    }),
  } as unknown as WorkerHeartbeatService;

  return {
    mockReconciliationService,
    mockGraphWorker,
    mockRecoveryService,
    mockHeartbeatService,
  };
}

describe('MindVault Phase 6.4.2C — Subprocess Shutdown & End-to-End Integration Suite', () => {
  const spawnedChildren = new Set<ChildProcess>();

  beforeEach(() => {
    vi.clearAllMocks();
    dbState.workspaces.clear();
    dbState.users.clear();
    dbState.documents.clear();
    dbState.chunks.clear();
    dbState.casResultOverride = null;
    dbState.queryRawResultOverride = null;

    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
  });

  afterEach(async () => {
    vi.useRealTimers();
    // Safety cleanup: terminate any lingering spawned child processes
    for (const child of spawnedChildren) {
      if (!child.killed && child.exitCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore cleanup errors
        }
      }
    }
    spawnedChildren.clear();
  });

  // =========================================================================
  // Section 1: Root Signal Handling & Single-Flight Coordination
  // =========================================================================
  describe('Section 1: Root Signal Handling & Single-Flight Coordination', () => {
    it('S-01: captures SIGTERM signal context and invokes worker.stop(signal) with received signal', async () => {
      const callOrder: string[] = [];
      const { mockGraphWorker, mockRecoveryService, mockReconciliationService, mockHeartbeatService } =
        createMockSubsystems(callOrder);

      const worker = new WorkerService(
        undefined,
        mockGraphWorker,
        mockRecoveryService,
        mockReconciliationService,
        mockHeartbeatService,
      );

      await worker.start();
      expect(worker.getActiveStatus()).toBe(true);

      // Verify stop receives context signal
      await worker.stop('SIGTERM');

      expect(mockGraphWorker.stop).toHaveBeenCalledWith('SIGTERM');
      expect(worker.getActiveStatus()).toBe(false);
      expect((worker as any).stopPromise).toBeDefined();
    });

    it('S-02: deduplicates rapid duplicate signals (SIGTERM + SIGINT) via single-flight promise', async () => {
      const callOrder: string[] = [];
      const { mockGraphWorker, mockRecoveryService, mockReconciliationService, mockHeartbeatService } =
        createMockSubsystems(callOrder);

      const worker = new WorkerService(
        undefined,
        mockGraphWorker,
        mockRecoveryService,
        mockReconciliationService,
        mockHeartbeatService,
      );

      await worker.start();

      // Dispatch multiple concurrent termination calls
      const p1 = worker.stop('SIGTERM');
      const p2 = worker.stop('SIGINT');
      const p3 = worker.stop('SIGTERM');

      // All calls must return the identical promise reference
      expect(p1).toBe(p2);
      expect(p2).toBe(p3);

      await Promise.all([p1, p2, p3]);

      // Subsystem stop methods must be called strictly once
      expect(mockGraphWorker.stop).toHaveBeenCalledTimes(1);
      expect(mockGraphWorker.stop).toHaveBeenCalledWith('SIGTERM'); // Preserves initial signal
      expect(mockReconciliationService.stop).toHaveBeenCalledTimes(1);
      expect(mockRecoveryService.stop).toHaveBeenCalledTimes(1);
      expect(mockHeartbeatService.stop).toHaveBeenCalledTimes(1);
    });

    it('S-03: remains idempotent on sequential stop calls after completion', async () => {
      const callOrder: string[] = [];
      const { mockGraphWorker, mockRecoveryService, mockReconciliationService, mockHeartbeatService } =
        createMockSubsystems(callOrder);

      const worker = new WorkerService(
        undefined,
        mockGraphWorker,
        mockRecoveryService,
        mockReconciliationService,
        mockHeartbeatService,
      );

      await worker.start();
      await worker.stop('SIGTERM');
      expect(mockGraphWorker.stop).toHaveBeenCalledTimes(1);

      // Subsequent stop calls
      await worker.stop('SIGTERM');
      await worker.stop('SIGINT');
      expect(mockGraphWorker.stop).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // Section 2: Subsystem Lifecycle Orchestration & 6-Phase Teardown Order
  // =========================================================================
  describe('Section 2: Subsystem Lifecycle Orchestration & 6-Phase Teardown Order', () => {
    it('S-04: executes strict 6-phase shutdown ordering and tears down all registered worker state', async () => {
      const callOrder: string[] = [];
      const { mockGraphWorker, mockRecoveryService, mockReconciliationService, mockHeartbeatService } =
        createMockSubsystems(callOrder);

      const worker = new WorkerService(
        undefined,
        mockGraphWorker,
        mockRecoveryService,
        mockReconciliationService,
        mockHeartbeatService,
      );

      await worker.start();
      await worker.registerWorkspace('ws-teardown-1');
      expect(worker.getRegisteredWorkspaces()).toContain('ws-teardown-1');

      // Attach mock BullMQ worker to verify Phase 1 pause and Phase 4 close & cleanup
      const mockBullWorker = {
        pause: vi.fn(async () => {
          callOrder.push('docWorker.pause');
        }),
        close: vi.fn(async () => {
          callOrder.push('docWorker.close');
        }),
        removeAllListeners: vi.fn(),
      };
      (worker as any).bullWorkers = [mockBullWorker];
      (worker as any).bullWorkersByQueue.set('mindvault-documents-ws-teardown-1-cloud', mockBullWorker);

      await worker.stop('SIGTERM');

      // Verify Phase 1 pause called
      expect(mockBullWorker.pause).toHaveBeenCalledWith(true);
      // Verify Phase 4 close called
      expect(mockBullWorker.close).toHaveBeenCalledWith(false);

      // Verify strict monotonic 6-phase shutdown order:
      // Phase 1: Ingestion polling pause
      // Phase 2: Reconciliation service stop
      // Phase 3: GraphExtractionWorker stop
      // Phase 4: Ingestion workers close
      // Phase 5: Recovery service stop
      // Phase 6: Heartbeat service stop
      const pauseDocWorkerIdx = callOrder.indexOf('docWorker.pause');
      const stopReconciliationIdx = callOrder.indexOf('reconciliation.stop');
      const stopGraphWorkerIdx = callOrder.indexOf('graphWorker.stop:SIGTERM');
      const closeDocWorkerIdx = callOrder.indexOf('docWorker.close');
      const stopRecoveryIdx = callOrder.indexOf('recovery.stop');
      const stopHeartbeatIdx = callOrder.indexOf('heartbeat.stop');

      expect(pauseDocWorkerIdx).toBeGreaterThan(-1);
      expect(stopReconciliationIdx).toBeGreaterThan(pauseDocWorkerIdx);
      expect(stopGraphWorkerIdx).toBeGreaterThan(stopReconciliationIdx);
      expect(closeDocWorkerIdx).toBeGreaterThan(stopGraphWorkerIdx);
      expect(stopRecoveryIdx).toBeGreaterThan(closeDocWorkerIdx);
      expect(stopHeartbeatIdx).toBeGreaterThan(stopRecoveryIdx);

      // Verify complete resource state teardown
      expect(worker.getActiveStatus()).toBe(false);
      expect(worker.getRegisteredWorkspaces()).toHaveLength(0);
      expect(worker.getRegisteredQueues()).toHaveLength(0);
      expect(worker.getBullWorkers()).toHaveLength(0);
      expect(worker.isOperational()).toBe(false);
    });

    it('S-05: tolerates individual subsystem failures during shutdown and completes remaining phases', async () => {
      const callOrder: string[] = [];
      const mockReconciliationService = {
        executeStartupReconciliation: vi.fn(async () => ({ locked: true, errors: [] })),
        start: vi.fn(),
        stop: vi.fn(async () => {
          callOrder.push('reconciliation.stop:failed');
          throw new Error('Database connection reset during reconciliation stop');
        }),
      } as unknown as GraphReconciliationService;

      const mockGraphWorker = {
        start: vi.fn(),
        stop: vi.fn(async () => {
          callOrder.push('graphWorker.stop:ok');
        }),
        isOperational: vi.fn(() => false),
        isDegraded: vi.fn(() => true),
        isStandby: vi.fn(() => false),
      } as unknown as GraphExtractionWorker;

      const mockRecoveryService = {
        start: vi.fn(),
        stop: vi.fn(async () => {
          callOrder.push('recovery.stop:ok');
        }),
      } as unknown as DispatchRecoveryService;

      const mockHeartbeatService = {
        start: vi.fn(),
        stop: vi.fn(async () => {
          callOrder.push('heartbeat.stop:ok');
        }),
        recordJobActivity: vi.fn(),
      } as unknown as WorkerHeartbeatService;

      const worker = new WorkerService(
        undefined,
        mockGraphWorker,
        mockRecoveryService,
        mockReconciliationService,
        mockHeartbeatService,
      );

      await worker.start();

      // Stop must NOT reject even if individual subsystem throws
      await expect(worker.stop('SIGTERM')).resolves.not.toThrow();

      // Ensure subsequent phases still executed despite reconciliation failure
      expect(callOrder).toContain('reconciliation.stop:failed');
      expect(callOrder).toContain('graphWorker.stop:ok');
      expect(callOrder).toContain('recovery.stop:ok');
      expect(callOrder).toContain('heartbeat.stop:ok');
      expect(worker.getActiveStatus()).toBe(false);
    });
  });

  // =========================================================================
  // Section 3: Active Graph Extraction Cooperative Deferral & Checkpoint State
  // =========================================================================
  describe('Section 3: Active Graph Extraction Cooperative Deferral & Checkpoint State', () => {
    it('S-06: cooperatively defers multi-chunk job at chunk boundary on SIGTERM via moveToWait and WaitingError', async () => {
      const docId = 'doc-deferral-test-1';
      const wsId = 'ws-deferral-1';
      const runId = 'run-deferral-001';

      const initialDoc = {
        id: docId,
        workspaceId: wsId,
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: runId,
          graphWorkerToken: 'token-deferral-worker',
        },
      };

      const chunks = [
        { id: 'chunk-0', documentId: docId, chunkIndex: 0, content: 'MindVault is a local knowledge operating system.' },
        { id: 'chunk-1', documentId: docId, chunkIndex: 1, content: 'It provides graph extraction with dual leases.' },
        { id: 'chunk-2', documentId: docId, chunkIndex: 2, content: 'All deferrals preserve checkpoints.' },
      ];

      dbState.documents.set(docId, initialDoc);
      dbState.chunks.set(docId, chunks);

      const mockService = {
        extractFromChunk: vi.fn(async (_ws: string, _doc: string, chunkId: string) => ({
          chunkId,
          documentId: docId,
          workspaceId: wsId,
          entitiesExtracted: 2,
          entitiesResolved: 2,
          mentionsCreated: 2,
          relationsExtracted: 1,
          relationsPersisted: 1,
          evidenceCreated: 1,
          durationMs: 10,
        })),
      } as unknown as GraphExtractionService;

      const mockRedis = {
        eval: vi.fn().mockResolvedValue(1),
        quit: vi.fn().mockResolvedValue('OK'),
        disconnect: vi.fn(),
      };

      const worker = new GraphExtractionWorker(mockService, mockRedis as any);
      (worker as any).redisClient = mockRedis;

      // Mock job with moveToWait tracking
      let movedToWait = false;
      const mockJob: any = {
        id: `job-defer-${docId}`,
        name: GRAPH_EXTRACTION_JOB_NAME,
        data: {
          documentId: docId,
          workspaceId: wsId,
          extractionRunId: runId,
        },
        attemptsMade: 1,
        moveToWait: vi.fn(async () => {
          movedToWait = true;
        }),
      };

      // Intercept chunk 0 completion to arm shutdown before chunk 1 starts
      mockService.extractFromChunk = vi.fn(async (_ws: string, _doc: string, chunkId: string) => {
        if (chunkId === 'chunk-0') {
          // Arm shutdown while chunk 0 is executing
          (worker as any).isShuttingDown = true;
        }
        return {
          chunkId,
          documentId: docId,
          workspaceId: wsId,
          entitiesExtracted: 1,
          entitiesResolved: 1,
          mentionsCreated: 1,
          relationsExtracted: 1,
          relationsPersisted: 1,
          evidenceCreated: 1,
          durationMs: 5,
        };
      });

      // Execute job under token
      let caughtError: any = null;
      try {
        await worker.processJob(mockJob, 'token-deferral-worker');
      } catch (err: any) {
        caughtError = err;
      }

      // Assertions:
      // 1. WaitingError must be thrown to instruct BullMQ to bypass failure handler
      expect(caughtError).toBeDefined();
      expect(caughtError?.name === 'WaitingError' || caughtError instanceof WaitingError).toBe(true);
      expect(caughtError?.message).toContain('movedToWait');

      // 2. Job must be moved to wait list in BullMQ
      expect(mockJob.moveToWait).toHaveBeenCalledTimes(1);
      expect(movedToWait).toBe(true);

      // 3. Document status in database must transition to QUEUED (never COMPLETED or FAILED)
      const doc = dbState.documents.get(docId);
      expect(doc?.metadata.graphStatus).toBe('QUEUED');
      expect(doc?.metadata.graphWorkerToken).toBeNull();

      // 4. Checkpoint state must preserve Chunk 0 as completed
      const checkpoint = doc?.metadata.graphCheckpoint || doc?.metadata.graphProgress;
      expect(checkpoint).toBeDefined();
      expect(checkpoint?.lastCompletedChunkIndex).toBe(0);
      expect(checkpoint?.processedChunksCount).toBe(1);
      expect(checkpoint?.succeededChunksCount).toBe(1);

      // 5. BullMQ attempt count must NOT be incremented
      expect(mockJob.attemptsMade).toBe(1);
    });

    it('S-07: resumed worker skips Chunk 0 (0 LLM calls) and completes extraction from Chunk 1', async () => {
      const docId = 'doc-resume-test-2';
      const wsId = 'ws-deferral-1';
      const runId = 'run-resume-002';

      const chunks = [
        { id: 'chunk-0', documentId: docId, chunkIndex: 0, content: 'Chunk 0 already processed.' },
        { id: 'chunk-1', documentId: docId, chunkIndex: 1, content: 'Chunk 1 to be processed now.' },
        { id: 'chunk-2', documentId: docId, chunkIndex: 2, content: 'Chunk 2 to complete extraction.' },
      ];

      const manifestHash = computeChunkManifestHash(docId, chunks);

      // Document in state left by previous deferred worker: Chunk 0 completed
      const existingDoc = {
        id: docId,
        workspaceId: wsId,
        metadata: {
          graphStatus: 'QUEUED',
          extractionRunId: runId,
          graphCheckpoint: {
            extractionRunId: runId,
            chunkManifestHash: manifestHash,
            lastCompletedChunkIndex: 0,
            lastCompletedChunkId: 'chunk-0',
            processedChunksCount: 1,
            succeededChunksCount: 1,
            failedChunksCount: 0,
          },
        },
      };

      dbState.documents.set(docId, existingDoc);
      dbState.chunks.set(docId, chunks);

      const extractedChunks: string[] = [];
      const mockService = {
        extractFromChunk: vi.fn(async (_ws: string, _doc: string, chunkId: string) => {
          extractedChunks.push(chunkId);
          return {
            chunkId,
            documentId: docId,
            workspaceId: wsId,
            entitiesExtracted: 1,
            entitiesResolved: 1,
            mentionsCreated: 1,
            relationsExtracted: 1,
            relationsPersisted: 1,
            evidenceCreated: 1,
            durationMs: 5,
          };
        }),
      } as unknown as GraphExtractionService;

      const mockRedis = {
        eval: vi.fn().mockResolvedValue(1),
        quit: vi.fn().mockResolvedValue('OK'),
        disconnect: vi.fn(),
      };

      const replacementWorker = new GraphExtractionWorker(mockService, mockRedis as any);
      (replacementWorker as any).redisClient = mockRedis;

      const mockJob: any = {
        id: `job-resume-${docId}`,
        name: GRAPH_EXTRACTION_JOB_NAME,
        data: {
          documentId: docId,
          workspaceId: wsId,
          extractionRunId: runId,
        },
      };

      await replacementWorker.processJob(mockJob, 'token-replacement-worker');

      // Assertions:
      // 1. Chunk 0 must be skipped entirely (0 LLM inference calls)
      expect(extractedChunks).not.toContain('chunk-0');
      expect(extractedChunks).toEqual(['chunk-1', 'chunk-2']);

      // 2. Finalization receipt must be persisted with COMPLETED status
      const updatedDoc = dbState.documents.get(docId);
      expect(updatedDoc?.metadata.graphStatus).toBe('COMPLETED');
      expect(updatedDoc?.metadata.graphFinalizationReceipt).toBeDefined();
      expect(updatedDoc?.metadata.graphFinalizationReceipt.terminalStatus).toBe('COMPLETED');
    });
  });

  // =========================================================================
  // Section 4: Cooperative LLM Cancellation Budget & Fallback Handling
  // =========================================================================
  describe('Section 4: Cooperative LLM Cancellation Budget & Fallback Handling', () => {
    it('S-08: arms 8-second cooperative cancellation budget and aborts hanging LLM call on timeout', async () => {
      vi.useFakeTimers();

      const mockRedis = {
        eval: vi.fn().mockResolvedValue(1),
        quit: vi.fn().mockResolvedValue('OK'),
        disconnect: vi.fn(),
      };

      const worker = new GraphExtractionWorker(undefined as any, mockRedis as any);
      (worker as any).redisClient = mockRedis;

      // Simulate an active job with an AbortController in-flight
      const abortController = new AbortController();
      let aborted = false;
      abortController.signal.addEventListener('abort', () => {
        aborted = true;
      });

      (worker as any).activeJobs.set('job-hanging-llm-1', {
        abortController,
      });

      // Call stop('SIGTERM') to arm 8s cancellation budget
      const stopPromise = worker.stop('SIGTERM');

      // Budget timer must be armed
      const jobEntry = (worker as any).activeJobs.get('job-hanging-llm-1');
      expect(jobEntry?.timeoutId).toBeDefined();
      expect(aborted).toBe(false);

      // Advance timers by 8,000ms
      await vi.advanceTimersByTimeAsync(8000);

      // AbortController must have fired
      expect(aborted).toBe(true);

      await stopPromise;
      vi.useRealTimers();
    });

    it('S-09: commits COMPLETED status and receipt if all chunks already evaluated when stop occurs', async () => {
      const docId = 'doc-complete-boundary-1';
      const wsId = 'ws-complete-1';
      const runId = 'run-complete-001';

      const initialDoc = {
        id: docId,
        workspaceId: wsId,
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: runId,
          graphWorkerToken: 'token-complete-worker',
        },
      };

      const chunks = [
        { id: 'chunk-single', documentId: docId, chunkIndex: 0, content: 'Single chunk complete document.' },
      ];

      dbState.documents.set(docId, initialDoc);
      dbState.chunks.set(docId, chunks);

      const mockService = {
        extractFromChunk: vi.fn(async (_ws: string, _doc: string, chunkId: string) => {
          return {
            chunkId,
            documentId: docId,
            workspaceId: wsId,
            entitiesExtracted: 2,
            entitiesResolved: 2,
            mentionsCreated: 2,
            relationsExtracted: 1,
            relationsPersisted: 1,
            evidenceCreated: 1,
            durationMs: 5,
          };
        }),
      } as unknown as GraphExtractionService;

      const mockRedis = {
        eval: vi.fn().mockResolvedValue(1),
        quit: vi.fn().mockResolvedValue('OK'),
        disconnect: vi.fn(),
      };

      const worker = new GraphExtractionWorker(mockService, mockRedis as any);
      (worker as any).redisClient = mockRedis;

      const mockJob: any = {
        id: `job-complete-${docId}`,
        name: GRAPH_EXTRACTION_JOB_NAME,
        data: {
          documentId: docId,
          workspaceId: wsId,
          extractionRunId: runId,
        },
      };

      await worker.processJob(mockJob, 'token-complete-worker');

      // Because all chunks (1/1) were evaluated, completion takes precedence over deferral
      const updatedDoc = dbState.documents.get(docId);
      expect(updatedDoc?.metadata.graphStatus).toBe('COMPLETED');
      expect(updatedDoc?.metadata.graphFinalizationReceipt).toBeDefined();
      expect(updatedDoc?.metadata.graphFinalizationReceipt.terminalStatus).toBe('COMPLETED');
    });
  });

  // =========================================================================
  // Section 5: Bounded Subprocess Isolation & Platform Boundary Verification
  // =========================================================================
  describe('Section 5: Bounded Subprocess Isolation & Platform Boundary Verification', () => {
    it('S-10: executes bounded child process with dual-channel readiness and IPC shutdown protocol', async () => {
      // Inline child process script that exercises WorkerService with test doubles
      const childCode = `
        import { WorkerService } from './apps/worker/src/worker.js';

        const mockPipeline = {
          processDocument: async () => {},
        };

        const mockGraphWorker = {
          start: async () => {},
          stop: async (sig) => {
            if (typeof process.send === 'function') {
              process.send({ type: 'GRAPH_STOPPED', signal: sig });
            }
          },
          registerWorkspace: async () => {},
          unregisterWorkspace: async () => {},
          isOperational: () => true,
          isDegraded: () => false,
          isStandby: () => false,
        };

        const mockReconciliation = {
          executeStartupReconciliation: async () => ({ locked: true, errors: [] }),
          start: () => {},
          stop: async () => {},
        };

        const mockRecovery = {
          start: () => {},
          stop: async () => {},
        };

        const mockHeartbeat = {
          start: async () => {},
          stop: async () => {},
          recordJobActivity: () => {},
        };

        const worker = new WorkerService(
          mockPipeline,
          mockGraphWorker,
          mockRecovery,
          mockReconciliation,
          mockHeartbeat
        );

        await worker.start({ skipWorkspaceValidation: true });

        // Dual-channel readiness emission (§10.3)
        console.log('[MINDVAULT_WORKER_READY] Worker runtime initialized and ready');
        if (typeof process.send === 'function') {
          process.send({ type: 'WORKER_READY' });
        }

        // Test IPC shutdown protocol (§10.4)
        process.on('message', async (msg) => {
          if (msg && msg.type === 'SHUTDOWN_SIGNAL') {
            await worker.stop(msg.signal);
            if (typeof process.send === 'function') {
              process.send({ type: 'WORKER_STOPPED', signal: msg.signal });
            }
            process.exit(0);
          }
        });
      `;

      const STARTUP_TIMEOUT_MS = 25000;
      const SHUTDOWN_TIMEOUT_MS = 15000;

      // Spawn child process running the bounded inline script
      const child = fork('-e', [childCode], {
        cwd: REPO_ROOT,
        execArgv: ['--import', 'tsx'],
        stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
        env: {
          ...process.env,
          NODE_ENV: 'test',
          AUTHORIZED_WORKSPACE_ID: 'ws-subproc-test-1',
        },
      });

      spawnedChildren.add(child);

      // Dual-channel readiness promise with watchdog
      let isReady = false;
      const readyPromise = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Startup deadline exceeded (${STARTUP_TIMEOUT_MS}ms); worker failed to emit readiness`));
        }, STARTUP_TIMEOUT_MS);

        child.on('message', (msg: any) => {
          if (msg?.type === 'WORKER_READY') {
            isReady = true;
            clearTimeout(timer);
            resolve();
          }
        });

        child.stdout?.on('data', (data) => {
          if (data.toString().includes('[MINDVAULT_WORKER_READY]')) {
            isReady = true;
            clearTimeout(timer);
            resolve();
          }
        });

        child.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });

        child.on('exit', (code) => {
          clearTimeout(timer);
          if (!isReady) {
            reject(new Error(`Worker child exited prematurely with code ${code} before emitting readiness`));
          }
        });
      });

      await readyPromise;
      expect(isReady).toBe(true);

      // Dispatch graceful shutdown via test IPC protocol
      let stoppedReceived = false;
      const shutdownPromise = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Shutdown deadline exceeded (${SHUTDOWN_TIMEOUT_MS}ms); worker failed to stop cleanly`));
        }, SHUTDOWN_TIMEOUT_MS);

        child.on('message', (msg: any) => {
          if (msg?.type === 'WORKER_STOPPED' && msg?.signal === 'SIGTERM') {
            stoppedReceived = true;
          }
        });

        child.on('exit', (code) => {
          clearTimeout(timer);
          if (code === 0) {
            resolve();
          } else {
            reject(new Error(`Child exited with non-zero exit code: ${code}`));
          }
        });
      });

      child.send({ type: 'SHUTDOWN_SIGNAL', signal: 'SIGTERM' });

      await shutdownPromise;
      expect(stoppedReceived).toBe(true);
      expect(child.exitCode).toBe(0);
    }, 45000);

    it.runIf(process.platform !== 'win32')(
      'S-11: [POSIX Only] handles OS SIGTERM signal and exits with code 0',
      async () => {
        const childCode = `
          import { WorkerService } from './apps/worker/src/worker.js';

          const mockPipeline = { processDocument: async () => {} };
          const mockGraphWorker = {
            start: async () => {},
            stop: async () => {},
            registerWorkspace: async () => {},
            isOperational: () => true,
            isDegraded: () => false,
            isStandby: () => false,
          };
          const mockReconciliation = { executeStartupReconciliation: async () => ({ locked: true, errors: [] }), start: () => {}, stop: async () => {} };
          const mockRecovery = { start: () => {}, stop: async () => {} };
          const mockHeartbeat = { start: async () => {}, stop: async () => {}, recordJobActivity: () => {} };

          const worker = new WorkerService(mockPipeline, mockGraphWorker, mockRecovery, mockReconciliation, mockHeartbeat);
          await worker.start({ skipWorkspaceValidation: true });

          process.on('SIGTERM', async () => {
            await worker.stop('SIGTERM');
            process.exit(0);
          });

          console.log('[MINDVAULT_WORKER_READY]');
        `;

        const child = fork('-e', [childCode], {
          cwd: REPO_ROOT,
          execArgv: ['--import', 'tsx'],
          stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
          env: { ...process.env, NODE_ENV: 'test', AUTHORIZED_WORKSPACE_ID: 'ws-posix-test' },
        });

        spawnedChildren.add(child);

        // Await readiness
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('POSIX child startup timeout')), 25000);
          child.stdout?.on('data', (d) => {
            if (d.toString().includes('[MINDVAULT_WORKER_READY]')) {
              clearTimeout(timer);
              resolve();
            }
          });
          child.on('error', (err) => {
            clearTimeout(timer);
            reject(err);
          });
          child.on('exit', (code) => {
            clearTimeout(timer);
            reject(new Error(`POSIX child exited prematurely with code ${code} before emitting readiness`));
          });
        });

        // Send real OS SIGTERM
        const exitPromise = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
          child.on('exit', (code, signal) => resolve({ code, signal }));
        });

        child.kill('SIGTERM');
        const exitResult = await exitPromise;

        // On POSIX, Node exit(0) produces code 0
        expect(exitResult.code).toBe(0);
      },
      45000,
    );

    it('S-12: [Windows Only] documents Windows kernel TerminateProcess boundary on child.kill(SIGTERM)', async () => {
      if (process.platform !== 'win32') {
        // Assert non-Windows platform skips this behavioral documentation test
        expect(true).toBe(true);
        return;
      }

      // Proves and documents the Win32 kernel limitation discovered in Experiment A:
      // libuv deps/uv/src/win/process.c maps child.kill('SIGTERM') to TerminateProcess(),
      // terminating the child immediately with code=null, signal=SIGTERM without executing JS handlers.
      const childCode = `
        let handlerExecuted = false;
        process.on('SIGTERM', () => {
          handlerExecuted = true;
          console.log('[HANDLER_RAN]');
        });
        console.log('[CHILD_READY]');
        setInterval(() => {}, 1000);
      `;

      const child = fork('-e', [childCode], {
        cwd: REPO_ROOT,
        execArgv: ['--import', 'tsx'],
        stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
      });

      spawnedChildren.add(child);

      let handlerRan = false;
      child.stdout?.on('data', (d) => {
        if (d.toString().includes('[HANDLER_RAN]')) {
          handlerRan = true;
        }
      });

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Probe startup timeout')), 5000);
        child.stdout?.on('data', (d) => {
          if (d.toString().includes('[CHILD_READY]')) {
            clearTimeout(timer);
            resolve();
          }
        });
      });

      const exitPromise = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
        child.on('exit', (code, signal) => resolve({ code, signal }));
      });

      child.kill('SIGTERM');
      const exitResult = await exitPromise;

      // Documents expected Win32 behavior:
      // libuv invokes TerminateProcess, resulting in null exit code and SIGTERM signal,
      // and the JavaScript SIGTERM handler is bypassed.
      expect(exitResult.code).toBeNull();
      expect(exitResult.signal).toBe('SIGTERM');
      expect(handlerRan).toBe(false);
    });
  });

  // =========================================================================
  // Section 6: Queue Contracts & Invariant Preservation
  // =========================================================================
  describe('Section 6: Queue Contracts & Invariant Preservation', () => {
    it('S-13: preserves Phase 6.4.1 canonical queue naming contracts across all capabilities', () => {
      const wsId = 'ws-contract-check';

      // 1. Ingestion queue contracts
      expect(getDocumentQueueName(wsId)).toBe('document-processing:ws-contract-check');
      expect(getDocumentQueueName(wsId, 'local')).toBe('document-processing:ws-contract-check:local');
      expect(getDocumentQueueName(wsId, 'cloud')).toBe('document-processing:ws-contract-check:cloud');

      // 2. Graph queue contracts
      expect(getGraphQueueName(wsId)).toBe('graph-extraction:ws-contract-check');
      expect(getGraphQueueName(wsId, 'local')).toBe('graph-extraction:ws-contract-check:local');
      expect(getGraphQueueName(wsId, 'cloud')).toBe('graph-extraction:ws-contract-check:cloud');

      // 3. BullMQ safe naming conversion contracts
      expect(toBullQueueName('document-processing:ws-contract-check:cloud')).toBe(
        'document-processing--ws-contract-check--cloud',
      );
    });
  });
});
