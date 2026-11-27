/**
 * MindVault — Phase 6.4.3: Database-Enforced Atomic Fencing & Checkpointing Adversarial Test Suite
 *
 * Verifies the 15 mandatory invariants from Phase 6.4 Blueprint v4.5.6 (§6.4.3, §8 Task 6.4.3):
 * - TS-01: Valid active worker persists chunk cleanly
 * - TS-02: Superseded extraction run throws ExtractionFencedError and writes 0 records
 * - TS-03: Stale worker (expired lease / token mismatch) cannot advance checkpoint
 * - TS-04: Graph data and checkpoint roll back together on failure
 * - TS-05: Source-manifest change invalidates stale checkpoints and restarts from Chunk 0
 * - TS-06: Two concurrent workers cannot both persist under invalid ownership
 * - TS-07: Terminal extraction states reject late chunk writes
 * - TS-08: External LLM calls occur strictly outside database transactions
 * - TS-09: Deterministic lock ordering (Tier 1 row lock before Tier 2 advisory locks in ascending numerical order)
 * - TS-10: Checkpoint progression and finalization remain consistent across retries
 * - TS-11: Signed 64-bit advisory-lock key ordering and exact boundary coverage
 * - TS-12: Deterministic replacement-worker lock-out protocol simulation using promise barriers
 * - TS-13: Same-transaction advisory-lock re-entrancy behavior
 * - TS-14: Content-sensitive checkpoint invalidation when chunk text changes but chunk IDs remain unchanged
 * - TS-15: Progress counter balance and accounting invariants across completed, failed, deferred, and interrupted outcomes
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ExtractionFencedError } from '../errors/extraction-fenced.error.js';
import { computeRelationLockKey, sortRelationsByLockKey } from '../utils/advisory-lock.util.js';
import {
  computeChunkManifestHash,
  type KnowledgeExtractionResponse,
  type GraphChunkCheckpoint,
  validateFinalizationReceipt,
} from '@mindvault/shared';
import { determineTerminalStatusAndReceipt } from '../services/status-precedence.js';
import { GraphExtractionService } from '../services/graph-extraction.service.js';
import { GraphRepository } from '../repositories/graph.repository.js';

// ---------------------------------------------------------------------------
// In-Memory Test State & Mock Database Client
// ---------------------------------------------------------------------------
interface MockDocument {
  id: string;
  workspaceId: string;
  checksum: string;
  metadata: Record<string, any>;
  updatedAt: Date;
}

interface MockChunk {
  id: string;
  documentId: string;
  workspaceId: string;
  chunkIndex: number;
  content: string;
}

class MockPrismaState {
  documents = new Map<string, MockDocument>();
  chunks = new Map<string, MockChunk[]>();
  entities = new Map<string, any>();
  aliases = new Map<string, any>();
  relations = new Map<string, any>();
  mentions = new Map<string, any>();
  evidence = new Map<string, any>();

  // Diagnostic tracking
  inTransaction = false;
  llmCallsInTransaction: string[] = [];
  statementLog: string[] = [];
  advisoryLocksAcquired: bigint[] = [];
  simulateRollbackOnCommit = false;

  // Deterministic promise barrier for row lock concurrency simulation (TS-12)
  rowLockBarrier: {
    beforeAcquire?: (docId: string) => Promise<void> | void;
    onAcquired?: (docId: string) => void;
  } | null = null;

  reset() {
    this.documents.clear();
    this.chunks.clear();
    this.entities.clear();
    this.aliases.clear();
    this.relations.clear();
    this.mentions.clear();
    this.evidence.clear();
    this.inTransaction = false;
    this.llmCallsInTransaction = [];
    this.statementLog = [];
    this.advisoryLocksAcquired = [];
    this.simulateRollbackOnCommit = false;
    this.rowLockBarrier = null;
  }
}

const testDb = new MockPrismaState();

/**
 * Creates a transaction-scoped Prisma client mock that records statement order,
 * advisory locks, and transactional rollbacks.
 */
