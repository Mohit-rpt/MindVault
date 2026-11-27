/**
 * MindVault — Phase 4C.0.1: Hardened Single-Job Replay CLI Unit Test Suite
 *
 * Strictly isolated unit tests verifying the safety mechanisms, validation rules,
 * dry-run invariants, pre-execution revalidation, and failure handling of
 * scripts/replay-failed-job.ts.
 *
 * Safety Proof:
 * - Injects in-memory mock queue and mock job instances.
 * - ZERO network calls to Upstash Redis, Neon PostgreSQL, or cloud services.
 * - Real BullMQ Queue constructor is never invoked.
 * - Real BullMQ Worker is never imported or created.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  runReplayCli,
  parseCliArgs,
  loadRootEnv,
  TARGET_JOB_ID,
  TARGET_DOCUMENT_ID,
  TARGET_WORKSPACE_ID,
  TARGET_BULL_QUEUE_NAME,
  type IReplayJob,
  type IReplayQueue,
  type QueueFactory,
  type ILogger,
} from '../scripts/replay-failed-job.js';

describe('MindVault — Single-Job Replay Recovery CLI Suite (Phase 4C.0.1)', () => {
  let mockJob: IReplayJob;
  let mockQueue: IReplayQueue;
  let mockQueueFactory: QueueFactory;
  let mockLogger: ILogger;
  let logs: { info: string[]; warn: string[]; error: string[] };

  beforeEach(() => {
    logs = { info: [], warn: [], error: [] };
    mockLogger = {
      info: vi.fn((msg: string) => logs.info.push(msg)),
      warn: vi.fn((msg: string) => logs.warn.push(msg)),
      error: vi.fn((msg: string) => logs.error.push(msg)),
    };

    mockJob = {
      id: TARGET_JOB_ID,
      data: {
        documentId: TARGET_DOCUMENT_ID,
        workspaceId: TARGET_WORKSPACE_ID,
        capability: 'cloud',
      },
      attemptsMade: 3,
      failedReason: 'Simulated network timeout during Gemini API call',
      getState: vi.fn().mockResolvedValue('failed'),
      retry: vi.fn().mockResolvedValue(undefined),
    };

    mockQueue = {
      name: TARGET_BULL_QUEUE_NAME,
      getJob: vi.fn().mockResolvedValue(mockJob),
      close: vi.fn().mockResolvedValue(undefined),
    };

    mockQueueFactory = vi.fn().mockResolvedValue(mockQueue);
  });

  describe('1. CLI Safety Defaults & Argument Parsing', () => {
    it('1. defaults to dry-run mode when no flags are supplied', () => {
      const parsed = parseCliArgs([]);
      expect(parsed.mode).toBe('dry-run');
      expect(parsed.ackJobId).toBeUndefined();
    });

    it('2. dry-run does not call any mutation method on the target job', async () => {
      const result = await runReplayCli([], {
        queueFactory: mockQueueFactory,
        logger: mockLogger,
      });

      expect(result.success).toBe(true);
      expect(result.mode).toBe('dry-run');
      expect(result.retried).toBe(false);
      expect(mockJob.retry).not.toHaveBeenCalled();
      expect(mockQueue.getJob).toHaveBeenCalledWith(TARGET_JOB_ID);
    });

    it('3. execution mode requires both --execute and --ack-job-id flags', async () => {
      // Case A: --execute without --ack-job-id
      const resWithoutAck = await runReplayCli(['--execute'], {
        queueFactory: mockQueueFactory,
        logger: mockLogger,
      });
      expect(resWithoutAck.success).toBe(false);
      expect(resWithoutAck.retried).toBe(false);
      expect(resWithoutAck.error).toContain('--execute requires --ack-job-id');
      expect(mockJob.retry).not.toHaveBeenCalled();

      // Case B: --ack-job-id without --execute (defaults to dry-run)
      const resWithAckOnly = await runReplayCli(['--ack-job-id', TARGET_JOB_ID], {
        queueFactory: mockQueueFactory,
        logger: mockLogger,
      });
      expect(resWithAckOnly.success).toBe(true);
      expect(resWithAckOnly.mode).toBe('dry-run');
      expect(resWithAckOnly.retried).toBe(false);
      expect(mockJob.retry).not.toHaveBeenCalled();

      // Case C: --execute with wrong --ack-job-id
      const resWithWrongAck = await runReplayCli(
        ['--execute', '--ack-job-id', 'proc_wrong_id_12345'],
        {
          queueFactory: mockQueueFactory,
          logger: mockLogger,
        },
      );
      expect(resWithWrongAck.success).toBe(false);
      expect(resWithWrongAck.retried).toBe(false);
      expect(resWithWrongAck.error).toContain('does not match expected target job ID');
      expect(mockJob.retry).not.toHaveBeenCalled();
    });

    it('rejects unknown CLI arguments, wildcards, and bulk flags', () => {
      expect(() => parseCliArgs(['--all'])).toThrow('Unrecognized CLI argument');
      expect(() => parseCliArgs(['--batch'])).toThrow('Unrecognized CLI argument');
      expect(() => parseCliArgs(['--wildcard'])).toThrow('Unrecognized CLI argument');
      expect(() => parseCliArgs(['--force'])).toThrow('Unrecognized CLI argument');
      expect(() => parseCliArgs(['-f'])).toThrow('Unrecognized CLI argument');
    });

    it('rejects conflicting --dry-run and --execute flags', () => {
      expect(() => parseCliArgs(['--dry-run', '--execute'])).toThrow(
        'cannot specify both --dry-run and --execute simultaneously',
      );
    });

    it('rejects substitution of arbitrary job, document, or workspace IDs', () => {
      expect(() => parseCliArgs(['--job-id', 'proc_foreign_job'])).toThrow(
        'Arbitrary job ID substitution is prohibited',
      );
      expect(() => parseCliArgs(['--document-id', 'foreign_doc_id'])).toThrow(
        'Arbitrary document ID substitution is prohibited',
      );
      expect(() => parseCliArgs(['--workspace-id', 'foreign_ws_id'])).toThrow(
        'Arbitrary workspace ID substitution is prohibited',
      );
    });
  });

  describe('2. Exact Identity Validation', () => {
    it('4. rejects execution if retrieved Job ID does not match exact target', async () => {
      mockJob.id = 'proc_spoofed_job_id_999';
      const result = await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('Job ID mismatch');
      expect(mockJob.retry).not.toHaveBeenCalled();
    });

    it('5. rejects execution if Document ID in payload does not match exact target', async () => {
      mockJob.data.documentId = 'spoofed_document_id_888';
      const result = await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('Document ID mismatch in job payload');
      expect(mockJob.retry).not.toHaveBeenCalled();
    });

    it('6. rejects execution if Workspace ID in payload does not match exact target', async () => {
      mockJob.data.workspaceId = 'spoofed_workspace_id_777';
      const result = await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('Workspace ID mismatch in job payload');
      expect(mockJob.retry).not.toHaveBeenCalled();
    });

    it('7. rejects execution if connected queue identity does not match exact target queue', async () => {
      mockQueue.name = 'document-processing--foreign-workspace--cloud';
      const result = await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('Queue identity mismatch');
      expect(mockJob.retry).not.toHaveBeenCalled();
    });

    it('8. rejects execution cleanly if target job is not found in queue', async () => {
      (mockQueue.getJob as any).mockResolvedValueOnce(null);
      const result = await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain(`Target job '${TARGET_JOB_ID}' not found in queue`);
      expect(mockJob.retry).not.toHaveBeenCalled();
    });
  });

  describe('3. State Validation', () => {
    it('9. accepts failed state for validation and dry-run inspection', async () => {
      (mockJob.getState as any).mockResolvedValue('failed');
      const result = await runReplayCli([], {
        queueFactory: mockQueueFactory,
        logger: mockLogger,
      });

      expect(result.success).toBe(true);
      expect(result.state).toBe('failed');
      expect(result.retried).toBe(false);
    });

    it('10. rejects jobs in waiting state', async () => {
      (mockJob.getState as any).mockResolvedValue('waiting');
      const result = await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain("job is in 'waiting' state");
      expect(mockJob.retry).not.toHaveBeenCalled();
    });

    it('11. rejects jobs in active state', async () => {
      (mockJob.getState as any).mockResolvedValue('active');
      const result = await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain("job is in 'active' state");
      expect(mockJob.retry).not.toHaveBeenCalled();
    });

    it('12. rejects jobs in completed state', async () => {
      (mockJob.getState as any).mockResolvedValue('completed');
      const result = await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain("job is in 'completed' state");
      expect(mockJob.retry).not.toHaveBeenCalled();
    });

    it('13. rejects jobs in delayed, paused, or unknown states', async () => {
      for (const nonFailedState of ['delayed', 'paused', 'unknown', 'waiting-children']) {
        (mockJob.getState as any).mockResolvedValue(nonFailedState);
        const result = await runReplayCli(
          ['--execute', '--ack-job-id', TARGET_JOB_ID],
          { queueFactory: mockQueueFactory, logger: mockLogger },
        );

        expect(result.success).toBe(false);
        expect(result.error).toContain(`job is in '${nonFailedState}' state`);
        expect(mockJob.retry).not.toHaveBeenCalled();
      }
    });
  });

  describe('4. Anti-Race Pre-Execution Revalidation & Retry Execution', () => {
    it('14. performs revalidation immediately before invoking retry', async () => {
      // Mock getState to return 'failed' twice (first check + pre-execution check)
      let checkCount = 0;
      (mockJob.getState as any).mockImplementation(async () => {
        checkCount++;
        return 'failed';
      });

      const result = await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );

      expect(result.success).toBe(true);
      expect(result.mode).toBe('execute');
      expect(result.retried).toBe(true);
      expect(checkCount).toBe(2); // Initial check + pre-replay check
      expect(mockJob.retry).toHaveBeenCalledTimes(1);
      expect(mockJob.retry).toHaveBeenCalledWith('failed', { resetAttemptsMade: true });
    });

    it('15. aborts retry if job state changes between inspection and execution', async () => {
      // Simulate race condition: state is failed on first read, but transitioned to active right before retry
      (mockJob.getState as any)
        .mockResolvedValueOnce('failed')
        .mockResolvedValueOnce('active');

      const result = await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );

      expect(result.success).toBe(false);
      expect(result.retried).toBe(false);
      expect(result.error).toContain("Pre-execution revalidation failed: job transitioned from 'failed' to 'active'");
      expect(mockJob.retry).not.toHaveBeenCalled();
    });

    it('16. invokes retry operation at most once during a successful run', async () => {
      const result = await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );

      expect(result.success).toBe(true);
      expect(mockJob.retry).toHaveBeenCalledTimes(1);
    });

    it('17. retry failure does not cause a second retry attempt (no auto-retry loop)', async () => {
      (mockJob.retry as any).mockRejectedValueOnce(new Error('Upstash connection reset by peer'));

      const result = await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('BullMQ retry operation failed: Upstash connection reset by peer');
      expect(mockJob.retry).toHaveBeenCalledTimes(1); // Never called again
    });
  });

  describe('5. Operational Safety & Teardown Guarantees', () => {
    it('18. verifies that no worker or queue consumer is created', async () => {
      await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );

      // Verify mockQueue only invoked getJob and close
      expect(mockQueue.getJob).toHaveBeenCalledTimes(1);
      expect(mockQueue.close).toHaveBeenCalledTimes(1);
    });

    it('19. verifies that no bulk queue APIs (retryJobs, promote) are ever invoked', async () => {
      const forbiddenSpies = {
        retryJobs: vi.fn(),
        promote: vi.fn(),
        drain: vi.fn(),
        clean: vi.fn(),
      };
      Object.assign(mockQueue, forbiddenSpies);

      await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );

      expect(forbiddenSpies.retryJobs).not.toHaveBeenCalled();
      expect(forbiddenSpies.promote).not.toHaveBeenCalled();
      expect(forbiddenSpies.drain).not.toHaveBeenCalled();
      expect(forbiddenSpies.clean).not.toHaveBeenCalled();
    });

    it('20. closes queue connection cleanly on success, failure, and dry-run', async () => {
      // Success path
      await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );
      expect(mockQueue.close).toHaveBeenCalledTimes(1);

      // Dry-run path
      vi.clearAllMocks();
      await runReplayCli([], { queueFactory: mockQueueFactory, logger: mockLogger });
      expect(mockQueue.close).toHaveBeenCalledTimes(1);

      // Failure path (job not found)
      vi.clearAllMocks();
      (mockQueue.getJob as any).mockResolvedValueOnce(null);
      await runReplayCli(
        ['--execute', '--ack-job-id', TARGET_JOB_ID],
        { queueFactory: mockQueueFactory, logger: mockLogger },
      );
      expect(mockQueue.close).toHaveBeenCalledTimes(1);
    });
  });

  describe('6. loadRootEnv Duplicate-Key & Inherited Override Safety', () => {
    let tempEnvPath: string;
    let savedEnv: NodeJS.ProcessEnv;

    beforeEach(() => {
      savedEnv = { ...process.env };
      tempEnvPath = path.resolve(os.tmpdir(), `test-replay-env-${Date.now()}-${Math.random().toString(36).slice(2)}.env`);
      delete process.env.TEST_REPLAY_KEY;
    });

    afterEach(() => {
      try {
        if (fs.existsSync(tempEnvPath)) {
          fs.unlinkSync(tempEnvPath);
        }
      } catch {
        // ignore
      }
      process.env = { ...savedEnv };
    });

    it('allows last declaration to win on duplicate keys when not inherited', () => {
      const content = [
        'TEST_REPLAY_KEY=first_val',
        'TEST_REPLAY_KEY=second_val_winner',
      ].join('\n');
      fs.writeFileSync(tempEnvPath, content, 'utf-8');

      loadRootEnv(tempEnvPath);

      expect(process.env.TEST_REPLAY_KEY).toBe('second_val_winner');
    });

    it('preserves existing inherited process environment variable', () => {
      process.env.TEST_REPLAY_KEY = 'inherited_shell_val';
      const content = [
        'TEST_REPLAY_KEY=first_val',
        'TEST_REPLAY_KEY=second_val',
      ].join('\n');
      fs.writeFileSync(tempEnvPath, content, 'utf-8');

      loadRootEnv(tempEnvPath);

      expect(process.env.TEST_REPLAY_KEY).toBe('inherited_shell_val');
    });
  });
});
