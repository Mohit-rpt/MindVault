import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DocumentService } from '../document.service.js';
import {
  InMemoryDocumentQueue,
  BullMQDocumentQueue,
  type IDocumentQueue,
} from '../document.queue.js';
import type { IDatabaseService, DocumentRecord } from '../../../lib/db.js';
import type { DocumentStorageProvider } from '@mindvault/shared';
import { AppError } from '../../../middleware/errorHandler.js';

describe('Document Deletion & Queue Cancellation Suite (Phase 3)', () => {
  describe('1. InMemoryDocumentQueue.cancelJob', () => {
    let queue: InMemoryDocumentQueue;

    beforeEach(() => {
      queue = new InMemoryDocumentQueue();
    });

    it('cancels and removes waiting jobs for matching workspace and document ID', async () => {
      await queue.enqueue({
        documentId: 'doc-cancel-1',
        workspaceId: 'ws-cancel-1',
        userId: 'user-1',
      });
      await queue.enqueue({
        documentId: 'doc-cancel-2',
        workspaceId: 'ws-cancel-1',
        userId: 'user-1',
      });

      expect(queue.jobs).toHaveLength(2);

      const result = await queue.cancelJob('ws-cancel-1', 'doc-cancel-1');
      expect(result).toEqual({ removed: true, state: 'waiting' });
      expect(queue.jobs).toHaveLength(1);
      expect(queue.jobs[0].documentId).toBe('doc-cancel-2');
    });

    it('returns not_found when job does not exist in queue', async () => {
      const result = await queue.cancelJob('ws-cancel-1', 'non-existent-doc');
      expect(result).toEqual({ removed: false, state: 'not_found' });
    });

    it('does not cancel job if workspaceId does not match', async () => {
      await queue.enqueue({
        documentId: 'doc-cancel-1',
        workspaceId: 'ws-correct',
        userId: 'user-1',
      });

      const result = await queue.cancelJob('ws-wrong', 'doc-cancel-1');
      expect(result).toEqual({ removed: false, state: 'not_found' });
      expect(queue.jobs).toHaveLength(1);
    });
  });

  describe('2. BullMQDocumentQueue.cancelJob', () => {
    let queue: BullMQDocumentQueue;

    beforeEach(() => {
      queue = new BullMQDocumentQueue(false);
    });

    it('removes waiting, delayed, or failed jobs from BullMQ queue', async () => {
      const mockJob = {
        getState: vi.fn().mockResolvedValue('waiting'),
        remove: vi.fn().mockResolvedValue(undefined),
      };
      const mockUnderlyingQueue = {
        name: 'test-queue',
        getJob: vi.fn().mockResolvedValue(mockJob),
      };

      vi.spyOn(queue, 'getQueue').mockReturnValue(mockUnderlyingQueue as any);

      const result = await queue.cancelJob('ws-test', 'doc-123', 'cloud');
      expect(result).toEqual({ removed: true, state: 'waiting' });
      expect(mockUnderlyingQueue.getJob).toHaveBeenCalledWith('proc_doc-123');
      expect(mockJob.remove).toHaveBeenCalledTimes(1);
    });

    it('removes delayed jobs from BullMQ queue', async () => {
      const mockJob = {
        getState: vi.fn().mockResolvedValue('delayed'),
        remove: vi.fn().mockResolvedValue(undefined),
      };
      const mockUnderlyingQueue = {
        name: 'test-queue',
        getJob: vi.fn().mockResolvedValue(mockJob),
      };

      vi.spyOn(queue, 'getQueue').mockReturnValue(mockUnderlyingQueue as any);

      const result = await queue.cancelJob('ws-test', 'doc-123', 'cloud');
      expect(result).toEqual({ removed: true, state: 'delayed' });
      expect(mockJob.remove).toHaveBeenCalledTimes(1);
    });

    it('removes failed jobs from BullMQ queue to prevent resurrection', async () => {
      const mockJob = {
        getState: vi.fn().mockResolvedValue('failed'),
        remove: vi.fn().mockResolvedValue(undefined),
      };
      const mockUnderlyingQueue = {
        name: 'test-queue',
        getJob: vi.fn().mockResolvedValue(mockJob),
      };

      vi.spyOn(queue, 'getQueue').mockReturnValue(mockUnderlyingQueue as any);

      const result = await queue.cancelJob('ws-test', 'doc-123', 'cloud');
      expect(result).toEqual({ removed: true, state: 'failed' });
      expect(mockJob.remove).toHaveBeenCalledTimes(1);
    });

    it('does NOT remove active jobs mid-execution and returns state=active', async () => {
      const mockJob = {
        getState: vi.fn().mockResolvedValue('active'),
        remove: vi.fn().mockResolvedValue(undefined),
      };
      const mockUnderlyingQueue = {
        name: 'test-queue',
        getJob: vi.fn().mockResolvedValue(mockJob),
      };

      vi.spyOn(queue, 'getQueue').mockReturnValue(mockUnderlyingQueue as any);

      const result = await queue.cancelJob('ws-test', 'doc-123', 'cloud');
      expect(result).toEqual({ removed: false, state: 'active' });
      expect(mockJob.remove).not.toHaveBeenCalled();
    });

    it('returns not_found when job is not in the queue', async () => {
      const mockUnderlyingQueue = {
        name: 'test-queue',
        getJob: vi.fn().mockResolvedValue(null),
      };

      vi.spyOn(queue, 'getQueue').mockReturnValue(mockUnderlyingQueue as any);

      const result = await queue.cancelJob('ws-test', 'doc-123', 'cloud');
      expect(result).toEqual({ removed: false, state: 'not_found' });
    });
  });

  describe('3. DocumentService.deleteDocument Integration', () => {
    let mockDb: IDatabaseService;
    let mockStorage: DocumentStorageProvider;
    let mockQueue: IDocumentQueue;
    let documentService: DocumentService;

    const mockDoc: DocumentRecord = {
      id: 'doc-del-456',
      workspaceId: 'ws-del-789',
      uploadedById: 'user-del-1',
      originalName: 'test-doc.pdf',
      mimeType: 'application/pdf',
      extension: '.pdf',
      sizeBytes: BigInt(1024),
      checksum: 'sha256-abc',
      storageKey: 'documents/ws-del-789/doc-del-456/test-doc.pdf',
      status: 'QUEUED',
      errorMessage: null,
      pageCount: null,
      chunkCount: 0,
      embeddingModel: null,
      embeddingDimension: null,
      metadata: { capability: 'cloud' },
      createdAt: new Date(),
      updatedAt: new Date(),
      processedAt: null,
    };

    beforeEach(() => {
      mockDb = {
        findDocumentById: vi.fn().mockResolvedValue({ ...mockDoc }),
        updateDocument: vi.fn().mockResolvedValue(undefined),
        deleteDocument: vi.fn().mockResolvedValue(undefined),
      } as unknown as IDatabaseService;

      mockStorage = {
        read: vi.fn(),
        save: vi.fn(),
        delete: vi.fn().mockResolvedValue(undefined),
        exists: vi.fn(),
      };

      mockQueue = {
        enqueue: vi.fn(),
        cancelJob: vi.fn().mockResolvedValue({ removed: true, state: 'waiting' }),
        close: vi.fn(),
      };

      documentService = new DocumentService(mockDb, mockStorage, mockQueue);
    });

    it('marks status DELETING, cancels queue job, deletes storage file, and removes DB record', async () => {
      await documentService.deleteDocument('ws-del-789', 'doc-del-456');

      // 1. Status marked DELETING first
      expect(mockDb.updateDocument).toHaveBeenCalledWith('doc-del-456', { status: 'DELETING' });

      // 2. Queue job cancellation attempted
      expect(mockQueue.cancelJob).toHaveBeenCalledWith('ws-del-789', 'doc-del-456', 'cloud');

      // 3. Physical storage deleted
      expect(mockStorage.delete).toHaveBeenCalledWith(mockDoc.storageKey);

      // 4. DB record deleted
      expect(mockDb.deleteDocument).toHaveBeenCalledWith('doc-del-456');
    });

    it('proceeds with storage and database cleanup even if Redis cancelJob throws', async () => {
      (mockQueue.cancelJob as any).mockRejectedValue(new Error('Redis connection lost'));

      await expect(
        documentService.deleteDocument('ws-del-789', 'doc-del-456'),
      ).resolves.not.toThrow();

      expect(mockDb.updateDocument).toHaveBeenCalledWith('doc-del-456', { status: 'DELETING' });
      expect(mockStorage.delete).toHaveBeenCalledWith(mockDoc.storageKey);
      expect(mockDb.deleteDocument).toHaveBeenCalledWith('doc-del-456');
    });

    it('throws 404 AppError when document is not found', async () => {
      (mockDb.findDocumentById as any).mockResolvedValue(null);

      await expect(
        documentService.deleteDocument('ws-del-789', 'non-existent'),
      ).rejects.toThrow(AppError);

      expect(mockDb.updateDocument).not.toHaveBeenCalled();
      expect(mockQueue.cancelJob).not.toHaveBeenCalled();
      expect(mockDb.deleteDocument).not.toHaveBeenCalled();
    });

    it('throws 404 AppError when document belongs to another workspace', async () => {
      await expect(
        documentService.deleteDocument('wrong-workspace', 'doc-del-456'),
      ).rejects.toThrow(AppError);

      expect(mockDb.updateDocument).not.toHaveBeenCalled();
      expect(mockQueue.cancelJob).not.toHaveBeenCalled();
      expect(mockDb.deleteDocument).not.toHaveBeenCalled();
    });
  });
});
