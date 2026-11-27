import type {
  DocumentStorageProvider,
  EmbeddingProvider,
  IngestionJobOwner,
  LeaseDeferralState,
  PendingDispatch,
  ProcessDocumentJobPayload,
} from '@mindvault/shared';
import {
  computeChunkManifestHash,
  DEFAULT_REDIS_OP_TIMEOUT_MS,
  DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
  EmbeddingAbortedError,
  formatExtractionJobId,
  getDocumentQueueName,
  safeEnsureJobEnqueued,
  sanitizeAndBoundErrorMessage,
  toBullQueueName,
} from '@mindvault/shared';
import crypto from 'node:crypto';
import { UnrecoverableError } from 'bullmq';
import { extractDocument } from './extractors/index.js';
import { normalizeText } from './normalization/text.normalizer.js';
import { chunkDocument } from './chunking/chunker.js';
import { Logger } from '../../utils/logger.js';
import type { IWorkerGraphQueue } from '../../lib/graph-queue.js';
import {
  areIngestionOwnersEqual,
  buildCanonicalIngestionOwner,
  BULLMQ_LOCK_DURATION_MS,
  evaluateConsumerAuthority,
  INGESTION_LEASE_TTL_MS,
  MAX_DEFERRAL_DELAY_MS,
  MAX_DIFFERENT_OWNER_DEFERRAL_COUNT,
  MAX_DIFFERENT_OWNER_DEFERRAL_MS,
  MIN_DIFFERENT_OWNER_DELAY_MS,
  MIN_SAME_OWNER_DELAY_MS,
  type AuthorizeRerouteResult,
  type ClaimAttemptResult,
  type IngestionDocumentSnapshot,
  type IngestionLeaseHandle,
} from '../../lib/ingestion-lease.js';
import type { FinalizeIngestionParams } from '../../lib/db.js';
import {
  DuplicateActiveLeaseCapError,
  LeaseLostError,
  MaxRerouteHopsError,
  QueueLockLostError,
} from './errors.js';
import {
  IngestionAttemptLeaseController,
  type LockCallbackRegistration,
} from './lease-manager.js';

export type IngestionLockCallbacks = LockCallbackRegistration;

export interface IngestionJobContext {
  jobId: string;
  queueName: string;
  token?: string;
  processedOnMs?: number;
  attemptsMade: number;
  maxAttempts: number;
  lockDurationMs?: number;
  registerLockCallbacks?: (callbacks: IngestionLockCallbacks) => () => void;
  deferJob?: (delayMs: number, updatedData?: ProcessDocumentJobPayload) => Promise<void>;
  onLeaseClaimed?: (generation: number, attemptToken?: string) => void;
}

export interface ProcessDocumentOptions {
  rerouteQueueOverride?: any;
  forceReroute?: boolean;
  jobContext?: IngestionJobContext;
  onRerouteAuthorized?: (
    auth: Extract<AuthorizeRerouteResult, { kind: 'AUTHORIZED' }>,
  ) => Promise<void> | void;
}

export interface ProcessDocumentResult {
  status?: string;
  targetWorkspaceId?: string;
  error?: string;
}

export interface IngestionDatabaseService {
  findDocumentById(id: string): Promise<any>;
  updateDocument(id: string, data: any): Promise<any>;
  createDocumentChunks(chunks: any[]): Promise<void>;
  findDocumentByIdAndWorkspace?(
    id: string,
    workspaceId: string,
  ): Promise<IngestionDocumentSnapshot | null>;
  claimDocumentIngestionAttempt?(params: {
    documentId: string;
    workspaceId: string;
    owner: IngestionJobOwner;
    leaseTtlMs?: number;
    dispatchIntentToken?: unknown;
    routingEpoch?: unknown;
  }): Promise<ClaimAttemptResult>;
  authorizeDocumentReroute?(params: {
    documentId: string;
    workspaceId: string;
    sourceQueueName: string;
    targetQueueName: string;
    targetCapability: 'local' | 'cloud';
    payloadRoutingEpoch?: unknown;
    payloadDispatchIntentToken?: unknown;
  }): Promise<AuthorizeRerouteResult>;
  confirmDocumentRerouteDispatched?(params: {
    documentId: string;
    workspaceId: string;
    intentToken: string;
    routingEpoch: number;
    enqueuedAtIso?: string;
  }): Promise<boolean>;
  renewDocumentIngestionLease?(
    lease: IngestionLeaseHandle,
  ): Promise<{ renewed: boolean; leaseExpiresAt?: string }>;
  updateDocumentIngestionStage?(
    lease: IngestionLeaseHandle,
    metadataPatch: Record<string, unknown>,
  ): Promise<void>;
  checkDocumentLeaseAndActiveStatus?(
    lease: IngestionLeaseHandle,
  ): Promise<{ exists: boolean; status: string | null; leaseValid: boolean }>;
  finalizeDocumentChunksAndComplete?(
    lease: IngestionLeaseHandle,
    params: FinalizeIngestionParams,
  ): Promise<void>;
  markDocumentGraphDispatched?(params: {
    documentId: string;
    workspaceId: string;
    extractionRunId: string;
    enqueuedAtIso: string;
  }): Promise<boolean>;
  releaseDocumentIngestionLease?(
    lease: IngestionLeaseHandle,
    options?: {
      sanitizedError?: string;
      processingStage?: string;
    },
  ): Promise<boolean>;
  failDocumentIngestionAttempt?(
    lease: IngestionLeaseHandle,
    params: {
      sanitizedError: string;
      warnings?: string[];
    },
  ): Promise<boolean>;
  syncTerminalJobFailure?(params: {
    documentId: string;
    workspaceId: string;
    owner: IngestionJobOwner;
    sanitizedError: string;
    expectedGeneration: number;
    warnings?: string[];
  }): Promise<boolean>;
}

