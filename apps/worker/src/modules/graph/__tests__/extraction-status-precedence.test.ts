/**
 * MindVault — Phase 6.4.4: Error Classification, Deterministic Retries & Status Precedence Test Suite
 *
 * Verifies the requirements from Phase 6.4 Blueprint v4.5.6 (§6.4.2, §6.4.4, §6.8.1, §6.9, §6.10, Task 6.4.4, AC-05, AC-10, AC-24):
 * - TC-01: All-success extraction -> COMPLETED (receipt valid, s = total, f = 0)
 * - TC-02: Zero-relation extraction -> COMPLETED (receipt valid, zero relations is valid outcome)
 * - TC-03: Partial extraction success with permanent chunk error -> PARTIAL (receipt valid, s > 0, f > 0, triples preserved)
 * - TC-04: 100% permanent chunk failure -> FAILED (receipt valid, s = 0, f = total, 0 retries wasted)
 * - TC-05: Transient infrastructure failure throws ExtractionTransientError, leaving status in PROCESSING with null receipt
 * - TC-06: Strict validation invariants in validateFinalizationReceipt (rejects invalid/imbalanced counters, status mismatches)
 * - TC-07: Fenced worker halts immediately and writes zero terminal receipts
 * - TC-08: BullMQ exponential backoff delay verification (0s initial, 2s retry 1, 4s retry 2, 3 max attempts)
 * - TC-09: Finalization CAS enforces Tier 1 FOR NO KEY UPDATE and lease generation fencing
 * - TC-10: Stale worker with superseded lease generation fails finalization CAS gracefully without throwing
 * - TC-11: Worker token mismatch in finalization CAS fails gracefully with zero terminal receipt written
 * - TC-12: Expired lease during finalization fails CAS gracefully and ceases writes
 * - TC-13: Permanent chunk failure checkpoint update is fenced on lease generation mismatch and halts chunk iteration
 * - TC-14: Authoritative chunkManifestHash contract verification (Part A: invalid hash invalidates checkpoint; Part B: match resumes safely)
 * - TC-15: Multi-attempt transient retry and resume lifecycle preserves checkpoints and completes cleanly on attempt 3
 * - TC-16: Infrastructure retry exhaustion propagates transient errors, never stamps FAILED, leaves status PROCESSING with null receipt
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// In-Memory Database Mock for Self-Contained Unit & Adversarial Testing
// ---------------------------------------------------------------------------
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
        const doc = { id: data.id || `doc-${Date.now()}-${Math.random()}`, ...data };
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
        if (!doc) return 1;
        if (sql.includes('graphLeaseGeneration')) {
          const targetRunId = values[2];
          const targetWorkerToken = values[3];
          const targetLeaseGen = values[4];
          if (targetRunId && doc.metadata?.extractionRunId !== targetRunId) {
            return 0;
          }
          if (targetWorkerToken && doc.metadata?.graphWorkerToken !== targetWorkerToken) {
            return 0;
          }
          if (
            targetLeaseGen !== undefined &&
            doc.metadata?.graphLeaseGeneration != null &&
            BigInt(doc.metadata.graphLeaseGeneration) !== BigInt(targetLeaseGen)
          ) {
            return 0;
          }
        }
        try {
          doc.metadata.graphCheckpoint =
            typeof values[0] === 'string' ? JSON.parse(values[0]) : values[0];
        } catch {
          doc.metadata.graphCheckpoint = values[0];
        }
        doc.metadata.graphHeartbeatAt = new Date().toISOString();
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

      // Terminal finalization receipt update (COMPLETED, PARTIAL, or FAILED)
      if (sql.includes("'{graphFinalizationReceipt}'")) {
        if (!doc) return 1;
        const targetRunId = values[2];
        const targetWorkerToken = values[3];
        const targetLeaseGen = values[4];

        if (targetRunId && doc.metadata?.extractionRunId !== targetRunId) {
          return 0;
        }
        if (targetWorkerToken && doc.metadata?.graphWorkerToken !== targetWorkerToken) {
          return 0;
        }
        if (
          targetLeaseGen !== undefined &&
          doc.metadata?.graphLeaseGeneration != null &&
          BigInt(doc.metadata.graphLeaseGeneration) !== BigInt(targetLeaseGen)
        ) {
          return 0;
        }

        const expiresAt = doc.metadata?.graphLeaseExpiresAt
          ? new Date(doc.metadata.graphLeaseExpiresAt).getTime()
          : 0;
        if (expiresAt > 0 && expiresAt <= Date.now()) {
          return 0;
        }

        try {
          doc.metadata.graphFinalizationReceipt =
            typeof values[0] === 'string' ? JSON.parse(values[0]) : values[0];
        } catch {
          doc.metadata.graphFinalizationReceipt = values[0];
        }

        if (sql.includes('"PARTIAL"')) {
          doc.metadata.graphStatus = 'PARTIAL';
        } else if (sql.includes('"FAILED"')) {
          doc.metadata.graphStatus = 'FAILED';
        } else {
          doc.metadata.graphStatus = 'COMPLETED';
        }
        doc.metadata.graphWorkerToken = null;
        doc.metadata.graphLeaseExpiresAt = null;
        doc.metadata.graphHeartbeatAt = null;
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
        doc.metadata.graphLeaseExpiresAt = new Date(Date.now() + 60000).toISOString();
        const currentGen = BigInt(doc.metadata.graphLeaseGeneration || 0);
        doc.metadata.graphLeaseGeneration = (currentGen + 1n).toString();
        return 1;
      }

      // Heartbeat renewal
      if (sql.includes("'{graphHeartbeatAt}'") && sql.includes("'{graphLeaseExpiresAt}'")) {
        if (!doc) return 1;
        const targetWorkerToken = values[0];
        const targetRunId = values[1];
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

      // Failure-safe conditional lease release (clear token and lease expiry on error/deferral)
      if (
        sql.includes("'{graphWorkerToken}', 'null'::jsonb") &&
        sql.includes("'{graphLeaseExpiresAt}', 'null'::jsonb")
      ) {
        if (!doc) return 1;
        if (sql.includes('graphLeaseGeneration')) {
          const targetRunId = values[1];
          const targetWorkerToken = values[2];
          const targetLeaseGen = values[3];
          if (targetRunId && doc.metadata?.extractionRunId !== targetRunId) {
            return 0;
          }
          if (targetWorkerToken && doc.metadata?.graphWorkerToken !== targetWorkerToken) {
            return 0;
          }
          if (
            targetLeaseGen !== undefined &&
            doc.metadata?.graphLeaseGeneration != null &&
            BigInt(doc.metadata.graphLeaseGeneration) !== BigInt(targetLeaseGen)
          ) {
            return 0;
          }
        } else {
          const targetWorkerToken = values[1];
          if (targetWorkerToken && doc.metadata?.graphWorkerToken !== targetWorkerToken) {
            return 0;
          }
        }
        doc.metadata.graphWorkerToken = null;
        doc.metadata.graphLeaseExpiresAt = null;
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

      // Tier 1 Document Row Lock: FOR NO KEY UPDATE
      if (sql.includes('FOR NO KEY UPDATE')) {
        let doc: any = null;
        for (const val of values) {
          if (typeof val === 'string' && dbState.documents.has(val)) {
            doc = dbState.documents.get(val);
            break;
          }
        }
        if (!doc && dbState.documents.size > 0) {
          doc = Array.from(dbState.documents.values())[0];
        }
        if (doc) {
          return [{ id: doc.id, metadata: doc.metadata }];
        }
        return [];
      }

      // Finalization receipt check in worker claim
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

vi.mock('../../../lib/prisma.js', () => ({
  prisma: mockPrisma,
}));

import { prisma } from '../../../lib/prisma.js';
import { GraphExtractionWorker } from '../worker/graph-extraction.worker.js';
import { GraphExtractionService } from '../services/graph-extraction.service.js';
import { MockExtractionProvider } from '../providers/mock-extraction.provider.js';
import { graphRepository } from '../repositories/graph.repository.js';
import {
  ExtractionTransientError,
  ExtractionPermanentError,
} from '../errors/extraction-error.classifier.js';
import { ExtractionFencedError } from '../errors/extraction-fenced.error.js';
import {
  type GraphFinalizationReceipt,
  validateFinalizationReceipt,
  GRAPH_QUEUE_DEFAULT_JOB_OPTIONS,
  computeChunkManifestHash,
} from '@mindvault/shared';
import crypto from 'node:crypto';

describe('MindVault Task 6.4.4 — Error Classification, Deterministic Retries & Status Precedence Suite', () => {
  let wsId: string;
  let userId: string;
  let mockRedis: any;

  beforeAll(async () => {
    const ws = await prisma.workspace.create({
      data: { name: 'Status Precedence Test WS', slug: `status-ws-${Date.now()}` },
    });
    wsId = ws.id;

    const user = await prisma.user.create({
      data: {
        email: `status-user-${Date.now()}@mindvault.dev`,
        passwordHash: 'dummy',
        name: 'Status Tester',
      },
    });
    userId = user.id;
  });

  afterAll(async () => {
    await prisma.document.deleteMany({ where: { workspaceId: wsId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.workspace.deleteMany({ where: { id: wsId } });
  });

  beforeEach(() => {
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    dbState.documents.clear();
    dbState.chunks.clear();
    dbState.casResultOverride = null;
    dbState.queryRawResultOverride = null;

    mockRedis = {
      set: vi.fn().mockResolvedValue('OK'),
      get: vi.fn().mockResolvedValue(null),
      del: vi.fn().mockResolvedValue(1),
      eval: vi.fn().mockResolvedValue(1),
    };
  });

  async function createTestDoc(chunkCount: number, overrides: Record<string, any> = {}) {
    const runId = `run_${Date.now()}_${Math.random().toString(36).substring(7)}`;
    const docId = `doc_${Date.now()}_${Math.random().toString(36).substring(7)}`;

    const doc = await prisma.document.create({
      data: {
        id: docId,
        workspaceId: wsId,
        uploadedById: userId,
        originalName: `test_${docId}.pdf`,
        mimeType: 'application/pdf',
        extension: 'pdf',
        sizeBytes: BigInt(2048),
        storageKey: `key_${docId}`,
        checksum: crypto.createHash('sha256').update(`content_${docId}`).digest('hex'),
        metadata: {
          extractionRunId: runId,
          graphStatus: 'QUEUED',
          graphAttempts: 1,
          graphHeartbeatAt: new Date().toISOString(),
          graphLeaseExpiresAt: new Date(Date.now() + 60000).toISOString(),
          ...overrides,
        },
      },
    });

    const chunks = [];
    for (let i = 0; i < chunkCount; i++) {
      const chunk = await prisma.documentChunk.create({
        data: {
          documentId: doc.id,
          workspaceId: wsId,
          chunkIndex: i,
          content: `Chunk ${i} content for status precedence validation`,
          tokenCount: 15,
        },
      });
      chunks.push(chunk);
    }

    return { docId: doc.id, runId, chunks };
  }

  // ---------------------------------------------------------------------------
  // TC-01: All-Success Extraction -> COMPLETED
  // ---------------------------------------------------------------------------
  it('TC-01: all chunks succeed (s = N, f = 0) -> transitions to COMPLETED with valid receipt', async () => {
    const { docId, runId } = await createTestDoc(3);

    const mockProvider = new MockExtractionProvider();
    const service = new GraphExtractionService({
      graphRepo: graphRepository,
      provider: mockProvider,
    });
    const worker = new GraphExtractionWorker(service);
    (worker as any).redisClient = mockRedis;

    vi.spyOn(service, 'extractFromChunk').mockResolvedValue({
      chunkId: 'chk',
      documentId: docId,
      workspaceId: wsId,
      entitiesExtracted: 2,
      entitiesResolved: 2,
      mentionsCreated: 2,
      relationsExtracted: 1,
      relationsPersisted: 1,
      evidenceCreated: 1,
      durationMs: 5,
    });

    const mockJob: any = {
      id: `job_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 1,
    };

    await worker.processJob(mockJob, 'token_tc01');

    const finalDoc = await prisma.document.findUnique({ where: { id: docId } });
    const meta = finalDoc?.metadata as any;

    expect(meta.graphStatus).toBe('COMPLETED');
    expect(meta.graphWorkerToken).toBeNull();
    expect(meta.graphFinalizationReceipt).toBeDefined();

    const receipt: GraphFinalizationReceipt = meta.graphFinalizationReceipt;
    expect(receipt.terminalStatus).toBe('COMPLETED');
    expect(receipt.chunkCount).toBe(3);
    expect(receipt.processedChunksCount).toBe(3);
    expect(receipt.succeededChunksCount).toBe(3);
    expect(receipt.failedChunksCount).toBe(0);
    expect(receipt.extractionRunId).toBe(runId);

    // Validate using authoritative schema validator
    expect(validateFinalizationReceipt(receipt, runId, receipt.chunkManifestHash, 3)).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // TC-02: Zero Extracted Relations -> COMPLETED (Valid Success Outcome)
  // ---------------------------------------------------------------------------
  it('TC-02: chunks contain zero extractable relations -> completes cleanly as COMPLETED with receipt', async () => {
    const { docId, runId } = await createTestDoc(2);

    const mockProvider = new MockExtractionProvider();
    const service = new GraphExtractionService({
      graphRepo: graphRepository,
      provider: mockProvider,
    });
    const worker = new GraphExtractionWorker(service);
    (worker as any).redisClient = mockRedis;

    // Simulate model returning 0 entities and 0 relations for both chunks
    vi.spyOn(service, 'extractFromChunk').mockResolvedValue({
      chunkId: 'chk_zero',
      documentId: docId,
      workspaceId: wsId,
      entitiesExtracted: 0,
      entitiesResolved: 0,
      mentionsCreated: 0,
      relationsExtracted: 0,
      relationsPersisted: 0,
      evidenceCreated: 0,
      durationMs: 3,
    });

    const mockJob: any = {
      id: `job_zero_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 1,
    };

    await worker.processJob(mockJob, 'token_tc02');

    const finalDoc = await prisma.document.findUnique({ where: { id: docId } });
    const meta = finalDoc?.metadata as any;

    expect(meta.graphStatus).toBe('COMPLETED');
    expect(meta.graphFinalizationReceipt).toBeDefined();
    expect(meta.graphFinalizationReceipt.terminalStatus).toBe('COMPLETED');
    expect(meta.graphFinalizationReceipt.succeededChunksCount).toBe(2);
    expect(meta.graphFinalizationReceipt.failedChunksCount).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // TC-03: Partial Success (S > 0, F > 0) -> PARTIAL
  // ---------------------------------------------------------------------------
  it('TC-03: permanent failure on subset of chunks (s > 0, f > 0) -> transitions to PARTIAL with valid receipt', async () => {
    const { docId, runId, chunks } = await createTestDoc(3);

    const mockProvider = new MockExtractionProvider();
    const service = new GraphExtractionService({
      graphRepo: graphRepository,
      provider: mockProvider,
    });
    const worker = new GraphExtractionWorker(service);
    (worker as any).redisClient = mockRedis;

    // Chunk 0 succeeds, Chunk 1 fails permanently (schema error), Chunk 2 succeeds
    vi.spyOn(service, 'extractFromChunk').mockImplementation(async (_ws, _doc, chunkId) => {
      if (chunkId === chunks[1].id) {
        const syntaxErr = new SyntaxError('Unexpected token < in JSON at position 0');
        throw syntaxErr;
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

    const mockJob: any = {
      id: `job_partial_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 1,
    };

    await worker.processJob(mockJob, 'token_tc03');

    const finalDoc = await prisma.document.findUnique({ where: { id: docId } });
    const meta = finalDoc?.metadata as any;

    expect(meta.graphStatus).toBe('PARTIAL');
    expect(meta.graphWorkerToken).toBeNull();
    expect(meta.graphFinalizationReceipt).toBeDefined();

    const receipt: GraphFinalizationReceipt = meta.graphFinalizationReceipt;
    expect(receipt.terminalStatus).toBe('PARTIAL');
    expect(receipt.chunkCount).toBe(3);
    expect(receipt.processedChunksCount).toBe(3);
    expect(receipt.succeededChunksCount).toBe(2);
    expect(receipt.failedChunksCount).toBe(1);

    // Validate receipt invariants
    expect(validateFinalizationReceipt(receipt, runId, receipt.chunkManifestHash, 3)).toBe(true);

    // Checkpoint must reflect partial progress
    expect(meta.graphCheckpoint).toBeDefined();
    expect(meta.graphCheckpoint.lastCompletedChunkIndex).toBe(2);
    expect(meta.graphCheckpoint.succeededChunksCount).toBe(2);
    expect(meta.graphCheckpoint.failedChunksCount).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // TC-04: 100% Permanent Chunk Failure (S = 0, F = N) -> FAILED (Zero Retries Wasted)
  // ---------------------------------------------------------------------------
  it('TC-04: all chunks fail permanently -> commits terminal FAILED receipt without throwing transient error', async () => {
    const { docId, runId } = await createTestDoc(2);

    const mockProvider = new MockExtractionProvider();
    const service = new GraphExtractionService({
      graphRepo: graphRepository,
      provider: mockProvider,
    });
    const worker = new GraphExtractionWorker(service);
    (worker as any).redisClient = mockRedis;

    // Both chunks throw unparseable/permanent content errors
    vi.spyOn(service, 'extractFromChunk').mockRejectedValue(
      new ExtractionPermanentError('Unparseable corrupt binary content in chunk text'),
    );

    const mockJob: any = {
      id: `job_failed_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 1,
    };

    // Must resolve cleanly without throwing ExtractionTransientError
    await expect(worker.processJob(mockJob, 'token_tc04')).resolves.not.toThrow();

    const finalDoc = await prisma.document.findUnique({ where: { id: docId } });
    const meta = finalDoc?.metadata as any;

    expect(meta.graphStatus).toBe('FAILED');
    expect(meta.graphWorkerToken).toBeNull();
    expect(meta.graphFinalizationReceipt).toBeDefined();

    const receipt: GraphFinalizationReceipt = meta.graphFinalizationReceipt;
    expect(receipt.terminalStatus).toBe('FAILED');
    expect(receipt.chunkCount).toBe(2);
    expect(receipt.processedChunksCount).toBe(2);
    expect(receipt.succeededChunksCount).toBe(0);
    expect(receipt.failedChunksCount).toBe(2);

    expect(validateFinalizationReceipt(receipt, runId, receipt.chunkManifestHash, 2)).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // TC-05: Transient Infrastructure Failure -> Throws ExtractionTransientError (Retains PROCESSING)
  // ---------------------------------------------------------------------------
  it('TC-05: transient error (HTTP 429) throws ExtractionTransientError, leaves status PROCESSING with null receipt', async () => {
    const { docId, runId } = await createTestDoc(2);

    const mockProvider = new MockExtractionProvider();
    const service = new GraphExtractionService({
      graphRepo: graphRepository,
      provider: mockProvider,
    });
    const worker = new GraphExtractionWorker(service);
    (worker as any).redisClient = mockRedis;

    // Simulate upstream LLM 429 Rate Limit
    const rateLimitError = new Error('HTTP 429: Too Many Requests (RESOURCE_EXHAUSTED)');
    (rateLimitError as any).status = 429;
    vi.spyOn(service, 'extractFromChunk').mockRejectedValue(rateLimitError);

    const mockJob: any = {
      id: `job_transient_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 1,
    };

    let thrownError: any = null;
    try {
      await worker.processJob(mockJob, 'token_tc05');
    } catch (err) {
      thrownError = err;
    }

    expect(thrownError).toBeInstanceOf(ExtractionTransientError);
    expect(thrownError.cause).toBe(rateLimitError);

    // PostgreSQL state must remain PROCESSING without a terminal receipt
    const finalDoc = await prisma.document.findUnique({ where: { id: docId } });
    const meta = finalDoc?.metadata as any;

    expect(meta.graphStatus).toBe('PROCESSING');
    expect(meta.graphFinalizationReceipt).toBeUndefined();
  });

  // ---------------------------------------------------------------------------
  // TC-06: Strict Invariant Validation in validateFinalizationReceipt (AC-24)
  // ---------------------------------------------------------------------------
  describe('TC-06: validateFinalizationReceipt AC-24 invariant enforcement', () => {
    const validReceipt: GraphFinalizationReceipt = {
      terminalStatus: 'COMPLETED',
      extractionRunId: 'run_valid_123',
      chunkManifestHash: 'manifest_hash_abc',
      completedAt: new Date().toISOString(),
      chunkCount: 5,
      processedChunksCount: 5,
      succeededChunksCount: 5,
      failedChunksCount: 0,
    };

    it('accepts valid COMPLETED, PARTIAL, and FAILED receipts', () => {
      expect(
        validateFinalizationReceipt(validReceipt, 'run_valid_123', 'manifest_hash_abc', 5),
      ).toBe(true);

      const partialReceipt: GraphFinalizationReceipt = {
        ...validReceipt,
        terminalStatus: 'PARTIAL',
        succeededChunksCount: 3,
        failedChunksCount: 2,
      };
      expect(
        validateFinalizationReceipt(partialReceipt, 'run_valid_123', 'manifest_hash_abc', 5),
      ).toBe(true);

      const failedReceipt: GraphFinalizationReceipt = {
        ...validReceipt,
        terminalStatus: 'FAILED',
        succeededChunksCount: 0,
        failedChunksCount: 5,
      };
      expect(
        validateFinalizationReceipt(failedReceipt, 'run_valid_123', 'manifest_hash_abc', 5),
      ).toBe(true);
    });

    it('rejects negative chunk counters', () => {
      const invalid = { ...validReceipt, succeededChunksCount: -1 };
      expect(validateFinalizationReceipt(invalid, 'run_valid_123', 'manifest_hash_abc', 5)).toBe(
        false,
      );
    });

    it('rejects non-integer chunk counters', () => {
      const invalid = { ...validReceipt, succeededChunksCount: 2.5 };
      expect(validateFinalizationReceipt(invalid, 'run_valid_123', 'manifest_hash_abc', 5)).toBe(
        false,
      );
    });

    it('rejects imbalanced counters where processed !== succeeded + failed', () => {
      const invalid = {
        ...validReceipt,
        processedChunksCount: 5,
        succeededChunksCount: 4,
        failedChunksCount: 0, // 4 + 0 !== 5
      };
      expect(validateFinalizationReceipt(invalid, 'run_valid_123', 'manifest_hash_abc', 5)).toBe(
        false,
      );
    });

    it('rejects imbalanced counters where processed !== chunkCount', () => {
      const invalid = {
        ...validReceipt,
        processedChunksCount: 4,
        succeededChunksCount: 4,
        failedChunksCount: 0,
        chunkCount: 5,
      };
      expect(validateFinalizationReceipt(invalid, 'run_valid_123', 'manifest_hash_abc', 5)).toBe(
        false,
      );
    });

    it('rejects COMPLETED status when failedChunksCount > 0', () => {
      const invalid: GraphFinalizationReceipt = {
        ...validReceipt,
        terminalStatus: 'COMPLETED',
        succeededChunksCount: 4,
        failedChunksCount: 1,
      };
      expect(validateFinalizationReceipt(invalid, 'run_valid_123', 'manifest_hash_abc', 5)).toBe(
        false,
      );
    });

    it('rejects PARTIAL status when failedChunksCount is 0 or succeededChunksCount is 0', () => {
      const allSucceeded: GraphFinalizationReceipt = {
        ...validReceipt,
        terminalStatus: 'PARTIAL',
        succeededChunksCount: 5,
        failedChunksCount: 0,
      };
      expect(
        validateFinalizationReceipt(allSucceeded, 'run_valid_123', 'manifest_hash_abc', 5),
      ).toBe(false);

      const allFailed: GraphFinalizationReceipt = {
        ...validReceipt,
        terminalStatus: 'PARTIAL',
        succeededChunksCount: 0,
        failedChunksCount: 5,
      };
      expect(validateFinalizationReceipt(allFailed, 'run_valid_123', 'manifest_hash_abc', 5)).toBe(
        false,
      );
    });

    it('rejects FAILED status when succeededChunksCount > 0', () => {
      const invalid: GraphFinalizationReceipt = {
        ...validReceipt,
        terminalStatus: 'FAILED',
        succeededChunksCount: 1,
        failedChunksCount: 4,
      };
      expect(validateFinalizationReceipt(invalid, 'run_valid_123', 'manifest_hash_abc', 5)).toBe(
        false,
      );
    });

    it('rejects mismatched extractionRunId, chunkManifestHash, or totalChunks', () => {
      expect(validateFinalizationReceipt(validReceipt, 'wrong_run', 'manifest_hash_abc', 5)).toBe(
        false,
      );
      expect(validateFinalizationReceipt(validReceipt, 'run_valid_123', 'wrong_hash', 5)).toBe(
        false,
      );
      expect(
        validateFinalizationReceipt(validReceipt, 'run_valid_123', 'manifest_hash_abc', 6),
      ).toBe(false);
    });

    it('rejects invalid completedAt timestamp strings', () => {
      const invalid = { ...validReceipt, completedAt: 'invalid-date-string' };
      expect(validateFinalizationReceipt(invalid, 'run_valid_123', 'manifest_hash_abc', 5)).toBe(
        false,
      );
    });
  });

  // ---------------------------------------------------------------------------
  // TC-07: Fenced Worker Halts Execution Immediately Without Terminal Receipt
  // ---------------------------------------------------------------------------
  it('TC-07: worker encountering ExtractionFencedError halts immediately and writes zero terminal receipts', async () => {
    const { docId, runId } = await createTestDoc(3);

    const mockProvider = new MockExtractionProvider();
    const service = new GraphExtractionService({
      graphRepo: graphRepository,
      provider: mockProvider,
    });
    const worker = new GraphExtractionWorker(service);
    (worker as any).redisClient = mockRedis;

    vi.spyOn(service, 'extractFromChunk').mockRejectedValue(
      new ExtractionFencedError('Fenced: workerToken mismatch in database CAS'),
    );

    const mockJob: any = {
      id: `job_fenced_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 1,
    };

    await worker.processJob(mockJob, 'token_tc07');

    const finalDoc = await prisma.document.findUnique({ where: { id: docId } });
    const meta = finalDoc?.metadata as any;

    // Must NOT have committed any terminal receipt
    expect(meta.graphFinalizationReceipt).toBeUndefined();
    // Status must NOT be COMPLETED, PARTIAL, or FAILED
    expect(meta.graphStatus).toBe('PROCESSING');
  });

  // ---------------------------------------------------------------------------
  // TC-08: BullMQ Backoff Configuration & Exact Delay Mathematics
  // ---------------------------------------------------------------------------
  it('TC-08: verifies BullMQ retry configuration delivers exact 2s and 4s delays over 3 attempts', () => {
    expect(GRAPH_QUEUE_DEFAULT_JOB_OPTIONS.attempts).toBe(3);
    expect(GRAPH_QUEUE_DEFAULT_JOB_OPTIONS.backoff.type).toBe('exponential');
    expect(GRAPH_QUEUE_DEFAULT_JOB_OPTIONS.backoff.delay).toBe(2000);

    const baseDelay = GRAPH_QUEUE_DEFAULT_JOB_OPTIONS.backoff.delay;

    // BullMQ standard formula: Math.round(Math.pow(2, attemptsMade - 1) * delay)
    // Attempt 1: Initial execution, delay = 0
    const attempt1Delay = 0;
    expect(attempt1Delay).toBe(0);

    // Attempt 2 (1st retry, attemptsMade = 1): Math.pow(2, 0) * 2000 = 2000ms (2s)
    const attempt2Delay = Math.round(Math.pow(2, 1 - 1) * baseDelay);
    expect(attempt2Delay).toBe(2000);

    // Attempt 3 (2nd retry, attemptsMade = 2): Math.pow(2, 1) * 2000 = 4000ms (4s)
    const attempt3Delay = Math.round(Math.pow(2, 2 - 1) * baseDelay);
    expect(attempt3Delay).toBe(4000);
  });

  // ---------------------------------------------------------------------------
  // TC-09: Finalization CAS Enforces Tier 1 FOR NO KEY UPDATE and Lease Fencing
  // ---------------------------------------------------------------------------
  it('TC-09: finalization CAS enforces Tier 1 FOR NO KEY UPDATE and lease generation fencing', async () => {
    const { docId, runId } = await createTestDoc(2);

    const mockProvider = new MockExtractionProvider();
    const service = new GraphExtractionService({
      graphRepo: graphRepository,
      provider: mockProvider,
    });
    const worker = new GraphExtractionWorker(service);
    (worker as any).redisClient = mockRedis;

    vi.spyOn(service, 'extractFromChunk').mockResolvedValue({
      chunkId: 'chk',
      documentId: docId,
      workspaceId: wsId,
      entitiesExtracted: 1,
      entitiesResolved: 1,
      relationsExtracted: 1,
      relationsResolved: 1,
      __persistedInTransaction: true,
    } as any);

    const queryRawSpy = vi.spyOn(prisma, '$queryRaw');

    const mockJob: any = {
      id: `job_tc09_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 1,
    };

    const receipt = await worker.processJob(mockJob, 'token_tc09');

    // 1. Must return a valid finalization receipt
    expect(receipt).toBeDefined();
    expect(receipt?.terminalStatus).toBe('COMPLETED');

    // 2. Must execute Tier 1 FOR NO KEY UPDATE query during finalizeTerminalStatus
    const hasRowLock = queryRawSpy.mock.calls.some((call: any[]) => {
      const sql = call[0]?.raw
        ? call[0].raw.join(' ')
        : Array.isArray(call[0])
          ? call[0].join(' ')
          : String(call[0]);
      return sql.includes('FOR NO KEY UPDATE') && sql.includes('"documents"');
    });
    expect(hasRowLock).toBe(true);

    // 3. Document in database must be COMPLETED, have finalization receipt, and cleared tokens
    const finalDoc = await prisma.document.findUnique({ where: { id: docId } });
    const meta = finalDoc?.metadata as any;
    expect(meta.graphStatus).toBe('COMPLETED');
    expect(meta.graphFinalizationReceipt).toBeDefined();
    expect(meta.graphFinalizationReceipt.terminalStatus).toBe('COMPLETED');
    expect(meta.graphWorkerToken).toBeNull();
    expect(meta.graphLeaseExpiresAt).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // TC-10: Stale Worker With Superseded Lease Generation Fails Finalization CAS Gracefully
  // ---------------------------------------------------------------------------
  it('TC-10: stale worker with superseded lease generation fails finalization CAS gracefully without throwing', async () => {
    const { docId, runId, chunks } = await createTestDoc(2);

    const mockProvider = new MockExtractionProvider();
    const service = new GraphExtractionService({
      graphRepo: graphRepository,
      provider: mockProvider,
    });
    const worker = new GraphExtractionWorker(service);
    (worker as any).redisClient = mockRedis;

    // On final chunk, simulate another worker or recovery sweep bumping lease generation in DB
    vi.spyOn(service, 'extractFromChunk').mockImplementation(async (_ws, _doc, chunkId) => {
      if (chunkId === chunks[1].id) {
        const doc = dbState.documents.get(docId);
        if (doc) {
          doc.metadata.graphLeaseGeneration = '999';
          doc.metadata.graphWorkerToken = 'newer_worker_token';
        }
      }
      return {
        chunkId,
        documentId: docId,
        workspaceId: wsId,
        entitiesExtracted: 1,
        entitiesResolved: 1,
        relationsExtracted: 1,
        relationsResolved: 1,
        __persistedInTransaction: true,
      } as any;
    });

    const mockJob: any = {
      id: `job_tc10_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 1,
    };

    // Stale worker must return undefined (graceful exit), not throw and not return a receipt
    const result = await worker.processJob(mockJob, 'stale_worker_token');
    expect(result).toBeUndefined();

    // Terminal receipt must NOT be committed to the database
    const finalDoc = await prisma.document.findUnique({ where: { id: docId } });
    const meta = finalDoc?.metadata as any;
    expect(meta.graphFinalizationReceipt).toBeUndefined();
    expect(meta.graphStatus).not.toBe('COMPLETED');
  });

  // ---------------------------------------------------------------------------
  // TC-11: Worker Token Mismatch in Finalization CAS Fails Gracefully
  // ---------------------------------------------------------------------------
  it('TC-11: worker token mismatch in finalization CAS fails gracefully with zero terminal receipt written', async () => {
    const { docId, runId, chunks } = await createTestDoc(2);

    const mockProvider = new MockExtractionProvider();
    const service = new GraphExtractionService({
      graphRepo: graphRepository,
      provider: mockProvider,
    });
    const worker = new GraphExtractionWorker(service);
    (worker as any).redisClient = mockRedis;

    // Mutate the token in the document right before finalization
    vi.spyOn(service, 'extractFromChunk').mockImplementation(async (_ws, _doc, chunkId) => {
      if (chunkId === chunks[1].id) {
        const doc = dbState.documents.get(docId);
        if (doc) {
          doc.metadata.graphWorkerToken = 'different_owner_token';
        }
      }
      return {
        chunkId,
        documentId: docId,
        workspaceId: wsId,
        entitiesExtracted: 1,
        entitiesResolved: 1,
        relationsExtracted: 1,
        relationsResolved: 1,
        __persistedInTransaction: true,
      } as any;
    });

    const mockJob: any = {
      id: `job_tc11_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 1,
    };

    const result = await worker.processJob(mockJob, 'original_worker_token');
    expect(result).toBeUndefined();

    const finalDoc = await prisma.document.findUnique({ where: { id: docId } });
    const meta = finalDoc?.metadata as any;
    expect(meta.graphFinalizationReceipt).toBeUndefined();
    expect(meta.graphStatus).not.toBe('COMPLETED');
  });

  // ---------------------------------------------------------------------------
  // TC-12: Expired Lease During Finalization Fails CAS Gracefully
  // ---------------------------------------------------------------------------
  it('TC-12: expired lease during finalization fails CAS gracefully and ceases writes', async () => {
    const { docId, runId, chunks } = await createTestDoc(2);

    const mockProvider = new MockExtractionProvider();
    const service = new GraphExtractionService({
      graphRepo: graphRepository,
      provider: mockProvider,
    });
    const worker = new GraphExtractionWorker(service);
    (worker as any).redisClient = mockRedis;

    vi.spyOn(service, 'extractFromChunk').mockImplementation(async (_ws, _doc, chunkId) => {
      if (chunkId === chunks[1].id) {
        const doc = dbState.documents.get(docId);
        if (doc) {
          // Expire lease timestamp in past
          doc.metadata.graphLeaseExpiresAt = new Date(Date.now() - 10000).toISOString();
        }
      }
      return {
        chunkId,
        documentId: docId,
        workspaceId: wsId,
        entitiesExtracted: 1,
        entitiesResolved: 1,
        relationsExtracted: 1,
        relationsResolved: 1,
        __persistedInTransaction: true,
      } as any;
    });

    const mockJob: any = {
      id: `job_tc12_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 1,
    };

    const result = await worker.processJob(mockJob, 'token_tc12');
    expect(result).toBeUndefined();

    const finalDoc = await prisma.document.findUnique({ where: { id: docId } });
    const meta = finalDoc?.metadata as any;
    expect(meta.graphFinalizationReceipt).toBeUndefined();
    expect(meta.graphStatus).not.toBe('COMPLETED');
  });

  // ---------------------------------------------------------------------------
  // TC-13: Permanent Chunk Failure Checkpoint Update Fenced on Lease Generation Mismatch
  // ---------------------------------------------------------------------------
  it('TC-13: permanent chunk failure checkpoint update is fenced on lease generation mismatch and halts chunk iteration', async () => {
    const { docId, runId, chunks } = await createTestDoc(3);

    const mockProvider = new MockExtractionProvider();
    const service = new GraphExtractionService({
      graphRepo: graphRepository,
      provider: mockProvider,
    });
    const worker = new GraphExtractionWorker(service);
    (worker as any).redisClient = mockRedis;

    const extractSpy = vi
      .spyOn(service, 'extractFromChunk')
      .mockImplementation(async (_ws, _doc, chunkId) => {
        if (chunkId === chunks[0].id) {
          // Mutate generation in DB to simulate fencing right before permanent error checkpoint CAS
          const doc = dbState.documents.get(docId);
          if (doc) {
            doc.metadata.graphLeaseGeneration = '999';
          }
          // Permanent failure on chunk 0
          throw new SyntaxError('Unparseable corrupt JSON');
        }
        return {
          chunkId,
          documentId: docId,
          workspaceId: wsId,
          entitiesExtracted: 1,
          entitiesResolved: 1,
          relationsExtracted: 1,
          relationsResolved: 1,
        } as any;
      });

    const mockJob: any = {
      id: `job_tc13_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 1,
    };

    const result = await worker.processJob(mockJob, 'token_tc13');
    expect(result).toBeUndefined();

    // Chunk iteration must have halted immediately after chunk 0 was fenced
    expect(extractSpy).toHaveBeenCalledTimes(1);

    // No terminal receipt must have been written
    const finalDoc = await prisma.document.findUnique({ where: { id: docId } });
    const meta = finalDoc?.metadata as any;
    expect(meta.graphFinalizationReceipt).toBeUndefined();
  });

  // ---------------------------------------------------------------------------
  // TC-14: Authoritative chunkManifestHash Contract Verification
  // ---------------------------------------------------------------------------
  describe('TC-14: Authoritative chunkManifestHash contract verification', () => {
    it('Part A: arbitrary or invalid checkpoint manifest hash invalidates checkpoint and restarts from chunk 0', async () => {
      const { docId, runId, chunks } = await createTestDoc(3);

      // Seed a stale checkpoint with an invalid manifest hash
      const doc = dbState.documents.get(docId);
      doc.metadata.graphCheckpoint = {
        extractionRunId: runId,
        chunkManifestHash: 'invalid_or_stale_hash_xyz',
        lastCompletedChunkIndex: 1,
        lastCompletedChunkId: chunks[1].id,
        processedChunksCount: 2,
        succeededChunksCount: 2,
        failedChunksCount: 0,
      };

      const mockProvider = new MockExtractionProvider();
      const service = new GraphExtractionService({
        graphRepo: graphRepository,
        provider: mockProvider,
      });
      const worker = new GraphExtractionWorker(service);
      (worker as any).redisClient = mockRedis;

      const processedChunkIds: string[] = [];
      vi.spyOn(service, 'extractFromChunk').mockImplementation(async (_ws, _doc, chunkId) => {
        processedChunkIds.push(chunkId);
        return {
          chunkId,
          documentId: docId,
          workspaceId: wsId,
          entitiesExtracted: 1,
          entitiesResolved: 1,
          relationsExtracted: 1,
          relationsResolved: 1,
          __persistedInTransaction: true,
        } as any;
      });

      const mockJob: any = {
        id: `job_tc14a_${docId}`,
        data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
        attemptsMade: 1,
      };

      await worker.processJob(mockJob, 'token_tc14a');

      // Stale checkpoint invalidated: processed all 3 chunks starting from chunk 0!
      expect(processedChunkIds).toEqual([chunks[0].id, chunks[1].id, chunks[2].id]);
    });

    it('Part B: exact canonical chunkManifestHash matches and safely resumes from lastCompletedChunkIndex + 1', async () => {
      const { docId, runId, chunks } = await createTestDoc(3);

      const doc = dbState.documents.get(docId);
      const canonicalHash = computeChunkManifestHash(doc.checksum || doc.id, chunks);

      // Seed valid checkpoint matching canonical manifest hash
      doc.metadata.graphCheckpoint = {
        extractionRunId: runId,
        chunkManifestHash: canonicalHash,
        lastCompletedChunkIndex: 0,
        lastCompletedChunkId: chunks[0].id,
        processedChunksCount: 1,
        succeededChunksCount: 1,
        failedChunksCount: 0,
      };

      const mockProvider = new MockExtractionProvider();
      const service = new GraphExtractionService({
        graphRepo: graphRepository,
        provider: mockProvider,
      });
      const worker = new GraphExtractionWorker(service);
      (worker as any).redisClient = mockRedis;

      const processedChunkIds: string[] = [];
      vi.spyOn(service, 'extractFromChunk').mockImplementation(async (_ws, _doc, chunkId) => {
        processedChunkIds.push(chunkId);
        return {
          chunkId,
          documentId: docId,
          workspaceId: wsId,
          entitiesExtracted: 1,
          entitiesResolved: 1,
          relationsExtracted: 1,
          relationsResolved: 1,
          __persistedInTransaction: true,
        } as any;
      });

      const mockJob: any = {
        id: `job_tc14b_${docId}`,
        data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
        attemptsMade: 1,
      };

      await worker.processJob(mockJob, 'token_tc14b');

      // Resumed from chunk index 1: only chunk 1 and chunk 2 processed!
      expect(processedChunkIds).toEqual([chunks[1].id, chunks[2].id]);
    });
  });

  // ---------------------------------------------------------------------------
  // TC-15: Multi-Attempt Transient Retry and Resume Lifecycle (§6.4.2, §6.8.1, §6.9)
  // ---------------------------------------------------------------------------
  it('TC-15: multi-attempt transient retry and resume lifecycle preserves checkpoints and completes cleanly on attempt 3', async () => {
    const { docId, runId, chunks } = await createTestDoc(3);
    const doc = dbState.documents.get(docId);
    const canonicalHash = computeChunkManifestHash(doc.checksum || doc.id, chunks);

    const mockProvider = new MockExtractionProvider();
    const service = new GraphExtractionService({
      graphRepo: graphRepository,
      provider: mockProvider,
    });
    const worker = new GraphExtractionWorker(service);
    (worker as any).redisClient = mockRedis;

    const processedChunksAttempt1: string[] = [];
    const processedChunksAttempt2: string[] = [];
    const processedChunksAttempt3: string[] = [];

    // --- ATTEMPT 1: Chunk 0 succeeds, Chunk 1 fails with transient network error (ECONNRESET) ---
    vi.spyOn(service, 'extractFromChunk').mockImplementation(async (_ws, _doc, chunkId) => {
      processedChunksAttempt1.push(chunkId);
      if (chunkId === chunks[0].id) {
        return {
          chunkId,
          documentId: docId,
          workspaceId: wsId,
          entitiesExtracted: 2,
          entitiesResolved: 2,
          relationsExtracted: 1,
          relationsResolved: 1,
        } as any;
      }
      if (chunkId === chunks[1].id) {
        const netErr = new Error('ECONNRESET: Connection reset by peer');
        (netErr as any).code = 'ECONNRESET';
        throw netErr;
      }
      return {} as any;
    });

    const mockJobAttempt1: any = {
      id: `job_retry_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 1,
    };

    let attempt1Error: any = null;
    try {
      await worker.processJob(mockJobAttempt1, 'worker_token_att1');
    } catch (err) {
      attempt1Error = err;
    }

    expect(attempt1Error).toBeInstanceOf(ExtractionTransientError);
    expect(processedChunksAttempt1).toEqual([chunks[0].id, chunks[1].id]);

    // Checkpoint must be persisted for chunk 0, status must remain PROCESSING, and no receipt
    const docAfterAttempt1 = await prisma.document.findUnique({ where: { id: docId } });
    const meta1 = docAfterAttempt1?.metadata as any;
    expect(meta1.graphStatus).toBe('PROCESSING');
    expect(meta1.graphFinalizationReceipt).toBeUndefined();
    expect(meta1.graphCheckpoint).toBeDefined();
    expect(meta1.graphCheckpoint.lastCompletedChunkIndex).toBe(0);
    expect(meta1.graphCheckpoint.lastCompletedChunkId).toBe(chunks[0].id);
    expect(meta1.graphCheckpoint.succeededChunksCount).toBe(1);
    expect(meta1.graphCheckpoint.failedChunksCount).toBe(0);
    expect(meta1.graphCheckpoint.chunkManifestHash).toBe(canonicalHash);
    expect(meta1.graphWorkerToken).toBeNull();
    expect(meta1.graphLeaseExpiresAt).toBeNull();

    // --- ATTEMPT 2: Resumes from Chunk 1, fails again with transient HTTP 429 ---
    vi.spyOn(service, 'extractFromChunk').mockImplementation(async (_ws, _doc, chunkId) => {
      processedChunksAttempt2.push(chunkId);
      if (chunkId === chunks[1].id) {
        const rateLimitErr = new Error('HTTP 429: Too Many Requests (RESOURCE_EXHAUSTED)');
        (rateLimitErr as any).status = 429;
        throw rateLimitErr;
      }
      return {} as any;
    });

    const mockJobAttempt2: any = {
      id: `job_retry_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 2,
    };

    let attempt2Error: any = null;
    try {
      await worker.processJob(mockJobAttempt2, 'worker_token_att2');
    } catch (err) {
      attempt2Error = err;
    }

    expect(attempt2Error).toBeInstanceOf(ExtractionTransientError);
    // Crucial: Chunk 0 was NOT re-extracted! Resumed directly at Chunk 1!
    expect(processedChunksAttempt2).toEqual([chunks[1].id]);

    // Checkpoint remains valid at chunk 0, status remains PROCESSING, tokens cleared
    const docAfterAttempt2 = await prisma.document.findUnique({ where: { id: docId } });
    const meta2 = docAfterAttempt2?.metadata as any;
    expect(meta2.graphStatus).toBe('PROCESSING');
    expect(meta2.graphFinalizationReceipt).toBeUndefined();
    expect(meta2.graphCheckpoint.lastCompletedChunkIndex).toBe(0);
    expect(meta2.graphCheckpoint.succeededChunksCount).toBe(1);
    expect(meta2.graphWorkerToken).toBeNull();

    // --- ATTEMPT 3: Resumes from Chunk 1, Chunks 1 and 2 succeed, finalizes to COMPLETED ---
    vi.spyOn(service, 'extractFromChunk').mockImplementation(async (_ws, _doc, chunkId) => {
      processedChunksAttempt3.push(chunkId);
      return {
        chunkId,
        documentId: docId,
        workspaceId: wsId,
        entitiesExtracted: 1,
        entitiesResolved: 1,
        relationsExtracted: 1,
        relationsResolved: 1,
      } as any;
    });

    const mockJobAttempt3: any = {
      id: `job_retry_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 3,
    };

    const finalReceipt = await worker.processJob(mockJobAttempt3, 'worker_token_att3');

    // Resumed from chunk 1: only chunk 1 and chunk 2 processed, chunk 0 was NOT re-extracted
    expect(processedChunksAttempt3).toEqual([chunks[1].id, chunks[2].id]);
    expect(finalReceipt).toBeDefined();
    expect(finalReceipt.terminalStatus).toBe('COMPLETED');
    expect(finalReceipt.chunkCount).toBe(3);
    expect(finalReceipt.processedChunksCount).toBe(3);
    expect(finalReceipt.succeededChunksCount).toBe(3);
    expect(finalReceipt.failedChunksCount).toBe(0);

    const docAfterAttempt3 = await prisma.document.findUnique({ where: { id: docId } });
    const meta3 = docAfterAttempt3?.metadata as any;
    expect(meta3.graphStatus).toBe('COMPLETED');
    expect(meta3.graphFinalizationReceipt).toBeDefined();
    expect(meta3.graphFinalizationReceipt.terminalStatus).toBe('COMPLETED');
    expect(meta3.graphWorkerToken).toBeNull();
    expect(meta3.graphLeaseExpiresAt).toBeNull();

    // Validate receipt with authoritative schema validator
    expect(
      validateFinalizationReceipt(
        meta3.graphFinalizationReceipt,
        runId,
        meta3.graphFinalizationReceipt.chunkManifestHash,
        3,
      ),
    ).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // TC-16: Infrastructure Retry Exhaustion Leaves Status PROCESSING (§6.4.2, §6.9.2)
  // ---------------------------------------------------------------------------
  it('TC-16: infrastructure retry exhaustion propagates transient errors, never stamps FAILED, leaves status PROCESSING with null receipt', async () => {
    const { docId, runId, chunks } = await createTestDoc(2);
    const doc = dbState.documents.get(docId);
    const canonicalHash = computeChunkManifestHash(doc.checksum || doc.id, chunks);

    const mockProvider = new MockExtractionProvider();
    const service = new GraphExtractionService({
      graphRepo: graphRepository,
      provider: mockProvider,
    });
    const worker = new GraphExtractionWorker(service);
    (worker as any).redisClient = mockRedis;

    // Attempt 1: Chunk 0 succeeds, Chunk 1 encounters network error (ECONNRESET)
    vi.spyOn(service, 'extractFromChunk').mockImplementation(async (_ws, _doc, chunkId) => {
      if (chunkId === chunks[0].id) {
        return {
          chunkId,
          documentId: docId,
          workspaceId: wsId,
          entitiesExtracted: 1,
          entitiesResolved: 1,
          relationsExtracted: 1,
          relationsResolved: 1,
        } as any;
      }
      const err1 = new Error('ECONNRESET: Connection reset by peer');
      (err1 as any).code = 'ECONNRESET';
      throw err1;
    });

    const job1: any = {
      id: `job_exhaust_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 1,
    };
    await expect(worker.processJob(job1, 'token_exhaust_1')).rejects.toThrow(ExtractionTransientError);

    const docAfter1 = await prisma.document.findUnique({ where: { id: docId } });
    const meta1 = docAfter1?.metadata as any;
    expect(meta1.graphStatus).toBe('PROCESSING');
    expect(meta1.graphFinalizationReceipt).toBeUndefined();
    expect(meta1.graphWorkerToken).toBeNull();
    expect(meta1.graphLeaseExpiresAt).toBeNull();
    expect(meta1.graphCheckpoint?.lastCompletedChunkIndex).toBe(0);

    // Attempt 2: Resumes at Chunk 1, encounters HTTP 503 Service Unavailable
    vi.spyOn(service, 'extractFromChunk').mockImplementation(async () => {
      const err2 = new Error('HTTP 503 Service Unavailable: Model temporarily overloaded');
      (err2 as any).status = 503;
      throw err2;
    });

    const job2: any = {
      id: `job_exhaust_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 2,
    };
    await expect(worker.processJob(job2, 'token_exhaust_2')).rejects.toThrow(ExtractionTransientError);

    const docAfter2 = await prisma.document.findUnique({ where: { id: docId } });
    const meta2 = docAfter2?.metadata as any;
    expect(meta2.graphStatus).toBe('PROCESSING');
    expect(meta2.graphFinalizationReceipt).toBeUndefined();
    expect(meta2.graphWorkerToken).toBeNull();
    expect(meta2.graphCheckpoint?.lastCompletedChunkIndex).toBe(0);

    // Attempt 3 (Final attempt exhausted in BullMQ): Resumes at Chunk 1, encounters ETIMEDOUT
    vi.spyOn(service, 'extractFromChunk').mockImplementation(async () => {
      const err3 = new Error('ETIMEDOUT: Upstream gateway request timed out');
      (err3 as any).code = 'ETIMEDOUT';
      throw err3;
    });

    const job3: any = {
      id: `job_exhaust_${docId}`,
      data: { documentId: docId, workspaceId: wsId, extractionRunId: runId },
      attemptsMade: 3,
    };
    await expect(worker.processJob(job3, 'token_exhaust_3')).rejects.toThrow(ExtractionTransientError);

    // Post-exhaustion assertions:
    // 1. Status is STILL PROCESSING, NEVER stamped FAILED (§6.4.2 & §6.9.2)
    const docFinal = await prisma.document.findUnique({ where: { id: docId } });
    const finalMeta = docFinal?.metadata as any;
    expect(finalMeta.graphStatus).toBe('PROCESSING');
    expect(finalMeta.graphStatus).not.toBe('FAILED');

    // 2. Terminal receipt is strictly undefined (no terminal receipt was written)
    expect(finalMeta.graphFinalizationReceipt).toBeUndefined();

    // 3. Worker tokens and lease expiry are cleared, releasing the lease for reconciliation sweep
    expect(finalMeta.graphWorkerToken).toBeNull();
    expect(finalMeta.graphLeaseExpiresAt).toBeNull();

    // 4. Checkpoint is preserved intact so that Phase 6.4.5 reconciler can resume or handle cleanly
    expect(finalMeta.graphCheckpoint).toBeDefined();
    expect(finalMeta.graphCheckpoint.lastCompletedChunkIndex).toBe(0);
    expect(finalMeta.graphCheckpoint.lastCompletedChunkId).toBe(chunks[0].id);
    expect(finalMeta.graphCheckpoint.succeededChunksCount).toBe(1);
    expect(finalMeta.graphCheckpoint.chunkManifestHash).toBe(canonicalHash);
  });
});
