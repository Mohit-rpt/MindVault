import { Worker, Job, DelayedError, UnrecoverableError } from 'bullmq';
import { Logger } from './utils/logger.js';
import { env } from './config/env.js';
import {
  type ProcessDocumentJobPayload,
  getDocumentQueueName,
  toBullQueueName,
  parseRedisUrl,
  sanitizeRedisUrl,
  sanitizeErrorMessage,
  sanitizeAndBoundErrorMessage,
  isLocalRedis,
} from '@mindvault/shared';
import {
  DocumentIngestionPipeline,
  type IngestionDatabaseService,
  type IngestionJobContext,
  type IngestionLockCallbacks,
} from './modules/ingestion/pipeline.js';
import {
  BULLMQ_LOCK_DURATION_MS,
  BULLMQ_MAX_STALLED_COUNT,
  BULLMQ_STALLED_INTERVAL_MS,
  buildCanonicalIngestionOwner,
} from './lib/ingestion-lease.js';
import { WorkerStorageProvider, createWorkerStorage } from './lib/storage.js';
import { PrismaWorkerDatabaseService } from './lib/db.js';

export function createBullMQDelayedError(message = 'bullmq:movedToDelayed'): Error {
  if (typeof DelayedError === 'function') {
    return new DelayedError(message);
  }
  const err = new Error(message);
  err.name = 'DelayedError';
  return err;
}

export function isBullMQDelayedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if (typeof DelayedError === 'function' && err instanceof DelayedError) {
    return true;
  }
  return (err as Error).name === 'DelayedError';
}

/**
 * Determines whether a BullMQ job failure represents a permanent terminal failure.
 *
 * Rules (§P0 / Phase B):
 * 1. Missing or undefined job instance -> false (safe no-op).
 * 2. Effective attempts: if job.opts.attempts is a finite positive integer, use it;
 *    otherwise default to 1, consistent with BullMQ's default retry behavior.
 * 3. Terminal if job.attemptsMade >= effectiveAttempts OR error is unrecoverable
 *    (UnrecoverableError or isRetryable === false).
 * 4. Intermediate retry attempts (attemptsMade < effectiveAttempts) are strictly non-terminal.
 */
export function isTerminalBullMQJobFailure(
  job: Pick<Job, 'attemptsMade' | 'opts'> | undefined,
  err: unknown,
): boolean {
  if (!job) return false;

  const rawAttempts = job.opts?.attempts;
  const effectiveAttempts =
    typeof rawAttempts === 'number' && Number.isFinite(rawAttempts) && rawAttempts > 0
      ? Math.floor(rawAttempts)
      : 1;

  const attemptsMade =
    typeof job.attemptsMade === 'number' && Number.isFinite(job.attemptsMade)
      ? job.attemptsMade
      : 0;

  const isUnrecoverable =
    err instanceof UnrecoverableError ||
    (err as any)?.name === 'UnrecoverableError' ||
    (err as any)?.isRetryable === false;

  return attemptsMade >= effectiveAttempts || isUnrecoverable;
}

/**
 * Atomically defers a BullMQ job under its active lock token (`skipAttempt: true`)
 * and optionally updates `job.data` via `fieldsToUpdate` in the same Redis Lua call.
 * Never calls unfenced `job.updateData()` followed by `job.moveToDelayed()`.
 */
export async function deferBullMQJobAtomically(
  job: Pick<Job<ProcessDocumentJobPayload>, 'id' | 'data' | 'delay'> & {
    moveToDelayed?: (timestamp: number, token?: string) => Promise<void>;
  },
  token: string | undefined,
  delayMs: number,
  updatedData?: ProcessDocumentJobPayload,
): Promise<never> {
  if (!job?.id) {
    throw new Error('Cannot atomically defer BullMQ job without job.id');
  }
  if (!token) {
    throw new Error(`Cannot atomically defer BullMQ job ${job.id} without active lock token`);
  }

  const now = Date.now();
  const finalDelay = Math.max(0, Math.round(delayMs));
  const moveOpts: Record<string, unknown> = {
    skipAttempt: true,
  };
  if (updatedData !== undefined) {
    moveOpts.fieldsToUpdate = {
      data: JSON.stringify(updatedData),
    };
  }

  const backend = (
    job as unknown as {
      backend?: {
        moveToDelayed?: (
          jobId: string,
          timestamp: number,
          delay: number,
          token?: string,
          opts?: Record<string, unknown>,
        ) => Promise<void | any[]>;
      };
    }
  ).backend;
  if (backend && typeof backend.moveToDelayed === 'function') {
    await backend.moveToDelayed(String(job.id), now, finalDelay, token, moveOpts);
    job.delay = finalDelay;
    if (updatedData !== undefined) {
      job.data = updatedData;
    }
  } else if (updatedData === undefined && typeof job.moveToDelayed === 'function') {
    await job.moveToDelayed(now + finalDelay, token);
  } else {
    throw new Error(
      `Atomic BullMQ deferral for job ${job.id} requires backend.moveToDelayed; refusing unfenced updateData + moveToDelayed`,
    );
  }

  throw createBullMQDelayedError();
}
import { createEmbeddingProvider } from './modules/ingestion/embeddings/index.js';
import { BullMQWorkerGraphQueue } from './lib/graph-queue.js';
import {
  GraphExtractionWorker,
  graphExtractionWorker,
} from './modules/graph/worker/graph-extraction.worker.js';
import { DispatchRecoveryService } from './services/dispatch-recovery.service.js';
import { GraphReconciliationService } from './services/graph-reconciliation.service.js';
import { IngestionReconciliationService } from './services/ingestion-reconciliation.service.js';
import { WorkerHeartbeatService } from './services/worker-heartbeat.service.js';

