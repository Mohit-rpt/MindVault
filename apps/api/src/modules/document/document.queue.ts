import { Queue } from 'bullmq';
import { env } from '../../config/env.js';
import {
  type ProcessDocumentJobPayload,
  type PayloadIdentityExpectation,
  type QueueJobInspectionResult,
  DEFAULT_REDIS_OP_TIMEOUT_MS,
  DOCUMENT_PROCESSING_QUEUE_NAME,
  DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
  doesJobMatchPayloadIdentity,
  getDocumentQueueName,
  inspectQueueJobSafely,
  toBullQueueName,
  parseRedisUrl,
  sanitizeErrorMessage,
} from '@mindvault/shared';

export interface CancelJobResult {
  removed: boolean;
  state?: string;
}

export interface IDocumentQueue {
  enqueue(payload: ProcessDocumentJobPayload): Promise<void>;
  inspectJob?(
    workspaceId: string,
    documentId: string,
    capability?: 'local' | 'cloud',
    expected?: Partial<PayloadIdentityExpectation>,
  ): Promise<QueueJobInspectionResult>;
  cancelJob(
    workspaceId: string,
    documentId: string,
    capability?: 'local' | 'cloud',
  ): Promise<CancelJobResult>;
  close(): Promise<void>;
}

export class BullMQDocumentQueue implements IDocumentQueue {
  private defaultQueue: Queue<ProcessDocumentJobPayload> | null = null;
  private queues: Map<string, Queue<ProcessDocumentJobPayload>> = new Map();
  private forceRealQueue: boolean;

  constructor(forceRealQueue = false) {
    this.forceRealQueue = forceRealQueue;
    if (env.NODE_ENV !== 'test' || forceRealQueue) {
      try {
        const redisUrl = process.env.REDIS_URL || env.REDIS_URL;
        const connectionOptions = parseRedisUrl(redisUrl, 'producer');
        this.defaultQueue = new Queue<ProcessDocumentJobPayload>(DOCUMENT_PROCESSING_QUEUE_NAME, {
          connection: connectionOptions as any,
        });
        this.queues.set(DOCUMENT_PROCESSING_QUEUE_NAME, this.defaultQueue);
      } catch (err: any) {
        console.warn('Failed to connect to BullMQ Redis:', sanitizeErrorMessage(err.message));
      }
    }
  }

  public getQueue(
    workspaceId?: string,
    capability?: 'local' | 'cloud',
  ): Queue<ProcessDocumentJobPayload> | null {
    const queueName = getDocumentQueueName(workspaceId, capability);
    let q = this.queues.get(queueName);
    if (!q && (env.NODE_ENV !== 'test' || this.forceRealQueue)) {
      try {
        const redisUrl = process.env.REDIS_URL || env.REDIS_URL;
        const connectionOptions = parseRedisUrl(redisUrl, 'producer');
        q = new Queue<ProcessDocumentJobPayload>(toBullQueueName(queueName), {
          connection: connectionOptions as any,
        });
        this.queues.set(queueName, q);
      } catch (err: any) {
        console.warn(
          `Failed to connect to BullMQ Redis for queue ${queueName}:`,
          sanitizeErrorMessage(err.message),
        );
      }
    }
    return q || this.defaultQueue || null;
  }

  async enqueue(payload: ProcessDocumentJobPayload): Promise<void> {
    const capability = payload.capability || (payload.requiresLocal ? 'local' : undefined);
    const targetQueue = this.getQueue(payload.workspaceId, capability);
    if (!targetQueue) {
      const unavailableErr = new Error(
        'Document processing queue is unavailable (Redis offline or uninitialized)',
      );
      (unavailableErr as any).code = 'QUEUE_UNAVAILABLE';
      throw unavailableErr;
    }
    try {
      await targetQueue.add(
        'process-document',
        { ...payload, capability },
        {
          jobId: `proc_${payload.documentId}`,
          ...DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
        },
      );
    } catch (err: any) {
      const wrapped = new Error(
        `Failed to enqueue document processing job: ${sanitizeErrorMessage(err?.message)}`,
      );
      if (err?.code) {
        (wrapped as any).code = err.code;
      }
      (wrapped as any).cause = err;
      throw wrapped;
    }
  }

