import {
  type ProcessDocumentJobPayload,
  isValidDispatchIntentToken,
  isValidRoutingEpoch,
  toBullQueueName,
} from './types.js';

export const DEFAULT_REDIS_OP_TIMEOUT_MS = 5_000;

export const RUNNABLE_JOB_STATES = new Set<string>([
  'waiting',
  'delayed',
  'active',
  'prioritized',
]);

/**
 * Atomically removes a job hash + subkeys ONLY if the job still belongs to the
 * specified finished ZSET ('failed' or 'completed') and holds no active lock.
 *
 * Returns 1 if removed, 0 if concurrently moved/re-queued/locked.
 * Never mutates live waiting/active/delayed jobs (eliminates updateData races).
 *
 * KEYS:
 *   [1] state ZSET key (e.g. bull:<q>:failed or bull:<q>:completed)
 *   [2] job hash key (bull:<q>:<jobId>)
 *   [3] lock key (bull:<q>:<jobId>:lock)
 *   [4..8] job subkeys (:logs, :dependencies, :processed, :failed, :unsuccessful)
 * ARGV:
 *   [1] jobId
 */
export const LUA_REMOVE_FINISHED_IF_IN_STATE = `
if redis.call("ZSCORE", KEYS[1], ARGV[1]) == false then
  return 0
end
if redis.call("EXISTS", KEYS[3]) == 1 then
  return 0
end
if redis.call("ZREM", KEYS[1], ARGV[1]) ~= 1 then
  return 0
end
redis.call("DEL", KEYS[2], KEYS[4], KEYS[5], KEYS[6], KEYS[7], KEYS[8])
return 1
`.trim();

/**
 * Atomically deletes an orphaned BullMQ job hash ONLY if the job ID is absent
 * from all 8 BullMQ state structures (getStateV2-8.lua) and holds no lock.
 *
 * Returns 1 if orphan removed (or already absent), 0 if found in a live structure.
 *
 * KEYS:
 *   [1] completed  [2] failed  [3] delayed  [4] active
 *   [5] wait       [6] paused  [7] waiting-children  [8] prioritized
 *   [9] jobKey     [10] lockKey
 *   [11..15] job subkeys (:logs, :dependencies, :processed, :failed, :unsuccessful)
 * ARGV:
 *   [1] jobId
 */
export const LUA_REMOVE_ORPHAN_IF_UNLISTED = `
if redis.call("ZSCORE", KEYS[1], ARGV[1]) ~= false
  or redis.call("ZSCORE", KEYS[2], ARGV[1]) ~= false
  or redis.call("ZSCORE", KEYS[3], ARGV[1]) ~= false
  or redis.call("ZSCORE", KEYS[8], ARGV[1]) ~= false
  or redis.call("LPOS", KEYS[4], ARGV[1]) ~= false
  or redis.call("LPOS", KEYS[5], ARGV[1]) ~= false
  or redis.call("LPOS", KEYS[6], ARGV[1]) ~= false
  or redis.call("ZSCORE", KEYS[7], ARGV[1]) ~= false
  or redis.call("EXISTS", KEYS[10]) == 1
then
  return 0
end
if redis.call("EXISTS", KEYS[9]) == 0 then
  return 1
end
redis.call("DEL", KEYS[9], KEYS[11], KEYS[12], KEYS[13], KEYS[14], KEYS[15])
return 1
`.trim();

