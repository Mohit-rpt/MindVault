/**
 * MindVault — Hardened Single-Job Replay Recovery CLI
 *
 * Provides a strictly scoped, safety-guarded CLI for inspecting and retrying
 * exactly one failed BullMQ job in production Upstash Redis.
 *
 * Fixed Target Scope:
 * - Job ID:       proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421
 * - Document ID:  5d738b3c-cd31-4edb-b59d-3d6d4b0c9421
 * - Workspace ID: 374f2a69-0192-451a-868f-ad5bd1afd978
 * - Target Queue: document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud
 *
 * Safety Guarantees:
 * 1. Default mode is STRICTLY DRY-RUN.
 * 2. Execution requires BOTH --execute AND --ack-job-id <targetJobId>.
 * 3. Exact identity validation (Job ID, Document ID, Workspace ID, Queue name).
 * 4. State validation: Job MUST be strictly in 'failed' state.
 * 5. Pre-execution revalidation immediately before retry to eliminate race windows.
 * 6. BullMQ single-job API only: job.retry('failed', { resetAttemptsMade: true }).
 * 7. Zero worker startup, zero bulk APIs, zero auto-retries, zero arbitrary job substitution.
 * 8. Queue connection closed cleanly in all code paths.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Queue } from 'bullmq';
import {
  parseRedisUrl,
  sanitizeRedisUrl,
  sanitizeErrorMessage,
  getDocumentQueueName,
  toBullQueueName,
} from '@mindvault/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

/**
 * Deterministic, zero-dependency .env loader that populates process.env without side effects.
 */
export function loadRootEnv(envPath: string): void {
  if (!fs.existsSync(envPath)) return;
  const initialProcessEnv: Record<string, string | undefined> = { ...process.env };
  const content = fs.readFileSync(envPath, 'utf-8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (initialProcessEnv[key] === undefined) {
      process.env[key] = val;
    }
  }
}

// Fixed Recovery Scope Constants (§Immutable)
export const TARGET_JOB_ID = 'proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421';
export const TARGET_DOCUMENT_ID = '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421';
export const TARGET_WORKSPACE_ID = '374f2a69-0192-451a-868f-ad5bd1afd978';
export const TARGET_CAPABILITY = 'cloud';
export const TARGET_LOGICAL_QUEUE_NAME = getDocumentQueueName(
  TARGET_WORKSPACE_ID,
  TARGET_CAPABILITY,
);
export const TARGET_BULL_QUEUE_NAME = toBullQueueName(TARGET_LOGICAL_QUEUE_NAME);

export interface IReplayJob {
  id?: string;
  data: any;
  attemptsMade: number;
  failedReason?: string;
  getState(): Promise<string>;
  retry(state?: 'failed' | 'completed', opts?: { resetAttemptsMade?: boolean }): Promise<void>;
}

export interface IReplayQueue {
  name: string;
  getJob(jobId: string): Promise<IReplayJob | null>;
  close(): Promise<void>;
}

export type QueueFactory = (queueName: string, redisUrl?: string) => Promise<IReplayQueue>;

export interface ILogger {
  info: (msg: string, ...args: any[]) => void;
  warn: (msg: string, ...args: any[]) => void;
  error: (msg: string, ...args: any[]) => void;
}

export interface ReplayCliOptions {
  queueFactory?: QueueFactory;
  logger?: ILogger;
  redisUrl?: string;
}

export interface ReplayResult {
  success: boolean;
  mode: 'dry-run' | 'execute';
  jobId: string;
  state?: string;
  retried: boolean;
  error?: string;
}

export const defaultLogger: ILogger = {
  info: (msg, ...args) => console.log(`[INFO] [ReplayCLI] ${msg}`, ...args),
  warn: (msg, ...args) => console.warn(`[WARN] [ReplayCLI] ${msg}`, ...args),
  error: (msg, ...args) => console.error(`[ERROR] [ReplayCLI] ${msg}`, ...args),
};

/**
 * Default production queue factory using BullMQ.
 * Not invoked during tests or module import.
 */