export interface ExecutionGenerationReceipt {
  documentId: string;
  workspaceId: string;
  queueName: string;
  jobId: string;
  generation: number;
  attemptToken?: string;
}

export class WorkerService {
  private logger = new Logger('WorkerService');
  private isRunning = false;
  private isStopping = false;
  private standbyMode = false;
  private stopPromise: Promise<void> | null = null;
  private bullWorker: Worker<ProcessDocumentJobPayload> | null = null;
  private bullWorkers: Worker<ProcessDocumentJobPayload>[] = [];
  private bullWorkersByQueue: Map<string, Worker<ProcessDocumentJobPayload>> = new Map();
  private registeredWorkspaces: Set<string> = new Set();
  private restrictedWorkspaces: Set<string> | null = null;
  private discoveryIntervalTimer: NodeJS.Timeout | null = null;
  private workerOptions: any = null;
  private forceLiveBullMQ = false;
  private pipeline: DocumentIngestionPipeline | null = null;
  private db: IngestionDatabaseService | null = null;
  private graphWorker: GraphExtractionWorker;
  private recoveryService: DispatchRecoveryService;
  private reconciliationService: GraphReconciliationService;
  private ingestionReconciliationService: IngestionReconciliationService;
  private heartbeatService: WorkerHeartbeatService;
  private readonly executionReceiptByError = new WeakMap<object, ExecutionGenerationReceipt>();

  constructor(
    pipeline?: DocumentIngestionPipeline,
    graphWorker?: GraphExtractionWorker,
    recoveryService?: DispatchRecoveryService,
    reconciliationService?: GraphReconciliationService,
    heartbeatService?: WorkerHeartbeatService,
    db?: IngestionDatabaseService,
    ingestionReconciliationService?: IngestionReconciliationService,
  ) {
    if (pipeline) {
      this.pipeline = pipeline;
    }
    if (db) {
      this.db = db;
    }
    this.graphWorker = graphWorker || graphExtractionWorker;
    this.recoveryService = recoveryService || new DispatchRecoveryService();
    this.reconciliationService = reconciliationService || new GraphReconciliationService();
    this.ingestionReconciliationService =
      ingestionReconciliationService || new IngestionReconciliationService();
    this.heartbeatService =
      heartbeatService ||
      new WorkerHeartbeatService(env.REDIS_URL, env.WORKER_CONCURRENCY, env.NODE_ENV);
  }

  public bindExecutionReceiptToError(
    err: unknown,
    receipt: ExecutionGenerationReceipt,
  ): void {
    if (err && typeof err === 'object') {
      this.executionReceiptByError.set(err, receipt);
    }
  }

  public getRegisteredWorkspaces(): string[] {
    return [...this.registeredWorkspaces];
  }

  public getBullWorkers(): Worker<ProcessDocumentJobPayload>[] {
    return [...this.bullWorkers];
  }

  public getBullWorker(): Worker<ProcessDocumentJobPayload> | null {
    return this.bullWorker || this.bullWorkers[0] || null;
  }

  public getBullWorkersByQueue(): Map<string, Worker<ProcessDocumentJobPayload>> {
    return new Map(this.bullWorkersByQueue);
  }

  public getRegisteredQueues(): string[] {
    return Array.from(this.bullWorkersByQueue.keys());
  }

  public isDiscoveryTimerActive(): boolean {
    return this.discoveryIntervalTimer !== null;
  }

