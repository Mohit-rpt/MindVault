import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { UnrecoverableError } from 'bullmq';
import { DocumentIngestionPipeline, type IngestionDatabaseService } from '../pipeline.js';
import { PrismaWorkerDatabaseService } from '../../../lib/db.js';
import { prisma as defaultPrisma } from '../../../lib/prisma.js';
import type {
  DocumentStorageProvider,
  EmbeddingProvider,
  ProcessDocumentJobPayload,
} from '@mindvault/shared';

describe('Worker Ingestion Pipeline: Missing Document & DB Consistency', () => {
  let mockStorage: DocumentStorageProvider;
  let mockEmbeddings: EmbeddingProvider;
  let mockDb: IngestionDatabaseService;
  let pipeline: DocumentIngestionPipeline;

  const originalAuthWorkspace = process.env.AUTHORIZED_WORKSPACE_ID;

  const mockPayload: ProcessDocumentJobPayload = {
    documentId: 'doc-test-missing-123',
    workspaceId: 'ws-test-123',
    userId: 'user-test-123',
  };

  beforeEach(() => {
    process.env.AUTHORIZED_WORKSPACE_ID = mockPayload.workspaceId;
    mockStorage = {
      read: vi.fn().mockResolvedValue(Buffer.from('sample content')),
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
      findDocumentById: vi.fn(),
      updateDocument: vi.fn().mockImplementation(async (_id, data) => data),
      createDocumentChunks: vi.fn().mockResolvedValue(undefined),
    };

    pipeline = new DocumentIngestionPipeline(mockStorage, mockEmbeddings, mockDb);
  });

  afterEach(() => {
    if (originalAuthWorkspace !== undefined) {
      process.env.AUTHORIZED_WORKSPACE_ID = originalAuthWorkspace;
    } else {
      delete process.env.AUTHORIZED_WORKSPACE_ID;
    }
  });

  it('throws UnrecoverableError when document does not exist in database', async () => {
    (mockDb.findDocumentById as any).mockResolvedValue(null);

    let thrownError: any = null;
    try {
      await pipeline.processDocument(mockPayload);
    } catch (err) {
      thrownError = err;
    }

    expect(thrownError).toBeDefined();
    expect(thrownError).toBeInstanceOf(UnrecoverableError);
    expect(thrownError.message).toContain(`Document ${mockPayload.documentId} not found in database`);
    expect(mockStorage.read).not.toHaveBeenCalled();
    expect(mockDb.updateDocument).not.toHaveBeenCalled();
  });

  it('terminates gracefully when document is marked DELETING', async () => {
    (mockDb.findDocumentById as any).mockResolvedValue({
      id: mockPayload.documentId,
      workspaceId: mockPayload.workspaceId,
      status: 'DELETING',
      storageKey: 'test/storage/key.txt',
      metadata: {},
    });

    const result = await pipeline.processDocument(mockPayload);

    expect(result).toEqual({ status: 'cancelled_deleted' });
    expect(mockStorage.read).not.toHaveBeenCalled();
    expect(mockDb.updateDocument).not.toHaveBeenCalled();
  });

  it('throws UnrecoverableError when document belongs to another workspace', async () => {
    (mockDb.findDocumentById as any).mockResolvedValue({
      id: mockPayload.documentId,
      workspaceId: 'foreign-workspace-999',
      status: 'QUEUED',
      storageKey: 'test/storage/key.txt',
      metadata: {},
    });

    let thrownError: any = null;
    try {
      await pipeline.processDocument(mockPayload);
    } catch (err) {
      thrownError = err;
    }

    expect(thrownError).toBeDefined();
    expect(thrownError).toBeInstanceOf(UnrecoverableError);
    expect(thrownError.message).toContain('Workspace mismatch');
  });

  it('throws standard retryable Error when database query fails unexpectedly', async () => {
    (mockDb.findDocumentById as any).mockRejectedValue(new Error('Transient Neon connection timeout'));

    let thrownError: any = null;
    try {
      await pipeline.processDocument(mockPayload);
    } catch (err) {
      thrownError = err;
    }

    expect(thrownError).toBeDefined();
    expect(thrownError).not.toBeInstanceOf(UnrecoverableError);
    expect(thrownError.message).toBe('Transient Neon connection timeout');
  });

  it('PrismaWorkerDatabaseService constructor uses singleton prisma when no client is passed', () => {
    const dbService = new PrismaWorkerDatabaseService();
    expect((dbService as any).prisma).toBe(defaultPrisma);
  });

  it('PrismaWorkerDatabaseService constructor accepts a custom prisma client', () => {
    const customPrisma = { document: {} } as any;
    const dbService = new PrismaWorkerDatabaseService(customPrisma);
    expect((dbService as any).prisma).toBe(customPrisma);
  });
});