interface RerouteDecision {
  status: 'rerouted_to_local' | 'rerouted_to_cloud' | 'rerouted';
  skipStatus?: 'skipped_local_required' | 'skipped_cloud_required';
  targetCapability: 'local' | 'cloud';
  targetQueueName: string;
  requiresLocal: boolean;
}

function isDelayedSignalError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as Error).name === 'DelayedError');
}

function isPermanentFailureError(err: unknown): boolean {
  if (err instanceof UnrecoverableError) return true;
  if (err && typeof err === 'object' && (err as { isRetryable?: unknown }).isRetryable === false) {
    return true;
  }
  return false;
}

export class DocumentIngestionPipeline {
  private logger = new Logger('DocumentIngestionPipeline');

  constructor(
    private storage: DocumentStorageProvider,
    private embeddings: EmbeddingProvider,
    private db: IngestionDatabaseService,
    private graphQueue?: IWorkerGraphQueue,
  ) {}

  public async processDocument(
    payload: ProcessDocumentJobPayload,
    options?: ProcessDocumentOptions,
  ): Promise<ProcessDocumentResult | void> {
    const { documentId, workspaceId } = payload;
    this.logger.info(`Starting ingestion for document ${documentId} in workspace ${workspaceId}`);

    const hasFencedDb =
      typeof this.db?.claimDocumentIngestionAttempt === 'function' &&
      typeof this.db?.findDocumentByIdAndWorkspace === 'function';

    if (!hasFencedDb) {
      if (process.env.NODE_ENV !== 'test') {
        throw new UnrecoverableError(
          'DocumentIngestionPipeline requires fenced IngestionDatabaseService methods outside test environments',
        );
      }
      return this.runLegacyTestPipeline(payload, options);
    }

    const rerouteDecision = this.computeRerouteDecision(payload);
    if (rerouteDecision) {
      return this.handleDbFirstReroute(payload, rerouteDecision, options);
    }

    const jobContext = options?.jobContext;
    if (!jobContext?.jobId || !jobContext?.queueName) {
      if (process.env.NODE_ENV !== 'test') {
        throw new UnrecoverableError(
          `Missing BullMQ jobContext (jobId, queueName) for Design B ingestion of document ${documentId}`,
        );
      }
      throw new UnrecoverableError(
        `Missing jobContext (jobId, queueName) required for Design B claim of document ${documentId}`,
      );
    }

    const owner = buildCanonicalIngestionOwner({
      workspaceId,
      queueName: toBullQueueName(jobContext.queueName),
      jobId: jobContext.jobId,
    });

    const claim = await this.db.claimDocumentIngestionAttempt!({
      documentId,
      workspaceId,
      owner,
      leaseTtlMs: INGESTION_LEASE_TTL_MS,
      dispatchIntentToken: payload.dispatchIntentToken,
      routingEpoch: payload.routingEpoch,
    });

    switch (claim.kind) {
      case 'NOT_FOUND':
        this.logger.error(
          `Document ${documentId} not found in database. Marking job as unrecoverable to prevent futile retries.`,
        );
        throw new UnrecoverableError(`Document ${documentId} not found in database`);

      case 'WORKSPACE_MISMATCH':
        this.logger.error(
          `Workspace mismatch: document ${documentId} (workspace: ${claim.documentWorkspaceId}) does not belong to authorized workspace ${workspaceId}. Marking job as unrecoverable.`,
        );
        throw new UnrecoverableError(
          `Workspace mismatch: document ${documentId} does not belong to workspace ${workspaceId}`,
        );

      case 'DELETING':
        this.logger.warn(
          `Document ${documentId} is marked for deletion (DELETING). Terminating ingestion gracefully.`,
        );
        return { status: 'cancelled_deleted' };

      case 'COMPLETED':
        this.logger.info(
          `Document ${documentId} is already COMPLETED. Exiting ingestion attempt idempotently.`,
        );
        return { status: 'already_completed' };

      case 'WRONG_QUEUE':
        this.logger.warn(
          `[WRONG_QUEUE] Document ${documentId} queue authority is '${claim.expectedQueueName}', not '${claim.actualQueueName}'. Ignoring cleanly.`,
        );
        return { status: 'wrong_queue_ignored' };

      case 'STALE_ROUTING_EPOCH':
        this.logger.warn(
          `[STALE_ROUTING_EPOCH] Document ${documentId} expected routingEpoch=${String(claim.expectedEpoch)}, received ${String(claim.actualEpoch)}. Ignoring cleanly.`,
        );
        return { status: 'stale_routing_epoch_ignored' };

      case 'STALE_DISPATCH_INTENT':
        this.logger.warn(
          `[STALE_DISPATCH_INTENT] Document ${documentId} rejected ${claim.uploadAborted ? 'aborted upload' : 'superseded dispatch intent'} (${String(claim.actualIntentToken)} != ${String(claim.expectedIntentToken)}). Ignoring cleanly.`,
        );
        return {
          status: claim.uploadAborted ? 'upload_aborted_ignored' : 'stale_dispatch_ignored',
        };

      case 'LEASE_ACTIVE':
        await this.deferForActiveLease(
          payload,
          jobContext,
          owner,
          claim.activeOwner,
          claim.remainingLeaseMs,
        );
        return;

      case 'CLAIMED':
        break;
    }

    const { lease, document: doc } = claim;
    if (jobContext?.onLeaseClaimed) {
      jobContext.onLeaseClaimed(lease.leaseGeneration, lease.attemptToken);
    }
    const leaseController = new IngestionAttemptLeaseController({
      lease,
      renewLease: (activeLease) => this.db.renewDocumentIngestionLease!(activeLease),
      lockDurationMs: jobContext.lockDurationMs ?? BULLMQ_LOCK_DURATION_MS,
      processedOnMs: jobContext.processedOnMs,
      registerLockCallbacks: jobContext.registerLockCallbacks,
      logger: this.logger,
    });
    leaseController.start();

    let stageCompleted = false;

    try {
      // 1. EXTRACTING — read raw buffer with DELETING and active-lease guards around local caching
      leaseController.throwIfAborted();
      const fileBuffer = await this.readAndCacheDocumentBuffer(lease, doc, leaseController);
      if (fileBuffer === null) {
        return { status: 'cancelled_deleted' };
      }

      leaseController.throwIfAborted();
      const extraction = await extractDocument(fileBuffer, doc.extension, doc.mimeType);

      // 2. NORMALIZING
      leaseController.throwIfAborted();
      await this.db.updateDocumentIngestionStage!(lease, {
        processingStage: 'NORMALIZING',
        extractedMetadata: extraction.metadata,
      });

      const normalized = normalizeText(extraction.extractedText);
      if (!normalized || normalized.trim().length === 0) {
        const errorMsg = sanitizeAndBoundErrorMessage(
          extraction.warnings && extraction.warnings.length > 0
            ? extraction.warnings[0]
            : 'Document contains no extractable text content',
        );
        await this.markTerminalFailureUnderFence(lease, errorMsg, extraction.warnings);
        stageCompleted = true;
        this.logger.warn(`Document ${documentId} extraction failed: ${errorMsg}`);
        return;
      }

      // 3. CHUNKING
      leaseController.throwIfAborted();
      await this.db.updateDocumentIngestionStage!(lease, {
        processingStage: 'CHUNKING',
      });

      const chunks = chunkDocument(normalized, undefined, extraction.pages);
      if (chunks.length === 0) {
        await this.markTerminalFailureUnderFence(lease, 'Document chunking yielded 0 chunks');
        stageCompleted = true;
        return;
      }

      // 4. EMBEDDING (cooperative AbortSignal cancellation)
      leaseController.throwIfAborted();
      await this.db.updateDocumentIngestionStage!(lease, {
        processingStage: 'EMBEDDING',
        pendingChunks: chunks.length,
      });

      const chunkTexts = chunks.map((c) => c.content);
      const embeddings = await this.embeddings.generateEmbeddings(chunkTexts, {
        signal: leaseController.signal,
      });

      // 5. STORING + COMPLETED in single fenced PostgreSQL transaction
      leaseController.throwIfAborted();
      await this.db.updateDocumentIngestionStage!(lease, {
        processingStage: 'STORING',
      });

      const dbChunks = chunks.map((c, idx) => ({
        id: `chk_${documentId}_${c.chunkIndex}`,
        documentId,
        workspaceId,
        chunkIndex: c.chunkIndex,
        content: c.content,
        tokenCount: c.tokenCount,
        pageStart: c.pageStart,
        pageEnd: c.pageEnd,
        heading: c.heading,
        metadata: {
          heading: c.heading,
          tokenCount: c.tokenCount,
          ...c.metadata,
        },
        embedding: embeddings[idx],
      }));

      const extractionRunId = crypto.randomUUID();
      const manifestChunks = dbChunks.map((c) => ({
        chunkIndex: c.chunkIndex,
        id: c.id,
        content: c.content,
      }));
      const chunkManifestHash = computeChunkManifestHash(doc.checksum, manifestChunks);
      const graphJobId = formatExtractionJobId(documentId, extractionRunId);
      const nowIso = new Date().toISOString();
      const requiresLocal = Boolean(payload.requiresLocal || payload.capability === 'local');

      const pendingDispatch: PendingDispatch = {
        extractionRunId,
        jobId: graphJobId,
        enqueuedAt: null,
        createdAt: nowIso,
        attempts: 0,
        lastAttemptAt: null,
        lastError: null,
      };

      const completionMetadataPatch: Record<string, unknown> = {
        processingStage: 'COMPLETED',
        warnings: extraction.warnings,
        graphStatus: 'QUEUED',
        extractionRunId,
        chunkManifestHash,
        graphQueuedAt: nowIso,
        graphAttempts: 1,
        pendingDispatch,
      };

      leaseController.throwIfAborted();
      await this.db.finalizeDocumentChunksAndComplete!(lease, {
        chunks: dbChunks,
        pageCount: extraction.pageCount || 1,
        chunkCount: chunks.length,
        embeddingModel: this.embeddings.modelName,
        embeddingDimension: this.embeddings.dimension,
        completionMetadataPatch,
      });

      stageCompleted = true;
      await leaseController.stop();

      this.logger.info(
        `Successfully completed ingestion for document ${documentId}: ${chunks.length} chunks embedded and stored.`,
      );

      // 6. Asynchronous Knowledge Graph Extraction Handoff (CAS dispatch confirmation only)
      if (this.graphQueue) {
        try {
          const docCapability = requiresLocal ? 'local' : 'cloud';
          await this.graphQueue.enqueue({
            documentId,
            workspaceId,
            extractionRunId,
            chunkManifestHash,
            capability: docCapability,
            requiresLocal,
          });

          await this.db.markDocumentGraphDispatched?.({
            documentId,
            workspaceId,
            extractionRunId,
            enqueuedAtIso: new Date().toISOString(),
          });

          this.logger.info(
            `Enqueued document ${documentId} for knowledge graph extraction (run: ${extractionRunId}, job: ${graphJobId})`,
          );
        } catch (err: any) {
          this.logger.warn(
            `Failed to enqueue document ${documentId} for graph extraction: ${sanitizeAndBoundErrorMessage(err?.message)}. Intent remains pending in DB for background recovery.`,
          );
        }
      }
    } catch (err: any) {
      if (isDelayedSignalError(err)) {
        throw err;
      }

      if (stageCompleted) {
        throw err;
      }

      const abortReason = leaseController.abortReason;

      // DB lease lost or superseded: do not mutate new owner's or expired document state
      if (err instanceof LeaseLostError || abortReason instanceof LeaseLostError) {
        this.logger.warn(
          `Document ${documentId} ingestion fenced off by lost DB lease: ${sanitizeAndBoundErrorMessage(err?.message)}`,
        );
        throw err instanceof LeaseLostError ? err : (abortReason as Error);
      }

      // Policy B BullMQ lock loss: wait until safe to throw if watchdog-triggered,
      // release DB lease keeping PROCESSING (never FAILED), and rethrow QueueLockLostError
      if (
        err instanceof QueueLockLostError ||
        abortReason instanceof QueueLockLostError ||
        err instanceof EmbeddingAbortedError ||
        leaseController.isAborted
      ) {
        await leaseController.waitUntilQueueLockSafeToThrow();
        const lockLostMessage = sanitizeAndBoundErrorMessage(
          (abortReason as Error)?.message || err?.message || 'Queue lock lost during ingestion',
        );
        try {
          await this.db.releaseDocumentIngestionLease!(lease, {
            sanitizedError: lockLostMessage,
            processingStage: 'PROCESSING_PAUSED_LOCK_LOST',
          });
        } catch (releaseErr: any) {
          this.logger.warn(
            `Could not release DB lease after Policy B lock loss for document ${documentId}: ${sanitizeAndBoundErrorMessage(releaseErr?.message)}`,
          );
        }
        if (abortReason instanceof Error) {
          throw abortReason;
        }
        throw err;
      }

      const sanitizedError = sanitizeAndBoundErrorMessage(
        err?.message || 'Internal ingestion processing error',
      );
      this.logger.error(`Document ${documentId} ingestion failed: ${sanitizedError}`, {
        stack: err?.stack,
      });

      const isFinalAttempt =
        isPermanentFailureError(err) || jobContext.attemptsMade + 1 >= jobContext.maxAttempts;

      try {
        if (isFinalAttempt) {
          const markedFailed = await this.db.failDocumentIngestionAttempt!(lease, {
            sanitizedError,
          });
          if (!markedFailed) {
            this.logger.warn(
              `Skipped marking FAILED for document ${documentId} because active lease fence no longer matched`,
            );
          }
        } else {
          // Retryable failure before final attempt: keep PROCESSING and release DB lease
          // so BullMQ retry can immediately reclaim without waiting for full TTL expiry.
          await this.db.releaseDocumentIngestionLease!(lease, {
            sanitizedError,
            processingStage: 'RETRY_PENDING',
          });
        }
      } catch (dbErr: any) {
        this.logger.warn(
          `Could not update lease state after error for document ${documentId}: ${sanitizeAndBoundErrorMessage(dbErr?.message)}`,
        );
      }

      if (!(err instanceof UnrecoverableError) && (err as any)?.isRetryable === false) {
        throw new UnrecoverableError(sanitizedError);
      }
      throw err;
    } finally {
      await leaseController.stop();
    }
  }