  public async resolveWorkspaces(options?: {
    workspaceIds?: string[];
    enableDiscoveryTimer?: boolean;
    skipWorkspaceValidation?: boolean;
  }): Promise<string[]> {
    if (options?.workspaceIds) {
      if (options.workspaceIds.length > 0) {
        const filtered = options.workspaceIds
          .map((id) => (typeof id === 'string' ? id.trim() : ''))
          .filter((id) => Boolean(id) && id !== 'undefined' && id !== 'null');
        if (filtered.length === 0) {
          throw new Error('options.workspaceIds was provided but contains no valid workspace IDs');
        }
        return [...new Set(filtered)];
      }
    }

    const hasSingleEnv = process.env.AUTHORIZED_WORKSPACE_ID !== undefined;
    const hasMultiEnv = process.env.AUTHORIZED_WORKSPACE_IDS !== undefined;

    let singleId: string | null = null;
    if (hasSingleEnv) {
      const raw = process.env.AUTHORIZED_WORKSPACE_ID!;
      const trimmed = typeof raw === 'string' ? raw.trim() : '';
      if (!trimmed || trimmed === 'undefined' || trimmed === 'null') {
        throw new Error('Invalid AUTHORIZED_WORKSPACE_ID: must be a non-empty string');
      }
      singleId = trimmed;
    }

    let multiIds: string[] = [];
    if (hasMultiEnv) {
      const raw = process.env.AUTHORIZED_WORKSPACE_IDS!;
      multiIds = raw
        .split(',')
        .map((s) => s.trim())
        .filter((id) => Boolean(id) && id !== 'undefined' && id !== 'null');
      if (multiIds.length === 0) {
        throw new Error(
          'Invalid AUTHORIZED_WORKSPACE_IDS: must contain at least one valid workspace ID',
        );
      }
      multiIds = [...new Set(multiIds)];
    }

    if (singleId && multiIds.length > 0) {
      if (!multiIds.includes(singleId)) {
        throw new Error(
          'Conflicting workspace configuration: AUTHORIZED_WORKSPACE_ID is not included in AUTHORIZED_WORKSPACE_IDS',
        );
      }
    }

    const configuredTargetIds = multiIds.length > 0 ? multiIds : singleId ? [singleId] : [];
    if (configuredTargetIds.length > 0) {
      if (!options?.skipWorkspaceValidation) {
        const { prisma } = await import('./lib/prisma.js');
        if (prisma.workspace?.findMany) {
          const found = await prisma.workspace.findMany({
            where: { id: { in: configuredTargetIds } },
            select: { id: true },
          });
          const foundSet = new Set(found.map((w: any) => w.id));
          for (const targetId of configuredTargetIds) {
            if (!foundSet.has(targetId)) {
              if (singleId && targetId === singleId && multiIds.length === 0) {
                throw new Error(
                  `Configured AUTHORIZED_WORKSPACE_ID "${targetId}" does not exist in the database.`,
                );
              }
              throw new Error(
                `Configured workspace "${targetId}" in AUTHORIZED_WORKSPACE_IDS does not exist in the database.`,
              );
            }
          }
        }
      }
      return configuredTargetIds;
    }

    const effectiveWorkerType = (process.env.WORKER_TYPE as any) || env.WORKER_TYPE;
    if (effectiveWorkerType === 'cloud' || effectiveWorkerType === 'all') {
      try {
        const { prisma } = await import('./lib/prisma.js');
        if (prisma.workspace?.findMany) {
          const list = await prisma.workspace.findMany({ select: { id: true } });
          return list.map((w: any) => w.id).filter((id: string) => Boolean(id));
        }
      } catch (err: any) {
        this.logger.warn(`Could not discover workspaces from database: ${err.message}`);
      }
    }
    return [];
  }

