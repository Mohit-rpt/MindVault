import path from 'node:path';
import crypto from 'node:crypto';
import stream from 'node:stream';
import type {
  DocumentDto,
  DocumentStatus,
  DocumentStatusDto,
  DocumentStorageProvider,
  IngestionDispatchIntent,
  IngestionRoutingAuthority,
  PaginatedResponse,
  PayloadIdentityExpectation,
  QueueJobInspectionResult,
} from '@mindvault/shared';
import {
  doesJobMatchPayloadIdentity,
  getDocumentQueueName,
  isValidDispatchIntentToken,
  isValidRoutingEpoch,
  sanitizeErrorMessage,
  toBullQueueName,
} from '@mindvault/shared';
import { LocalFileSystemStorageProvider, defaultStorageProvider } from './document.storage.js';
import type { IDatabaseService, DocumentRecord } from '../../lib/db.js';
import { dbService } from '../../lib/db.js';
import { documentQueue, type IDocumentQueue } from './document.queue.js';
import { AppError } from '../../middleware/errorHandler.js';
import { quotaService } from '../../services/quota.service.js';

function isDefinitePreEnqueueFailure(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as any).code || (err as any).cause?.code || '').toUpperCase();
  if (
    code === 'QUEUE_UNAVAILABLE' ||
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH'
  ) {
    return true;
  }

  const msg = String((err as any).message || '').toLowerCase();
  return (
    msg.includes('queue is unavailable') ||
    msg.includes('econnrefused') ||
    msg.includes('enotfound') ||
    msg.includes('ehostunreach') ||
    msg.includes('enetunreach')
  );
}

export const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB

export const SUPPORTED_EXTENSIONS = ['.pdf', '.docx', '.txt', '.md'] as const;

export const SUPPORTED_MIME_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
  'text/x-markdown',
] as const;

export class DocumentService {
  private customDb?: IDatabaseService;
  private customStorage?: DocumentStorageProvider;
  private customQueue?: IDocumentQueue;

  constructor(db?: IDatabaseService, storage?: DocumentStorageProvider, queue?: IDocumentQueue) {
    this.customDb = db;
    this.customStorage = storage;
    this.customQueue = queue;
  }

  private get db(): IDatabaseService {
    return this.customDb || dbService;
  }

  private get storage(): DocumentStorageProvider {
    return this.customStorage || defaultStorageProvider;
  }

  private get queue(): IDocumentQueue {
    return this.customQueue || documentQueue;
  }