  private computeRerouteDecision(payload: ProcessDocumentJobPayload): RerouteDecision | null {
    const requiresLocal = Boolean(payload.requiresLocal || payload.capability === 'local');
    if (process.env.WORKER_TYPE === 'cloud' && requiresLocal) {
      return {
        status: 'rerouted_to_local',
        skipStatus: 'skipped_local_required',
        targetCapability: 'local',
        targetQueueName: getDocumentQueueName(payload.workspaceId, 'local'),
        requiresLocal: true,
      };
    }

    const isAuthorizedSingleTarget = Boolean(
      process.env.AUTHORIZED_WORKSPACE_ID &&
      process.env.AUTHORIZED_WORKSPACE_ID.trim() === payload.workspaceId,
    );

    if (
      process.env.WORKER_TYPE === 'local' &&
      payload.capability === 'cloud' &&
      !payload.requiresLocal &&
      !isAuthorizedSingleTarget
    ) {
      return {
        status: 'rerouted_to_cloud',
        skipStatus: 'skipped_cloud_required',
        targetCapability: 'cloud',
        targetQueueName: getDocumentQueueName(payload.workspaceId, 'cloud'),
        requiresLocal: false,
      };
    }

    const authorizedWorkspaceId = process.env.AUTHORIZED_WORKSPACE_ID;
    if (authorizedWorkspaceId && authorizedWorkspaceId !== payload.workspaceId) {
      const capability: 'local' | 'cloud' = requiresLocal ? 'local' : payload.capability || 'cloud';
      return {
        status: 'rerouted',
        targetCapability: capability,
        targetQueueName: getDocumentQueueName(payload.workspaceId, capability),
        requiresLocal,
      };
    }

    return null;
  }