  public async registerWorkspace(workspaceId: string): Promise<void> {
    if (!workspaceId || typeof workspaceId !== 'string') {
      throw new Error('Workspace ID must be a non-empty string (cannot be empty or undefined)');
    }
    const trimmed = workspaceId.trim();
    if (!trimmed || trimmed === 'undefined' || trimmed === 'null') {
      throw new Error('Workspace ID must be a non-empty string (cannot be empty or undefined)');
    }

    // Defensive isolation guard: if AUTHORIZED_WORKSPACE_ID or AUTHORIZED_WORKSPACE_IDS or restrictedWorkspaces is configured, reject foreign workspaces
    if (process.env.AUTHORIZED_WORKSPACE_ID) {
      const authorized = process.env.AUTHORIZED_WORKSPACE_ID.trim();
      if (authorized && authorized !== 'undefined' && authorized !== 'null' && trimmed !== authorized) {
        this.logger.warn(
          'Rejected registration of unauthorized workspace; worker is restricted to configured authorized workspace',
        );
        return;
      }
    }
    if (process.env.AUTHORIZED_WORKSPACE_IDS) {
      const authorizedList = process.env.AUTHORIZED_WORKSPACE_IDS.split(',')
        .map((s) => s.trim())
        .filter((id) => Boolean(id) && id !== 'undefined' && id !== 'null');
      if (authorizedList.length > 0 && !authorizedList.includes(trimmed)) {
        this.logger.warn(
          'Rejected registration of unauthorized workspace; worker is restricted to configured authorized workspaces',
        );
        return;
      }
    }
    if (this.restrictedWorkspaces && !this.restrictedWorkspaces.has(trimmed)) {
      this.logger.warn(
        'Rejected registration of unauthorized workspace; worker is restricted to configured authorized workspace',
      );
      return;
    }

    if (this.registeredWorkspaces.has(trimmed)) {
      return; // Already registered (idempotency guarantee)
    }

    // Keep graph worker in sync: registration must be atomic across both subsystems
    if (typeof this.graphWorker.registerWorkspace === 'function') {
      try {
        await this.graphWorker.registerWorkspace(trimmed);
      } catch (err: any) {
        this.logger.error(
          `Failed to register graph extraction worker for workspace "${trimmed}": ${sanitizeErrorMessage(err.message)}`,
        );
        throw err;
      }
    }

    if (env.NODE_ENV === 'test' && !this.forceLiveBullMQ) {
      this.registeredWorkspaces.add(trimmed);
      return;
    }

    const workerType = (process.env.WORKER_TYPE as any) || env.WORKER_TYPE;
    const queueNames: string[] = [];
    if (workerType === 'local') {
      queueNames.push(getDocumentQueueName(trimmed, 'local'));
    } else if (workerType === 'cloud') {
      queueNames.push(getDocumentQueueName(trimmed, 'cloud'));
    } else {
      queueNames.push(getDocumentQueueName(trimmed, 'local'));
      queueNames.push(getDocumentQueueName(trimmed, 'cloud'));
      queueNames.push(getDocumentQueueName(trimmed));
    }

    const createdWorkers: Array<{ qName: string; worker: Worker<ProcessDocumentJobPayload> }> = [];
    let registrationFailed = false;
    let failureError: any = null;

    for (const qName of queueNames) {
      if (this.bullWorkersByQueue.has(qName)) continue;

      const safeBullName = toBullQueueName(qName);
      try {
        const activeJobLockListeners = new Map<string, IngestionLockCallbacks>();
        const w = new Worker<ProcessDocumentJobPayload>(
          safeBullName,
          this.createProcessor(qName, activeJobLockListeners),
          this.workerOptions,
        );
        w.on('completed', (job: Job) => {
          this.logger.info(`Job ${job.id} completed successfully on queue "${qName}"`);
        });
        w.on('failed', async (job: Job | undefined, err: Error) => {
          this.logger.error(
            `Job ${job?.id} failed on queue "${qName}": ${sanitizeErrorMessage(err.message)}`,
          );
          try {
            await this.handleTerminalJobFailure(job, qName, err);
          } catch (syncErr: any) {
            this.logger.error(
              `Error handling terminal failure for job ${job?.id} on queue "${qName}": ${sanitizeErrorMessage(syncErr?.message)}`,
            );
          }
        });
        w.on('locksRenewed', (data: { count: number; jobIds: string[] }) => {
          for (const jobId of data?.jobIds ?? []) {
            activeJobLockListeners.get(jobId)?.onLockRenewed();
          }
        });
        w.on('lockRenewalFailed', (jobIds: string[]) => {
          for (const jobId of jobIds ?? []) {
            activeJobLockListeners.get(jobId)?.onLockRenewalFailed();
          }
        });
        w.on('error', (err: Error) => {
          this.logger.warn(
            `BullMQ worker connection error on queue "${qName}": ${sanitizeErrorMessage(err.message)}`,
          );
        });

        createdWorkers.push({ qName, worker: w });
      } catch (err: any) {
        registrationFailed = true;
        failureError = err;
        this.logger.warn(
          `Could not register worker for queue "${qName}": ${sanitizeErrorMessage(err.message)}`,
        );
        break;
      }
    }

    if (registrationFailed) {
      for (const { qName, worker: w } of createdWorkers) {
        try {
          await w.pause(true);
          w.removeAllListeners();
          await w.close(false);
        } catch (closeErr: any) {
          this.logger.warn(`Error closing worker during rollback for queue "${qName}": ${closeErr.message}`);
        }
      }
      if (typeof this.graphWorker.unregisterWorkspace === 'function') {
        try {
          await this.graphWorker.unregisterWorkspace(trimmed);
        } catch (graphRollbackErr: any) {
          this.logger.warn(
            `Error unregistering graph worker during rollback for workspace "${trimmed}": ${graphRollbackErr.message}`,
          );
        }
      }
      throw failureError || new Error(`Failed to register all required queues for workspace "${trimmed}"`);
    }

    for (const { qName, worker: w } of createdWorkers) {
      this.bullWorkersByQueue.set(qName, w);
      this.bullWorkers.push(w);
      this.logger.info(
        `BullMQ worker actively listening on queue "${qName}" (BullMQ: "${toBullQueueName(qName)}")`,
      );
    }

    this.registeredWorkspaces.add(trimmed);
    this.bullWorker = this.bullWorkers[0] || null;
  }

  public async unregisterWorkspace(workspaceId: string): Promise<void> {
    if (!workspaceId) return;
    const trimmed = workspaceId.trim();
    if (!this.registeredWorkspaces.has(trimmed)) return;

    // Unregister from graph worker as well
    if (typeof this.graphWorker.unregisterWorkspace === 'function') {
      try {
        await this.graphWorker.unregisterWorkspace(trimmed);
      } catch {
        // Continue
      }
    }

    const workerType = (process.env.WORKER_TYPE as any) || env.WORKER_TYPE;
    const queueNames = [
      getDocumentQueueName(trimmed, 'local'),
      getDocumentQueueName(trimmed, 'cloud'),
      getDocumentQueueName(trimmed),
    ];

    for (const qName of queueNames) {
      const w = this.bullWorkersByQueue.get(qName);
      if (w) {
        try {
          await w.pause(true);
          w.removeAllListeners();
          await w.close(false);
        } catch (err: any) {
          this.logger.warn(`Error closing worker for queue "${qName}": ${err.message}`);
        }
        this.bullWorkersByQueue.delete(qName);
        this.bullWorkers = this.bullWorkers.filter((worker) => worker !== w);
      }
    }

    this.registeredWorkspaces.delete(trimmed);
    this.bullWorker = this.bullWorkers[0] || null;
    this.logger.info(`Unregistered workspace "${trimmed}" queues cleanly`);
  }

