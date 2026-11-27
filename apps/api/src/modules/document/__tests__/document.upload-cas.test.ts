import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  InMemoryDatabaseService,
  PrismaDatabaseService,
  setDatabaseService,
} from '../../../lib/db.js';
import { prisma } from '../../../lib/prisma.js';
import { DocumentService } from '../document.service.js';
import { InMemoryStorageProvider } from '../document.storage.js';
import { BullMQDocumentQueue, type IDocumentQueue } from '../document.queue.js';
import { DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS } from '@mindvault/shared';

describe('Phase A — API Upload-Status CAS & Enqueue Race Protection', () => {
  let memoryDb: InMemoryDatabaseService;
  let memoryStorage: InMemoryStorageProvider;
  let workspaceId: string;
  let userId: string;

  beforeEach(async () => {
    memoryDb = new InMemoryDatabaseService();
    setDatabaseService(memoryDb);
    memoryStorage = new InMemoryStorageProvider();

    const user = await memoryDb.createUser({
      email: 'cas-owner@example.com',
      name: 'CAS Owner',
      passwordHash: 'hashed_pw',
    });
    userId = user.id;
    const { workspace } = await memoryDb.createWorkspace({
      name: 'CAS Workspace',
      slug: `cas-ws-${Date.now()}`,
      ownerId: user.id,
    });
    workspaceId = workspace.id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. Transitions UPLOADED -> QUEUED via workspace-scoped CAS while preserving prior upload metadata', async () => {
    const queueSpy: IDocumentQueue = {
      enqueue: vi.fn().mockResolvedValue(undefined),
      cancelJob: vi.fn().mockResolvedValue({ removed: false }),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const service = new DocumentService(memoryDb, memoryStorage, queueSpy);
    const result = await service.uploadDocument({
      workspaceId,
      uploadedById: userId,
      originalName: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('hello mindvault phase A'),
    });

    expect(result.status).toBe('QUEUED');

    const stored = await memoryDb.findDocumentById(result.id);
    expect(stored).not.toBeNull();
    expect(stored!.workspaceId).toBe(workspaceId);
    expect(stored!.status).toBe('QUEUED');
    expect((stored!.metadata as any).originalMimeType).toBe('text/plain');
    expect((stored!.metadata as any).uploadedAt).toBeDefined();
    expect((stored!.metadata as any).queuedAt).toBeDefined();

    // Workspace-scoped guard rejects wrong workspace
    const crossTenant = await memoryDb.markDocumentQueuedFromUploaded(
      result.id,
      'other-workspace-id',
      new Date().toISOString(),
    );
    expect(crossTenant).toBeNull();
  });

  it.each(['PROCESSING', 'COMPLETED', 'FAILED', 'DELETING'] as const)(
    '2. Never regresses worker-advanced %s state or worker metadata when API CAS runs after worker start',
    async (workerStatus) => {
      let capturedDocId = '';
      const racingQueue: IDocumentQueue = {
        enqueue: vi.fn().mockImplementation(async (payload) => {
          capturedDocId = payload.documentId;
          // Simulate fast worker claiming & advancing document BEFORE API reaches UPLOADED -> QUEUED CAS
          await memoryDb.updateDocument(payload.documentId, {
            status: workerStatus,
            errorMessage: workerStatus === 'FAILED' ? 'Simulated terminal failure' : null,
            metadata: {
              processingStage: workerStatus,
              extractionRunId: 'run-worker-123',
              ingestionLeaseGeneration: 1,
            },
          });
        }),
        cancelJob: vi.fn().mockResolvedValue({ removed: false }),
        close: vi.fn().mockResolvedValue(undefined),
      };

      const service = new DocumentService(memoryDb, memoryStorage, racingQueue);
      const dto = await service.uploadDocument({
        workspaceId,
        uploadedById: userId,
        originalName: `race-${workerStatus.toLowerCase()}.txt`,
        mimeType: 'text/plain',
        buffer: Buffer.from(`race content for ${workerStatus}`),
      });

      expect(capturedDocId).toBe(dto.id);
      // Returned DTO & persisted row both preserve worker-advanced state rather than regressing to QUEUED
      expect(dto.status).toBe(workerStatus);

      const dbDoc = await memoryDb.findDocumentById(dto.id);
      expect(dbDoc!.workspaceId).toBe(workspaceId);
      expect(dbDoc!.status).toBe(workerStatus);
      expect((dbDoc!.metadata as any).queuedAt).toBeUndefined();
      expect((dbDoc!.metadata as any).extractionRunId).toBe('run-worker-123');
      expect((dbDoc!.metadata as any).processingStage).toBe(workerStatus);
    },
  );

  it('3. markDocumentFailedFromUploaded refuses to overwrite non-UPLOADED documents and sanitizes long secrets', async () => {
    const doc = await memoryDb.createDocument({
      id: 'doc-fail-cas-1',
      workspaceId,
      uploadedById: userId,
      originalName: 'doc.txt',
      mimeType: 'text/plain',
      extension: '.txt',
      sizeBytes: 12n,
      checksum: 'chk-1',
      storageKey: 'ws/doc.txt',
      status: 'PROCESSING',
      metadata: { processingStage: 'EMBEDDING' },
    });

    const unchanged = await memoryDb.markDocumentFailedFromUploaded(
      doc.id,
      workspaceId,
      'redis://default:supersecret@redis.internal:6379 failed',
    );
    expect(unchanged!.status).toBe('PROCESSING');
    expect(unchanged!.errorMessage).toBeNull();

    const uploadedDoc = await memoryDb.createDocument({
      id: 'doc-fail-cas-2',
      workspaceId,
      uploadedById: userId,
      originalName: 'doc2.txt',
      mimeType: 'text/plain',
      extension: '.txt',
      sizeBytes: 12n,
      checksum: 'chk-2',
      storageKey: 'ws/doc2.txt',
      status: 'UPLOADED',
      metadata: {},
    });

    const failed = await memoryDb.markDocumentFailedFromUploaded(
      uploadedDoc.id,
      workspaceId,
      `postgres://admin:topsecret@pg.internal:5432/mv ${'x'.repeat(600)}`,
    );
    expect(failed!.status).toBe('FAILED');
    expect(failed!.errorMessage).not.toContain('topsecret');
    expect(failed!.errorMessage!.length).toBeLessThanOrEqual(500);
  });

  it('4. PrismaDatabaseService CAS SQL enforces workspaceId and status=UPLOADED predicates with jsonb_set', async () => {
    const prismaDb = new PrismaDatabaseService();
    const executeSpy = vi.spyOn(prisma, '$executeRaw').mockResolvedValue(1);
    const findUniqueSpy = vi.spyOn(prisma.document, 'findUnique').mockResolvedValue({
      id: 'doc-sql-1',
      workspaceId,
      uploadedById: userId,
      originalName: 'sql.txt',
      mimeType: 'text/plain',
      extension: '.txt',
      sizeBytes: 10n,
      checksum: 'chk',
      storageKey: 'key',
      status: 'QUEUED',
      errorMessage: null,
      pageCount: null,
      chunkCount: 0,
      embeddingModel: null,
      embeddingDimension: null,
      processedAt: null,
      metadata: { originalMimeType: 'text/plain', queuedAt: '2026-11-26T00:00:00.000Z' },
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);

    const updated = await prismaDb.markDocumentQueuedFromUploaded(
      'doc-sql-1',
      workspaceId,
      '2026-11-26T00:00:00.000Z',
    );

    expect(updated?.status).toBe('QUEUED');
    expect(executeSpy).toHaveBeenCalledTimes(1);
    const [sqlStrings, ...values] = executeSpy.mock.calls[0] as any[];
    const sqlText = Array.isArray(sqlStrings) ? sqlStrings.join('?') : String(sqlStrings);
    expect(sqlText).toContain('UPDATE "documents"');
    expect(sqlText).toContain('"status" = \'QUEUED\'::"DocumentStatus"');
    expect(sqlText).toContain('jsonb_set(');
    expect(sqlText).toContain('WHERE "id" =');
    expect(sqlText).toContain('AND "workspaceId" =');
    expect(sqlText).toContain('AND "status" = \'UPLOADED\'::"DocumentStatus"');
    expect(values).toContain('doc-sql-1');
    expect(values).toContain(workspaceId);
    expect(findUniqueSpy).toHaveBeenCalledWith({
      where: { workspaceId_id: { workspaceId, id: 'doc-sql-1' } },
    });
  });

  it('5. BullMQDocumentQueue aligns job retention options with DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS', async () => {
    const queue = new BullMQDocumentQueue();
    const fakeAdd = vi.fn().mockResolvedValue({ id: 'proc_doc-ret-1' });
    vi.spyOn(queue, 'getQueue').mockReturnValue({
      add: fakeAdd,
    } as any);

    await queue.enqueue({
      documentId: 'doc-ret-1',
      workspaceId,
      userId,
      capability: 'cloud',
    });

    expect(fakeAdd).toHaveBeenCalledWith(
      'process-document',
      expect.objectContaining({ documentId: 'doc-ret-1', workspaceId }),
      expect.objectContaining({
        jobId: 'proc_doc-ret-1',
        attempts: DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS.attempts,
        backoff: DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS.backoff,
        removeOnComplete: true,
        removeOnFail: false,
      }),
    );
  });
});