  private async handleDbFirstReroute(
    payload: ProcessDocumentJobPayload,
    decision: RerouteDecision,
    options?: ProcessDocumentOptions,
  ): Promise<ProcessDocumentResult | void> {
    const { documentId, workspaceId } = payload;
    const snapshot = await this.db.findDocumentByIdAndWorkspace!(documentId, workspaceId);

    if (!snapshot) {
      this.logger.warn(
        `Reroute skipped: document ${documentId} not found in workspace ${workspaceId}`,
      );
      throw new UnrecoverableError(`Document ${documentId} not found in workspace ${workspaceId}`);
    }

    if (snapshot.status === 'DELETING') {
      this.logger.warn(
        `Reroute skipped: document ${documentId} is DELETING. Terminating gracefully.`,
      );
      return { status: 'cancelled_deleted' };
    }

    if (snapshot.status === 'COMPLETED') {
      this.logger.info(
        `Reroute skipped: document ${documentId} is already COMPLETED. Exiting idempotently.`,
      );
      return { status: 'already_completed' };
    }

    const fallbackSourceCapability: 'local' | 'cloud' =
      process.env.WORKER_TYPE === 'local' ? 'local' : 'cloud';
    const sourceQueueName = options?.jobContext?.queueName
      ? toBullQueueName(options.jobContext.queueName)
      : toBullQueueName(getDocumentQueueName(workspaceId, fallbackSourceCapability));

    const preAuth = evaluateConsumerAuthority({
      metadata: snapshot.metadata,
      actualQueueName: sourceQueueName,
      payloadRoutingEpoch: payload.routingEpoch,
      payloadDispatchIntentToken: payload.dispatchIntentToken,
    });

    if (!preAuth.allowed) {
      const rej = preAuth.rejection;
      if (rej.kind === 'WRONG_QUEUE') {
        return { status: 'wrong_queue_ignored' };
      }
      if (rej.kind === 'STALE_ROUTING_EPOCH') {
        return { status: 'stale_routing_epoch_ignored' };
      }
      return {
        status: rej.uploadAborted ? 'upload_aborted_ignored' : 'stale_dispatch_ignored',
      };
    }

    const targetBullName = toBullQueueName(decision.targetQueueName);
    const currentBullName = options?.jobContext?.queueName
      ? toBullQueueName(options.jobContext.queueName)
      : undefined;

    if (currentBullName && currentBullName === targetBullName) {
      throw new MaxRerouteHopsError(
        `Refusing self-queue reroute for document ${documentId} onto queue '${targetBullName}'`,
      );
    }

    const currentRerouteCount =
      typeof payload._rerouteCount === 'number' && Number.isFinite(payload._rerouteCount)
        ? payload._rerouteCount
        : 0;
    if (currentRerouteCount >= 1) {
      throw new MaxRerouteHopsError(
        `Document ${documentId} exceeded maximum reroute hop limit (${currentRerouteCount})`,
      );
    }

    // If another owner holds a valid active lease in DB, defer rather than double-enqueueing
    if (snapshot.isLeaseActive) {
      if (options?.jobContext?.deferJob) {
        const currentOwner =
          options.jobContext.jobId && options.jobContext.queueName
            ? buildCanonicalIngestionOwner({
                workspaceId,
                queueName: toBullQueueName(options.jobContext.queueName),
                jobId: options.jobContext.jobId,
              })
            : null;
        await this.deferForActiveLease(
          payload,
          options.jobContext,
          currentOwner,
          snapshot.activeOwner,
          snapshot.remainingLeaseMs,
        );
        return;
      }
      throw new Error(
        `Cannot reroute document ${documentId}: active ingestion lease held by another owner`,
      );
    }

    if (
      !options?.rerouteQueueOverride &&
      decision.skipStatus &&
      process.env.NODE_ENV === 'test' &&
      !options?.forceReroute
    ) {
      return { status: decision.skipStatus, targetWorkspaceId: workspaceId };
    }

    const hasAuthorizeReroute = typeof this.db.authorizeDocumentReroute === 'function';
    if (!hasAuthorizeReroute && process.env.NODE_ENV !== 'test') {
      throw new UnrecoverableError(
        `Missing authorizeDocumentReroute CAS implementation required outside test environments`,
      );
    }

    let authorizedReroute: Extract<AuthorizeRerouteResult, { kind: 'AUTHORIZED' }> | null = null;
    if (hasAuthorizeReroute) {
      const authRes = await this.db.authorizeDocumentReroute!({
        documentId,
        workspaceId,
        sourceQueueName,
        targetQueueName: targetBullName,
        targetCapability: decision.targetCapability,
        payloadRoutingEpoch: payload.routingEpoch,
        payloadDispatchIntentToken: payload.dispatchIntentToken,
      });

      switch (authRes.kind) {
        case 'NOT_FOUND':
          throw new UnrecoverableError(`Document ${documentId} not found in workspace ${workspaceId}`);
        case 'WORKSPACE_MISMATCH':
          throw new UnrecoverableError(
            `Workspace mismatch: document ${documentId} does not belong to workspace ${workspaceId}`,
          );
        case 'DELETING':
          return { status: 'cancelled_deleted' };
        case 'COMPLETED':
          return { status: 'already_completed' };
        case 'WRONG_QUEUE':
          return { status: 'wrong_queue_ignored' };
        case 'STALE_ROUTING_EPOCH':
          return { status: 'stale_routing_epoch_ignored' };
        case 'STALE_DISPATCH_INTENT':
          return {
            status: authRes.uploadAborted ? 'upload_aborted_ignored' : 'stale_dispatch_ignored',
          };
        case 'LEASE_ACTIVE':
          if (options?.jobContext?.deferJob) {
            const currentOwner =
              options.jobContext.jobId && options.jobContext.queueName
                ? buildCanonicalIngestionOwner({
                    workspaceId,
                    queueName: toBullQueueName(options.jobContext.queueName),
                    jobId: options.jobContext.jobId,
                  })
                : null;
            await this.deferForActiveLease(
              payload,
              options.jobContext,
              currentOwner,
              authRes.activeOwner,
              authRes.remainingLeaseMs,
            );
            return;
          }
          throw new Error(
            `Cannot reroute document ${documentId}: active ingestion lease held concurrently`,
          );
        case 'AUTHORIZED':
          authorizedReroute = authRes;
          break;
      }

      if (options?.onRerouteAuthorized && authorizedReroute) {
        await options.onRerouteAuthorized(authorizedReroute);
      }
    }

    const { _leaseDeferral: _droppedDeferral, ...restPayload } = payload;
    const reroutedPayload: ProcessDocumentJobPayload = {
      ...restPayload,
      capability: decision.targetCapability,
      requiresLocal: decision.requiresLocal,
      _rerouteCount: currentRerouteCount + 1,
      ...(authorizedReroute
        ? {
            dispatchIntentToken: authorizedReroute.targetIntentToken,
            routingEpoch: authorizedReroute.targetEpoch,
          }
        : {}),
    };

    this.logger.warn(
      `Re-routing document ${documentId} for workspace ${workspaceId} safely to '${decision.targetQueueName}'`,
    );

    let targetQ = options?.rerouteQueueOverride;
    let shouldCloseQueue = false;
    try {
      if (!targetQ) {
        const { Queue } = await import('bullmq');
        const { parseRedisUrl } = await import('@mindvault/shared');
        const conn = parseRedisUrl(process.env.REDIS_URL || '', 'producer');
        targetQ = new Queue(targetBullName, { connection: conn as any });
        shouldCloseQueue = true;
      }

      const rerouteJobId = `proc_${documentId}`;
      const ensureResult = await safeEnsureJobEnqueued({
        queue: targetQ,
        jobName: 'process-document',
        jobId: rerouteJobId,
        payload: reroutedPayload,
        jobOptions: DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
        timeoutMs: DEFAULT_REDIS_OP_TIMEOUT_MS,
        allowMockRemoveFallback: Boolean(options?.rerouteQueueOverride),
      });

      if (!ensureResult.runnable || !ensureResult.matchesIntent) {
        throw new Error(
          `Reroute enqueue verification failed on queue '${targetBullName}' (action=${ensureResult.action}, state=${ensureResult.state}, runnable=${ensureResult.runnable}, matchesIntent=${ensureResult.matchesIntent})`,
        );
      }

      if (authorizedReroute && typeof this.db.confirmDocumentRerouteDispatched === 'function') {
        await this.db.confirmDocumentRerouteDispatched({
          documentId,
          workspaceId,
          intentToken: authorizedReroute.targetIntentToken,
          routingEpoch: authorizedReroute.targetEpoch,
          enqueuedAtIso: new Date().toISOString(),
        });
      }

      return { status: decision.status, targetWorkspaceId: workspaceId };
    } catch (err: any) {
      if (err instanceof UnrecoverableError) {
        throw err;
      }
      const msg = sanitizeAndBoundErrorMessage(err?.message || 'Reroute queue error');
      this.logger.error(`Failed to reroute job for document ${documentId}: ${msg}`);
      throw new Error(`Failed to reroute job ${documentId}: ${msg}`);
    } finally {
      if (shouldCloseQueue && targetQ && typeof targetQ.close === 'function') {
        await targetQ.close().catch(() => {});
      }
    }
  }