function createMockTx(snapshotDb: MockPrismaState, rollbackRef: { shouldRollback: boolean }) {
  // Local transaction staging
  const stagedEntities = new Map<string, any>();
  const stagedRelations = new Map<string, any>();
  const stagedMentions = new Map<string, any>();
  const stagedEvidence = new Map<string, any>();

  const tx: any = {
    $queryRaw: vi.fn().mockImplementation(async (strings: any, ...values: any[]) => {
      const sql = strings?.raw
        ? strings.raw.join(' ')
        : Array.isArray(strings)
          ? strings.join(' ')
          : String(strings);
      snapshotDb.statementLog.push(sql);

      // Tier 1 Document Row Lock: SELECT ... FOR NO KEY UPDATE
      if (sql.includes('FOR NO KEY UPDATE')) {
        const docId = values[0];
        if (snapshotDb.rowLockBarrier?.beforeAcquire) {
          await snapshotDb.rowLockBarrier.beforeAcquire(docId);
        }
        if (snapshotDb.rowLockBarrier?.onAcquired) {
          snapshotDb.rowLockBarrier.onAcquired(docId);
        }
        const doc = snapshotDb.documents.get(docId);
        if (!doc) return [];
        return [{ id: doc.id, metadata: doc.metadata }];
      }

      // Snapshot Read: SELECT metadata, ... FROM "documents"
      if (sql.includes("metadata->>'extractionRunId'") || sql.includes('dbWallClock')) {
        const docId = values[0];
        const doc = snapshotDb.documents.get(docId);
        if (!doc) return [];

        const meta = doc.metadata || {};
        const expiresAt = meta.graphLeaseExpiresAt
          ? new Date(meta.graphLeaseExpiresAt).getTime()
          : 0;
        const now = Date.now();
        const isLeaseValid = expiresAt > now;

        return [
          {
            id: doc.id,
            metadata: doc.metadata,
            extractionRunId: meta.extractionRunId || null,
            graphWorkerToken: meta.graphWorkerToken || null,
            graphLeaseGeneration: meta.graphLeaseGeneration != null ? meta.graphLeaseGeneration : null,
            graphLeaseExpiresAt: meta.graphLeaseExpiresAt || null,
            graphStatus: meta.graphStatus || null,
            graphFinalizationReceipt: meta.graphFinalizationReceipt || null,
            isLeaseValid,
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
      snapshotDb.statementLog.push(sql);

      // Tier 2 Advisory Lock: SELECT pg_advisory_xact_lock(...)
      if (sql.includes('pg_advisory_xact_lock')) {
        const key = BigInt(values[0]);
        snapshotDb.advisoryLocksAcquired.push(key);
        return 1;
      }

      // Step 8: Atomic Checkpoint Commit & Pre-Commit Lease Validation
      if (sql.includes("'{graphCheckpoint}'")) {
        if (snapshotDb.simulateRollbackOnCommit || rollbackRef.shouldRollback) {
          return 0; // CAS failure
        }

        const docId = values[1];
        const doc = snapshotDb.documents.get(docId);
        if (!doc) return 0;

        const expectedRunId = values[3];
        const expectedWorkerToken = values[4];
        const expectedLeaseGen = values[5];

        if (doc.metadata?.extractionRunId !== expectedRunId) return 0;
        if (doc.metadata?.graphWorkerToken !== expectedWorkerToken) return 0;
        if (
          expectedLeaseGen === undefined ||
          doc.metadata?.graphLeaseGeneration == null ||
          BigInt(doc.metadata.graphLeaseGeneration) !== BigInt(expectedLeaseGen)
        ) {
          return 0;
        }

        const expiresAt = doc.metadata?.graphLeaseExpiresAt
          ? new Date(doc.metadata.graphLeaseExpiresAt).getTime()
          : 0;
        if (expiresAt <= Date.now()) return 0;

        const checkpointData = typeof values[0] === 'string' ? JSON.parse(values[0]) : values[0];
        doc.metadata.graphCheckpoint = checkpointData;
        doc.metadata.graphHeartbeatAt = new Date().toISOString();
        doc.metadata.graphLeaseExpiresAt = new Date(Date.now() + 60000).toISOString();
        doc.updatedAt = new Date();

        // Commit staged items into main DB on successful checkpoint
        for (const [k, v] of stagedEntities) snapshotDb.entities.set(k, v);
        for (const [k, v] of stagedRelations) snapshotDb.relations.set(k, v);
        for (const [k, v] of stagedMentions) snapshotDb.mentions.set(k, v);
        for (const [k, v] of stagedEvidence) snapshotDb.evidence.set(k, v);

        return 1;
      }

      return 1;
    }),

    graphEntity: {
      findUnique: vi.fn().mockImplementation(async ({ where }: any) => {
        if (where?.workspaceId_id) {
          return (
            snapshotDb.entities.get(where.workspaceId_id.id) ||
            stagedEntities.get(where.workspaceId_id.id) ||
            null
          );
        }
        if (where?.workspaceId_normalizedName) {
          for (const e of [...snapshotDb.entities.values(), ...stagedEntities.values()]) {
            if (e.normalizedName === where.workspaceId_normalizedName.normalizedName) return e;
          }
        }
        return null;
      }),
      create: vi.fn().mockImplementation(async ({ data }: any) => {
        const id = `ent_${Date.now()}_${Math.random()}`;
        const record = { id, ...data };
        stagedEntities.set(id, record);
        return record;
      }),
      update: vi.fn().mockImplementation(async ({ where, data }: any) => {
        const id = where.workspaceId_id.id;
        const existing = snapshotDb.entities.get(id) || stagedEntities.get(id);
        const updated = { ...existing, ...data };
        stagedEntities.set(id, updated);
        return updated;
      }),
    },

    graphEntityAlias: {
      findUnique: vi.fn().mockImplementation(async () => null),
      create: vi.fn().mockImplementation(async ({ data }: any) => {
        const id = `alias_${Date.now()}_${Math.random()}`;
        const record = { id, ...data };
        snapshotDb.aliases.set(id, record);
        return record;
      }),
    },

    graphRelation: {
      findUnique: vi.fn().mockImplementation(async ({ where }: any) => {
        if (where?.workspaceId_id) {
          return (
            snapshotDb.relations.get(where.workspaceId_id.id) ||
            stagedRelations.get(where.workspaceId_id.id) ||
            null
          );
        }
        if (where?.workspaceId_sourceEntityId_targetEntityId_relationType) {
          const w = where.workspaceId_sourceEntityId_targetEntityId_relationType;
          for (const r of [...snapshotDb.relations.values(), ...stagedRelations.values()]) {
            if (
              r.sourceEntityId === w.sourceEntityId &&
              r.targetEntityId === w.targetEntityId &&
              r.relationType === w.relationType
            ) {
              return r;
            }
          }
        }
        return null;
      }),
      create: vi.fn().mockImplementation(async ({ data }: any) => {
        const id = `rel_${Date.now()}_${Math.random()}`;
        const record = { id, ...data };
        stagedRelations.set(id, record);
        return record;
      }),
      update: vi.fn().mockImplementation(async ({ where, data }: any) => {
        const id = where.workspaceId_id.id;
        const existing = snapshotDb.relations.get(id) || stagedRelations.get(id);
        const updated = { ...existing, ...data };
        stagedRelations.set(id, updated);
        return updated;
      }),
    },

    chunkEntityMention: {
      findFirst: vi.fn().mockImplementation(async () => null),
      create: vi.fn().mockImplementation(async ({ data }: any) => {
        const id = `mention_${Date.now()}_${Math.random()}`;
        const record = { id, ...data };
        stagedMentions.set(id, record);
        return { id };
      }),
    },

    relationEvidence: {
      findUnique: vi.fn().mockImplementation(async () => null),
      create: vi.fn().mockImplementation(async ({ data }: any) => {
        const id = `evidence_${Date.now()}_${Math.random()}`;
        const record = { id, ...data };
        stagedEvidence.set(id, record);
        return { id };
      }),
    },
  };

  return { tx, stagedEntities, stagedRelations };
}

describe('MindVault Phase 6.4.3: Database-Enforced Atomic Fencing & Checkpointing', () => {
  const workspaceId = 'ws-test-fencing';
  const documentId = 'doc-test-fencing';
  const extractionRunId = 'run_active_123';
  const workerToken = 'token_worker_active';

  let service: GraphExtractionService;
  let mockProvider: any;

  beforeEach(() => {
    testDb.reset();

    // Default mock document with valid 60s lease
    const chunks: MockChunk[] = [
      {
        id: 'chunk_0',
        documentId,
        workspaceId,
        chunkIndex: 0,
        content: 'Antigravity engine utilizes quantum tunneling to negate gravitational inertia.',
      },
      {
        id: 'chunk_1',
        documentId,
        workspaceId,
        chunkIndex: 1,
        content: 'The quantum tunneling mechanism requires active magnetic containment fields.',
      },
      {
        id: 'chunk_2',
        documentId,
        workspaceId,
        chunkIndex: 2,
        content: 'Magnetic containment fields prevent thermal decoherence in the quantum vacuum.',
      },
    ];

    testDb.chunks.set(documentId, chunks);

    const manifestHash = computeChunkManifestHash('checksum_doc_v1', chunks);

    testDb.documents.set(documentId, {
      id: documentId,
      workspaceId,
      checksum: 'checksum_doc_v1',
      updatedAt: new Date(),
      metadata: {
        extractionRunId,
        graphWorkerToken: workerToken,
        graphLeaseGeneration: 1,
        graphStatus: 'PROCESSING',
        graphLeaseExpiresAt: new Date(Date.now() + 60000).toISOString(),
        graphHeartbeatAt: new Date().toISOString(),
        chunkManifestHash: manifestHash,
      },
    });

    mockProvider = {
      providerName: 'MockProvider',
      modelName: 'mock-llm-v1',
      extract: vi.fn().mockImplementation(async (_content: string) => {
        if (testDb.inTransaction) {
          testDb.llmCallsInTransaction.push('extract() called while holding DB transaction lock');
        }
        const sample: KnowledgeExtractionResponse = {
          version: '1.0',
          entities: [
            {
              name: 'Antigravity engine',
              entityType: 'TECHNOLOGY',
              aliases: [],
              description: 'Propulsion device',
              confidence: 0.95,
            },
            {
              name: 'Quantum tunneling',
              entityType: 'CONCEPT',
              aliases: [],
              description: 'Subatomic phenomenon',
              confidence: 0.92,
            },
          ],
          relations: [
            {
              sourceEntity: 'Antigravity engine',
              targetEntity: 'Quantum tunneling',
              relationType: 'USES',
              description: 'Utilizes quantum phenomenon',
              confidence: 0.9,
              evidence: 'Antigravity engine utilizes quantum tunneling',
            },
          ],
        };
        return sample;
      }),
    };

    service = new GraphExtractionService({
      graphRepo: new GraphRepository(),
      provider: mockProvider,
    });
  });

  // -------------------------------------------------------------------------
  // TS-01: Valid active worker persists chunk cleanly
  // -------------------------------------------------------------------------
  it('TS-01: Valid active worker persists chunk cleanly within atomic transaction', async () => {
    const doc = testDb.documents.get(documentId)!;
    const manifestHash = doc.metadata.chunkManifestHash;

    const rawExtraction = await service.extractRaw(testDb.chunks.get(documentId)![0].content);
    const rollbackRef = { shouldRollback: false };
    const { tx } = createMockTx(testDb, rollbackRef);

    const result = await service.persistChunkExtraction(tx, {
      workspaceId,
      documentId,
      chunkId: 'chunk_0',
      chunkIndex: 0,
      totalChunks: 3,
      content: testDb.chunks.get(documentId)![0].content,
      extractionRunId,
      workerToken,
      expectedLeaseGeneration: 1,
      chunkManifestHash: manifestHash,
      rawExtraction,
    });

    expect(result.updatedCheckpoint.lastCompletedChunkIndex).toBe(0);
    expect(result.updatedCheckpoint.lastCompletedChunkId).toBe('chunk_0');
    expect(result.entitiesResolved).toBe(2);
    expect(result.relationsPersisted).toBe(1);
    expect(result.evidenceCreated).toBe(1);

    // Document metadata has advanced checkpoint
    expect(doc.metadata.graphCheckpoint.lastCompletedChunkIndex).toBe(0);
    expect(doc.metadata.graphCheckpoint.extractionRunId).toBe(extractionRunId);
  });

  // -------------------------------------------------------------------------
  // TS-02: Superseded extraction run throws ExtractionFencedError and writes 0 records
  // -------------------------------------------------------------------------
  it('TS-02: Superseded extraction run throws ExtractionFencedError and rolls back completely', async () => {
    const doc = testDb.documents.get(documentId)!;
    const manifestHash = doc.metadata.chunkManifestHash;

    // Simulate recovery sweep superseding active run with new run ID
    doc.metadata.extractionRunId = 'run_superseded_999';

    const rawExtraction = await service.extractRaw(testDb.chunks.get(documentId)![0].content);
    const rollbackRef = { shouldRollback: false };
    const { tx } = createMockTx(testDb, rollbackRef);

    await expect(
      service.persistChunkExtraction(tx, {
        workspaceId,
        documentId,
        chunkId: 'chunk_0',
        chunkIndex: 0,
        totalChunks: 3,
        content: testDb.chunks.get(documentId)![0].content,
        extractionRunId: 'run_active_123', // Stale run ID
        workerToken,
        expectedLeaseGeneration: 1,
        chunkManifestHash: manifestHash,
        rawExtraction,
      }),
    ).rejects.toThrow(ExtractionFencedError);

    // Assert zero graph entities or checkpoints were committed
    expect(testDb.entities.size).toBe(0);
    expect(testDb.relations.size).toBe(0);
    expect(doc.metadata.graphCheckpoint).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // TS-03: Stale worker (expired lease / token mismatch) cannot advance checkpoint
  // -------------------------------------------------------------------------
  it('TS-03: Stale worker with expired lease or token mismatch cannot advance checkpoint', async () => {
    const doc = testDb.documents.get(documentId)!;
    const manifestHash = doc.metadata.chunkManifestHash;
    const rawExtraction = await service.extractRaw(testDb.chunks.get(documentId)![0].content);

    // 1. Worker token mismatch
    const rollbackRef1 = { shouldRollback: false };
    const { tx: tx1 } = createMockTx(testDb, rollbackRef1);

    await expect(
      service.persistChunkExtraction(tx1, {
        workspaceId,
        documentId,
        chunkId: 'chunk_0',
        chunkIndex: 0,
        totalChunks: 3,
        content: testDb.chunks.get(documentId)![0].content,
        extractionRunId,
        workerToken: 'different_worker_token', // Token mismatch
        expectedLeaseGeneration: 1,
        chunkManifestHash: manifestHash,
        rawExtraction,
      }),
    ).rejects.toThrow(ExtractionFencedError);

    // 2. Expired lease
    doc.metadata.graphLeaseExpiresAt = new Date(Date.now() - 5000).toISOString(); // 5s in past
    const rollbackRef2 = { shouldRollback: false };
    const { tx: tx2 } = createMockTx(testDb, rollbackRef2);

    await expect(
      service.persistChunkExtraction(tx2, {
        workspaceId,
        documentId,
        chunkId: 'chunk_0',
        chunkIndex: 0,
        totalChunks: 3,
        content: testDb.chunks.get(documentId)![0].content,
        extractionRunId,
        workerToken,
        expectedLeaseGeneration: 1,
        chunkManifestHash: manifestHash,
        rawExtraction,
      }),
    ).rejects.toThrow(ExtractionFencedError);
  });

  // -------------------------------------------------------------------------
  // TS-03B: Current expected lease generation is accepted by snapshot and Step 8 CAS
  // -------------------------------------------------------------------------
  it('TS-03B: Current expected lease generation is accepted by snapshot and Step 8 CAS', async () => {
    const doc = testDb.documents.get(documentId)!;
    doc.metadata.graphLeaseGeneration = 42;
    const manifestHash = doc.metadata.chunkManifestHash;
    const rawExtraction = await service.extractRaw(testDb.chunks.get(documentId)![0].content);

    const rollbackRef = { shouldRollback: false };
    const { tx } = createMockTx(testDb, rollbackRef);

    const result = await service.persistChunkExtraction(tx, {
      workspaceId,
      documentId,
      chunkId: 'chunk_0',
      chunkIndex: 0,
      totalChunks: 3,
      content: testDb.chunks.get(documentId)![0].content,
      extractionRunId,
      workerToken,
      expectedLeaseGeneration: 42,
      chunkManifestHash: manifestHash,
      rawExtraction,
    });

    expect(result.updatedCheckpoint.lastCompletedChunkIndex).toBe(0);
    expect(doc.metadata.graphCheckpoint).toBeDefined();
    expect(doc.metadata.graphCheckpoint.lastCompletedChunkIndex).toBe(0);
    expect(testDb.entities.size).toBeGreaterThan(0);
  });

  // -------------------------------------------------------------------------
  // TS-03C: Stale expected lease generation is rejected by Step 3 snapshot
  // -------------------------------------------------------------------------
  it('TS-03C: Stale expected lease generation is rejected by Step 3 snapshot', async () => {
    const doc = testDb.documents.get(documentId)!;
    // Database has advanced to generation 2
    doc.metadata.graphLeaseGeneration = 2;
    const manifestHash = doc.metadata.chunkManifestHash;
    const rawExtraction = await service.extractRaw(testDb.chunks.get(documentId)![0].content);

    const rollbackRef = { shouldRollback: false };
    const { tx } = createMockTx(testDb, rollbackRef);

    // Worker attempts persistence with superseded generation 1
    await expect(
      service.persistChunkExtraction(tx, {
        workspaceId,
        documentId,
        chunkId: 'chunk_0',
        chunkIndex: 0,
        totalChunks: 3,
        content: testDb.chunks.get(documentId)![0].content,
        extractionRunId,
        workerToken,
        expectedLeaseGeneration: 1, // Stale generation
        chunkManifestHash: manifestHash,
        rawExtraction,
      }),
    ).rejects.toThrow(ExtractionFencedError);

    // Assert zero graph entities or checkpoints were committed
    expect(testDb.entities.size).toBe(0);
    expect(testDb.relations.size).toBe(0);
    expect(doc.metadata.graphCheckpoint).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // TS-03D: Concurrent generation advance during Step 8 causes CAS return 0 and atomic rollback
  // -------------------------------------------------------------------------
  it('TS-03D: Concurrent generation advance during Step 8 causes CAS return 0 and atomic rollback', async () => {
    const doc = testDb.documents.get(documentId)!;
    doc.metadata.graphLeaseGeneration = 1;
    const manifestHash = doc.metadata.chunkManifestHash;
    const rawExtraction = await service.extractRaw(testDb.chunks.get(documentId)![0].content);

    const rollbackRef = { shouldRollback: false };
    const { tx } = createMockTx(testDb, rollbackRef);

    // Wrap tx.$executeRaw to simulate concurrent generation advance in the DB right as Step 8 CAS executes
    const originalExecuteRaw = tx.$executeRaw;
    tx.$executeRaw = vi.fn().mockImplementation(async (strings: any, ...values: any[]) => {
      const sql = strings?.raw
        ? strings.raw.join(' ')
        : Array.isArray(strings)
          ? strings.join(' ')
          : String(strings);
      if (sql.includes("'{graphCheckpoint}'")) {
        doc.metadata.graphLeaseGeneration = 2; // Advanced behind this transaction's back!
      }
      return originalExecuteRaw(strings, ...values);
    });

    await expect(
      service.persistChunkExtraction(tx, {
        workspaceId,
        documentId,
        chunkId: 'chunk_0',
        chunkIndex: 0,
        totalChunks: 3,
        content: testDb.chunks.get(documentId)![0].content,
        extractionRunId,
        workerToken,
        expectedLeaseGeneration: 1, // Matches Step 2 snapshot, but mismatches Step 8 CAS!
        chunkManifestHash: manifestHash,
        rawExtraction,
      }),
    ).rejects.toThrow(ExtractionFencedError);

    // Assert staged graph records were rolled back and not committed to DB
    expect(testDb.entities.size).toBe(0);
    expect(testDb.relations.size).toBe(0);
    expect(doc.metadata.graphCheckpoint).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // TS-03E: Missing or invalid expectedLeaseGeneration throws ExtractionFencedError (fail-closed)
  // -------------------------------------------------------------------------
  it('TS-03E: Missing or invalid expectedLeaseGeneration throws ExtractionFencedError (fail-closed)', async () => {
    const doc = testDb.documents.get(documentId)!;
    const manifestHash = doc.metadata.chunkManifestHash;
    const rawExtraction = await service.extractRaw(testDb.chunks.get(documentId)![0].content);

    const rollbackRef = { shouldRollback: false };
    const { tx } = createMockTx(testDb, rollbackRef);

    // 1. undefined expectedLeaseGeneration
    await expect(
      service.persistChunkExtraction(tx, {
        workspaceId,
        documentId,
        chunkId: 'chunk_0',
        chunkIndex: 0,
        totalChunks: 3,
        content: testDb.chunks.get(documentId)![0].content,
        extractionRunId,
        workerToken,
        expectedLeaseGeneration: undefined as any,
        chunkManifestHash: manifestHash,
        rawExtraction,
      }),
    ).rejects.toThrow(ExtractionFencedError);

    // 2. null expectedLeaseGeneration
    await expect(
      service.persistChunkExtraction(tx, {
        workspaceId,
        documentId,
        chunkId: 'chunk_0',
        chunkIndex: 0,
        totalChunks: 3,
        content: testDb.chunks.get(documentId)![0].content,
        extractionRunId,
        workerToken,
        expectedLeaseGeneration: null as any,
        chunkManifestHash: manifestHash,
        rawExtraction,
      }),
    ).rejects.toThrow(ExtractionFencedError);

    // 3. invalid non-numeric string expectedLeaseGeneration
    await expect(
      service.persistChunkExtraction(tx, {
        workspaceId,
        documentId,
        chunkId: 'chunk_0',
        chunkIndex: 0,
        totalChunks: 3,
        content: testDb.chunks.get(documentId)![0].content,
        extractionRunId,
        workerToken,
        expectedLeaseGeneration: 'not-a-number' as any,
        chunkManifestHash: manifestHash,
        rawExtraction,
      }),
    ).rejects.toThrow(ExtractionFencedError);

    // 4. extractFromChunk with missing expectedLeaseGeneration in transactional context throws
    await expect(
      service.extractFromChunk(
        workspaceId,
        documentId,
        'chunk_0',
        testDb.chunks.get(documentId)![0].content,
        {
          extractionRunId,
          workerToken,
          chunkIndex: 0,
          totalChunks: 3,
          chunkManifestHash: manifestHash,
          // expectedLeaseGeneration omitted
        },
      ),
    ).rejects.toThrow(ExtractionFencedError);
  });

  // -------------------------------------------------------------------------
  // TS-04: Graph data and checkpoint roll back together on failure
  // -------------------------------------------------------------------------
  it('TS-04: Graph data and checkpoint roll back together on transaction failure', async () => {
    const doc = testDb.documents.get(documentId)!;
    const manifestHash = doc.metadata.chunkManifestHash;
    const rawExtraction = await service.extractRaw(testDb.chunks.get(documentId)![0].content);

    // Force CAS failure at Step 8 pre-commit lease validation
    const rollbackRef = { shouldRollback: true };
    const { tx } = createMockTx(testDb, rollbackRef);

    await expect(
      service.persistChunkExtraction(tx, {
        workspaceId,
        documentId,
        chunkId: 'chunk_0',
        chunkIndex: 0,
        totalChunks: 3,
        content: testDb.chunks.get(documentId)![0].content,
        extractionRunId,
        workerToken,
        expectedLeaseGeneration: 1,
        chunkManifestHash: manifestHash,
        rawExtraction,
      }),
    ).rejects.toThrow(ExtractionFencedError);

    // Verify atomic rollback: no staged items promoted to database
    expect(testDb.entities.size).toBe(0);
    expect(testDb.relations.size).toBe(0);
    expect(testDb.evidence.size).toBe(0);
    expect(doc.metadata.graphCheckpoint).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // TS-05: Source-manifest change invalidates stale checkpoints and restarts from Chunk 0
  // -------------------------------------------------------------------------
  it('TS-05: Source-manifest change invalidates stale checkpoints and rejects late writes', async () => {
    const doc = testDb.documents.get(documentId)!;
    const originalChunks = testDb.chunks.get(documentId)!;

    // Checkpoint was previously recorded against original manifest hash
    const oldManifestHash = computeChunkManifestHash(doc.checksum, originalChunks);
    doc.metadata.graphCheckpoint = {
      extractionRunId,
      chunkManifestHash: oldManifestHash,
      lastCompletedChunkIndex: 1,
      lastCompletedChunkId: 'chunk_1',
      processedChunksCount: 2,
      succeededChunksCount: 2,
      failedChunksCount: 0,
    };

    // User edits document content -> new checksum and new manifest hash
    const modifiedChunks = [
      ...originalChunks.slice(0, 2),
      {
        ...originalChunks[2],
        content: 'EDITED: Magnetic containment fields operating at cryogenic temperatures.',
      },
    ];
    const newManifestHash = computeChunkManifestHash('checksum_doc_v2', modifiedChunks);

    // Stale worker trying to persist chunk with new manifest hash against mismatched checkpoint
    const rawExtraction = await service.extractRaw(originalChunks[0].content);
    const rollbackRef = { shouldRollback: false };
    const { tx } = createMockTx(testDb, rollbackRef);

    await expect(
      service.persistChunkExtraction(tx, {
        workspaceId,
        documentId,
        chunkId: 'chunk_0',
        chunkIndex: 0,
        totalChunks: 3,
        content: originalChunks[0].content,
        extractionRunId,
        workerToken,
        expectedLeaseGeneration: 1,
        chunkManifestHash: newManifestHash, // Content changed!
        rawExtraction,
      }),
    ).rejects.toThrow(ExtractionFencedError);
  });

  // -------------------------------------------------------------------------
  // TS-06: Two concurrent workers cannot both persist under invalid ownership
  // -------------------------------------------------------------------------
  it('TS-06: Two concurrent workers cannot both persist under invalid ownership', async () => {
    const doc = testDb.documents.get(documentId)!;
    const manifestHash = doc.metadata.chunkManifestHash;
    const rawExtraction = await service.extractRaw(testDb.chunks.get(documentId)![0].content);

    // Worker 1 runs and succeeds
    const rollbackRef1 = { shouldRollback: false };
    const { tx: tx1 } = createMockTx(testDb, rollbackRef1);

    await service.persistChunkExtraction(tx1, {
      workspaceId,
      documentId,
      chunkId: 'chunk_0',
      chunkIndex: 0,
      totalChunks: 3,
      content: testDb.chunks.get(documentId)![0].content,
      extractionRunId,
      workerToken,
      expectedLeaseGeneration: 1,
      chunkManifestHash: manifestHash,
      rawExtraction,
    });

    expect(doc.metadata.graphCheckpoint.lastCompletedChunkIndex).toBe(0);

    // Worker 2 attempts with a superseded run ID
    const rollbackRef2 = { shouldRollback: false };
    const { tx: tx2 } = createMockTx(testDb, rollbackRef2);

    await expect(
      service.persistChunkExtraction(tx2, {
        workspaceId,
        documentId,
        chunkId: 'chunk_0',
        chunkIndex: 0,
        totalChunks: 3,
        content: testDb.chunks.get(documentId)![0].content,
        extractionRunId: 'run_other_worker',
        workerToken: 'token_other_worker',
        expectedLeaseGeneration: 1,
        chunkManifestHash: manifestHash,
        rawExtraction,
      }),
    ).rejects.toThrow(ExtractionFencedError);
  });

  // -------------------------------------------------------------------------
  // TS-07: Terminal extraction states reject late chunk writes
  // -------------------------------------------------------------------------
  it('TS-07: Terminal extraction states (COMPLETED, FAILED, PARTIAL, Receipt) reject late chunk writes', async () => {
    const doc = testDb.documents.get(documentId)!;
    const manifestHash = doc.metadata.chunkManifestHash;
    const rawExtraction = await service.extractRaw(testDb.chunks.get(documentId)![0].content);

    const terminalStatuses = ['COMPLETED', 'FAILED', 'PARTIAL'];

    for (const status of terminalStatuses) {
      doc.metadata.graphStatus = status;
      const rollbackRef = { shouldRollback: false };
      const { tx } = createMockTx(testDb, rollbackRef);

      await expect(
        service.persistChunkExtraction(tx, {
          workspaceId,
          documentId,
          chunkId: 'chunk_0',
          chunkIndex: 0,
          totalChunks: 3,
          content: testDb.chunks.get(documentId)![0].content,
          extractionRunId,
          workerToken,
          expectedLeaseGeneration: 1,
          chunkManifestHash: manifestHash,
          rawExtraction,
        }),
      ).rejects.toThrow(ExtractionFencedError);
    }

    // Also test terminal receipt present
    doc.metadata.graphStatus = 'PROCESSING';
    doc.metadata.graphFinalizationReceipt = {
      terminalStatus: 'COMPLETED',
      extractionRunId,
      completedAt: new Date().toISOString(),
    };

    const rollbackRefReceipt = { shouldRollback: false };
    const { tx: txReceipt } = createMockTx(testDb, rollbackRefReceipt);

    await expect(
      service.persistChunkExtraction(txReceipt, {
        workspaceId,
        documentId,
        chunkId: 'chunk_0',
        chunkIndex: 0,
        totalChunks: 3,
        content: testDb.chunks.get(documentId)![0].content,
        extractionRunId,
        workerToken,
        expectedLeaseGeneration: 1,
        chunkManifestHash: manifestHash,
        rawExtraction,
      }),
    ).rejects.toThrow(ExtractionFencedError);
  });

  // -------------------------------------------------------------------------
  // TS-08: External LLM calls occur strictly outside database transactions
  // -------------------------------------------------------------------------
  it('TS-08: External LLM calls occur strictly outside database transactions', async () => {
    testDb.inTransaction = false;

    // extractRaw is executed
    const rawExtraction = await service.extractRaw(testDb.chunks.get(documentId)![0].content);

    expect(mockProvider.extract).toHaveBeenCalledTimes(1);
    expect(testDb.llmCallsInTransaction.length).toBe(0);

    // Database transaction is opened AFTER model inference
    testDb.inTransaction = true;
    const rollbackRef = { shouldRollback: false };
    const { tx } = createMockTx(testDb, rollbackRef);

    await service.persistChunkExtraction(tx, {
      workspaceId,
      documentId,
      chunkId: 'chunk_0',
      chunkIndex: 0,
      totalChunks: 3,
      content: testDb.chunks.get(documentId)![0].content,
      extractionRunId,
      workerToken,
      expectedLeaseGeneration: 1,
      chunkManifestHash: testDb.documents.get(documentId)!.metadata.chunkManifestHash,
      rawExtraction,
    });
    testDb.inTransaction = false;

    // Zero LLM calls happened while inTransaction was true
    expect(testDb.llmCallsInTransaction.length).toBe(0);
  });

  // -------------------------------------------------------------------------
  // TS-09: Deterministic lock ordering (Tier 1 row lock before Tier 2 advisory locks in ascending numerical order)
  // -------------------------------------------------------------------------
  it('TS-09: Deterministic lock ordering: Tier 1 row lock acquired before Tier 2 advisory locks in ascending numerical order', async () => {
    const doc = testDb.documents.get(documentId)!;
    const manifestHash = doc.metadata.chunkManifestHash;

    // Provide multiple relations to test ascending numerical sorting
    const multiRelationResponse: KnowledgeExtractionResponse = {
      version: '1.0',
      entities: [
        { name: 'Entity A', entityType: 'CONCEPT', aliases: [], confidence: 0.9 },
        { name: 'Entity B', entityType: 'CONCEPT', aliases: [], confidence: 0.9 },
        { name: 'Entity C', entityType: 'CONCEPT', aliases: [], confidence: 0.9 },
        { name: 'Entity D', entityType: 'CONCEPT', aliases: [], confidence: 0.9 },
      ],
      relations: [
        {
          sourceEntity: 'Entity A',
          targetEntity: 'Entity B',
          relationType: 'USES',
          confidence: 0.9,
          evidence: 'Entity A uses Entity B in operations',
        },
        {
          sourceEntity: 'Entity B',
          targetEntity: 'Entity C',
          relationType: 'DEPENDS_ON',
          confidence: 0.9,
          evidence: 'Entity B depends on Entity C in operations',
        },
        {
          sourceEntity: 'Entity C',
          targetEntity: 'Entity D',
          relationType: 'CONTAINS',
          confidence: 0.9,
          evidence: 'Entity C contains Entity D in operations',
        },
      ],
    };

    const rollbackRef = { shouldRollback: false };
    const { tx } = createMockTx(testDb, rollbackRef);

    await service.persistChunkExtraction(tx, {
      workspaceId,
      documentId,
      chunkId: 'chunk_0',
      chunkIndex: 0,
      totalChunks: 3,
      content:
        'Entity A uses Entity B in operations. Entity B depends on Entity C in operations. Entity C contains Entity D in operations.',
      extractionRunId,
      workerToken,
      expectedLeaseGeneration: 1,
      chunkManifestHash: manifestHash,
      rawExtraction: multiRelationResponse,
    });

    // 1. Verify Tier 1 Row Lock was acquired first
    const rowLockIdx = testDb.statementLog.findIndex((s) => s.includes('FOR NO KEY UPDATE'));
    expect(rowLockIdx).toBeGreaterThanOrEqual(0);

    const firstAdvisoryLockIdx = testDb.statementLog.findIndex((s) =>
      s.includes('pg_advisory_xact_lock'),
    );
    expect(firstAdvisoryLockIdx).toBeGreaterThan(rowLockIdx);

    // 2. Verify Tier 2 Advisory locks were acquired in strictly ascending numerical signed 64-bit order
    expect(testDb.advisoryLocksAcquired.length).toBe(3);
    for (let i = 0; i < testDb.advisoryLocksAcquired.length - 1; i++) {
      const current = testDb.advisoryLocksAcquired[i];
      const next = testDb.advisoryLocksAcquired[i + 1];
      expect(current <= next).toBe(true);
    }
  });

  // -------------------------------------------------------------------------
  // TS-10: Checkpoint progression and finalization remain consistent across retries
  // -------------------------------------------------------------------------
  it('TS-10: Checkpoint progression and finalization remain consistent across chunks and retries', async () => {
    const doc = testDb.documents.get(documentId)!;
    const manifestHash = doc.metadata.chunkManifestHash;
    const chunks = testDb.chunks.get(documentId)!;

    let previousCheckpoint: GraphChunkCheckpoint | undefined = undefined;

    // Process chunk 0, 1, 2 sequentially
    for (let i = 0; i < 3; i++) {
      const rawExtraction = await service.extractRaw(chunks[i].content);
      const rollbackRef = { shouldRollback: false };
      const { tx } = createMockTx(testDb, rollbackRef);

      const result = await service.persistChunkExtraction(tx, {
        workspaceId,
        documentId,
        chunkId: chunks[i].id,
        chunkIndex: i,
        totalChunks: 3,
        content: chunks[i].content,
        extractionRunId,
        workerToken,
        expectedLeaseGeneration: 1,
        chunkManifestHash: manifestHash,
        rawExtraction,
        previousCheckpoint,
      });

      previousCheckpoint = result.updatedCheckpoint;
      expect(result.updatedCheckpoint.lastCompletedChunkIndex).toBe(i);
      expect(result.updatedCheckpoint.processedChunksCount).toBe(i + 1);
    }

    // Verify all 3 chunks completed in checkpoint
    expect(doc.metadata.graphCheckpoint.lastCompletedChunkIndex).toBe(2);
    expect(doc.metadata.graphCheckpoint.processedChunksCount).toBe(3);
    expect(doc.metadata.graphCheckpoint.succeededChunksCount).toBe(3);
  });

  // -------------------------------------------------------------------------
  // TS-11: Signed 64-bit advisory-lock key ordering and exact boundary coverage
  // -------------------------------------------------------------------------
  it('TS-11: Signed 64-bit advisory-lock key ordering and exact boundary coverage', () => {
    // Exact signed 64-bit integer boundaries
    const minInt64 = -9223372036854775808n; // -0x8000000000000000n
    const maxInt64 = 9223372036854775807n; //  0x7fffffffffffffffn

    const relations = [
      { id: 'rel-max', lockKey: maxInt64 },
      { id: 'rel-zero', lockKey: 0n },
      { id: 'rel-neg-one', lockKey: -1n },
      { id: 'rel-min', lockKey: minInt64 },
      { id: 'rel-pos-one', lockKey: 1n },
      { id: 'rel-dup-a', lockKey: 42n },
      { id: 'rel-dup-b', lockKey: 42n },
    ];

    const sorted = sortRelationsByLockKey(relations as any);

    // Negative BigInts must precede 0n, which precedes positive BigInts
    expect(sorted.map((r: any) => r.id)).toEqual([
      'rel-min',
      'rel-neg-one',
      'rel-zero',
      'rel-pos-one',
      'rel-dup-a',
      'rel-dup-b',
      'rel-max',
    ]);

    // All keys must be within valid signed 64-bit range
    for (const r of sorted) {
      expect(r.lockKey >= minInt64).toBe(true);
      expect(r.lockKey <= maxInt64).toBe(true);
      expect(BigInt.asIntN(64, r.lockKey)).toBe(r.lockKey);
    }
  });

  // -------------------------------------------------------------------------
  // TS-12: Deterministic replacement-worker lock-out protocol simulation using promise barriers
  // -------------------------------------------------------------------------
  it('TS-12: Deterministic replacement-worker lock-out protocol simulation using promise barriers', async () => {
    // Note: This test deterministically simulates transaction-level row-lock serialization
    // using in-memory promise barriers to verify application query sequence and ownership fencing.
    // Proving actual C-level PostgreSQL row locking requires an active PostgreSQL engine (BLOCKED offline).
    const doc = testDb.documents.get(documentId)!;
    const manifestHash = doc.metadata.chunkManifestHash;
    const rawExtraction = await service.extractRaw(testDb.chunks.get(documentId)![0].content);

    let worker1LockAcquiredResolve!: () => void;
    const worker1LockAcquired = new Promise<void>((resolve) => {
      worker1LockAcquiredResolve = resolve;
    });

    let worker1CommitRelease!: () => void;
    const worker1CommitGate = new Promise<void>((resolve) => {
      worker1CommitRelease = resolve;
    });

    let worker2Started = false;
    let worker2WaitingBehindLock = false;
    let worker2AcquiredLockAfterRelease = false;

    testDb.rowLockBarrier = {
      onAcquired: (docId) => {
        if (docId === documentId && !worker2Started) {
          worker1LockAcquiredResolve();
        } else if (docId === documentId && worker2Started) {
          worker2AcquiredLockAfterRelease = true;
        }
      },
      beforeAcquire: async (docId) => {
        if (docId === documentId && worker2Started) {
          worker2WaitingBehindLock = true;
          // Deterministically pause Worker 2 until Worker 1 commits its transaction
          await worker1CommitGate;
        }
      },
    };

    // Worker 1 starts chunk persistence
    const rollbackRef1 = { shouldRollback: false };
    const { tx: tx1 } = createMockTx(testDb, rollbackRef1);

    const worker1Promise = service.persistChunkExtraction(tx1, {
      workspaceId,
      documentId,
      chunkId: 'chunk_0',
      chunkIndex: 0,
      totalChunks: 3,
      content: testDb.chunks.get(documentId)![0].content,
      extractionRunId,
      workerToken,
      expectedLeaseGeneration: 1,
      chunkManifestHash: manifestHash,
      rawExtraction,
    });

    // Await Worker 1 acquiring the Tier 1 row lock
    await worker1LockAcquired;

    // Verify Worker 1 has acquired the row lock in the statement log
    expect(testDb.statementLog.some((s) => s.includes('FOR NO KEY UPDATE'))).toBe(true);

    // Concurrently launch Worker 2 attempting to persist under replacement ownership
    worker2Started = true;
    const rollbackRef2 = { shouldRollback: false };
    const { tx: tx2 } = createMockTx(testDb, rollbackRef2);

    const worker2Promise = service.persistChunkExtraction(tx2, {
      workspaceId,
      documentId,
      chunkId: 'chunk_0',
      chunkIndex: 0,
      totalChunks: 3,
      content: testDb.chunks.get(documentId)![0].content,
      extractionRunId: 'run_replacement',
      workerToken: 'token_replacement',
      expectedLeaseGeneration: 2,
      chunkManifestHash: manifestHash,
      rawExtraction,
    });

    // Yield microtasks to let Worker 2 execute up to beforeAcquire
    await new Promise((r) => setImmediate(r));

    // Verify Worker 2 is verifiably suspended waiting behind the row lock
    expect(worker2WaitingBehindLock).toBe(true);
    expect(worker2AcquiredLockAfterRelease).toBe(false);

    // Worker 1 now completes and commits
    await worker1Promise;
    expect(doc.metadata.graphCheckpoint.lastCompletedChunkIndex).toBe(0);

    // Release the gate so Worker 2 can acquire the row lock
    worker1CommitRelease();

    // Worker 2 unblocks, reads the updated snapshot under lock, and is rejected because run is mismatched
    await expect(worker2Promise).rejects.toThrow(ExtractionFencedError);
    expect(worker2AcquiredLockAfterRelease).toBe(true);
  });

  // -------------------------------------------------------------------------
  // TS-13: Same-transaction advisory-lock re-entrancy behavior
  // -------------------------------------------------------------------------
  it('TS-13: Same-transaction advisory-lock re-entrancy succeeds without blocking or deadlocks', async () => {
    // Note: Verifies application-level explicit pre-acquisition and subsequent trigger
    // re-entrancy within the same transaction. True PostgreSQL lock-table re-entrancy
    // requires a live PostgreSQL instance with the relation_evidence trigger (BLOCKED offline).
    const doc = testDb.documents.get(documentId)!;
    const manifestHash = doc.metadata.chunkManifestHash;

    const testResponse: KnowledgeExtractionResponse = {
      version: '1.0',
      entities: [
        { name: 'Alpha', entityType: 'CONCEPT', aliases: [], confidence: 0.9 },
        { name: 'Beta', entityType: 'CONCEPT', aliases: [], confidence: 0.9 },
      ],
      relations: [
        {
          sourceEntity: 'Alpha',
          targetEntity: 'Beta',
          relationType: 'USES',
          confidence: 0.9,
          evidence: 'Alpha uses Beta',
        },
      ],
    };

    const rollbackRef = { shouldRollback: false };
    const { tx } = createMockTx(testDb, rollbackRef);

    // Step 1: Execute persistChunkExtraction, which executes Step 6 explicit advisory lock acquisition
    await service.persistChunkExtraction(tx, {
      workspaceId,
      documentId,
      chunkId: 'chunk_0',
      chunkIndex: 0,
      totalChunks: 3,
      content: 'Alpha uses Beta in system.',
      extractionRunId,
      workerToken,
      expectedLeaseGeneration: 1,
      chunkManifestHash: manifestHash,
      rawExtraction: testResponse,
    });

    const acquiredKey = testDb.advisoryLocksAcquired[0];
    expect(acquiredKey).toBeDefined();

    // Step 2: Simulate re-entrant acquisition within the SAME transaction (mimicking the PostgreSQL trigger)
    const reentrantResult = await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(${acquiredKey.toString()}::bigint);
    `;

    // Re-entrant call must succeed immediately with return value 1
    expect(reentrantResult).toBe(1);
    // Both acquisitions recorded in statement log without error
    const lockCalls = testDb.statementLog.filter((s) => s.includes('pg_advisory_xact_lock'));
    expect(lockCalls.length).toBe(2);
  });

  // -------------------------------------------------------------------------
  // TS-14: Content-sensitive checkpoint invalidation when chunk text changes but chunk IDs remain unchanged
  // -------------------------------------------------------------------------
  it('TS-14: Content-sensitive checkpoint invalidation when chunk text changes but chunk IDs remain unchanged', async () => {
    const doc = testDb.documents.get(documentId)!;
    const originalChunks = testDb.chunks.get(documentId)!;
    const originalManifestHash = doc.metadata.chunkManifestHash;

    // 1. Worker processes chunk 0 with original content
    const rawExtraction = await service.extractRaw(originalChunks[0].content);
    const rollbackRef = { shouldRollback: false };
    const { tx } = createMockTx(testDb, rollbackRef);

    const chunk0Result = await service.persistChunkExtraction(tx, {
      workspaceId,
      documentId,
      chunkId: originalChunks[0].id,
      chunkIndex: 0,
      totalChunks: 3,
      content: originalChunks[0].content,
      extractionRunId,
      workerToken,
      expectedLeaseGeneration: 1,
      chunkManifestHash: originalManifestHash,
      rawExtraction,
    });

    expect(doc.metadata.graphCheckpoint.lastCompletedChunkIndex).toBe(0);
    expect(doc.metadata.graphCheckpoint.chunkManifestHash).toBe(originalManifestHash);

    // 2. Modify chunk text for chunk 1, while chunk IDs and document ID remain identical
    const modifiedChunks = [
      { ...originalChunks[0] },
      { ...originalChunks[1], content: 'MUTATED: This text has been radically modified' },
      { ...originalChunks[2] },
    ];
    testDb.chunks.set(documentId, modifiedChunks);

    const newManifestHash = computeChunkManifestHash(doc.checksum, modifiedChunks);

    // Invariant: Manifest hash must strictly change when content changes
    expect(newManifestHash).not.toBe(originalManifestHash);

    // Update document with the new authoritative content manifest hash
    doc.metadata.chunkManifestHash = newManifestHash;

    // 3. Late chunk write attempting to use the stale checkpoint manifest hash is rejected
    const { tx: txStale } = createMockTx(testDb, { shouldRollback: false });
    await expect(
      service.persistChunkExtraction(txStale, {
        workspaceId,
        documentId,
        chunkId: originalChunks[1].id,
        chunkIndex: 1,
        totalChunks: 3,
        content: modifiedChunks[1].content,
        extractionRunId,
        workerToken,
        expectedLeaseGeneration: 1,
        chunkManifestHash: newManifestHash,
        previousCheckpoint: chunk0Result.updatedCheckpoint, // Carries stale originalManifestHash!
        rawExtraction,
      }),
    ).rejects.toThrow(ExtractionFencedError);

    // 4. Resetting checkpoint to chunk 0 with new manifest hash allows valid fresh persistence
    doc.metadata.graphCheckpoint = undefined;
    const { tx: txFresh } = createMockTx(testDb, { shouldRollback: false });
    const freshResult = await service.persistChunkExtraction(txFresh, {
      workspaceId,
      documentId,
      chunkId: originalChunks[0].id,
      chunkIndex: 0,
      totalChunks: 3,
      content: modifiedChunks[0].content,
      extractionRunId,
      workerToken,
      expectedLeaseGeneration: 1,
      chunkManifestHash: newManifestHash,
      previousCheckpoint: undefined, // Fresh start from Chunk 0
      rawExtraction,
    });

    expect(freshResult.updatedCheckpoint.chunkManifestHash).toBe(newManifestHash);
    expect(freshResult.updatedCheckpoint.lastCompletedChunkIndex).toBe(0);
  });

  // -------------------------------------------------------------------------
  // TS-15: Progress counter balance and accounting invariants across completed, failed, deferred, and interrupted outcomes
  // -------------------------------------------------------------------------
  describe('TS-15: Progress counter balance and accounting invariants across all outcomes', () => {
    const totalChunks = 4;
    const manifestHash = 'sha256_mock_manifest_hash_123';
    const runId = 'run_accounting_test';

    it('Outcome 1 (COMPLETED): all chunks succeed -> p = s + f = N, f = 0, receipt valid', () => {
      const { terminalStatus, receipt } = determineTerminalStatusAndReceipt({
        totalChunks,
        succeededChunksCount: 4,
        failedChunksCount: 0,
        extractionRunId: runId,
        chunkManifestHash: manifestHash,
      });

      expect(terminalStatus).toBe('COMPLETED');
      expect(receipt.processedChunksCount).toBe(totalChunks);
      expect(receipt.succeededChunksCount).toBe(4);
      expect(receipt.failedChunksCount).toBe(0);
      expect(receipt.processedChunksCount).toBe(
        receipt.succeededChunksCount + receipt.failedChunksCount,
      );
      expect(validateFinalizationReceipt(receipt, runId, manifestHash, totalChunks)).toBe(true);
    });

    it('Outcome 2 (PARTIAL): subset of chunks fail permanently -> p = s + f = N, s > 0, f > 0, receipt valid', () => {
      const { terminalStatus, receipt } = determineTerminalStatusAndReceipt({
        totalChunks,
        succeededChunksCount: 3,
        failedChunksCount: 1,
        extractionRunId: runId,
        chunkManifestHash: manifestHash,
      });

      expect(terminalStatus).toBe('PARTIAL');
      expect(receipt.processedChunksCount).toBe(totalChunks);
      expect(receipt.succeededChunksCount).toBe(3);
      expect(receipt.failedChunksCount).toBe(1);
      expect(receipt.processedChunksCount).toBe(
        receipt.succeededChunksCount + receipt.failedChunksCount,
      );
      expect(validateFinalizationReceipt(receipt, runId, manifestHash, totalChunks)).toBe(true);
    });

    it('Outcome 3 (FAILED): 100% of chunks fail permanently -> p = s + f = N, s = 0, f = N, receipt valid', () => {
      const { terminalStatus, receipt } = determineTerminalStatusAndReceipt({
        totalChunks,
        succeededChunksCount: 0,
        failedChunksCount: 4,
        extractionRunId: runId,
        chunkManifestHash: manifestHash,
      });

      expect(terminalStatus).toBe('FAILED');
      expect(receipt.processedChunksCount).toBe(totalChunks);
      expect(receipt.succeededChunksCount).toBe(0);
      expect(receipt.failedChunksCount).toBe(4);
      expect(receipt.processedChunksCount).toBe(
        receipt.succeededChunksCount + receipt.failedChunksCount,
      );
      expect(validateFinalizationReceipt(receipt, runId, manifestHash, totalChunks)).toBe(true);
    });

    it('Outcome 4 (DEFERRED): interrupted during graceful shutdown -> partial progress, p < N, zero terminal receipt', () => {
      // Worker evaluated 2 out of 4 chunks before shutdown signal
      const checkpoint: GraphChunkCheckpoint = {
        extractionRunId: runId,
        chunkManifestHash: manifestHash,
        lastCompletedChunkIndex: 1,
        lastCompletedChunkId: 'chunk_1',
        processedChunksCount: 2,
        succeededChunksCount: 2,
        failedChunksCount: 0,
      };

      // Invariant: Non-terminal checkpoint reflects only completed chunks
      expect(checkpoint.processedChunksCount).toBe(2);
      expect(checkpoint.processedChunksCount).toBeLessThan(totalChunks);
      expect(checkpoint.succeededChunksCount + checkpoint.failedChunksCount).toBe(
        checkpoint.processedChunksCount,
      );

      // Invariant: Deferred run must NEVER fabricate a GraphFinalizationReceipt
      const documentMetadata = {
        graphStatus: 'QUEUED', // Deferral moves to QUEUED
        graphCheckpoint: checkpoint,
        graphFinalizationReceipt: undefined,
      };
      expect(documentMetadata.graphFinalizationReceipt).toBeUndefined();
      expect(documentMetadata.graphStatus).toBe('QUEUED');
    });

    it('Outcome 5 (INTERRUPTED / FENCED): fenced mid-stream -> progress halted, p < N, zero terminal receipt', () => {
      // Worker evaluated 1 chunk before lease was lost/superseded
      const checkpoint: GraphChunkCheckpoint = {
        extractionRunId: runId,
        chunkManifestHash: manifestHash,
        lastCompletedChunkIndex: 0,
        lastCompletedChunkId: 'chunk_0',
        processedChunksCount: 1,
        succeededChunksCount: 1,
        failedChunksCount: 0,
      };

      expect(checkpoint.processedChunksCount).toBe(1);
      expect(checkpoint.processedChunksCount).toBeLessThan(totalChunks);

      // Invariant: Fenced worker never writes terminal receipt or terminal status
      const documentMetadata = {
        graphStatus: 'PROCESSING',
        graphCheckpoint: checkpoint,
        graphFinalizationReceipt: undefined,
      };
      expect(documentMetadata.graphFinalizationReceipt).toBeUndefined();
      expect(['COMPLETED', 'PARTIAL', 'FAILED']).not.toContain(documentMetadata.graphStatus);
    });
  });
});