export async function defaultProductionQueueFactory(
  queueName: string,
  redisUrl?: string,
): Promise<IReplayQueue> {
  const effectiveRedisUrl = redisUrl || process.env.REDIS_URL;
  if (!effectiveRedisUrl) {
    throw new Error('REDIS_URL is not set in environment or configuration');
  }
  const connectionOptions = parseRedisUrl(effectiveRedisUrl, 'producer');
  const queue = new Queue(queueName, {
    connection: connectionOptions as any,
  });

  return {
    name: queue.name,
    getJob: async (jobId: string) => {
      const job = await queue.getJob(jobId);
      if (!job) return null;
      return {
        id: job.id,
        data: job.data,
        attemptsMade: job.attemptsMade,
        failedReason: job.failedReason,
        getState: () => job.getState(),
        retry: (state, opts) => job.retry(state, opts),
      };
    },
    close: async () => {
      await queue.close();
    },
  };
}

export interface ParsedCliArgs {
  mode: 'dry-run' | 'execute';
  ackJobId?: string;
}

const ALLOWED_CLI_FLAGS = new Set([
  '--dry-run',
  '--execute',
  '--ack-job-id',
  '--job-id',
  '--document-id',
  '--workspace-id',
  '--help',
  '-h',
]);

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  let isDryRun = false;
  let isExecute = false;
  let ackJobId: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    }

    if (arg === '--dry-run') {
      isDryRun = true;
      continue;
    }

    if (arg === '--execute') {
      isExecute = true;
      continue;
    }

    if (arg === '--ack-job-id') {
      const next = argv[++i];
      if (!next || next.startsWith('--')) {
        throw new Error('--ack-job-id requires a target job ID value');
      }
      ackJobId = next.trim();
      continue;
    }

    if (arg.startsWith('--ack-job-id=')) {
      ackJobId = arg.slice('--ack-job-id='.length).trim();
      continue;
    }

    // Explicit validation preventing arbitrary substitution
    if (arg === '--job-id' || arg.startsWith('--job-id=')) {
      const val = arg.includes('=') ? arg.split('=')[1] : argv[++i];
      if (val !== TARGET_JOB_ID) {
        throw new Error(
          `Arbitrary job ID substitution is prohibited. Target job ID must strictly match '${TARGET_JOB_ID}' (received '${val}').`,
        );
      }
      continue;
    }

    if (arg === '--document-id' || arg.startsWith('--document-id=')) {
      const val = arg.includes('=') ? arg.split('=')[1] : argv[++i];
      if (val !== TARGET_DOCUMENT_ID) {
        throw new Error(
          `Arbitrary document ID substitution is prohibited. Target document ID must strictly match '${TARGET_DOCUMENT_ID}' (received '${val}').`,
        );
      }
      continue;
    }

    if (arg === '--workspace-id' || arg.startsWith('--workspace-id=')) {
      const val = arg.includes('=') ? arg.split('=')[1] : argv[++i];
      if (val !== TARGET_WORKSPACE_ID) {
        throw new Error(
          `Arbitrary workspace ID substitution is prohibited. Target workspace ID must strictly match '${TARGET_WORKSPACE_ID}' (received '${val}').`,
        );
      }
      continue;
    }

    // Flag rejected if not recognized
    const flagName = arg.split('=')[0];
    if (!ALLOWED_CLI_FLAGS.has(flagName)) {
      throw new Error(
        `Unrecognized CLI argument '${arg}'. Bulk operations, wildcards, and arbitrary parameters are prohibited.`,
      );
    }
  }

  if (isDryRun && isExecute) {
    throw new Error(
      'Conflicting CLI flags: cannot specify both --dry-run and --execute simultaneously.',
    );
  }

  const mode = isExecute ? 'execute' : 'dry-run';
  return { mode, ackJobId };
}

function printHelp(): void {
  console.log(`
MindVault — Hardened Single-Job Replay Recovery CLI

Fixed Scope:
  Job ID:       ${TARGET_JOB_ID}
  Document ID:  ${TARGET_DOCUMENT_ID}
  Workspace ID: ${TARGET_WORKSPACE_ID}
  Queue:        ${TARGET_BULL_QUEUE_NAME}

Usage:
  # Inspect target job safely without mutation (Default):
  tsx scripts/replay-failed-job.ts [--dry-run]

  # Execute recovery for the single target job (Requires operator confirmation):
  tsx scripts/replay-failed-job.ts --execute --ack-job-id ${TARGET_JOB_ID}

Flags:
  --dry-run             Inspect job state without modifying Redis or BullMQ (Default)
  --execute             Execute single-job retry
  --ack-job-id <id>     Operator acknowledgment confirming the exact target job ID
  --help, -h            Show this help manual
`);
}