  public async discoverWorkspaces(): Promise<void> {
    if (
      !this.isRunning ||
      Boolean(process.env.AUTHORIZED_WORKSPACE_ID) ||
      Boolean(process.env.AUTHORIZED_WORKSPACE_IDS) ||
      this.restrictedWorkspaces !== null
    ) {
      return;
    }
    try {
      const { prisma } = await import('./lib/prisma.js');
      if (prisma.workspace?.findMany) {
        const workspaces = await prisma.workspace.findMany({ select: { id: true } });
        for (const w of workspaces) {
          if (!this.registeredWorkspaces.has(w.id)) {
            await this.registerWorkspace(w.id);
          }
        }
      }
    } catch {
      // Non-blocking discovery
    }
  }

  private createProcessor(
    queueName?: string,
    activeJobLockListeners?: Map<string, IngestionLockCallbacks>,
  ): (job: Job<ProcessDocumentJobPayload>, token?: string) => Promise<void> {
    return async (job: Job<ProcessDocumentJobPayload>, token?: string) => {
      const startTime = performance.now();
      this.logger.info(`Processing job ${job.id} for document ${job.data.documentId}`);
      this.heartbeatService.recordJobActivity(job.id, job.data.documentId);

      const jobIdStr = job.id ? String(job.id) : '';
      const resolvedQueueName =
        queueName ||
        job.queueName ||
        getDocumentQueueName(
          job.data.workspaceId,
          job.data.requiresLocal || job.data.capability === 'local'
            ? 'local'
            : job.data.capability || 'cloud',
        );
      const normalizedBullQueueName = toBullQueueName(resolvedQueueName);
      const effectiveToken = token ?? (job as any).token;
      let registeredKey: string | null = null;
      let claimedReceipt: ExecutionGenerationReceipt | null = null;

      const effectiveMaxAttempts =
        typeof job.opts?.attempts === 'number' && Number.isFinite(job.opts.attempts) && job.opts.attempts > 0
          ? Math.floor(job.opts.attempts)
          : 1;

      const jobContext: IngestionJobContext = {
        jobId: jobIdStr,
        queueName: normalizedBullQueueName,
        token: effectiveToken,
        processedOnMs: typeof job.processedOn === 'number' ? job.processedOn : undefined,
        attemptsMade: typeof job.attemptsMade === 'number' ? job.attemptsMade : 0,
        maxAttempts: effectiveMaxAttempts,
        lockDurationMs:
          typeof this.workerOptions?.lockDuration === 'number'
            ? this.workerOptions.lockDuration
            : BULLMQ_LOCK_DURATION_MS,
        registerLockCallbacks: activeJobLockListeners
          ? (callbacks) => {
              if (!jobIdStr) return () => {};
              registeredKey = jobIdStr;
              activeJobLockListeners.set(registeredKey, callbacks);
              return () => {
                if (registeredKey) {
                  activeJobLockListeners.delete(registeredKey);
                }
              };
            }
          : undefined,
        deferJob: async (delayMs, updatedData) => {
          await deferBullMQJobAtomically(job, effectiveToken, delayMs, updatedData);
        },
        onLeaseClaimed: (generation: number, attemptToken?: string) => {
          if (
            typeof generation === 'number' &&
            Number.isSafeInteger(generation) &&
            generation >= 1 &&
            jobIdStr &&
            job.data?.documentId &&
            job.data?.workspaceId
          ) {
            claimedReceipt = {
              documentId: job.data.documentId,
              workspaceId: job.data.workspaceId,
              queueName: normalizedBullQueueName,
              jobId: jobIdStr,
              generation,
              attemptToken,
            };
          }
        },
      };

      try {
        await this.pipeline!.processDocument(job.data, { jobContext });
        const elapsedMs = Math.round(performance.now() - startTime);
        this.logger.info(
          `Job ${job.id} for document ${job.data.documentId} completed in ${elapsedMs}ms`,
        );
      } catch (err) {
        if (isBullMQDelayedError(err)) {
          throw err;
        }
        if (claimedReceipt && err && typeof err === 'object') {
          this.executionReceiptByError.set(err, claimedReceipt);
        }
        throw err;
      } finally {
        if (activeJobLockListeners && registeredKey) {
          activeJobLockListeners.delete(registeredKey);
        }
      }
    };
  }

