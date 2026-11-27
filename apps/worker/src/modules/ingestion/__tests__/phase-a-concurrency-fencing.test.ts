import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UnrecoverableError } from 'bullmq';
import {
  EmbeddingAbortedError,
  type DocumentStorageProvider,
  type EmbeddingProvider,
  type IngestionJobOwner,
  type ProcessDocumentJobPayload,
} from '@mindvault/shared';
import {
  DocumentIngestionPipeline,
  type IngestionDatabaseService,
  type IngestionJobContext,
} from '../pipeline.js';
import { IngestionAttemptLeaseController } from '../lease-manager.js';
import {
  DuplicateActiveLeaseCapError,
  LeaseLostError,
  QueueLockLostError,
} from '../errors.js';
import {
  MAX_DIFFERENT_OWNER_DEFERRAL_COUNT,
  MAX_DIFFERENT_OWNER_DEFERRAL_MS,
  MIN_DIFFERENT_OWNER_DELAY_MS,
  MAX_DEFERRAL_DELAY_MS,
  areIngestionOwnersEqual,
  buildCanonicalIngestionOwner,
  type ClaimAttemptResult,
  type IngestionDocumentSnapshot,
  type IngestionLeaseHandle,
} from '../../../lib/ingestion-lease.js';
import { PrismaWorkerDatabaseService, type FinalizeIngestionParams } from '../../../lib/db.js';
import { MockEmbeddingProvider } from '../embeddings/mock.provider.js';
import { deferBullMQJobAtomically, isBullMQDelayedError } from '../../../worker.js';

function flattenPrismaTaggedCall(firstArg: any, ...restArgs: any[]): {
  sql: string;
  values: unknown[];
} {
  if (firstArg && Array.isArray(firstArg.strings) && Array.isArray(firstArg.values)) {
    let sql = '';
    const values: unknown[] = [];
    for (let i = 0; i < firstArg.strings.length; i++) {
      sql += firstArg.strings[i];
      if (i < firstArg.values.length) {
        const val = firstArg.values[i];
        if (val && Array.isArray((val as any).strings) && Array.isArray((val as any).values)) {
          const nested = flattenPrismaTaggedCall(val);
          sql += nested.sql;
          values.push(...nested.values);
        } else {
          values.push(val);
          sql += `$${values.length}`;
        }
      }
    }
    return { sql, values };
  }

  if (Array.isArray(firstArg)) {
    let sql = '';
    const values: unknown[] = [];
    for (let i = 0; i < firstArg.length; i++) {
      sql += firstArg[i];
      if (i < restArgs.length) {
        const val = restArgs[i];
        if (val && Array.isArray((val as any).strings) && Array.isArray((val as any).values)) {
          const nested = flattenPrismaTaggedCall(val);
          sql += nested.sql;
          values.push(...nested.values);
        } else {
          values.push(val);
          sql += `$${values.length}`;
        }
      }
    }
    return { sql, values };
  }

  return { sql: String(firstArg), values: restArgs };
}

class InMemoryFencedDb implements IngestionDatabaseService {
  public docs = new Map<
    string,
    {
      id: string;
      workspaceId: string;
      status: string;
      errorMessage: string | null;
      storageKey: string;
      extension: string;
      mimeType: string;
      checksum: string;
      metadata: Record<string, any>;
      pageCount: number | null;
      chunkCount: number;
      embeddingModel: string | null;
      embeddingDimension: number | null;
      processedAt: Date | null;
    }
  >();

  public chunks = new Map<string, any[]>();
  public nowMs = 1_760_000_000_000;
  public stageHook?: (stage: string, lease: IngestionLeaseHandle) => void | Promise<void>;
  public finalizeBeforeCommitHook?: (lease: IngestionLeaseHandle) => void | Promise<void>;

  public failAttemptsCount = 0;
  public releaseLeaseCount = 0;
  public finalizeCallsCount = 0;

  seedDocument(doc: {
    id: string;
    workspaceId: string;
    status?: string;
    errorMessage?: string | null;
    storageKey?: string;
    extension?: string;
    mimeType?: string;
    checksum?: string;
    metadata?: Record<string, any>;
  }): void {
    this.docs.set(doc.id, {
      id: doc.id,
      workspaceId: doc.workspaceId,
      status: doc.status ?? 'QUEUED',
      errorMessage: doc.errorMessage ?? null,
      storageKey: doc.storageKey ?? `${doc.workspaceId}/${doc.id}/raw.txt`,
      extension: doc.extension ?? '.txt',
      mimeType: doc.mimeType ?? 'text/plain',
      checksum: doc.checksum ?? 'checksum-sha256',
      metadata: doc.metadata ?? {},
      pageCount: null,
      chunkCount: 0,
      embeddingModel: null,
      embeddingDimension: null,
      processedAt: null,
    });
  }

  private getSnap(id: string, workspaceId: string): IngestionDocumentSnapshot | null {
    const doc = this.docs.get(id);
    if (!doc || doc.workspaceId !== workspaceId) return null;
    const expIso = doc.metadata?.ingestionLeaseExpiresAt;
    const expMs = expIso ? Date.parse(expIso) : 0;
    const isLeaseActive =
      doc.status === 'PROCESSING' &&
      Boolean(doc.metadata?.ingestionAttemptToken) &&
      expMs > this.nowMs;
    return {
      id: doc.id,
      workspaceId: doc.workspaceId,
      status: doc.status,
      storageKey: doc.storageKey,
      extension: doc.extension,
      mimeType: doc.mimeType,
      checksum: doc.checksum,
      metadata: structuredClone(doc.metadata),
      isLeaseActive,
      activeOwner: doc.metadata?.ingestionJobOwner ?? null,
      remainingLeaseMs: isLeaseActive ? Math.max(0, expMs - this.nowMs) : 0,
      leaseGeneration: Number(doc.metadata?.ingestionLeaseGeneration || 0),
    };
  }