  public async uploadDocument(params: {
    workspaceId: string;
    uploadedById: string;
    originalName: string;
    mimeType: string;
    buffer: Buffer;
  }): Promise<DocumentDto> {
    const { workspaceId, uploadedById, buffer } = params;

    // 1. Sanitize original filename and extract extension
    const rawName = path.basename(params.originalName || 'document.txt');
    const sanitizedName = rawName
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x1F\x7F]/g, '')
      .replace(/[/\\]/g, '_')
      .replace(/\.\./g, '_')
      .trim();

    const ext = path.extname(sanitizedName).toLowerCase();

    // 2. Validate extension
    if (!SUPPORTED_EXTENSIONS.includes(ext as any)) {
      throw new AppError(
        400,
        'UNSUPPORTED_FILE_TYPE',
        `Unsupported file extension '${ext}'. Supported extensions: ${SUPPORTED_EXTENSIONS.join(', ')}`,
      );
    }

    // 3. Validate file size
    if (buffer.length > MAX_FILE_SIZE_BYTES) {
      throw new AppError(
        400,
        'FILE_TOO_LARGE',
        `File size (${(buffer.length / (1024 * 1024)).toFixed(2)} MB) exceeds maximum allowed limit of ${MAX_FILE_SIZE_BYTES / (1024 * 1024)} MB`,
      );
    }

    if (buffer.length === 0) {
      throw new AppError(400, 'EMPTY_FILE', 'Uploaded file cannot be empty (0 bytes received)');
    }

    // 4. Validate file signatures / magic bytes
    this.validateMagicBytes(buffer, ext);

    // 5. Compute SHA-256 Checksum
    const checksum = LocalFileSystemStorageProvider.computeChecksum(buffer);

    // 6. Check for duplicate upload within this workspace
    const existing = await this.db.findDocumentByChecksum(workspaceId, checksum);
    if (existing && existing.status !== 'FAILED') {
      throw new AppError(
        409,
        'DUPLICATE_DOCUMENT',
        `A document with identical content already exists in this workspace ('${existing.originalName}')`,
      );
    }

    // 6.5. Atomic Quota Reservation (§ARC-02, §OPS-03)
    const quotaReservation = await quotaService.reserveUploadQuota(workspaceId, buffer.length);

    // 7. Generate secure hierarchical storage key and persist file
    const documentId = crypto.randomUUID();
    const storageKey = LocalFileSystemStorageProvider.generateStorageKey({
      workspaceId,
      documentId,
      extension: ext,
    });

    try {
      await this.storage.save(storageKey, buffer, { contentType: params.mimeType });
    } catch (storageErr) {
      await quotaReservation.release();
      throw storageErr;
    }

    // 8. Create Document Record with UPLOADED status + durable Phase C dispatchIntent & routingAuthority
    const requiresLocal = Boolean((params as any).requiresLocal ?? false);
    const capability: 'local' | 'cloud' = requiresLocal ? 'local' : 'cloud';
    const targetQueueName = toBullQueueName(getDocumentQueueName(workspaceId, capability));
    const intentToken = crypto.randomUUID();
    const initialRoutingEpoch = 1;
    const nowIso = new Date().toISOString();
    const jobId = `proc_${documentId}`;

    const dispatchIntent: IngestionDispatchIntent = {
      intentToken,
      jobId,
      queueName: targetQueueName,
      createdAt: nowIso,
      enqueuedAt: null,
    };

    const routingAuthority: IngestionRoutingAuthority = {
      capability,
      queueName: targetQueueName,
      routingEpoch: initialRoutingEpoch,
      updatedAt: nowIso,
    };

    let docRecord: DocumentRecord;
    try {
      docRecord = await this.db.createDocument({
        id: documentId,
        workspaceId,
        uploadedById,
        originalName: sanitizedName,
        mimeType: params.mimeType,
        extension: ext,
        sizeBytes: BigInt(buffer.length),
        checksum,
        storageKey,
        status: 'UPLOADED',
        metadata: {
          originalMimeType: params.mimeType,
          uploadedAt: nowIso,
          capability,
          requiresLocal,
          dispatchIntent,
          routingAuthority,
          ...(process.env.STORE_BASE64_IN_METADATA === 'true'
            ? { rawContentBase64: buffer.toString('base64') }
            : {}),
        },
      });
    } catch (dbErr) {
      await quotaReservation.release();
      try {
        await this.storage.delete(storageKey);
      } catch {
        // Non-blocking cleanup
      }
      throw dbErr;
    }

    // 9. Coordinate BullMQ job enqueue with capability routing, dispatchIntentToken & routingEpoch
    const expectedT1: PayloadIdentityExpectation = {
      documentId: docRecord.id,
      workspaceId,
      dispatchIntentToken: intentToken,
      routingEpoch: initialRoutingEpoch,
      expectedQueueName: targetQueueName,
    };

    try {
      await this.queue.enqueue({
        documentId: docRecord.id,
        workspaceId,
        userId: uploadedById,
        capability,
        requiresLocal,
        dispatchIntentToken: intentToken,
        routingEpoch: initialRoutingEpoch,
      });
      await quotaReservation.commit();
    } catch (queueErr) {
      const inspection: QueueJobInspectionResult =
        typeof this.queue.inspectJob === 'function'
          ? await this.queue.inspectJob(workspaceId, docRecord.id, capability, expectedT1)
          : {
              status: isDefinitePreEnqueueFailure(queueErr) ? 'absent' : 'unreachable',
              runnable: false,
              matchesIntent: false,
            };

      // Branch 1: A runnable job exists in Redis -> disambiguate Cases A, B, and C
      if (inspection.status === 'present' && inspection.runnable) {
        if (inspection.matchesIntent) {
          // Case A: Exact T1, epoch 1, matching target queue ACK loss recovery
          await quotaReservation.commit();
          const recoveredAtIso = new Date().toISOString();
          if (typeof this.db.markDocumentQueuedFromUploaded === 'function') {
            const updated = await this.db.markDocumentQueuedFromUploaded(
              docRecord.id,
              workspaceId,
              recoveredAtIso,
              intentToken,
            );
            if (updated) {
              docRecord = updated;
            }
          }
          return this.mapToDto(docRecord);
        }

        // Case B vs Case C: Inspect authoritative PostgreSQL state before acting
        const latestDoc = await this.db.findDocumentById(docRecord.id);
        const latestMeta = (latestDoc?.metadata || {}) as Record<string, any>;
        const latestIntent = latestMeta?.dispatchIntent;
        const latestAuth = latestMeta?.routingAuthority;
        const isAuthoritativeSuperseded =
          Boolean(latestDoc) &&
          latestDoc!.workspaceId === workspaceId &&
          latestDoc!.status !== 'FAILED' &&
          latestMeta?.uploadAborted !== true &&
          isValidDispatchIntentToken(latestIntent?.intentToken) &&
          doesJobMatchPayloadIdentity(
            inspection.jobData,
            {
              documentId: docRecord.id,
              workspaceId,
              dispatchIntentToken: latestIntent.intentToken,
              routingEpoch: isValidRoutingEpoch(latestAuth?.routingEpoch)
                ? latestAuth.routingEpoch
                : undefined,
              expectedQueueName:
                typeof latestAuth?.queueName === 'string' ? latestAuth.queueName : undefined,
            },
            typeof latestAuth?.queueName === 'string' ? latestAuth.queueName : undefined,
          );

        if (isAuthoritativeSuperseded) {
          // Case B: Superseded by newer authoritative intent (e.g., T2, epoch >= 1).
          // NEVER mistake T2 for T1 acknowledgement and NEVER release quota!
          await quotaReservation.commit();
          return this.mapToDto(latestDoc!);
        }

        if (latestDoc && latestDoc.status !== 'UPLOADED' && latestDoc.status !== 'FAILED') {
          // Concurrent worker/reconciler already advanced DB past UPLOADED safely
          await quotaReservation.commit();
          return this.mapToDto(latestDoc);
        }

        // Case C: Runnable job is stale, mismatched, or malformed while DB still sits at T1
        const abortResult = await this.abortUploadSafely(
          docRecord.id,
          workspaceId,
          intentToken,
          'Queue job payload failed dispatch-intent verification during upload recovery',
        );
        if (abortResult.aborted) {
          await quotaReservation.release();
          throw queueErr;
        }
        if (abortResult.document && abortResult.document.status !== 'FAILED') {
          await quotaReservation.commit();
          return this.mapToDto(abortResult.document);
        }
        await quotaReservation.release();
        throw queueErr;
      }

      // Branch 2: Confirmed absent/non-runnable in Redis, OR definite pre-enqueue connection refusal
      if (
        inspection.status === 'absent' ||
        inspection.status === 'present' ||
        (inspection.status === 'unreachable' && isDefinitePreEnqueueFailure(queueErr))
      ) {
        const abortResult = await this.abortUploadSafely(
          docRecord.id,
          workspaceId,
          intentToken,
          'Failed to enqueue processing job in queue broker',
        );
        if (abortResult.aborted) {
          await quotaReservation.release();
          throw queueErr;
        }
        if (abortResult.document && abortResult.document.status !== 'FAILED') {
          // Concurrent worker completion (with removeOnComplete) or reconciler T2 takeover won DB CAS
          await quotaReservation.commit();
          return this.mapToDto(abortResult.document);
        }
        await quotaReservation.release();
        throw queueErr;
      }

      // Branch 3 (Case D): Ambiguous enqueue timeout AND Redis unreachable -> treat as unresolved.
      // NEVER release PostgreSQL quota and NEVER mark uploadAborted/FAILED prematurely.
      const ambiguousAtIso = new Date().toISOString();
      let currentDoc: DocumentRecord | null = null;
      if (typeof this.db.markUploadDispatchAmbiguous === 'function') {
        currentDoc = await this.db.markUploadDispatchAmbiguous({
          id: docRecord.id,
          workspaceId,
          expectedIntentToken: intentToken,
          ambiguousAtIso,
        });
      } else {
        currentDoc = await this.db.findDocumentById(docRecord.id);
      }

      if (currentDoc && currentDoc.status === 'FAILED') {
        await quotaReservation.release();
        throw queueErr;
      }

      await quotaReservation.commit();
      return this.mapToDto(currentDoc || docRecord);
    }

    // 10. Conditional CAS transition UPLOADED -> QUEUED (never regress worker-advanced or superseded state)
    const queuedAtIso = new Date().toISOString();
    if (typeof this.db.markDocumentQueuedFromUploaded === 'function') {
      const updated = await this.db.markDocumentQueuedFromUploaded(
        docRecord.id,
        workspaceId,
        queuedAtIso,
        intentToken,
      );
      if (updated) {
        docRecord = updated;
      }
    } else {
      docRecord = await this.db.updateDocument(docRecord.id, {
        status: 'QUEUED',
        metadata: {
          ...docRecord.metadata,
          queuedAt: queuedAtIso,
          dispatchIntent: {
            ...dispatchIntent,
            enqueuedAt: queuedAtIso,
          },
        },
      });
    }

    return this.mapToDto(docRecord);
  }

  private async abortUploadSafely(
    documentId: string,
    workspaceId: string,
    expectedIntentToken: string,
    failureMsg: string,
  ): Promise<{ aborted: boolean; document: DocumentRecord | null }> {
    try {
      if (typeof this.db.markUploadAbortedAndRevokeIntent === 'function') {
        return await this.db.markUploadAbortedAndRevokeIntent({
          id: documentId,
          workspaceId,
          expectedIntentToken,
          errorMessage: failureMsg,
        });
      }
      if (typeof this.db.markDocumentFailedFromUploaded === 'function') {
        const doc = await this.db.markDocumentFailedFromUploaded(documentId, workspaceId, failureMsg);
        return { aborted: doc?.status === 'FAILED', document: doc };
      }
      const doc = await this.db.updateDocument(documentId, {
        status: 'FAILED',
        errorMessage: failureMsg,
      });
      return { aborted: true, document: doc };
    } catch {
      return { aborted: false, document: null };
    }
  }

  public async listDocuments(
    workspaceId: string,
    options?: {
      page?: number;
      limit?: number;
      status?: DocumentStatus;
      search?: string;
    },
  ): Promise<PaginatedResponse<DocumentDto>> {
    const page = Math.max(1, options?.page || 1);
    const limit = Math.max(1, Math.min(100, options?.limit || 20));
    const skip = (page - 1) * limit;

    const { items, total } = await this.db.listDocuments(workspaceId, {
      status: options?.status,
      search: options?.search,
      skip,
      take: limit,
    });

    return {
      items: items.map((doc) => this.mapToDto(doc)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  public async getDocumentById(workspaceId: string, documentId: string): Promise<DocumentDto> {
    const doc = await this.db.findDocumentById(documentId);
    if (!doc || doc.workspaceId !== workspaceId) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    }
    return this.mapToDto(doc);
  }

  public async getDocumentStatus(
    workspaceId: string,
    documentId: string,
  ): Promise<DocumentStatusDto> {
    const doc = await this.db.findDocumentById(documentId);
    if (!doc || doc.workspaceId !== workspaceId) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    }

    return {
      id: doc.id,
      status: doc.status,
      processingStage: (doc.metadata as any)?.processingStage,
      chunkCount: doc.chunkCount,
      pageCount: doc.pageCount,
      errorMessage: doc.errorMessage,
      updatedAt: doc.updatedAt.toISOString(),
    };
  }

  public async deleteDocument(workspaceId: string, documentId: string): Promise<void> {
    const doc = await this.db.findDocumentById(documentId);
    if (!doc || doc.workspaceId !== workspaceId) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    }

    // 1. Mark status DELETING
    await this.db.updateDocument(documentId, { status: 'DELETING' });

    // 2. Remove or cancel any pending/waiting/delayed/failed BullMQ job from Redis
    try {
      const capability =
        (doc.metadata as any)?.capability ||
        ((doc.metadata as any)?.requiresLocal ? 'local' : undefined);
      await this.queue.cancelJob(workspaceId, documentId, capability);
    } catch (err: any) {
      console.warn(
        `Failed to cancel queue job for document ${documentId}:`,
        sanitizeErrorMessage(err.message),
      );
      // Non-blocking: continue with storage and database cleanup
    }

    // 3. Remove physical storage file
    try {
      await this.storage.delete(doc.storageKey);
    } catch (err) {
      console.warn(`Failed to delete storage file for document ${documentId}:`, err);
    }

    // 4. Remove document and associated chunks from database
    await this.db.deleteDocument(documentId);
  }

  public async downloadDocument(
    workspaceId: string,
    documentId: string,
  ): Promise<{ buffer: Buffer; originalName: string; mimeType: string }> {
    const doc = await this.db.findDocumentById(documentId);
    if (!doc || doc.workspaceId !== workspaceId) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    }

    let buffer: Buffer;
    try {
      buffer = await this.storage.read(doc.storageKey);
    } catch (err: any) {
      if ((doc.metadata as any)?.rawContentBase64) {
        buffer = Buffer.from((doc.metadata as any).rawContentBase64, 'base64');
      } else {
        throw err;
      }
    }

    return {
      buffer,
      originalName: doc.originalName,
      mimeType: doc.mimeType,
    };
  }

  public async streamDocument(
    workspaceId: string,
    documentId: string,
  ): Promise<{
    stream: NodeJS.ReadableStream;
    originalName: string;
    mimeType: string;
    contentLength?: number;
  }> {
    const doc = await this.db.findDocumentById(documentId);
    if (!doc || doc.workspaceId !== workspaceId) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    }

    if (typeof this.storage.readStream === 'function') {
      try {
        const streamData = await this.storage.readStream(doc.storageKey);
        let contentLength: number | undefined;
        if (typeof this.storage.getMetadata === 'function') {
          const meta = await this.storage.getMetadata(doc.storageKey);
          if (meta) contentLength = meta.contentLength;
        }
        return {
          stream: streamData,
          originalName: doc.originalName,
          mimeType: doc.mimeType,
          contentLength: contentLength || Number(doc.sizeBytes),
        };
      } catch (err: any) {
        if ((doc.metadata as any)?.rawContentBase64) {
          const buf = Buffer.from((doc.metadata as any).rawContentBase64, 'base64');
          return {
            stream: stream.Readable.from(buf),
            originalName: doc.originalName,
            mimeType: doc.mimeType,
            contentLength: buf.length,
          };
        }
        throw err;
      }
    }

    // Fallback if readStream not implemented on storage provider
    const { buffer, originalName, mimeType } = await this.downloadDocument(workspaceId, documentId);
    return {
      stream: stream.Readable.from(buffer),
      originalName,
      mimeType,
      contentLength: buffer.length,
    };
  }

  private validateMagicBytes(buffer: Buffer, ext: string): void {
    if (ext === '.pdf') {
      if (buffer.length < 5 || buffer.subarray(0, 4).toString('ascii') !== '%PDF') {
        throw new AppError(
          400,
          'INVALID_FILE_SIGNATURE',
          'File signature does not match PDF specification (missing %PDF header)',
        );
      }
    } else if (ext === '.docx') {
      if (
        buffer.length < 4 ||
        buffer[0] !== 0x50 ||
        buffer[1] !== 0x4b ||
        buffer[2] !== 0x03 ||
        buffer[3] !== 0x04
      ) {
        throw new AppError(
          400,
          'INVALID_FILE_SIGNATURE',
          'File signature does not match DOCX specification (missing PK zip header)',
        );
      }
    } else if (ext === '.txt' || ext === '.md') {
      // Check for excessive null bytes indicating binary file spoofing as text
      const sample = buffer.subarray(0, Math.min(buffer.length, 1024));
      let nullCount = 0;
      for (let i = 0; i < sample.length; i++) {
        if (sample[i] === 0x00) nullCount++;
      }
      if (nullCount > 2) {
        throw new AppError(
          400,
          'INVALID_FILE_SIGNATURE',
          'Binary file detected: Text/Markdown files cannot contain binary null bytes',
        );
      }
    }
  }

  private mapToDto(doc: DocumentRecord): DocumentDto {
    return {
      id: doc.id,
      workspaceId: doc.workspaceId,
      uploadedById: doc.uploadedById,
      originalName: doc.originalName,
      mimeType: doc.mimeType,
      extension: doc.extension,
      sizeBytes: Number(doc.sizeBytes),
      checksum: doc.checksum,
      status: doc.status,
      errorMessage: doc.errorMessage,
      pageCount: doc.pageCount,
      chunkCount: doc.chunkCount,
      embeddingModel: doc.embeddingModel,
      embeddingDimension: doc.embeddingDimension,
      metadata: doc.metadata,
      createdAt: doc.createdAt.toISOString(),
      updatedAt: doc.updatedAt.toISOString(),
      processedAt: doc.processedAt ? doc.processedAt.toISOString() : null,
    };
  }
}