  public async handleTerminalJobFailure(
    job: Job<ProcessDocumentJobPayload> | undefined,
    queueName: string,
    err: Error,
  ): Promise<boolean> {
    if (!job || !err || typeof err !== 'object') {
      return false;
    }

    if (!isTerminalBullMQJobFailure(job, err)) {
      return false;
    }

    const documentId = job.data?.documentId;
    const workspaceId = job.data?.workspaceId;
    if (
      !documentId ||
      typeof documentId !== 'string' ||
      !workspaceId ||
      typeof workspaceId !== 'string'
    ) {
      return false;
    }

    const jobIdStr = job.id ? String(job.id) : '';
    if (!jobIdStr) {
      return false;
    }

    const normalizedQueueName = toBullQueueName(queueName);
    const receipt = this.executionReceiptByError.get(err);
    if (
      !receipt ||
      receipt.documentId !== documentId ||
      receipt.workspaceId !== workspaceId ||
      receipt.queueName !== normalizedQueueName ||
      receipt.jobId !== jobIdStr ||
      typeof receipt.generation !== 'number' ||
      !Number.isSafeInteger(receipt.generation) ||
      receipt.generation < 1
    ) {
      this.logger.warn(
        `Terminal failure sync blocked for document ${documentId} (job ${jobIdStr}) on queue "${normalizedQueueName}": missing or mismatched execution generation receipt`,
      );
      return false;
    }

    const owner = buildCanonicalIngestionOwner({
      workspaceId,
      queueName: normalizedQueueName,
      jobId: jobIdStr,
    });

    const sanitizedError = sanitizeAndBoundErrorMessage(
      err?.message || 'Job permanently failed in processing queue',
    );

    try {
      const db = this.db || (this.pipeline as any)?.db || new PrismaWorkerDatabaseService();
      if (typeof db.syncTerminalJobFailure !== 'function') {
        return false;
      }

      const updated = await db.syncTerminalJobFailure({
        documentId,
        workspaceId,
        owner,
        sanitizedError,
        expectedGeneration: receipt.generation,
      });

      if (updated) {
        this.logger.info(
          `Synchronized terminal failure for document ${documentId} (job ${job.id}) on queue "${queueName}"`,
        );
      } else {
        this.logger.debug(
          `Terminal failure sync skipped for document ${documentId}; owner/status/lease fence did not match`,
        );
      }
      return updated;
    } catch (syncErr: any) {
      this.logger.error(
        `Failed to synchronize terminal failure for document ${documentId}: ${sanitizeErrorMessage(syncErr?.message)}`,
      );
      return false;
    }
  }


  public async start(options?: {
    forceLiveBullMQ?: boolean;
    workspaceIds?: string[];
    enableDiscoveryTimer?: boolean;
    skipWorkspaceValidation?: boolean;
  }): Promise<void> {
    if (this.isRunning) {
      this.logger.warn('Worker is already running');
      return;
    }

    if (options?.forceLiveBullMQ !== undefined) {
      this.forceLiveBullMQ = options.forceLiveBullMQ;
    }

    this.isRunning = true;

    // Local Worker Safety Guard (§P0):
    // Prevent accidental processing of remote/production queues from local development environments
    const currentRedisUrl = process.env.REDIS_URL || env.REDIS_URL;
    const isDev = (process.env.NODE_ENV || env.NODE_ENV) === 'development';
    const allowRemote = process.env.DEV_ALLOW_REMOTE_REDIS === 'true';
    if (isDev && !isLocalRedis(currentRedisUrl) && !allowRemote) {
      this.isRunning = false;
      const err = new Error(
        `CRITICAL SECURITY GUARD: Worker startup blocked. Development worker cannot connect to remote Redis (${sanitizeRedisUrl(currentRedisUrl)}) without DEV_ALLOW_REMOTE_REDIS=true.`,
      );
      this.logger.error(err.message);
      throw err;
    }

    this.logger.info('🚀 MindVault background worker initialized', {
      concurrency: env.WORKER_CONCURRENCY,
      redisUrl: sanitizeRedisUrl(env.REDIS_URL),
      environment: env.NODE_ENV,
    });

    // Initialize database service and pipeline if not injected
    if (!this.db) {
      this.db = new PrismaWorkerDatabaseService();
    }
    if (!this.pipeline) {
      const storage = createWorkerStorage();
      const embeddingProvider = createEmbeddingProvider();
      const graphQueue = new BullMQWorkerGraphQueue();
      this.pipeline = new DocumentIngestionPipeline(storage, embeddingProvider, this.db, graphQueue);
    }

    // Preflight Gemini configuration check (offline credential presence verification)
    if (env.NODE_ENV !== 'test') {
      if (env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim().length > 0) {
        this.logger.info(
          `✅ Google Gemini configured (API key present, target models: ${env.GEMINI_MODEL}, ${env.GEMINI_EMBEDDING_MODEL})`,
        );
      } else {
        this.logger.warn(
          '⚠️ GEMINI_API_KEY is not configured in environment. Ingestion embedding and extraction calls will fail unless provided.',
        );
      }
    }

    try {
      // Step 1: Execute startup graph reconciliation BEFORE starting BullMQ queue consumption.
      try {
        this.logger.info('Executing startup graph reconciliation...');
        const sweepResult = await this.reconciliationService.executeStartupReconciliation();
        this.logger.info('Startup graph reconciliation completed', sweepResult);
      } catch (err: any) {
        this.logger.warn(
          `Startup graph reconciliation encountered an error: ${sanitizeErrorMessage(err.message)}. Worker proceeding safely.`,
        );
      }

      // Step 2: Start graph extraction worker runtime
      try {
        await this.graphWorker.start(options);
      } catch (err: any) {
        if (err.message?.includes('does not exist in the database')) {
          throw err;
        }
        this.logger.warn(
          `Graph extraction worker failed to start: ${sanitizeErrorMessage(err.message)}. Proceeding in degraded mode without graph processing.`,
        );
      }

      // Step 3: Start background periodic reconciliation and dispatch recovery services
      this.reconciliationService.start(60000);
      this.recoveryService.start(60000);
      this.ingestionReconciliationService.start(60000);

      // Step 4: Start worker heartbeat reporting to Redis
      await this.heartbeatService.start();

      // Prepare worker options
      try {
        const redisUrl = process.env.REDIS_URL || env.REDIS_URL;
        const connectionOptions = parseRedisUrl(redisUrl, 'consumer');
        this.workerOptions = {
          concurrency: env.WORKER_CONCURRENCY,
          connection: connectionOptions as any,
          lockDuration: BULLMQ_LOCK_DURATION_MS,
          stalledInterval: BULLMQ_STALLED_INTERVAL_MS,
          maxStalledCount: BULLMQ_MAX_STALLED_COUNT,
        };

        // Resolve target workspaces
        const targetWorkspaces = await this.resolveWorkspaces(options);
        const isRestricted = Boolean(
          process.env.AUTHORIZED_WORKSPACE_ID ||
          process.env.AUTHORIZED_WORKSPACE_IDS ||
          (options?.workspaceIds && options.workspaceIds.length > 0),
        );
        if (isRestricted && targetWorkspaces.length > 0) {
          this.restrictedWorkspaces = new Set(targetWorkspaces);
        }

        for (const wsId of targetWorkspaces) {
          try {
            await this.registerWorkspace(wsId);
          } catch (regErr: any) {
            this.logger.error(
              `Initial registration for workspace "${wsId}" failed: ${sanitizeErrorMessage(regErr.message)}.`,
            );
            if (options?.workspaceIds && options.workspaceIds.length > 0) {
              throw regErr;
            }
          }
        }

        // Check if all target registrations failed
        if (
          targetWorkspaces.length > 0 &&
          this.registeredWorkspaces.size === 0 &&
          (env.NODE_ENV !== 'test' || this.forceLiveBullMQ)
        ) {
          this.standbyMode = true;
          this.logger.warn(
            'All target workspace registrations failed; WorkerService running in standby.',
          );
        } else {
          this.standbyMode = false;
        }

        // In cloud mode, periodically discover newly added workspaces at runtime (unrestricted mode only)
        const effectiveWorkerType = (process.env.WORKER_TYPE as any) || env.WORKER_TYPE;
        if (
          (effectiveWorkerType === 'cloud' || effectiveWorkerType === 'all') &&
          !isRestricted &&
          (env.NODE_ENV !== 'test' || options?.enableDiscoveryTimer)
        ) {
          this.discoveryIntervalTimer = setInterval(() => void this.discoverWorkspaces(), 30000);
        }
      } catch (err: any) {
        const isRedisError =
          err?.message?.includes('Redis') ||
          err?.message?.includes('redis') ||
          err?.code === 'ECONNREFUSED' ||
          err?.name === 'RedisError';

        if (isRedisError) {
          this.standbyMode = true;
          this.logger.warn(
            `Could not connect BullMQ worker to Redis: ${sanitizeErrorMessage(err.message)}. Worker running in standby.`,
          );
        } else {
          throw err;
        }
      }
    } catch (fatalErr: any) {
      this.isRunning = false;
      this.standbyMode = false;
      try {
        await this.executeTeardown();
      } catch (cleanupErr: any) {
        this.logger.warn(
          `[Startup Cleanup] Error during startup failure cleanup: ${sanitizeErrorMessage(cleanupErr?.message || String(cleanupErr))}`,
        );
      }
      this.logger.error(`WorkerService startup failed: ${sanitizeErrorMessage(fatalErr?.message || String(fatalErr))}`);
      throw fatalErr;
    }
  }