  private isIdentityMatch(doc: any, lease: IngestionLeaseHandle): boolean {
    return (
      doc &&
      doc.workspaceId === lease.workspaceId &&
      doc.status === 'PROCESSING' &&
      areIngestionOwnersEqual(doc.metadata?.ingestionJobOwner, lease.owner) &&
      doc.metadata?.ingestionAttemptToken === lease.attemptToken &&
      Number(doc.metadata?.ingestionLeaseGeneration || 0) === lease.leaseGeneration
    );
  }

  private isActiveLeaseMatch(doc: any, lease: IngestionLeaseHandle): boolean {
    if (!this.isIdentityMatch(doc, lease)) return false;
    const expMs = doc.metadata?.ingestionLeaseExpiresAt
      ? Date.parse(doc.metadata.ingestionLeaseExpiresAt)
      : 0;
    return expMs > this.nowMs;
  }

  async findDocumentById(id: string): Promise<any> {
    return this.docs.get(id) ?? null;
  }

  async updateDocument(id: string, data: any): Promise<any> {
    const doc = this.docs.get(id)!;
    Object.assign(doc, data);
    return doc;
  }

  async createDocumentChunks(chunks: any[]): Promise<void> {
    if (chunks.length > 0) {
      this.chunks.set(chunks[0].documentId, chunks);
    }
  }

  async findDocumentByIdAndWorkspace(
    id: string,
    workspaceId: string,
  ): Promise<IngestionDocumentSnapshot | null> {
    return this.getSnap(id, workspaceId);
  }

  async claimDocumentIngestionAttempt(params: {
    documentId: string;
    workspaceId: string;
    owner: IngestionJobOwner;
    leaseTtlMs?: number;
  }): Promise<ClaimAttemptResult> {
    const doc = this.docs.get(params.documentId);
    if (!doc) return { kind: 'NOT_FOUND' };
    if (doc.workspaceId !== params.workspaceId) {
      return { kind: 'WORKSPACE_MISMATCH', documentWorkspaceId: doc.workspaceId };
    }
    if (doc.status === 'DELETING') return { kind: 'DELETING' };

    const snap = this.getSnap(params.documentId, params.workspaceId)!;
    if (snap.status === 'COMPLETED') return { kind: 'COMPLETED', document: snap };
    if (snap.status === 'PROCESSING' && snap.isLeaseActive) {
      return {
        kind: 'LEASE_ACTIVE',
        activeOwner: snap.activeOwner,
        remainingLeaseMs: snap.remainingLeaseMs,
        document: snap,
      };
    }

    const ttlMs = params.leaseTtlMs ?? 90_000;
    const attemptToken = `tok_${Math.random().toString(36).slice(2, 12)}`;
    const leaseGeneration = Number(doc.metadata?.ingestionLeaseGeneration || 0) + 1;
    const leaseExpiresAt = new Date(this.nowMs + ttlMs).toISOString();
    const canonicalOwner = buildCanonicalIngestionOwner(params.owner);

    doc.status = 'PROCESSING';
    doc.errorMessage = null;
    doc.metadata = {
      ...doc.metadata,
      processingStage: 'EXTRACTING',
      ingestionJobOwner: canonicalOwner,
      ingestionAttemptToken: attemptToken,
      ingestionLeaseGeneration: leaseGeneration,
      ingestionLeaseExpiresAt: leaseExpiresAt,
    };

    const lease: IngestionLeaseHandle = {
      documentId: params.documentId,
      workspaceId: params.workspaceId,
      owner: canonicalOwner,
      attemptToken,
      leaseGeneration,
      leaseExpiresAt,
      ttlMs,
    };

    return {
      kind: 'CLAIMED',
      lease,
      document: this.getSnap(params.documentId, params.workspaceId)!,
    };
  }

  async renewDocumentIngestionLease(
    lease: IngestionLeaseHandle,
  ): Promise<{ renewed: boolean; leaseExpiresAt?: string }> {
    const doc = this.docs.get(lease.documentId);
    if (!this.isActiveLeaseMatch(doc, lease)) {
      return { renewed: false };
    }
    const nextExp = new Date(this.nowMs + lease.ttlMs).toISOString();
    doc!.metadata.ingestionLeaseExpiresAt = nextExp;
    return { renewed: true, leaseExpiresAt: nextExp };
  }

  async updateDocumentIngestionStage(
    lease: IngestionLeaseHandle,
    metadataPatch: Record<string, unknown>,
  ): Promise<void> {
    if (this.stageHook && typeof metadataPatch.processingStage === 'string') {
      await this.stageHook(metadataPatch.processingStage, lease);
    }
    const doc = this.docs.get(lease.documentId);
    if (!this.isActiveLeaseMatch(doc, lease)) {
      throw new LeaseLostError(`Stage update fenced out for ${lease.documentId}`);
    }
    doc!.metadata = {
      ...doc!.metadata,
      ...metadataPatch,
    };
  }

  async checkDocumentLeaseAndActiveStatus(
    lease: IngestionLeaseHandle,
  ): Promise<{ exists: boolean; status: string | null; leaseValid: boolean }> {
    const doc = this.docs.get(lease.documentId);
    if (!doc || doc.workspaceId !== lease.workspaceId) {
      return { exists: false, status: null, leaseValid: false };
    }
    return {
      exists: true,
      status: doc.status,
      leaseValid: this.isActiveLeaseMatch(doc, lease),
    };
  }