/**
 * Main entrypoint for the Single-Job Replay CLI.
 */
export async function runReplayCli(
  argv: string[],
  options?: ReplayCliOptions,
): Promise<ReplayResult> {
  const logger = options?.logger || defaultLogger;
  const queueFactory = options?.queueFactory || defaultProductionQueueFactory;

  // 1. Parse and validate CLI arguments
  let parsedArgs: ParsedCliArgs;
  try {
    parsedArgs = parseCliArgs(argv);
  } catch (err: any) {
    logger.error(`Argument validation failed: ${err.message}`);
    return {
      success: false,
      mode: 'dry-run',
      jobId: TARGET_JOB_ID,
      retried: false,
      error: err.message,
    };
  }

  const { mode, ackJobId } = parsedArgs;

  // 2. Execution Mode Safeguards Check
  if (mode === 'execute') {
    if (!ackJobId) {
      const msg = `Execution aborted: --execute requires --ack-job-id <targetJobId> confirmation flag.`;
      logger.error(msg);
      return { success: false, mode: 'execute', jobId: TARGET_JOB_ID, retried: false, error: msg };
    }
    if (ackJobId !== TARGET_JOB_ID) {
      const msg = `Execution aborted: --ack-job-id '${ackJobId}' does not match expected target job ID '${TARGET_JOB_ID}'.`;
      logger.error(msg);
      return { success: false, mode: 'execute', jobId: TARGET_JOB_ID, retried: false, error: msg };
    }
  }

  // 3. Ensure environment is loaded if running production factory
  if (!options?.queueFactory) {
    const envFile = path.resolve(rootDir, '.env');
    loadRootEnv(envFile);
  }

  let queue: IReplayQueue | null = null;
  try {
    logger.info(`Connecting to queue "${TARGET_BULL_QUEUE_NAME}"...`);
    queue = await queueFactory(TARGET_BULL_QUEUE_NAME, options?.redisUrl);

    // 4. Validate Queue Name
    if (queue.name !== TARGET_BULL_QUEUE_NAME) {
      const msg = `Queue identity mismatch: expected '${TARGET_BULL_QUEUE_NAME}', connected to '${queue.name}'.`;
      logger.error(msg);
      return { success: false, mode, jobId: TARGET_JOB_ID, retried: false, error: msg };
    }

    // 5. Retrieve and validate Job existence
    const job = await queue.getJob(TARGET_JOB_ID);
    if (!job) {
      const msg = `Target job '${TARGET_JOB_ID}' not found in queue '${TARGET_BULL_QUEUE_NAME}'.`;
      logger.error(msg);
      return { success: false, mode, jobId: TARGET_JOB_ID, retried: false, error: msg };
    }

    // 6. Validate Exact Identity Equality
    if (job.id !== TARGET_JOB_ID) {
      const msg = `Job ID mismatch: retrieved '${job.id}', expected '${TARGET_JOB_ID}'.`;
      logger.error(msg);
      return { success: false, mode, jobId: TARGET_JOB_ID, retried: false, error: msg };
    }

    if (job.data?.documentId !== TARGET_DOCUMENT_ID) {
      const msg = `Document ID mismatch in job payload: retrieved '${job.data?.documentId}', expected '${TARGET_DOCUMENT_ID}'.`;
      logger.error(msg);
      return { success: false, mode, jobId: TARGET_JOB_ID, retried: false, error: msg };
    }

    if (job.data?.workspaceId !== TARGET_WORKSPACE_ID) {
      const msg = `Workspace ID mismatch in job payload: retrieved '${job.data?.workspaceId}', expected '${TARGET_WORKSPACE_ID}'.`;
      logger.error(msg);
      return { success: false, mode, jobId: TARGET_JOB_ID, retried: false, error: msg };
    }

    // 7. Validate Job State
    const state = await job.getState();
    if (state !== 'failed') {
      const msg = `Job state validation failed: job is in '${state}' state. Recovery is strictly restricted to jobs in 'failed' state.`;
      logger.error(msg);
      return { success: false, mode, jobId: TARGET_JOB_ID, state, retried: false, error: msg };
    }

    // 8. DRY-RUN Execution Path
    if (mode === 'dry-run') {
      logger.info('========================================================================');
      logger.info('  DRY-RUN INSPECTION: TARGET JOB VALIDATED SUCCESSFULLY');
      logger.info('========================================================================');
      logger.info(`  Job ID:          ${job.id}`);
      logger.info(`  Document ID:      ${job.data?.documentId}`);
      logger.info(`  Workspace ID:     ${job.data?.workspaceId}`);
      logger.info(`  Queue Name:       ${queue.name}`);
      logger.info(`  Current State:    ${state}`);
      logger.info(`  Attempts Made:    ${job.attemptsMade}`);
      if (job.failedReason) {
        logger.info(`  Failed Reason:    ${sanitizeErrorMessage(job.failedReason)}`);
      }
      logger.info('------------------------------------------------------------------------');
      logger.info('  [DRY-RUN] No recovery action was executed.');
      logger.info('  BullMQ state, attemptsMade counter, and Redis keys were NOT mutated.');
      logger.info('========================================================================');

      return {
        success: true,
        mode: 'dry-run',
        jobId: TARGET_JOB_ID,
        state: 'failed',
        retried: false,
      };
    }

    // 9. EXECUTE Mode: Immediate Pre-Execution Revalidation (§Anti-Race)
    logger.info('Executing immediate pre-replay revalidation...');
    const revalState = await job.getState();
    if (revalState !== 'failed') {
      const msg = `Pre-execution revalidation failed: job transitioned from 'failed' to '${revalState}' immediately before replay. Aborting retry.`;
      logger.error(msg);
      return {
        success: false,
        mode: 'execute',
        jobId: TARGET_JOB_ID,
        state: revalState,
        retried: false,
        error: msg,
      };
    }

    // 10. Execute Atomic Single-Job Retry Operation
    logger.info(`Invoking job.retry('failed', { resetAttemptsMade: true }) on ${TARGET_JOB_ID}...`);
    try {
      await job.retry('failed', { resetAttemptsMade: true });
    } catch (retryErr: any) {
      const msg = `BullMQ retry operation failed: ${sanitizeErrorMessage(retryErr.message)}`;
      logger.error(msg);
      return {
        success: false,
        mode: 'execute',
        jobId: TARGET_JOB_ID,
        state: 'failed',
        retried: false,
        error: msg,
      };
    }

    logger.info('========================================================================');
    logger.info('  REPLAY EXECUTION SUCCESSFUL: JOB TRANSITIONED TO WAITING');
    logger.info('========================================================================');
    logger.info(`  Job ID:          ${TARGET_JOB_ID}`);
    logger.info(`  Target Queue:    ${queue.name}`);
    logger.info(`  Attempts Made:   Reset to 0 (Fresh 3-attempt exponential failure budget)`);
    logger.info(`  Next Step:       Launch local worker with -WorkspaceId ${TARGET_WORKSPACE_ID}`);
    logger.info('========================================================================');

    return {
      success: true,
      mode: 'execute',
      jobId: TARGET_JOB_ID,
      state: 'waiting',
      retried: true,
    };
  } catch (err: any) {
    const sanitized = sanitizeErrorMessage(err.message);
    logger.error(`Unexpected error during replay execution: ${sanitized}`);
    return {
      success: false,
      mode,
      jobId: TARGET_JOB_ID,
      retried: false,
      error: sanitized,
    };
  } finally {
    if (queue) {
      try {
        await queue.close();
      } catch (closeErr: any) {
        logger.warn(`Error closing queue connection: ${sanitizeErrorMessage(closeErr.message)}`);
      }
    }
  }
}

// Direct Execution Guard
const isDirectExecution =
  Boolean(process.argv[1]) &&
  (process.argv[1].endsWith('replay-failed-job.ts') ||
    process.argv[1].endsWith('replay-failed-job.js'));

if (isDirectExecution) {
  runReplayCli(process.argv.slice(2))
    .then((result) => {
      if (!result.success) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error('Fatal CLI Error:', sanitizeErrorMessage(err.message));
      process.exit(1);
    });
}