  private hasActiveSubsystems(): boolean {
    return (
      this.bullWorkers.length > 0 ||
      this.bullWorkersByQueue.size > 0 ||
      this.registeredWorkspaces.size > 0 ||
      this.discoveryIntervalTimer !== null ||
      Boolean((this.heartbeatService as any)?.isRunning) ||
      Boolean((this.reconciliationService as any)?.isRunning) ||
      Boolean((this.recoveryService as any)?.isRunning) ||
      Boolean((this.ingestionReconciliationService as any)?.isRunning) ||
      Boolean((this.graphWorker as any)?.isRunning)
    );
  }

  private async executeTeardown(signal?: string): Promise<void> {
    if (this.discoveryIntervalTimer) {
      clearInterval(this.discoveryIntervalTimer);
      this.discoveryIntervalTimer = null;
    }
    this.restrictedWorkspaces = null;
    this.forceLiveBullMQ = false;

    // Phase 1: Ingestion Polling Pause
    this.logger.info(
      '[Shutdown: Phase 1/6] Pausing document ingestion polling across all registered workers...',
    );
    const allDocWorkers =
      this.bullWorkers.length > 0 ? this.bullWorkers : this.bullWorker ? [this.bullWorker] : [];
    if (allDocWorkers.length > 0) {
      for (const w of allDocWorkers) {
        try {
          await w.pause(true);
        } catch (e: any) {
          this.logger.warn(`[Shutdown: Phase 1/6] Error pausing document worker: ${e.message}`);
        }
      }
      this.logger.info(
        `[Shutdown: Phase 1/6] Ingestion polling paused for ${allDocWorkers.length} document worker(s)`,
      );
    } else {
      this.logger.info('[Shutdown: Phase 1/6] No active document workers to pause');
    }

    // Phase 2: Reconciliation Service Shutdown
    this.logger.info(
      '[Shutdown: Phase 2/6] Stopping periodic reconciliation service and awaiting in-flight sweep...',
    );
    try {
      await this.reconciliationService.stop();
      this.logger.info('[Shutdown: Phase 2/6] Periodic reconciliation service stopped cleanly');
    } catch (e: any) {
      this.logger.warn(`[Shutdown: Phase 2/6] Error stopping reconciliation service: ${e.message}`);
    }

    // Phase 3: Graph Worker Shutdown (Cooperative LLM Cancellation Budget + Chunk Deferral)
    this.logger.info(
      `[Shutdown: Phase 3/6] Stopping GraphExtractionWorker (arming cooperative LLM cancellation and chunk deferral)...`,
    );
    try {
      await this.graphWorker.stop(signal);
      this.logger.info('[Shutdown: Phase 3/6] GraphExtractionWorker stopped cleanly');
    } catch (e: any) {
      this.logger.warn(`[Shutdown: Phase 3/6] Error stopping graph worker: ${e.message}`);
    }

    // Phase 4: Close Ingestion BullMQ Workers
    this.logger.info('[Shutdown: Phase 4/6] Closing document ingestion BullMQ workers...');
    if (allDocWorkers.length > 0) {
      for (const w of allDocWorkers) {
        try {
          if (typeof w.removeAllListeners === 'function') {
            w.removeAllListeners();
          }
          await w.close(false);
        } catch (e: any) {
          this.logger.warn(`[Shutdown: Phase 4/6] Error closing document worker: ${e.message}`);
        }
      }
      this.logger.info(
        `[Shutdown: Phase 4/6] Document ingestion BullMQ workers closed cleanly (${allDocWorkers.length} worker(s))`,
      );
    } else {
      this.logger.info('[Shutdown: Phase 4/6] No document workers to close');
    }
    this.bullWorkers = [];
    this.bullWorkersByQueue.clear();
    this.registeredWorkspaces.clear();
    this.bullWorker = null;

    // Phase 5: Dispatch Recovery & Ingestion Reconciliation Service Shutdown
    this.logger.info(
      '[Shutdown: Phase 5/6] Stopping dispatch recovery and ingestion reconciliation services and awaiting any in-flight sweeps...',
    );
    try {
      await this.recoveryService.stop();
      this.logger.info('[Shutdown: Phase 5/6] Dispatch recovery service stopped cleanly');
    } catch (e: any) {
      this.logger.warn(`[Shutdown: Phase 5/6] Error stopping dispatch recovery service: ${e.message}`);
    }
    try {
      await this.ingestionReconciliationService.stop();
      this.logger.info('[Shutdown: Phase 5/6] Ingestion reconciliation service stopped cleanly');
    } catch (e: any) {
      this.logger.warn(
        `[Shutdown: Phase 5/6] Error stopping ingestion reconciliation service: ${e.message}`,
      );
    }

    // Phase 6: Worker Heartbeat Service Shutdown
    this.logger.info('[Shutdown: Phase 6/6] Stopping worker heartbeat service...');
    try {
      await this.heartbeatService.stop();
      this.logger.info('[Shutdown: Phase 6/6] Worker heartbeat service stopped cleanly');
    } catch (e: any) {
      this.logger.warn(`[Shutdown: Phase 6/6] Error stopping worker heartbeat: ${e.message}`);
    }

    this.isRunning = false;
    this.isStopping = false;
    this.standbyMode = false;
    this.logger.info(`✅ Worker service gracefully stopped${signal ? ` [Signal: ${signal}]` : ''}`);
  }

