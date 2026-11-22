import { Worker, Job } from 'bullmq';
import { Logger } from './utils/logger.js';
import { env } from './config/env.js';
import {
  type ProcessDocumentJobPayload,
  getDocumentQueueName,
  toBullQueueName,
  parseRedisUrl,
  sanitizeRedisUrl,
  sanitizeErrorMessage,
  isLocalRedis,
} from '@mindvault/shared';
import { DocumentIngestionPipeline } from './modules/ingestion/pipeline.js';
import { WorkerStorageProvider, createWorkerStorage } from './lib/storage.js';
import { PrismaWorkerDatabaseService } from './lib/db.js';
import { createEmbeddingProvider } from './modules/ingestion/embeddings/index.js';
import { BullMQWorkerGraphQueue } from './lib/graph-queue.js';
import {
  GraphExtractionWorker,
  graphExtractionWorker,
} from './modules/graph/worker/graph-extraction.worker.js';
import { DispatchRecoveryService } from './services/dispatch-recovery.service.js';
import { GraphReconciliationService } from './services/graph-reconciliation.service.js';
import { WorkerHeartbeatService } from './services/worker-heartbeat.service.js';

export class WorkerService {
  private logger = new Logger('WorkerService');
  private isRunning = false;
  private bullWorker: Worker<ProcessDocumentJobPayload> | null = null;
  private bullWorkers: Worker<ProcessDocumentJobPayload>[] = [];
  private bullWorkersByQueue: Map<string, Worker<ProcessDocumentJobPayload>> = new Map();
  private registeredWorkspaces: Set<string> = new Set();
  private restrictedWorkspaces: Set<string> | null = null;
  private discoveryIntervalTimer: NodeJS.Timeout | null = null;
  private workerOptions: any = null;
  private forceLiveBullMQ = false;
  private pipeline: DocumentIngestionPipeline | null = null;
  private graphWorker: GraphExtractionWorker;
  private recoveryService: DispatchRecoveryService;
  private reconciliationService: GraphReconciliationService;
  private heartbeatService: WorkerHeartbeatService;