  async inspectJob(
    workspaceId: string,
    documentId: string,
    capability?: 'local' | 'cloud',
    expected?: Partial<PayloadIdentityExpectation>,
  ): Promise<QueueJobInspectionResult> {
    const resolvedCap = capability || 'cloud';
    const targetQueue = this.getQueue(workspaceId, capability ?? resolvedCap);
    if (!targetQueue) {
      return {
        status: 'unreachable',
        runnable: false,
        matchesIntent: false,
        error: 'Document processing queue is unavailable (Redis offline or uninitialized)',
      };
    }

    const expectedQueueName =
      expected?.expectedQueueName ||
      targetQueue.name ||
      toBullQueueName(getDocumentQueueName(workspaceId, resolvedCap));

    return inspectQueueJobSafely(
      targetQueue as any,
      `proc_${documentId}`,
      {
        documentId,
        workspaceId,
        dispatchIntentToken: expected?.dispatchIntentToken,
        routingEpoch: expected?.routingEpoch,
        expectedQueueName,
      },
      DEFAULT_REDIS_OP_TIMEOUT_MS,
    );
  }

  async cancelJob(
    workspaceId: string,
    documentId: string,
    capability?: 'local' | 'cloud',
  ): Promise<CancelJobResult> {
    const candidateQueues: (Queue<ProcessDocumentJobPayload> | null)[] = [];
    if (capability) {
      candidateQueues.push(this.getQueue(workspaceId, capability));
    } else {
      candidateQueues.push(this.getQueue(workspaceId, 'cloud'));
      candidateQueues.push(this.getQueue(workspaceId, 'local'));
      candidateQueues.push(this.defaultQueue);
    }

    const seenQueues = new Set<string>();
    const jobId = `proc_${documentId}`;

    for (const q of candidateQueues) {
      if (!q || seenQueues.has(q.name)) continue;
      seenQueues.add(q.name);

      try {
        const job = await q.getJob(jobId);
        if (job) {
          const state = await job.getState();
          if (['waiting', 'delayed', 'failed', 'prioritized', 'waiting-children'].includes(state)) {
            await job.remove();
            return { removed: true, state };
          } else if (state === 'active') {
            return { removed: false, state: 'active' };
          } else {
            return { removed: false, state };
          }
        }
      } catch (err: any) {
        console.warn(
          `Failed inspecting or cancelling job ${jobId} in queue ${q.name}:`,
          sanitizeErrorMessage(err.message),
        );
      }
    }

    return { removed: false, state: 'not_found' };
  }

  async close(): Promise<void> {
    for (const q of this.queues.values()) {
      try {
        await q.close();
      } catch {
        // ignore
      }
    }
    this.queues.clear();
    this.defaultQueue = null;
  }
}

// In-Memory test queue that records jobs or triggers a mock worker
export class InMemoryDocumentQueue implements IDocumentQueue {
  public jobs: ProcessDocumentJobPayload[] = [];
  public handler?: (payload: ProcessDocumentJobPayload) => Promise<void>;

  async enqueue(payload: ProcessDocumentJobPayload): Promise<void> {
    this.jobs.push(payload);
    if (this.handler) {
      // Execute asynchronously to mimic worker job processing
      setTimeout(() => {
        this.handler!(payload).catch((err) => {
          console.error('In-memory worker execution error:', err);
        });
      }, 0);
    }
  }

  async inspectJob(
    workspaceId: string,
    documentId: string,
    _capability?: 'local' | 'cloud',
    expected?: Partial<PayloadIdentityExpectation>,
  ): Promise<QueueJobInspectionResult> {
    const job = [...this.jobs]
      .reverse()
      .find((j) => j.documentId === documentId && j.workspaceId === workspaceId);
    if (!job) {
      return {
        status: 'absent',
        runnable: false,
        matchesIntent: false,
      };
    }

    const matchesIntent = doesJobMatchPayloadIdentity(job, {
      documentId,
      workspaceId,
      dispatchIntentToken: expected?.dispatchIntentToken,
      routingEpoch: expected?.routingEpoch,
    });

    return {
      status: 'present',
      state: 'waiting',
      runnable: true,
      matchesIntent,
      jobData: job,
    };
  }

  async cancelJob(
    workspaceId: string,
    documentId: string,
    _capability?: 'local' | 'cloud',
  ): Promise<CancelJobResult> {
    const initialLen = this.jobs.length;
    this.jobs = this.jobs.filter(
      (j) => !(j.documentId === documentId && j.workspaceId === workspaceId),
    );
    const removed = this.jobs.length < initialLen;
    return { removed, state: removed ? 'waiting' : 'not_found' };
  }

  public getJobsForWorkspace(workspaceId: string): ProcessDocumentJobPayload[] {
    return this.jobs.filter((j) => j.workspaceId === workspaceId);
  }

  async close(): Promise<void> {
    this.jobs = [];
  }
}

export let documentQueue: IDocumentQueue =
  env.NODE_ENV === 'test' ? new InMemoryDocumentQueue() : new BullMQDocumentQueue();

export function setDocumentQueue(queue: IDocumentQueue): void {
  documentQueue = queue;
}