  public stop(signal?: string): Promise<void> {
    if (this.stopPromise) {
      return this.stopPromise;
    }
    if (!this.isRunning && !this.hasActiveSubsystems()) {
      return Promise.resolve();
    }

    this.isStopping = true;
    this.stopPromise = (async () => {
      this.logger.info(
        `🛑 Stopping worker service${signal ? ` [Signal: ${signal}]` : ''}, initiating graceful drain and deferral...`,
      );
      try {
        await this.executeTeardown(signal);
      } finally {
        this.stopPromise = null;
      }
    })();

    return this.stopPromise;
  }

  public getActiveStatus(): boolean {
    return this.isRunning;
  }

  public getIsStopping(): boolean {
    return this.isStopping;
  }

  public isStandby(): boolean {
    return this.standbyMode;
  }

  public isOperational(): boolean {
    return this.isRunning && !this.standbyMode && this.isGraphOperational();
  }

  public isDegraded(): boolean {
    return this.standbyMode || this.isGraphDegraded();
  }

  public isGraphOperational(): boolean {
    return typeof this.graphWorker.isOperational === 'function'
      ? this.graphWorker.isOperational()
      : false;
  }

  public isGraphDegraded(): boolean {
    return typeof this.graphWorker.isDegraded === 'function'
      ? this.graphWorker.isDegraded()
      : false;
  }

  public getPipeline(): DocumentIngestionPipeline | null {
    return this.pipeline;
  }

  public getGraphWorker(): GraphExtractionWorker {
    return this.graphWorker;
  }

  public getRecoveryService(): DispatchRecoveryService {
    return this.recoveryService;
  }

  public getReconciliationService(): GraphReconciliationService {
    return this.reconciliationService;
  }

  public getIngestionReconciliationService(): IngestionReconciliationService {
    return this.ingestionReconciliationService;
  }

  public getHeartbeatService(): WorkerHeartbeatService {
    return this.heartbeatService;
  }
}