  private async deferForActiveLease(
    payload: ProcessDocumentJobPayload,
    jobContext: IngestionJobContext,
    currentOwner: IngestionJobOwner | null,
    activeOwner: IngestionJobOwner | null,
    remainingLeaseMs: number,
  ): Promise<never> {
    if (!jobContext.deferJob) {
      throw new Error(
        `Cannot defer active lease for document ${payload.documentId}: deferJob helper not provided`,
      );
    }

    const isSameOwner = Boolean(currentOwner && activeOwner && areIngestionOwnersEqual(currentOwner, activeOwner));
    const boundedRemaining = Math.max(0, remainingLeaseMs);

    if (isSameOwner) {
      const jitterMs = Math.floor(Math.random() * 1000);
      const delayMs = Math.max(MIN_SAME_OWNER_DELAY_MS, boundedRemaining + 2000) + jitterMs;
      this.logger.warn(
        `Same owner (${currentOwner!.jobId}) redelivered while DB lease still active (${boundedRemaining}ms remaining); deferring attempt-neutrally by ${delayMs}ms`,
      );
      await jobContext.deferJob(delayMs);
      throw new Error('Expected deferJob to throw DelayedError');
    }

    const nowMs = Date.now();
    const prevDeferral: LeaseDeferralState | undefined = payload._leaseDeferral;
    const prevCount =
      typeof prevDeferral?.count === 'number' && Number.isFinite(prevDeferral.count)
        ? prevDeferral.count
        : 0;
    const firstDeferredAtMs =
      typeof prevDeferral?.firstDeferredAtMs === 'number' &&
      Number.isFinite(prevDeferral.firstDeferredAtMs)
        ? prevDeferral.firstDeferredAtMs
        : nowMs;
    const elapsedMs = Math.max(0, nowMs - firstDeferredAtMs);

    if (
      prevCount >= MAX_DIFFERENT_OWNER_DEFERRAL_COUNT ||
      elapsedMs >= MAX_DIFFERENT_OWNER_DEFERRAL_MS
    ) {
      this.logger.warn(
        `Duplicate job ${jobContext.jobId} reached different-owner deferral cap (count=${prevCount}, elapsedMs=${elapsedMs}) for document ${payload.documentId}; leaving active owner undisturbed`,
      );
      throw new DuplicateActiveLeaseCapError(
        `Duplicate job ${jobContext.jobId} exceeded different-owner lease deferral cap for document ${payload.documentId} (count=${prevCount}, elapsedMs=${elapsedMs})`,
      );
    }

    const baseDelayMs = Math.max(
      MIN_DIFFERENT_OWNER_DELAY_MS,
      Math.min(MAX_DEFERRAL_DELAY_MS, boundedRemaining + 1000),
    );
    const jitterMs = Math.floor(Math.random() * 1000);
    const delayMs = baseDelayMs + jitterMs;

    const updatedPayload: ProcessDocumentJobPayload = {
      ...payload,
      _leaseDeferral: {
        count: prevCount + 1,
        firstDeferredAtMs,
        blockedByOwner: activeOwner ?? undefined,
      },
    };

    this.logger.warn(
      `Different active lease owner (${activeOwner?.jobId ?? 'unknown'}) holds document ${payload.documentId}; deferring job ${jobContext.jobId} (#${prevCount + 1}/${MAX_DIFFERENT_OWNER_DEFERRAL_COUNT}) by ${delayMs}ms`,
    );

    await jobContext.deferJob(delayMs, updatedPayload);
    throw new Error('Expected deferJob to throw DelayedError');
  }