export interface RedisEvalClientLike {
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

export interface BullMQJobLike<T = ProcessDocumentJobPayload> {
  id?: string;
  queueName?: string;
  data: T;
  getState(): Promise<string>;
  retry?(
    state?: 'failed' | 'completed',
    opts?: { resetAttemptsMade?: boolean; resetAttemptsStarted?: boolean },
  ): Promise<void>;
  remove?(opts?: { removeChildren?: boolean }): Promise<void>;
}

export interface BullMQQueueLike<T = ProcessDocumentJobPayload> {
  name?: string;
  toKey?: (type: string) => string;
  client?: Promise<RedisEvalClientLike> | RedisEvalClientLike;
  getJob(jobId: string): Promise<BullMQJobLike<T> | null | undefined>;
  add(name: string, data: T, opts?: Record<string, unknown>): Promise<unknown>;
}

export interface PayloadIdentityExpectation {
  documentId: string;
  workspaceId: string;
  dispatchIntentToken?: string;
  routingEpoch?: number;
  expectedQueueName?: string;
}

export interface QueueJobInspectionResult {
  status: 'present' | 'absent' | 'unreachable';
  state?: string;
  runnable: boolean;
  matchesIntent: boolean;
  jobData?: ProcessDocumentJobPayload;
  error?: string;
}

export interface EnsureJobEnqueuedResult {
  runnable: boolean;
  matchesIntent: boolean;
  state: string;
  action:
    | 'already_runnable'
    | 'added'
    | 'retried_failed'
    | 'replaced_finished'
    | 'removed_orphan_and_added'
    | 'concurrent_state_conflict'
    | 'blocked_waiting_children'
    | 'failed_verification';
  jobData?: ProcessDocumentJobPayload;
  error?: string;
}

/**
 * Runs an async operation with a bounded timeout and cleans up its timer on settlement.
 */
export async function withTimeout<T>(
  operation: () => Promise<T>,
  timeoutMs: number = DEFAULT_REDIS_OP_TIMEOUT_MS,
  label = 'Redis operation',
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return operation();
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const opPromise = operation().catch((err) => {
    if (timedOut) {
      return undefined as unknown as T;
    }
    throw err;
  });

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (typeof (timer as any).unref === 'function') {
      (timer as any).unref();
    }
  });

  try {
    return await Promise.race([opPromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Verifies whether a BullMQ job payload structurally matches the expected
 * document, workspace, dispatch-intent token, routing epoch, and queue identity.
 */
export function doesJobMatchPayloadIdentity(
  rawJobData: unknown,
  expected: PayloadIdentityExpectation,
  actualQueueName?: string,
): boolean {
  if (!rawJobData || typeof rawJobData !== 'object') {
    return false;
  }

  const data = rawJobData as Partial<ProcessDocumentJobPayload>;
  if (data.documentId !== expected.documentId || data.workspaceId !== expected.workspaceId) {
    return false;
  }

  if (expected.dispatchIntentToken !== undefined) {
    if (
      !isValidDispatchIntentToken(data.dispatchIntentToken) ||
      data.dispatchIntentToken !== expected.dispatchIntentToken
    ) {
      return false;
    }
  }

  if (expected.routingEpoch !== undefined) {
    if (
      !isValidRoutingEpoch(data.routingEpoch) ||
      data.routingEpoch !== expected.routingEpoch
    ) {
      return false;
    }
  }

  if (expected.expectedQueueName && actualQueueName) {
    if (toBullQueueName(expected.expectedQueueName) !== toBullQueueName(actualQueueName)) {
      return false;
    }
  }

  return true;
}

/**
 * Inspects a deterministic job ID in BullMQ with bounded timeout, distinguishing
 * absent vs present vs unreachable without throwing.
 */
export async function inspectQueueJobSafely(
  queue: BullMQQueueLike<ProcessDocumentJobPayload>,
  jobId: string,
  expected: PayloadIdentityExpectation,
  timeoutMs: number = DEFAULT_REDIS_OP_TIMEOUT_MS,
): Promise<QueueJobInspectionResult> {
  try {
    const job = await withTimeout(
      () => queue.getJob(jobId),
      timeoutMs,
      `queue.getJob(${jobId})`,
    );
    if (!job) {
      return {
        status: 'absent',
        runnable: false,
        matchesIntent: false,
      };
    }

    const state = await withTimeout(
      () => job.getState(),
      timeoutMs,
      `job.getState(${jobId})`,
    );
    const runnable = RUNNABLE_JOB_STATES.has(state);
    const matchesIntent = doesJobMatchPayloadIdentity(
      job.data,
      expected,
      queue.name || job.queueName,
    );

    return {
      status: 'present',
      state,
      runnable,
      matchesIntent,
      jobData: job.data,
    };
  } catch (err: any) {
    return {
      status: 'unreachable',
      runnable: false,
      matchesIntent: false,
      error: err?.message || 'Queue inspection failed',
    };
  }
}

async function resolveEvalClient(
  queue: BullMQQueueLike<any>,
  timeoutMs: number,
): Promise<RedisEvalClientLike | null> {
  if (typeof queue.toKey !== 'function') {
    return null;
  }

  if (queue.client) {
    const client = await withTimeout(
      async () => await queue.client!,
      timeoutMs,
      'queue.client',
    );
    if (client && typeof client.eval === 'function') {
      return client;
    }
  }

  const qAny = queue as any;
  if (typeof qAny.getBackend === 'function') {
    const backend = qAny.getBackend();
    if (backend) {
      if (typeof backend.waitUntilReady === 'function') {
        await withTimeout(
          () => backend.waitUntilReady(),
          timeoutMs,
          'queue.backend.waitUntilReady',
        );
      }
      const backendClient = await (backend.queue?.client ?? backend.connection?.client);
      if (backendClient && typeof backendClient.eval === 'function') {
        return backendClient;
      }
    }
  }

  return null;
}

async function removeFinishedIfInState(
  queue: BullMQQueueLike<any>,
  job: BullMQJobLike<any>,
  jobId: string,
  expectedState: 'failed' | 'completed',
  timeoutMs: number,
  allowMockRemoveFallback: boolean,
): Promise<boolean> {
  const client = await resolveEvalClient(queue, timeoutMs);
  if (client && typeof queue.toKey === 'function') {
    const res = await withTimeout(
      () =>
        client.eval(
          LUA_REMOVE_FINISHED_IF_IN_STATE,
          8,
          queue.toKey!(expectedState),
          queue.toKey!(jobId),
          queue.toKey!(`${jobId}:lock`),
          queue.toKey!(`${jobId}:logs`),
          queue.toKey!(`${jobId}:dependencies`),
          queue.toKey!(`${jobId}:processed`),
          queue.toKey!(`${jobId}:failed`),
          queue.toKey!(`${jobId}:unsuccessful`),
          jobId,
        ),
      timeoutMs,
      `LUA_REMOVE_FINISHED_IF_IN_STATE(${expectedState}, ${jobId})`,
    );
    return Number(res) === 1;
  }

  if (allowMockRemoveFallback && typeof job.remove === 'function') {
    // Only used in in-memory unit-test queue stubs lacking Redis client.eval
    const recheckedState = await withTimeout(
      () => job.getState(),
      timeoutMs,
      `mock.getState(${jobId})`,
    );
    if (recheckedState !== expectedState) {
      return false;
    }
    await withTimeout(() => job.remove!(), timeoutMs, `mock.remove(${jobId})`);
    return true;
  }

  throw new Error(
    `Cannot atomically remove finished BullMQ job ${jobId} without Redis eval client and queue.toKey`,
  );
}

async function removeOrphanIfUnlisted(
  queue: BullMQQueueLike<any>,
  job: BullMQJobLike<any>,
  jobId: string,
  timeoutMs: number,
  allowMockRemoveFallback: boolean,
): Promise<boolean> {
  const client = await resolveEvalClient(queue, timeoutMs);
  if (client && typeof queue.toKey === 'function') {
    const res = await withTimeout(
      () =>
        client.eval(
          LUA_REMOVE_ORPHAN_IF_UNLISTED,
          15,
          queue.toKey!('completed'),
          queue.toKey!('failed'),
          queue.toKey!('delayed'),
          queue.toKey!('active'),
          queue.toKey!('wait'),
          queue.toKey!('paused'),
          queue.toKey!('waiting-children'),
          queue.toKey!('prioritized'),
          queue.toKey!(jobId),
          queue.toKey!(`${jobId}:lock`),
          queue.toKey!(`${jobId}:logs`),
          queue.toKey!(`${jobId}:dependencies`),
          queue.toKey!(`${jobId}:processed`),
          queue.toKey!(`${jobId}:failed`),
          queue.toKey!(`${jobId}:unsuccessful`),
          jobId,
        ),
      timeoutMs,
      `LUA_REMOVE_ORPHAN_IF_UNLISTED(${jobId})`,
    );
    return Number(res) === 1;
  }

  if (allowMockRemoveFallback && typeof job.remove === 'function') {
    const recheckedState = await withTimeout(
      () => job.getState(),
      timeoutMs,
      `mock.getState(${jobId})`,
    );
    if (recheckedState !== 'unknown') {
      return false;
    }
    await withTimeout(() => job.remove!(), timeoutMs, `mock.remove(${jobId})`);
    return true;
  }

  throw new Error(
    `Cannot atomically clean orphaned BullMQ job ${jobId} without Redis eval client and queue.toKey`,
  );
}

/**
 * Race-free BullMQ job enqueue / retained-job replacement helper (C4 / Audit 3):
 * - NEVER calls unfenced `job.updateData()`.
 * - NEVER replaces/deletes an active, waiting, delayed, or prioritized job.
 * - Atomically uses `job.retry('failed')` ONLY when payload matches requested intent & epoch.
 * - Atomically removes mismatched finished/orphan jobs via Lua ZSCORE/state-guarded scripts.
 * - Verifies post-operation runnable state + intent token + routing epoch before returning commit safety.
 */
export async function safeEnsureJobEnqueued(params: {
  queue: BullMQQueueLike<ProcessDocumentJobPayload>;
  jobName: string;
  jobId: string;
  payload: ProcessDocumentJobPayload;
  jobOptions?: Record<string, unknown>;
  timeoutMs?: number;
  allowMockRemoveFallback?: boolean;
  beforeRemoveHook?: (state: string) => Promise<void>;
  betweenRemoveAndAddHook?: () => Promise<void>;
}): Promise<EnsureJobEnqueuedResult> {
  const timeoutMs = params.timeoutMs ?? DEFAULT_REDIS_OP_TIMEOUT_MS;
  const allowMockFallback = Boolean(params.allowMockRemoveFallback);
  const expected: PayloadIdentityExpectation = {
    documentId: params.payload.documentId,
    workspaceId: params.payload.workspaceId,
    dispatchIntentToken: params.payload.dispatchIntentToken,
    routingEpoch: params.payload.routingEpoch,
    expectedQueueName: params.queue.name,
  };

  let action: EnsureJobEnqueuedResult['action'] = 'added';

  try {
    const existing = await withTimeout(
      () => params.queue.getJob(params.jobId),
      timeoutMs,
      `getJob(${params.jobId})`,
    );

    if (!existing) {
      await withTimeout(
        () =>
          params.queue.add(params.jobName, params.payload, {
            ...(params.jobOptions || {}),
            jobId: params.jobId,
          }),
        timeoutMs,
        `queue.add(${params.jobId})`,
      );
      action = 'added';
    } else {
      const state = await withTimeout(
        () => existing.getState(),
        timeoutMs,
        `job.getState(${params.jobId})`,
      );

      if (RUNNABLE_JOB_STATES.has(state)) {
        const matchesIntent = doesJobMatchPayloadIdentity(
          existing.data,
          expected,
          params.queue.name || existing.queueName,
        );
        return {
          runnable: true,
          matchesIntent,
          state,
          action: 'already_runnable',
          jobData: existing.data,
        };
      }

      if (state === 'waiting-children') {
        return {
          runnable: false,
          matchesIntent: false,
          state,
          action: 'blocked_waiting_children',
          jobData: existing.data,
        };
      }

      if (state === 'failed') {
        const payloadAlreadyMatches = doesJobMatchPayloadIdentity(
          existing.data,
          expected,
          params.queue.name || existing.queueName,
        );
        if (payloadAlreadyMatches && typeof existing.retry === 'function') {
          try {
            await withTimeout(
              () =>
                existing.retry!('failed', {
                  resetAttemptsMade: true,
                  resetAttemptsStarted: true,
                }),
              timeoutMs,
              `job.retry(${params.jobId})`,
            );
            action = 'retried_failed';
          } catch {
            // Fall through to post-op state verification: another actor may have retried/removed concurrently
            action = 'concurrent_state_conflict';
          }
        } else {
          if (params.beforeRemoveHook) {
            await params.beforeRemoveHook(state);
          }
          const removed = await removeFinishedIfInState(
            params.queue,
            existing,
            params.jobId,
            'failed',
            timeoutMs,
            allowMockFallback,
          );
          if (!removed) {
            // Concurrently moved out of failed -> do NOT call add(); verify live state below
            action = 'concurrent_state_conflict';
          } else {
            if (params.betweenRemoveAndAddHook) {
              await params.betweenRemoveAndAddHook();
            }
            await withTimeout(
              () =>
                params.queue.add(params.jobName, params.payload, {
                  ...(params.jobOptions || {}),
                  jobId: params.jobId,
                }),
              timeoutMs,
              `queue.add(${params.jobId})`,
            );
            action = 'replaced_finished';
          }
        }
      } else if (state === 'completed') {
        if (params.beforeRemoveHook) {
          await params.beforeRemoveHook(state);
        }
        const removed = await removeFinishedIfInState(
          params.queue,
          existing,
          params.jobId,
          'completed',
          timeoutMs,
          allowMockFallback,
        );
        if (!removed) {
          action = 'concurrent_state_conflict';
        } else {
          if (params.betweenRemoveAndAddHook) {
            await params.betweenRemoveAndAddHook();
          }
          await withTimeout(
            () =>
              params.queue.add(params.jobName, params.payload, {
                ...(params.jobOptions || {}),
                jobId: params.jobId,
              }),
            timeoutMs,
            `queue.add(${params.jobId})`,
          );
          action = 'replaced_finished';
        }
      } else if (state === 'unknown') {
        if (params.beforeRemoveHook) {
          await params.beforeRemoveHook(state);
        }
        const removed = await removeOrphanIfUnlisted(
          params.queue,
          existing,
          params.jobId,
          timeoutMs,
          allowMockFallback,
        );
        if (!removed) {
          action = 'concurrent_state_conflict';
        } else {
          if (params.betweenRemoveAndAddHook) {
            await params.betweenRemoveAndAddHook();
          }
          await withTimeout(
            () =>
              params.queue.add(params.jobName, params.payload, {
                ...(params.jobOptions || {}),
                jobId: params.jobId,
              }),
            timeoutMs,
            `queue.add(${params.jobId})`,
          );
          action = 'removed_orphan_and_added';
        }
      }
    }

    // Mandatory post-operation runnable + payload-identity verification before DB commit
    const verified = await inspectQueueJobSafely(params.queue, params.jobId, expected, timeoutMs);
    if (verified.status === 'present' && verified.runnable) {
      return {
        runnable: true,
        matchesIntent: verified.matchesIntent,
        state: verified.state || 'unknown',
        action: verified.matchesIntent ? action : 'concurrent_state_conflict',
        jobData: verified.jobData,
      };
    }

    return {
      runnable: false,
      matchesIntent: false,
      state: verified.state || (verified.status === 'absent' ? 'missing' : 'unreachable'),
      action: 'failed_verification',
      jobData: verified.jobData,
      error: verified.error,
    };
  } catch (err: any) {
    return {
      runnable: false,
      matchesIntent: false,
      state: 'unreachable',
      action: 'failed_verification',
      error: err?.message || 'Redis queue operation failed',
    };
  }
}