  constructor(
    pipeline?: DocumentIngestionPipeline,
    graphWorker?: GraphExtractionWorker,
    recoveryService?: DispatchRecoveryService,
    reconciliationService?: GraphReconciliationService,
    heartbeatService?: WorkerHeartbeatService,
  ) {
    if (pipeline) {
      this.pipeline = pipeline;
    }
    this.graphWorker = graphWorker || graphExtractionWorker;
    this.recoveryService = recoveryService || new DispatchRecoveryService();
    this.reconciliationService = reconciliationService || new GraphReconciliationService();
    this.heartbeatService =
      heartbeatService ||
      new WorkerHeartbeatService(env.REDIS_URL, env.WORKER_CONCURRENCY, env.NODE_ENV);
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

    if (multiIds.length > 0) {
      return multiIds;
    }

    if (singleId) {
      return [singleId];
    }

    if (env.WORKER_TYPE === 'cloud' || env.WORKER_TYPE === 'all') {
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

    // Keep graph worker in sync
    try {
      await this.graphWorker.registerWorkspace(trimmed);
    } catch {
      // Continue document worker registration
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
        const w = new Worker<ProcessDocumentJobPayload>(
          safeBullName,
          this.createProcessor(),
          this.workerOptions,
        );
        w.on('completed', (job: Job) => {
          this.logger.info(`Job ${job.id} completed successfully on queue "${qName}"`);
        });
        w.on('failed', (job: Job | undefined, err: Error) => {
          this.logger.error(
            `Job ${job?.id} failed on queue "${qName}": ${sanitizeErrorMessage(err.message)}`,
          );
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
          await w.close(false);
        } catch (closeErr: any) {
          this.logger.warn(`Error closing worker during rollback for queue "${qName}": ${closeErr.message}`);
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
    try {
      await this.graphWorker.unregisterWorkspace(trimmed);
    } catch {
      // Continue
    }

    const workerType = env.WORKER_TYPE;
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

  private createProcessor(): (job: Job<ProcessDocumentJobPayload>) => Promise<void> {
    return async (job: Job<ProcessDocumentJobPayload>) => {
      const startTime = performance.now();
      this.logger.info(`Processing job ${job.id} for document ${job.data.documentId}`);
      this.heartbeatService.recordJobActivity(job.id, job.data.documentId);
      await this.pipeline!.processDocument(job.data);
      const elapsedMs = Math.round(performance.now() - startTime);
      this.logger.info(
        `Job ${job.id} for document ${job.data.documentId} completed in ${elapsedMs}ms`,
      );
    };
  }

  public async start(options?: {
    forceLiveBullMQ?: boolean;
    workspaceIds?: string[];
    enableDiscoveryTimer?: boolean;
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

    // Initialize pipeline if not injected
    if (!this.pipeline) {
      const storage = createWorkerStorage();
      const embeddingProvider = createEmbeddingProvider();
      const db = new PrismaWorkerDatabaseService();
      const graphQueue = new BullMQWorkerGraphQueue();
      this.pipeline = new DocumentIngestionPipeline(storage, embeddingProvider, db, graphQueue);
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
      this.logger.warn(
        `Graph extraction worker failed to start: ${sanitizeErrorMessage(err.message)}. Proceeding in degraded mode without graph processing.`,
      );
    }

    // Step 3: Start background periodic reconciliation and dispatch recovery services
    this.reconciliationService.start(60000);
    this.recoveryService.start(60000);

    // Step 4: Start worker heartbeat reporting to Redis
    await this.heartbeatService.start();

    // Prepare worker options
    try {
      const redisUrl = process.env.REDIS_URL || env.REDIS_URL;
      const connectionOptions = parseRedisUrl(redisUrl, 'consumer');
      this.workerOptions = {
        concurrency: env.WORKER_CONCURRENCY,
        connection: connectionOptions as any,
        lockDuration: 60000,
        stalledInterval: 30000,
        maxStalledCount: 2,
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
        await this.registerWorkspace(wsId);
      }

      // In cloud mode, periodically discover newly added workspaces at runtime (unrestricted mode only)
      if (
        (env.WORKER_TYPE === 'cloud' || env.WORKER_TYPE === 'all') &&
        !isRestricted &&
        (env.NODE_ENV !== 'test' || options?.enableDiscoveryTimer)
      ) {
        this.discoveryIntervalTimer = setInterval(() => void this.discoverWorkspaces(), 30000);
      }
    } catch (err: any) {
      this.logger.warn(
        `Could not connect BullMQ worker to Redis: ${sanitizeErrorMessage(err.message)}. Worker running in standby.`,
      );
    }
  }

  public async stop(): Promise<void> {
    if (!this.isRunning) {
      return;
    }

    this.logger.info('🛑 Stopping worker service, initiating graceful drain and deferral...');

    if (this.discoveryIntervalTimer) {
      clearInterval(this.discoveryIntervalTimer);
      this.discoveryIntervalTimer = null;
    }
    this.restrictedWorkspaces = null;
    this.forceLiveBullMQ = false;

    // 1. Pause ingestion polling immediately across all registered workers
    const allDocWorkers =
      this.bullWorkers.length > 0 ? this.bullWorkers : this.bullWorker ? [this.bullWorker] : [];
    if (allDocWorkers.length > 0) {
      for (const w of allDocWorkers) {
        try {
          await w.pause(true);
        } catch (e: any) {
          this.logger.warn(`Error pausing document worker: ${e.message}`);
        }
      }
    }

    // 2. Stop periodic reconciliation service and await in-flight sweep
    try {
      await this.reconciliationService.stop();
    } catch (e: any) {
      this.logger.warn(`Error stopping reconciliation service: ${e.message}`);
    }

    // 3. Stop graph worker (cooperative LLM cancellation budget + chunk deferral)
    try {
      await this.graphWorker.stop();
    } catch (e: any) {
      this.logger.warn(`Error stopping graph worker: ${e.message}`);
    }

    // 4. Close ingestion BullMQ workers
    if (allDocWorkers.length > 0) {
      for (const w of allDocWorkers) {
        try {
          await w.close(false);
        } catch (e: any) {
          this.logger.warn(`Error closing document worker: ${e.message}`);
        }
      }
      this.bullWorkers = [];
      this.bullWorkersByQueue.clear();
      this.registeredWorkspaces.clear();
      this.bullWorker = null;
    }

    // 5. Stop dispatch recovery service and await any in-flight sweep
    try {
      await this.recoveryService.stop();
    } catch (e: any) {
      this.logger.warn(`Error stopping dispatch recovery service: ${e.message}`);
    }

    // 6. Stop worker heartbeat publisher
    try {
      await this.heartbeatService.stop();
    } catch (e: any) {
      this.logger.warn(`Error stopping worker heartbeat: ${e.message}`);
    }

    this.isRunning = false;
    this.logger.info('✅ Worker service gracefully stopped');
  }

  public getActiveStatus(): boolean {
    return this.isRunning;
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

  public getHeartbeatService(): WorkerHeartbeatService {
    return this.heartbeatService;
  }
}