  private async readAndCacheDocumentBuffer(
    lease: IngestionLeaseHandle,
    doc: IngestionDocumentSnapshot,
    leaseController: IngestionAttemptLeaseController,
  ): Promise<Buffer | null> {
    if (await this.storage.exists(doc.storageKey)) {
      return this.storage.read(doc.storageKey);
    }

    if (doc.metadata?.rawContentBase64) {
      const fileBuffer = Buffer.from(doc.metadata.rawContentBase64, 'base64');

      leaseController.throwIfAborted();
      const preWriteCheck = await this.db.checkDocumentLeaseAndActiveStatus!(lease);
      if (!preWriteCheck.exists) {
        throw new UnrecoverableError(`Document ${lease.documentId} not found in database`);
      }
      if (preWriteCheck.status === 'DELETING') {
        this.logger.warn(
          `Document ${lease.documentId} became DELETING before storage cache write; aborting write.`,
        );
        return null;
      }
      if (!preWriteCheck.leaseValid) {
        throw new LeaseLostError(
          `Ingestion lease lost before storage write for document ${lease.documentId}`,
        );
      }

      let wroteToStorage = false;
      try {
        await this.storage.save(doc.storageKey, fileBuffer);
        wroteToStorage = true;
      } catch {
        // Non-blocking local filesystem caching
      }

      if (wroteToStorage) {
        let postWriteCheck: { exists: boolean; status: string | null; leaseValid: boolean };
        try {
          postWriteCheck = await this.db.checkDocumentLeaseAndActiveStatus!(lease);
        } catch (dbErr: any) {
          this.logger.warn(
            `Database check failed after writing storage cache for ${doc.storageKey}; failing closed without deleting storage: ${sanitizeAndBoundErrorMessage(dbErr?.message)}`,
          );
          throw dbErr;
        }

        if (postWriteCheck.status === 'DELETING' || !postWriteCheck.exists) {
          if (typeof this.storage.delete === 'function') {
            try {
              await this.storage.delete(doc.storageKey);
            } catch (cleanupErr: any) {
              this.logger.warn(
                `Compensating storage cleanup failed for ${doc.storageKey}: ${sanitizeAndBoundErrorMessage(cleanupErr?.message)}`,
              );
            }
          }
          if (postWriteCheck.status === 'DELETING') {
            return null;
          }
          throw new UnrecoverableError(
            `Document ${lease.documentId} removed during storage caching`,
          );
        }

        if (!postWriteCheck.leaseValid) {
          // Document exists and is not DELETING, but lease was lost (e.g. expired or claimed by another attempt).
          // MUST NOT delete shared doc.storageKey because another attempt may already own or use it.
          throw new LeaseLostError(
            `Ingestion lease lost after storage write for document ${lease.documentId}`,
          );
        }
      }

      return fileBuffer;
    }

    return this.storage.read(doc.storageKey);
  }