  async finalizeDocumentChunksAndComplete(
    lease: IngestionLeaseHandle,
    params: FinalizeIngestionParams,
  ): Promise<void> {
    this.finalizeCallsCount += 1;
    if (this.finalizeBeforeCommitHook) {
      await this.finalizeBeforeCommitHook(lease);
    }
    const doc = this.docs.get(lease.documentId);
    if (!this.isActiveLeaseMatch(doc, lease)) {
      throw new LeaseLostError(`Finalize fenced out for ${lease.documentId}`);
    }

    this.chunks.set(lease.documentId, structuredClone(params.chunks));
    const {
      rawContentBase64: _stripContent,
      ingestionAttemptToken: _stripTok,
      ingestionLeaseExpiresAt: _stripExp,
      ...preserved
    } = doc!.metadata;

    doc!.status = 'COMPLETED';
    doc!.errorMessage = null;
    doc!.pageCount = params.pageCount;
    doc!.chunkCount = params.chunkCount;
    doc!.embeddingModel = params.embeddingModel;
    doc!.embeddingDimension = params.embeddingDimension;
    doc!.processedAt = new Date(this.nowMs);
    doc!.metadata = {
      ...preserved,
      ...params.completionMetadataPatch,
    };
  }

  async markDocumentGraphDispatched(params: {
    documentId: string;
    workspaceId: string;
    extractionRunId: string;
    enqueuedAtIso: string;
  }): Promise<boolean> {
    const doc = this.docs.get(params.documentId);
    if (
      !doc ||
      doc.workspaceId !== params.workspaceId ||
      doc.status !== 'COMPLETED' ||
      doc.metadata?.extractionRunId !== params.extractionRunId ||
      doc.metadata?.pendingDispatch?.enqueuedAt !== null
    ) {
      return false;
    }
    doc.metadata.pendingDispatch.enqueuedAt = params.enqueuedAtIso;
    return true;
  }

  async releaseDocumentIngestionLease(
    lease: IngestionLeaseHandle,
    options?: { sanitizedError?: string; processingStage?: string },
  ): Promise<boolean> {
    this.releaseLeaseCount += 1;
    const doc = this.docs.get(lease.documentId);
    if (!this.isIdentityMatch(doc, lease)) {
      return false;
    }
    const {
      ingestionAttemptToken: _stripTok,
      ingestionLeaseExpiresAt: _stripExp,
      ...rest
    } = doc!.metadata;
    doc!.metadata = {
      ...rest,
      ...(options?.processingStage ? { processingStage: options.processingStage } : {}),
      ...(options?.sanitizedError ? { lastRetryableError: options.sanitizedError } : {}),
    };
    return true;
  }

  async failDocumentIngestionAttempt(
    lease: IngestionLeaseHandle,
    params: { sanitizedError: string; warnings?: string[] },
  ): Promise<boolean> {
    this.failAttemptsCount += 1;
    const doc = this.docs.get(lease.documentId);
    if (!this.isActiveLeaseMatch(doc, lease)) {
      return false;
    }
    const {
      ingestionAttemptToken: _stripTok,
      ingestionLeaseExpiresAt: _stripExp,
      ...rest
    } = doc!.metadata;
    doc!.status = 'FAILED';
    doc!.errorMessage = params.sanitizedError;
    doc!.metadata = {
      ...rest,
      processingStage: 'FAILED',
      ...(params.warnings ? { warnings: params.warnings } : {}),
    };
    return true;
  }
}

const VALID_TEXT_BUFFER = Buffer.from(
  'MindVault Phase A verification document body with enough content for text extraction and semantic chunking across chunks.\n'.repeat(
    5,
  ),
  'utf8',
);

function createStorageMock(buf = VALID_TEXT_BUFFER): DocumentStorageProvider {
  return {
    exists: vi.fn().mockResolvedValue(true),
    read: vi.fn().mockResolvedValue(buf),
    save: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
  };
}

function createEmbeddingsMock(): EmbeddingProvider {
  return {
    modelName: 'gemini-embedding-001',
    dimension: 3,
    generateEmbedding: vi.fn().mockResolvedValue([0.1, 0.2, 0.3]),
    generateEmbeddings: vi
      .fn()
      .mockImplementation(async (texts: string[], opts?: { signal?: AbortSignal }) => {
        if (opts?.signal?.aborted) {
          throw new EmbeddingAbortedError('aborted');
        }
        return texts.map(() => [0.1, 0.2, 0.3]);
      }),
  };
}

describe('Phase A — Design B Concurrency, Lease Ownership, & Fencing', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv, NODE_ENV: 'test', WORKER_TYPE: 'cloud' };
    delete process.env.AUTHORIZED_WORKSPACE_ID;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('4. Composite owner identity separates identical jobIds across tenants/queues and avoids delimiter ambiguity', () => {
    const ownerA = buildCanonicalIngestionOwner({
      workspaceId: 'ws:tenant:1',
      queueName: 'doc_ingest--ws_1--cloud',
      jobId: 'proc_doc-1',
    });
    const ownerB = buildCanonicalIngestionOwner({
      workspaceId: 'ws:tenant:1',
      queueName: 'doc_ingest--ws_1--local',
      jobId: 'proc_doc-1',
    });
    const ownerC = buildCanonicalIngestionOwner({
      workspaceId: 'ws:tenant',
      queueName: '1--doc_ingest--ws_1--cloud',
      jobId: 'proc_doc-1',
    });

    expect(areIngestionOwnersEqual(ownerA, ownerA)).toBe(true);
    expect(areIngestionOwnersEqual(ownerA, ownerB)).toBe(false);
    expect(areIngestionOwnersEqual(ownerA, ownerC)).toBe(false);
  });

  it('5. PrismaWorkerDatabaseService SQL enforces PG clock_timestamp(), monotonic generation, anti-resurrection renewal, single-tx chunk swap & CAS dispatch', async () => {
    const queries: Array<{ kind: 'query' | 'exec'; sql: string; values: unknown[] }> = [];
    const owner: IngestionJobOwner = {
      workspaceId: 'ws-sql-1',
      queueName: 'doc_ingest--ws-sql-1--cloud',
      jobId: 'proc_doc-sql-1',
    };

    const txMock: any = {
      $queryRaw: vi.fn().mockImplementation(async (first: any, ...rest: any[]) => {
        const parsed = flattenPrismaTaggedCall(first, ...rest);
        queries.push({ kind: 'query', ...parsed });
        if (parsed.sql.includes('SELECT "id"') && parsed.sql.includes('FROM "documents"')) {
          return [
            {
              id: 'doc-sql-1',
              workspaceId: 'ws-sql-1',
              status: 'QUEUED',
              storageKey: 'ws/doc.txt',
              extension: '.txt',
              mimeType: 'text/plain',
              checksum: 'chk',
              metadata: { originalUploadMetadata: 'keep-me' },
              isLeaseActive: false,
              remainingLeaseMs: 0,
              leaseGeneration: 0,
            },
          ];
        }
        return [
          {
            leaseExpiresAt: '2026-11-26T00:01:30.000Z',
            leaseGeneration: 1,
            metadata: { originalUploadMetadata: 'keep-me', ingestionLeaseGeneration: 1 },
          },
        ];
      }),
      $executeRaw: vi.fn().mockImplementation(async (first: any, ...rest: any[]) => {
        const parsed = flattenPrismaTaggedCall(first, ...rest);
        queries.push({ kind: 'exec', ...parsed });
        return 1;
      }),
    };

    const prismaMock: any = {
      $transaction: vi.fn().mockImplementation(async (fn: any) => fn(txMock)),
      $queryRaw: vi.fn().mockImplementation(async (first: any, ...rest: any[]) => {
        const parsed = flattenPrismaTaggedCall(first, ...rest);
        queries.push({ kind: 'query', ...parsed });
        return [{ leaseExpiresAt: '2026-11-26T00:03:00.000Z' }];
      }),
      $executeRaw: vi.fn().mockImplementation(async (first: any, ...rest: any[]) => {
        const parsed = flattenPrismaTaggedCall(first, ...rest);
        queries.push({ kind: 'exec', ...parsed });
        return 1;
      }),
    };

    const sqlDb = new PrismaWorkerDatabaseService(prismaMock);
    const claim = await sqlDb.claimDocumentIngestionAttempt({
      documentId: 'doc-sql-1',
      workspaceId: 'ws-sql-1',
      owner,
      leaseTtlMs: 90_000,
    });
    expect(claim.kind).toBe('CLAIMED');
    if (claim.kind !== 'CLAIMED') throw new Error('expected CLAIMED');

    const renew = await sqlDb.renewDocumentIngestionLease(claim.lease);
    expect(renew.renewed).toBe(true);

    await sqlDb.finalizeDocumentChunksAndComplete(claim.lease, {
      chunks: [
        {
          id: 'chk_1',
          documentId: 'doc-sql-1',
          workspaceId: 'ws-sql-1',
          chunkIndex: 0,
          content: 'chunk 0',
          tokenCount: 2,
          pageStart: 1,
          pageEnd: 1,
          metadata: {},
          embedding: [0.1, 0.2, 0.3],
        },
      ],
      pageCount: 1,
      chunkCount: 1,
      embeddingModel: 'gemini-embedding-001',
      embeddingDimension: 3,
      completionMetadataPatch: { processingStage: 'COMPLETED', extractionRunId: 'run-1' },
    });

    const dispatched = await sqlDb.markDocumentGraphDispatched({
      documentId: 'doc-sql-1',
      workspaceId: 'ws-sql-1',
      extractionRunId: 'run-1',
      enqueuedAtIso: '2026-11-26T00:02:00.000Z',
    });
    expect(dispatched).toBe(true);

    const claimSelect = queries.find((q) => q.sql.includes('FOR UPDATE'));
    expect(claimSelect?.sql).toContain('"workspaceId" =');

    const claimUpdate = queries.find(
      (q) => q.sql.includes('UPDATE "documents"') && q.sql.includes("'ingestionLeaseGeneration'"),
    );
    expect(claimUpdate?.sql).toContain('clock_timestamp()');
    expect(claimUpdate?.sql).toContain("+ 1");
    expect(claimUpdate?.sql).toContain("'FAILED'::\"DocumentStatus\"");

    const renewSql = queries.find(
      (q) => q.sql.includes('UPDATE "documents"') && q.sql.includes('RETURNING "metadata"->>\'ingestionLeaseExpiresAt\''),
    );
    expect(renewSql?.sql).toContain('("metadata"->>\'ingestionLeaseExpiresAt\')::timestamptz');
    expect(renewSql?.sql).toContain('pg_input_is_valid("metadata"->>\'ingestionLeaseExpiresAt\', \'timestamptz\')');
    expect(renewSql?.sql).toContain('> clock_timestamp()');
    expect(renewSql?.sql).toContain('("metadata"->\'ingestionJobOwner\') =');
    expect(renewSql?.sql).toContain('("metadata"->>\'ingestionAttemptToken\') =');
    expect(renewSql?.sql).toContain('("metadata"->>\'ingestionLeaseGeneration\')::bigint');
    expect(renewSql?.sql).toContain('pg_input_is_valid("metadata"->>\'ingestionLeaseGeneration\', \'bigint\')');

    const chunkDelete = queries.find((q) => q.sql.includes('DELETE FROM "document_chunks"'));
    expect(chunkDelete?.sql).toContain('"documentId" =');
    expect(chunkDelete?.sql).toContain('AND "workspaceId" =');

    const completeUpdate = queries.find((q) => q.sql.includes("\"status\" = 'COMPLETED'::\"DocumentStatus\""));
    expect(completeUpdate?.sql).toContain("- 'rawContentBase64' - 'ingestionAttemptToken' - 'ingestionLeaseExpiresAt'");

    const dispatchCas = queries.find((q) => q.sql.includes("'{pendingDispatch,enqueuedAt}'"));
    expect(dispatchCas?.sql).toContain("\"status\" = 'COMPLETED'::\"DocumentStatus\"");
    expect(dispatchCas?.sql).toContain('("metadata"->\'pendingDispatch\'->>\'enqueuedAt\') IS NULL');
  });

  it('6. Stalled redelivery of SAME owner before DB lease expiration defers attempt-neutrally without marking FAILED', async () => {
    const db = new InMemoryFencedDb();
    db.seedDocument({ id: 'doc-stall-1', workspaceId: 'ws-1', status: 'QUEUED' });

    const owner: IngestionJobOwner = {
      workspaceId: 'ws-1',
      queueName: 'doc_ingest--ws-1--cloud',
      jobId: 'proc_doc-stall-1',
    };
    const firstClaim = await db.claimDocumentIngestionAttempt({
      documentId: 'doc-stall-1',
      workspaceId: 'ws-1',
      owner,
      leaseTtlMs: 90_000,
    });
    expect(firstClaim.kind).toBe('CLAIMED');

    db.nowMs += 40_000; // 50s left in DB lease

    const pipeline = new DocumentIngestionPipeline(
      createStorageMock(),
      createEmbeddingsMock(),
      db,
    );

    const mockBackendMoveToDelayed = vi.fn().mockResolvedValue(undefined);
    const job: any = {
      id: owner.jobId,
      data: { documentId: 'doc-stall-1', workspaceId: 'ws-1', userId: 'u1', capability: 'cloud' },
      delay: 0,
      backend: { moveToDelayed: mockBackendMoveToDelayed },
      updateData: vi.fn(),
    };

    const jobContext: IngestionJobContext = {
      jobId: owner.jobId,
      queueName: owner.queueName,
      token: 'tok-stall',
      attemptsMade: 0,
      maxAttempts: 3,
      deferJob: async (delayMs, updatedData) =>
        deferBullMQJobAtomically(job, 'tok-stall', delayMs, updatedData),
    };

    let caught: unknown;
    try {
      await pipeline.processDocument(job.data, { jobContext });
    } catch (err) {
      caught = err;
    }

    expect(isBullMQDelayedError(caught)).toBe(true);
    expect(job.updateData).not.toHaveBeenCalled();
    expect(mockBackendMoveToDelayed).toHaveBeenCalledTimes(1);
    const [, , delayArg, tokenArg, optsArg] = mockBackendMoveToDelayed.mock.calls[0];
    expect(tokenArg).toBe('tok-stall');
    expect(optsArg).toEqual({ skipAttempt: true });
    expect(delayArg).toBeGreaterThanOrEqual(52_000);
    expect(db.docs.get('doc-stall-1')!.status).toBe('PROCESSING');
    expect(db.failAttemptsCount).toBe(0);
  });

  it('7. Different-owner active lease defers with atomic payload update, respects bounded delay, and enforces 20-hop / 600s cap cleanly', async () => {
    const db = new InMemoryFencedDb();
    db.seedDocument({
      id: 'doc-dup-1',
      workspaceId: 'ws-1',
      status: 'QUEUED',
      metadata: { originalOwnerTag: 'preserve-me' },
    });

    const owner1: IngestionJobOwner = {
      workspaceId: 'ws-1',
      queueName: 'doc_ingest--ws-1--cloud',
      jobId: 'proc_job_1',
    };
    const claim1 = await db.claimDocumentIngestionAttempt({
      documentId: 'doc-dup-1',
      workspaceId: 'ws-1',
      owner: owner1,
      leaseTtlMs: 90_000,
    });
    expect(claim1.kind).toBe('CLAIMED');

    const pipeline = new DocumentIngestionPipeline(
      createStorageMock(),
      createEmbeddingsMock(),
      db,
    );

    const mockBackendMoveToDelayed = vi.fn().mockResolvedValue(undefined);
    const job2: any = {
      id: 'proc_job_2',
      data: { documentId: 'doc-dup-1', workspaceId: 'ws-1', userId: 'u1', capability: 'cloud' },
      delay: 0,
      backend: { moveToDelayed: mockBackendMoveToDelayed },
      updateData: vi.fn(),
    };

    const makeCtx = (): IngestionJobContext => ({
      jobId: 'proc_job_2',
      queueName: 'doc_ingest--ws-1--cloud',
      token: 'tok-job-2',
      attemptsMade: 0,
      maxAttempts: 3,
      deferJob: async (delayMs, updatedData) =>
        deferBullMQJobAtomically(job2, 'tok-job-2', delayMs, updatedData),
    });

    let err1: unknown;
    try {
      await pipeline.processDocument(job2.data, { jobContext: makeCtx() });
    } catch (e) {
      err1 = e;
    }

    expect(isBullMQDelayedError(err1)).toBe(true);
    expect(job2.updateData).not.toHaveBeenCalled();
    expect(mockBackendMoveToDelayed).toHaveBeenCalledTimes(1);
    const [, , delayMs, tokenArg, optsArg] = mockBackendMoveToDelayed.mock.calls[0];
    expect(tokenArg).toBe('tok-job-2');
    expect(delayMs).toBeGreaterThanOrEqual(MIN_DIFFERENT_OWNER_DELAY_MS);
    expect(delayMs).toBeLessThanOrEqual(MAX_DEFERRAL_DELAY_MS + 1000);
    expect(optsArg.skipAttempt).toBe(true);
    expect(typeof optsArg.fieldsToUpdate.data).toBe('string');
    const persistedDeferral = JSON.parse(optsArg.fieldsToUpdate.data)._leaseDeferral;
    expect(persistedDeferral.count).toBe(1);
    expect(persistedDeferral.blockedByOwner).toEqual(owner1);

    // At 20 hops already reached, 21st attempt throws DuplicateActiveLeaseCapError without touching doc
    const snapshotBeforeCap = structuredClone(db.docs.get('doc-dup-1'));
    job2.data._leaseDeferral = {
      count: MAX_DIFFERENT_OWNER_DEFERRAL_COUNT,
      firstDeferredAtMs: Date.now() - 10_000,
      blockedByOwner: owner1,
    };

    await expect(pipeline.processDocument(job2.data, { jobContext: makeCtx() })).rejects.toThrow(
      DuplicateActiveLeaseCapError,
    );
    await expect(pipeline.processDocument(job2.data, { jobContext: makeCtx() })).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(db.docs.get('doc-dup-1')).toEqual(snapshotBeforeCap);

    // Elapsed time >= 600,000ms also trips cap even with low count
    job2.data._leaseDeferral = {
      count: 2,
      firstDeferredAtMs: Date.now() - (MAX_DIFFERENT_OWNER_DEFERRAL_MS + 1),
      blockedByOwner: owner1,
    };
    await expect(pipeline.processDocument(job2.data, { jobContext: makeCtx() })).rejects.toThrow(
      DuplicateActiveLeaseCapError,
    );
  });

  it('8. Stale owner A is fenced out on stage update & chunk finalization without chunk wipe, COMPLETED overwrite, or FAILED mutation', async () => {
    const db = new InMemoryFencedDb();
    db.seedDocument({ id: 'doc-fence-1', workspaceId: 'ws-1', status: 'QUEUED' });

    const ownerB: IngestionJobOwner = {
      workspaceId: 'ws-1',
      queueName: 'doc_ingest--ws-1--cloud',
      jobId: 'proc_job_B',
    };

    db.finalizeBeforeCommitHook = async () => {
      // Simulate DB lease expiry + owner B taking over right before A commits chunks & COMPLETED
      db.nowMs += 95_000;
      const takeOver = await db.claimDocumentIngestionAttempt({
        documentId: 'doc-fence-1',
        workspaceId: 'ws-1',
        owner: ownerB,
        leaseTtlMs: 90_000,
      });
      expect(takeOver.kind).toBe('CLAIMED');
      db.chunks.set('doc-fence-1', [{ id: 'ownerB-chunk-intact' }]);
    };

    const pipeline = new DocumentIngestionPipeline(
      createStorageMock(),
      createEmbeddingsMock(),
      db,
    );

    const ownerAContext: IngestionJobContext = {
      jobId: 'proc_job_A',
      queueName: 'doc_ingest--ws-1--cloud',
      attemptsMade: 0,
      maxAttempts: 3,
    };

    await expect(
      pipeline.processDocument(
        { documentId: 'doc-fence-1', workspaceId: 'ws-1', userId: 'u1', capability: 'cloud' },
        { jobContext: ownerAContext },
      ),
    ).rejects.toThrow(LeaseLostError);

    expect(db.chunks.get('doc-fence-1')).toEqual([{ id: 'ownerB-chunk-intact' }]);
    expect(db.docs.get('doc-fence-1')!.status).toBe('PROCESSING');
    expect(db.docs.get('doc-fence-1')!.metadata.ingestionJobOwner).toEqual(ownerB);
    expect(db.docs.get('doc-fence-1')!.metadata.ingestionLeaseGeneration).toBe(2);
    expect(db.failAttemptsCount).toBe(0);
    expect(db.releaseLeaseCount).toBe(0);
  });

  it('9. Happy path strips rawContentBase64, preserves prior upload & extracted metadata, completes single-tx, and CAS-marks graph dispatch', async () => {
    const db = new InMemoryFencedDb();
    db.seedDocument({
      id: 'doc-happy-1',
      workspaceId: 'ws-1',
      status: 'QUEUED',
      metadata: {
        originalMimeType: 'text/plain',
        uploadedAt: '2026-11-26T00:00:00.000Z',
        queuedAt: '2026-11-26T00:00:01.000Z',
        rawContentBase64: VALID_TEXT_BUFFER.toString('base64'),
      },
    });

    const graphQueue = {
      enqueue: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const pipeline = new DocumentIngestionPipeline(
      createStorageMock(),
      createEmbeddingsMock(),
      db,
      graphQueue,
    );

    await pipeline.processDocument(
      { documentId: 'doc-happy-1', workspaceId: 'ws-1', userId: 'u1', capability: 'cloud' },
      {
        jobContext: {
          jobId: 'proc_doc-happy-1',
          queueName: 'doc_ingest--ws-1--cloud',
          attemptsMade: 0,
          maxAttempts: 3,
        },
      },
    );

    const doc = db.docs.get('doc-happy-1')!;
    expect(doc.status).toBe('COMPLETED');
    expect(doc.chunkCount).toBeGreaterThan(0);
    expect(db.chunks.get('doc-happy-1')!.length).toBe(doc.chunkCount);
    expect(doc.metadata.rawContentBase64).toBeUndefined();
    expect(doc.metadata.ingestionAttemptToken).toBeUndefined();
    expect(doc.metadata.ingestionLeaseExpiresAt).toBeUndefined();
    expect(doc.metadata.originalMimeType).toBe('text/plain');
    expect(doc.metadata.uploadedAt).toBe('2026-11-26T00:00:00.000Z');
    expect(doc.metadata.queuedAt).toBe('2026-11-26T00:00:01.000Z');
    expect(doc.metadata.extractedMetadata).toBeDefined();
    expect(doc.metadata.pendingDispatch.enqueuedAt).toBeTypeOf('string');
    expect(graphQueue.enqueue).toHaveBeenCalledTimes(1);

    // Repeating same COMPLETED doc exits idempotently without re-processing
    await expect(
      pipeline.processDocument(
        { documentId: 'doc-happy-1', workspaceId: 'ws-1', userId: 'u1', capability: 'cloud' },
        {
          jobContext: {
            jobId: 'proc_doc-happy-1_dup',
            queueName: 'doc_ingest--ws-1--cloud',
            attemptsMade: 0,
            maxAttempts: 3,
          },
        },
      ),
    ).resolves.toEqual({ status: 'already_completed' });
    expect(db.finalizeCallsCount).toBe(1);
  });

  it('10. Retryable error releases lease keeping PROCESSING for immediate reclaim, then terminal failure marks FAILED with sanitized bounded error and replays cleanly', async () => {
    const db = new InMemoryFencedDb();
    db.seedDocument({
      id: 'doc-retry-1',
      workspaceId: 'ws-1',
      status: 'QUEUED',
      metadata: { sourceTag: 'api-upload' },
    });

    const flakyEmbeddings = createEmbeddingsMock();
    (flakyEmbeddings.generateEmbeddings as any)
      .mockRejectedValueOnce(new Error('429 rate limited at redis://default:secret@redis:6379'))
      .mockRejectedValueOnce(
        Object.assign(
          new Error(`postgres://user:pgsecret@db:5432 invalid input ${'Z'.repeat(600)}`),
          { isRetryable: false },
        ),
      )
      .mockImplementationOnce(async (texts: string[]) => texts.map(() => [0.2, 0.4, 0.6]));

    const pipeline = new DocumentIngestionPipeline(
      createStorageMock(),
      flakyEmbeddings,
      db,
    );

    const payload: ProcessDocumentJobPayload = {
      documentId: 'doc-retry-1',
      workspaceId: 'ws-1',
      userId: 'u1',
      capability: 'cloud',
    };

    // Attempt 1 (retryable): must keep status=PROCESSING and release lease for immediate retry
    await expect(
      pipeline.processDocument(payload, {
        jobContext: {
          jobId: 'proc_doc-retry-1',
          queueName: 'doc_ingest--ws-1--cloud',
          attemptsMade: 0,
          maxAttempts: 3,
        },
      }),
    ).rejects.toThrow('429 rate limited');

    let doc = db.docs.get('doc-retry-1')!;
    expect(doc.status).toBe('PROCESSING');
    expect(doc.errorMessage).toBeNull();
    expect(doc.metadata.ingestionAttemptToken).toBeUndefined();
    expect(doc.metadata.lastRetryableError).not.toContain('secret');

    // Attempt 2 (non-retryable): reclaims immediately despite TTL not expired, marks FAILED with bounded sanitized message
    await expect(
      pipeline.processDocument(payload, {
        jobContext: {
          jobId: 'proc_doc-retry-1',
          queueName: 'doc_ingest--ws-1--cloud',
          attemptsMade: 1,
          maxAttempts: 3,
        },
      }),
    ).rejects.toBeInstanceOf(UnrecoverableError);

    doc = db.docs.get('doc-retry-1')!;
    expect(doc.status).toBe('FAILED');
    expect(doc.errorMessage).not.toContain('pgsecret');
    expect(doc.errorMessage!.length).toBeLessThanOrEqual(500);
    expect(doc.metadata.ingestionLeaseGeneration).toBe(2);

    // Replay from FAILED: clears errorMessage, bumps generation to 3, preserves sourceTag, and completes
    await pipeline.processDocument(payload, {
      jobContext: {
        jobId: 'proc_doc-retry-1_replay',
        queueName: 'doc_ingest--ws-1--cloud',
        attemptsMade: 0,
        maxAttempts: 3,
      },
    });

    doc = db.docs.get('doc-retry-1')!;
    expect(doc.status).toBe('COMPLETED');
    expect(doc.errorMessage).toBeNull();
    expect(doc.metadata.sourceTag).toBe('api-upload');
    expect(doc.metadata.ingestionLeaseGeneration).toBe(3);
  });

  it('11. Atomic BullMQ deferral refuses unfenced updateData + moveToDelayed and propagates backend lock loss errors', async () => {
    const mockJob: any = {
      id: 'proc_atomic_1',
      data: { documentId: 'doc-1', workspaceId: 'ws-1', userId: 'u1' },
      delay: 0,
      backend: {
        moveToDelayed: vi.fn().mockRejectedValue(new Error('Missing lock for job proc_atomic_1')),
      },
      updateData: vi.fn(),
    };

    await expect(
      deferBullMQJobAtomically(mockJob, 'expired-token', 10_000, {
        ...mockJob.data,
        _leaseDeferral: { count: 1, firstDeferredAtMs: 1000 },
      }),
    ).rejects.toThrow('Missing lock for job proc_atomic_1');
    expect(mockJob.updateData).not.toHaveBeenCalled();
    expect(mockJob.data._leaseDeferral).toBeUndefined();

    // Also refuses deferral when backend.moveToDelayed is absent & updatedData is provided
    await expect(
      deferBullMQJobAtomically(
        { id: 'proc_no_backend', data: mockJob.data, delay: 0, moveToDelayed: vi.fn() } as any,
        'tok',
        5_000,
        { ...mockJob.data, _leaseDeferral: { count: 1, firstDeferredAtMs: 1 } },
      ),
    ).rejects.toThrow('refusing unfenced updateData + moveToDelayed');
  });

  it('12. LeaseController tolerates transient DB errors before deadline, aborts on lockRenewalFailed, and waits safely on watchdog expiry while cancelling embeddings (Policy B)', async () => {
    vi.useFakeTimers();
    let perfClock = 1000;
    const wallClock = 1_760_000_000_000;

    const lease: IngestionLeaseHandle = {
      documentId: 'doc-lc-1',
      workspaceId: 'ws-1',
      owner: { workspaceId: 'ws-1', queueName: 'q1', jobId: 'j1' },
      attemptToken: 'tok-1',
      leaseGeneration: 1,
      leaseExpiresAt: new Date(wallClock + 90_000).toISOString(),
      ttlMs: 90_000,
    };

    // Case A: Transient renewal failure recovers on retry within safety margin
    const renewSpy = vi
      .fn()
      .mockRejectedValueOnce(new Error('ETIMEDOUT PG'))
      .mockResolvedValue({ renewed: true });

    let capturedCallbacks: { onLockRenewed: () => void; onLockRenewalFailed: () => void } | null = null;

    const controller = new IngestionAttemptLeaseController({
      lease,
      renewLease: renewSpy,
      renewalIntervalMs: 30_000,
      renewalRetryDelayMs: 10_000,
      leaseSafetyMarginMs: 5_000,
      lockDurationMs: 90_000,
      watchdogRttMarginMs: 5_000,
      watchdogExitBufferMs: 2_000,
      nowPerf: () => perfClock,
      nowWall: () => wallClock,
      registerLockCallbacks: (cb) => {
        capturedCallbacks = cb;
        return () => {};
      },
    });

    controller.start();
    perfClock += 30_000;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(controller.isAborted).toBe(false); // transient error retried, NOT falsely aborted!

    perfClock += 10_000;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(renewSpy).toHaveBeenCalledTimes(2);
    expect(controller.isAborted).toBe(false);

    // Case B: Confirmed lockRenewalFailed aborts immediately and resolves waitUntilQueueLockSafeToThrow immediately
    capturedCallbacks!.onLockRenewalFailed();
    expect(controller.isAborted).toBe(true);
    expect(controller.abortReason).toBeInstanceOf(QueueLockLostError);
    await expect(controller.waitUntilQueueLockSafeToThrow()).resolves.toBeUndefined();
    await controller.stop();

    // Case C: Watchdog expiry aborts at lockDuration - rttMargin (85s) & waits until lockDuration + exitBuffer (92s)
    vi.setSystemTime(1_760_000_000_000);
    const watchdogController = new IngestionAttemptLeaseController({
      lease,
      renewLease: vi.fn().mockResolvedValue({ renewed: true }),
      renewalIntervalMs: 30_000,
      lockDurationMs: 90_000,
      watchdogRttMarginMs: 5_000,
      watchdogExitBufferMs: 2_000,
      nowPerf: () => Date.now(),
      nowWall: () => Date.now(),
      registerLockCallbacks: () => () => {},
    });

    watchdogController.start();
    await vi.advanceTimersByTimeAsync(85_000);
    expect(watchdogController.isAborted).toBe(true);
    expect(watchdogController.abortReason).toBeInstanceOf(QueueLockLostError);
    expect(watchdogController.lostQueueLockSource).toBe('watchdog');

    // MockEmbeddingProvider honours aborted signal from LeaseController
    const mockEmbedder = new MockEmbeddingProvider();
    await expect(
      mockEmbedder.generateEmbeddings(['chunk text'], { signal: watchdogController.signal }),
    ).rejects.toThrow();

    let waitResolved = false;
    const waitPromise = watchdogController.waitUntilQueueLockSafeToThrow().then(() => {
      waitResolved = true;
    });
    await vi.advanceTimersByTimeAsync(5_000); // 90s elapsed (< 92s)
    expect(waitResolved).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000); // 92s elapsed
    await waitPromise;
    expect(waitResolved).toBe(true);
    await watchdogController.stop();
  });

  it('13. Policy B lock loss during pipeline execution releases DB lease keeping PROCESSING (never FAILED)', async () => {
    const db = new InMemoryFencedDb();
    db.seedDocument({ id: 'doc-policyb-1', workspaceId: 'ws-1', status: 'QUEUED' });

    let triggerLockLoss: (() => void) | null = null;
    const cancellingEmbeddings: EmbeddingProvider = {
      modelName: 'gemini-embedding-001',
      dimension: 3,
      generateEmbedding: vi.fn(),
      generateEmbeddings: vi.fn().mockImplementation(async (_texts, opts?: { signal?: AbortSignal }) => {
        triggerLockLoss?.();
        if (opts?.signal?.aborted) {
          throw opts.signal.reason;
        }
        return [[0.1, 0.2, 0.3]];
      }),
    };

    const pipeline = new DocumentIngestionPipeline(
      createStorageMock(),
      cancellingEmbeddings,
      db,
    );

    await expect(
      pipeline.processDocument(
        { documentId: 'doc-policyb-1', workspaceId: 'ws-1', userId: 'u1', capability: 'cloud' },
        {
          jobContext: {
            jobId: 'proc_policyb',
            queueName: 'doc_ingest--ws-1--cloud',
            attemptsMade: 0,
            maxAttempts: 3,
            registerLockCallbacks: (cb) => {
              triggerLockLoss = () => cb.onLockRenewalFailed();
              return () => {};
            },
          },
        },
      ),
    ).rejects.toBeInstanceOf(QueueLockLostError);

    const doc = db.docs.get('doc-policyb-1')!;
    expect(doc.status).toBe('PROCESSING');
    expect(doc.errorMessage).toBeNull();
    expect(doc.metadata.processingStage).toBe('PROCESSING_PAUSED_LOCK_LOST');
    expect(doc.metadata.ingestionAttemptToken).toBeUndefined();
    expect(db.failAttemptsCount).toBe(0);
    expect(db.releaseLeaseCount).toBe(1);
  });
});