  private async markTerminalFailureUnderFence(
    lease: IngestionLeaseHandle,
    sanitizedError: string,
    warnings?: string[],
  ): Promise<void> {
    const markedFailed = await this.db.failDocumentIngestionAttempt!(lease, {
      sanitizedError,
      warnings,
    });
    if (!markedFailed) {
      const check = await this.db.checkDocumentLeaseAndActiveStatus?.(lease);
      if (check?.status === 'DELETING') {
        return;
      }
      throw new LeaseLostError(
        `Ingestion lease lost before terminal FAILED transition for document ${lease.documentId}`,
      );
    }
  }

  /**
   * Test-only compatibility fallback for legacy 3-method DB mocks (`NODE_ENV === 'test'`).
   */
  private async runLegacyTestPipeline(
    payload: ProcessDocumentJobPayload,
    options?: ProcessDocumentOptions,
  ): Promise<ProcessDocumentResult | void> {
    const { documentId, workspaceId } = payload;

    const rerouteDecision = this.computeRerouteDecision(payload);
    if (rerouteDecision) {
      const currentReroutes =
        typeof payload._rerouteCount === 'number' && Number.isFinite(payload._rerouteCount)
          ? payload._rerouteCount
          : 0;
      if (currentReroutes >= 1) {
        throw new MaxRerouteHopsError(
          `Document ${documentId} exceeded maximum reroute hop limit (${currentReroutes})`,
        );
      }
      const legacyReroutePayload =
        rerouteDecision.status === 'rerouted_to_local'
          ? { ...payload, capability: 'local' as const, requiresLocal: true }
          : payload;
      if (options?.rerouteQueueOverride) {
        await options.rerouteQueueOverride.add('process-document', legacyReroutePayload, {
          jobId: `proc_${documentId}`,
          ...DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
        });
        return { status: rerouteDecision.status, targetWorkspaceId: workspaceId };
      }
      if (rerouteDecision.skipStatus && !options?.forceReroute) {
        return { status: rerouteDecision.skipStatus, targetWorkspaceId: workspaceId };
      }
      const { Queue } = await import('bullmq');
      const { parseRedisUrl } = await import('@mindvault/shared');
      const conn = parseRedisUrl(process.env.REDIS_URL || '', 'producer');
      const targetQ = new Queue(toBullQueueName(rerouteDecision.targetQueueName), {
        connection: conn as any,
      });
      await targetQ.add('process-document', legacyReroutePayload, {
        jobId: `proc_${documentId}`,
        ...DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
      });
      await targetQ.close();
      return { status: rerouteDecision.status, targetWorkspaceId: workspaceId };
    }

    const doc = await this.db.findDocumentById(documentId);
    if (!doc) {
      throw new UnrecoverableError(`Document ${documentId} not found in database`);
    }
    if (doc.status === 'DELETING') {
      return { status: 'cancelled_deleted' };
    }
    if (doc.status === 'COMPLETED') {
      return { status: 'already_completed' };
    }
    if (doc.workspaceId !== workspaceId) {
      throw new UnrecoverableError(
        `Workspace mismatch: document ${documentId} does not belong to workspace ${workspaceId}`,
      );
    }

    let currentMetadata = { ...(doc.metadata || {}) };

    try {
      currentMetadata = { ...currentMetadata, processingStage: 'EXTRACTING' };
      await this.db.updateDocument(documentId, {
        status: 'PROCESSING',
        errorMessage: null,
        metadata: currentMetadata,
      });

      let fileBuffer: Buffer;
      if (await this.storage.exists(doc.storageKey)) {
        fileBuffer = await this.storage.read(doc.storageKey);
      } else if (doc.metadata?.rawContentBase64) {
        fileBuffer = Buffer.from(doc.metadata.rawContentBase64, 'base64');
        try {
          await this.storage.save(doc.storageKey, fileBuffer);
        } catch {
          // non-blocking cache
        }
      } else {
        fileBuffer = await this.storage.read(doc.storageKey);
      }

      const extraction = await extractDocument(fileBuffer, doc.extension, doc.mimeType);

      currentMetadata = {
        ...currentMetadata,
        processingStage: 'NORMALIZING',
        extractedMetadata: extraction.metadata,
      };
      await this.db.updateDocument(documentId, { metadata: currentMetadata });

      const normalized = normalizeText(extraction.extractedText);
      if (!normalized || normalized.trim().length === 0) {
        const errorMsg = sanitizeAndBoundErrorMessage(
          extraction.warnings && extraction.warnings.length > 0
            ? extraction.warnings[0]
            : 'Document contains no extractable text content',
        );
        await this.db.updateDocument(documentId, {
          status: 'FAILED',
          errorMessage: errorMsg,
          metadata: { ...currentMetadata, processingStage: 'FAILED', warnings: extraction.warnings },
        });
        return;
      }

      currentMetadata = { ...currentMetadata, processingStage: 'CHUNKING' };
      await this.db.updateDocument(documentId, { metadata: currentMetadata });

      const chunks = chunkDocument(normalized, undefined, extraction.pages);
      if (chunks.length === 0) {
        await this.db.updateDocument(documentId, {
          status: 'FAILED',
          errorMessage: 'Document chunking yielded 0 chunks',
          metadata: { ...currentMetadata, processingStage: 'FAILED' },
        });
        return;
      }

      currentMetadata = {
        ...currentMetadata,
        processingStage: 'EMBEDDING',
        pendingChunks: chunks.length,
      };
      await this.db.updateDocument(documentId, { metadata: currentMetadata });

      const chunkTexts = chunks.map((c) => c.content);
      const embeddings = await this.embeddings.generateEmbeddings(chunkTexts);

      currentMetadata = { ...currentMetadata, processingStage: 'STORING' };
      await this.db.updateDocument(documentId, { metadata: currentMetadata });

      const dbChunks = chunks.map((c, idx) => ({
        id: `chk_${documentId}_${c.chunkIndex}`,
        documentId,
        workspaceId,
        chunkIndex: c.chunkIndex,
        content: c.content,
        tokenCount: c.tokenCount,
        pageStart: c.pageStart,
        pageEnd: c.pageEnd,
        heading: c.heading,
        metadata: {
          heading: c.heading,
          tokenCount: c.tokenCount,
          ...c.metadata,
        },
        embedding: embeddings[idx],
      }));

      await this.db.createDocumentChunks(dbChunks);

      const extractionRunId = crypto.randomUUID();
      const manifestChunks = dbChunks.map((c) => ({
        chunkIndex: c.chunkIndex,
        id: c.id,
        content: c.content,
      }));
      const chunkManifestHash = computeChunkManifestHash(doc.checksum, manifestChunks);
      const jobId = formatExtractionJobId(documentId, extractionRunId);
      const nowIso = new Date().toISOString();
      const requiresLocal = Boolean(payload.requiresLocal || payload.capability === 'local');

      const pendingDispatch: PendingDispatch = {
        extractionRunId,
        jobId,
        enqueuedAt: null,
        createdAt: nowIso,
        attempts: 0,
        lastAttemptAt: null,
        lastError: null,
      };

      const { rawContentBase64: _removedContent, ...cleanMetadata } = currentMetadata;
      const updatedMetadata = {
        ...cleanMetadata,
        processingStage: 'COMPLETED',
        warnings: extraction.warnings,
        graphStatus: 'QUEUED',
        extractionRunId,
        chunkManifestHash,
        graphQueuedAt: nowIso,
        graphAttempts: 1,
        pendingDispatch,
      };

      await this.db.updateDocument(documentId, {
        status: 'COMPLETED',
        errorMessage: null,
        pageCount: extraction.pageCount || 1,
        chunkCount: chunks.length,
        embeddingModel: this.embeddings.modelName,
        embeddingDimension: this.embeddings.dimension,
        processedAt: new Date(),
        metadata: updatedMetadata,
      });

      if (this.graphQueue) {
        try {
          const docCapability = requiresLocal ? 'local' : 'cloud';
          await this.graphQueue.enqueue({
            documentId,
            workspaceId,
            extractionRunId,
            chunkManifestHash,
            capability: docCapability,
            requiresLocal,
          });

          await this.db.updateDocument(documentId, {
            metadata: {
              ...updatedMetadata,
              pendingDispatch: {
                ...pendingDispatch,
                enqueuedAt: new Date().toISOString(),
              },
            },
          });
        } catch (err: any) {
          this.logger.warn(
            `Failed to enqueue document ${documentId} for graph extraction: ${sanitizeAndBoundErrorMessage(err?.message)}`,
          );
        }
      }
    } catch (err: any) {
      if (err instanceof UnrecoverableError) {
        throw err;
      }
      const sanitizedError = sanitizeAndBoundErrorMessage(
        err?.message || 'Internal ingestion processing error',
      );
      const jobContext = options?.jobContext;
      const isFinalAttempt =
        !jobContext || isPermanentFailureError(err) || jobContext.attemptsMade + 1 >= jobContext.maxAttempts;

      if (isFinalAttempt) {
        try {
          const latestDoc = await this.db.findDocumentById(documentId);
          if (latestDoc && latestDoc.status !== 'DELETING' && latestDoc.status !== 'COMPLETED') {
            await this.db.updateDocument(documentId, {
              status: 'FAILED',
              errorMessage: sanitizedError,
              metadata: { ...currentMetadata, processingStage: 'FAILED' },
            });
          }
        } catch {
          // ignore
        }
      }
      throw err;
    }
  }
}
