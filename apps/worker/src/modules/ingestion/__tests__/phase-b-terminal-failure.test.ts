import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UnrecoverableError } from 'bullmq';
import {
  toBullQueueName,
  getDocumentQueueName,
  type IngestionJobOwner,
  type ProcessDocumentJobPayload,
} from '@mindvault/shared';
import {
  isTerminalBullMQJobFailure,
  WorkerService,
} from '../../../worker.js';
import {
  PrismaWorkerDatabaseService,
} from '../../../lib/db.js';
import {
  buildCanonicalIngestionOwner,
  buildTerminalFailureWhereSql,
  type IngestionLeaseHandle,
} from '../../../lib/ingestion-lease.js';
import { prisma } from '../../../lib/prisma.js';
import {
  DuplicateActiveLeaseCapError,
  QueueLockLostError,
} from '../errors.js';

describe('Phase B — Terminal Failure Synchronization & Durable Reconciliation', () => {
  const testWorkspaceId = 'ws-phase-b-test';
  const testUserId = 'user-phase-b-test';
  let dbService: PrismaWorkerDatabaseService;

  beforeEach(async () => {
    dbService = new PrismaWorkerDatabaseService(prisma);

    // Seed test user and workspace if not present
    await prisma.user.upsert({
      where: { id: testUserId },
      update: {},
      create: {
        id: testUserId,
        email: 'phase-b-worker@example.com',
        name: 'Phase B Worker Tester',
        passwordHash: 'dummy_hash',
      },
    });

    await prisma.workspace.upsert({
      where: { id: testWorkspaceId },
      update: {},
      create: {
        id: testWorkspaceId,
        name: 'Phase B Test Workspace',
        slug: 'phase-b-test-workspace',
      },
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    // Clean up test documents created in test workspace
    try {
      await prisma.documentChunk.deleteMany({
        where: { workspaceId: testWorkspaceId },
      });
      await prisma.document.deleteMany({
        where: { workspaceId: testWorkspaceId },
      });
    } catch {
      // Ignore cleanup error
    }
  });

  // =========================================================================
  // Section 1: Terminal Event Detection Unit Tests (§3 & §7)
  // =========================================================================
  describe('Terminal Failure Detection (isTerminalBullMQJobFailure)', () => {
    it('1. Returns false for intermediate retry attempts (Attempt 1 of 3)', () => {
      const job: any = { attemptsMade: 1, opts: { attempts: 3 } };
      const err = new Error('Transient network error');
      expect(isTerminalBullMQJobFailure(job, err)).toBe(false);
    });

    it('2. Returns false for intermediate retry attempts (Attempt 2 of 3)', () => {
      const job: any = { attemptsMade: 2, opts: { attempts: 3 } };
      const err = new Error('Transient rate limit error');
      expect(isTerminalBullMQJobFailure(job, err)).toBe(false);
    });

    it('3. Returns true on final attempt exhaustion (Attempt 3 of 3)', () => {
      const job: any = { attemptsMade: 3, opts: { attempts: 3 } };
      const err = new Error('Persistent failure');
      expect(isTerminalBullMQJobFailure(job, err)).toBe(true);
    });

    it('4. Defaults to 1 attempt when opts.attempts is omitted, marking attempt 1 terminal', () => {
      const job: any = { attemptsMade: 1, opts: {} };
      const err = new Error('Error on default job');
      expect(isTerminalBullMQJobFailure(job, err)).toBe(true);
    });

    it('5. Marks attempt 1 terminal when opts.attempts is explicitly 1', () => {
      const job: any = { attemptsMade: 1, opts: { attempts: 1 } };
      const err = new Error('Error on single-attempt job');
      expect(isTerminalBullMQJobFailure(job, err)).toBe(true);
    });

    it('6. Marks attempt 1 terminal immediately when error is UnrecoverableError', () => {
      const job: any = { attemptsMade: 1, opts: { attempts: 3 } };
      const err = new UnrecoverableError('Corrupt file header');
      expect(isTerminalBullMQJobFailure(job, err)).toBe(true);
    });

    it('7. Marks attempt 1 terminal immediately when error has isRetryable === false', () => {
      const job: any = { attemptsMade: 1, opts: { attempts: 3 } };
      const err: any = new Error('Unsupported mime type');
      err.isRetryable = false;
      expect(isTerminalBullMQJobFailure(job, err)).toBe(true);
    });

    it('8. Marks attempt 1 terminal immediately when error name is UnrecoverableError', () => {
      const job: any = { attemptsMade: 1, opts: { attempts: 3 } };
      const err: any = new Error('Stalled limit exceeded');
      err.name = 'UnrecoverableError';
      expect(isTerminalBullMQJobFailure(job, err)).toBe(true);
    });

    it('9. Returns false safely when job is undefined (missing job instance)', () => {
      expect(isTerminalBullMQJobFailure(undefined, new Error('Orphan error'))).toBe(false);
    });
  });

  // =========================================================================
  // Section 2: Deterministic Same-ID Generation Race Regression Test (§6)
  // =========================================================================
  describe('Deterministic Same-ID Generation Race Regression Test', () => {
    it('10. Prevents delayed Generation 1 terminal failure from corrupting active Generation 2 of same BullMQ job', async () => {
      const documentId = `doc-race-${Date.now()}`;
      const jobId = `proc_${documentId}`;
      const rawQueueName = getDocumentQueueName(testWorkspaceId, 'cloud');
      const queueName = toBullQueueName(rawQueueName);
      const canonicalOwner: IngestionJobOwner = {
        workspaceId: testWorkspaceId,
        queueName,
        jobId,
      };

      // 1. Create document in PROCESSING owned by Job J under Generation 1 with an expired lease
      await prisma.document.create({
        data: {
          id: documentId,
          workspaceId: testWorkspaceId,
          uploadedById: testUserId,
          originalName: 'race-test.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 100n,
          checksum: `chk-race-${Date.now()}`,
          storageKey: `test/${documentId}.txt`,
          status: 'PROCESSING',
          metadata: {
            processingStage: 'EXTRACTING',
            ingestionJobOwner: canonicalOwner,
            ingestionLeaseGeneration: 1,
            ingestionAttemptToken: 'token-gen-1',
            ingestionLeaseExpiresAt: new Date(Date.now() - 10_000).toISOString(), // Expired 10s ago
          } as any,
        },
      });

      // 2. Setup Barrier: A delayed listener for Generation 1 is paused behind a Promise barrier
      let releaseGen1Barrier: () => void = () => {};
      const barrierPromise = new Promise<void>((resolve) => {
        releaseGen1Barrier = resolve;
      });

      const delayedGen1FailureTask = async () => {
        await barrierPromise; // Wait until Generation 2 is active
        return await dbService.syncTerminalJobFailure({
          documentId,
          workspaceId: testWorkspaceId,
          owner: canonicalOwner,
          sanitizedError: 'Generation 1 stalled limit exceeded',
          expectedGeneration: 1, // Gen 1 execution context
        });
      };

      const gen1Promise = delayedGen1FailureTask();

      // 3. Retry / Reclaim: Same BullMQ job ID is retried and claims Generation 2 under the same owner
      const claimResult = await dbService.claimDocumentIngestionAttempt({
        documentId,
        workspaceId: testWorkspaceId,
        owner: canonicalOwner,
        leaseTtlMs: 90_000,
      });

      expect(claimResult.kind).toBe('CLAIMED');
      if (claimResult.kind !== 'CLAIMED') throw new Error('Expected CLAIMED for Gen 2');
      expect(claimResult.lease.leaseGeneration).toBe(2);

      // Verify Generation 2 in DB is active with unexpired lease
      const docGen2 = await prisma.document.findUnique({ where: { id: documentId } });
      expect(docGen2?.status).toBe('PROCESSING');
      const gen2Meta = docGen2?.metadata as any;
      expect(gen2Meta.ingestionLeaseGeneration).toBe(2);
      expect(new Date(gen2Meta.ingestionLeaseExpiresAt).getTime()).toBeGreaterThan(Date.now());

      // 4. Resume the delayed Generation 1 terminal failure operation
      releaseGen1Barrier();
      const gen1SyncResult = await gen1Promise;

      // 5. Assert: Gen 1 failure CAS returned false (updated 0 rows)
      expect(gen1SyncResult).toBe(false);

      // 6. Assert: Document remains PROCESSING under Generation 2 with lease intact
      const docAfterGen1Listener = await prisma.document.findUnique({ where: { id: documentId } });
      expect(docAfterGen1Listener?.status).toBe('PROCESSING');
      const metaAfter = docAfterGen1Listener?.metadata as any;
      expect(metaAfter.ingestionLeaseGeneration).toBe(2);
      expect(metaAfter.ingestionAttemptToken).toBe(claimResult.lease.attemptToken);
      expect(new Date(metaAfter.ingestionLeaseExpiresAt).getTime()).toBeGreaterThan(Date.now());

      // 7. Verify Proof of Regression against vulnerable CAS:
      // An owner-only CAS lacking active lease exclusion would have incorrectly succeeded
      const vulnerableOwnerOnlyRows = await prisma.$executeRaw`
        UPDATE "documents"
        SET "status" = 'FAILED'::"DocumentStatus"
        WHERE "id" = ${documentId}
          AND "workspaceId" = ${testWorkspaceId}
          AND "status" = 'PROCESSING'::"DocumentStatus"
          AND ("metadata"->'ingestionJobOwner') = ${JSON.stringify(canonicalOwner)}::jsonb
          -- Missing active lease exclusion and generation fence!
      `;
      // Vulnerable query updates 1 row because status and owner match!
      expect(Number(vulnerableOwnerOnlyRows)).toBe(1);

      // But our production syncTerminalJobFailure strictly returned false!
    });
  });

  // =========================================================================
  // Section 3: Owner & Lifecycle Fencing Tests (§5 & §7)
  // =========================================================================
  describe('Owner & Lifecycle Database CAS Fencing (syncTerminalJobFailure)', () => {
    it('11. Successfully synchronizes expired lease under matching owner to FAILED', async () => {
      const documentId = `doc-exp-${Date.now()}`;
      const owner: IngestionJobOwner = {
        workspaceId: testWorkspaceId,
        queueName: 'bull:document-processing:ws-phase-b-test:cloud',
        jobId: `proc_${documentId}`,
      };

      await prisma.document.create({
        data: {
          id: documentId,
          workspaceId: testWorkspaceId,
          uploadedById: testUserId,
          originalName: 'expired.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 50n,
          checksum: `chk-${Date.now()}`,
          storageKey: `test/${documentId}.txt`,
          status: 'PROCESSING',
          metadata: {
            processingStage: 'EXTRACTING',
            ingestionJobOwner: owner,
            ingestionLeaseGeneration: 1,
            ingestionAttemptToken: 'tok-1',
            ingestionLeaseExpiresAt: new Date(Date.now() - 5000).toISOString(), // Expired
          } as any,
        },
      });

      const synchronized = await dbService.syncTerminalJobFailure({
        documentId,
        workspaceId: testWorkspaceId,
        owner,
        sanitizedError: 'Stalled job limit exceeded',
        expectedGeneration: 1,
      });

      expect(synchronized).toBe(true);

      const doc = await prisma.document.findUnique({ where: { id: documentId } });
      expect(doc?.status).toBe('FAILED');
      expect(doc?.errorMessage).toBe('Stalled job limit exceeded');
      const meta = doc?.metadata as any;
      expect(meta.processingStage).toBe('FAILED');
      expect(meta.ingestionAttemptToken).toBeUndefined();
      expect(meta.ingestionLeaseExpiresAt).toBeUndefined();
    });

    it('12. Successfully synchronizes released lease (null lease expiry) to FAILED', async () => {
      const documentId = `doc-released-${Date.now()}`;
      const owner: IngestionJobOwner = {
        workspaceId: testWorkspaceId,
        queueName: 'bull:document-processing:ws-phase-b-test:cloud',
        jobId: `proc_${documentId}`,
      };

      await prisma.document.create({
        data: {
          id: documentId,
          workspaceId: testWorkspaceId,
          uploadedById: testUserId,
          originalName: 'released.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 50n,
          checksum: `chk-${Date.now()}`,
          storageKey: `test/${documentId}.txt`,
          status: 'PROCESSING',
          metadata: {
            processingStage: 'PROCESSING_PAUSED_LOCK_LOST',
            ingestionJobOwner: owner,
            ingestionLeaseGeneration: 1,
            // Null lease expiry and stripped attempt token after Policy B release
          } as any,
        },
      });

      const synchronized = await dbService.syncTerminalJobFailure({
        documentId,
        workspaceId: testWorkspaceId,
        owner,
        sanitizedError: 'BullMQ lock lost (lockRenewalFailed)',
        expectedGeneration: 1,
      });

      expect(synchronized).toBe(true);

      const doc = await prisma.document.findUnique({ where: { id: documentId } });
      expect(doc?.status).toBe('FAILED');
      expect(doc?.errorMessage).toContain('lock lost');
    });

    it('13. Refuses synchronization when active lease has unexpired TTL (active lease exclusion)', async () => {
      const documentId = `doc-active-${Date.now()}`;
      const owner: IngestionJobOwner = {
        workspaceId: testWorkspaceId,
        queueName: 'bull:document-processing:ws-phase-b-test:cloud',
        jobId: `proc_${documentId}`,
      };

      await prisma.document.create({
        data: {
          id: documentId,
          workspaceId: testWorkspaceId,
          uploadedById: testUserId,
          originalName: 'active.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 50n,
          checksum: `chk-${Date.now()}`,
          storageKey: `test/${documentId}.txt`,
          status: 'PROCESSING',
          metadata: {
            processingStage: 'EMBEDDING',
            ingestionJobOwner: owner,
            ingestionLeaseGeneration: 1,
            ingestionAttemptToken: 'active-tok',
            ingestionLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(), // 60s active TTL remaining
          } as any,
        },
      });

      const synchronized = await dbService.syncTerminalJobFailure({
        documentId,
        workspaceId: testWorkspaceId,
        owner,
        sanitizedError: 'Attempted premature failure sync',
        expectedGeneration: 1,
      });

      expect(synchronized).toBe(false);

      const doc = await prisma.document.findUnique({ where: { id: documentId } });
      expect(doc?.status).toBe('PROCESSING'); // Untouched
    });

    it('14. Refuses synchronization when workspaceId does not match (workspace isolation)', async () => {
      const documentId = `doc-ws-iso-${Date.now()}`;
      const owner: IngestionJobOwner = {
        workspaceId: testWorkspaceId,
        queueName: 'bull:document-processing:ws-phase-b-test:cloud',
        jobId: `proc_${documentId}`,
      };

      await prisma.document.create({
        data: {
          id: documentId,
          workspaceId: testWorkspaceId,
          uploadedById: testUserId,
          originalName: 'iso.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 50n,
          checksum: `chk-${Date.now()}`,
          storageKey: `test/${documentId}.txt`,
          status: 'PROCESSING',
          metadata: {
            ingestionJobOwner: owner,
            ingestionLeaseGeneration: 1,
            ingestionLeaseExpiresAt: new Date(Date.now() - 1000).toISOString(),
          } as any,
        },
      });

      const synchronized = await dbService.syncTerminalJobFailure({
        documentId,
        workspaceId: 'wrong-workspace-id',
        owner: { ...owner, workspaceId: 'wrong-workspace-id' },
        sanitizedError: 'Cross-tenant failure',
        expectedGeneration: 1,
      });

      expect(synchronized).toBe(false);
      const doc = await prisma.document.findUnique({ where: { id: documentId } });
      expect(doc?.status).toBe('PROCESSING');
    });

    it('15. Refuses synchronization when queue owner does not match', async () => {
      const documentId = `doc-q-iso-${Date.now()}`;
      const actualOwner: IngestionJobOwner = {
        workspaceId: testWorkspaceId,
        queueName: 'bull:document-processing:ws-phase-b-test:local',
        jobId: `proc_${documentId}`,
      };

      await prisma.document.create({
        data: {
          id: documentId,
          workspaceId: testWorkspaceId,
          uploadedById: testUserId,
          originalName: 'q-iso.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 50n,
          checksum: `chk-${Date.now()}`,
          storageKey: `test/${documentId}.txt`,
          status: 'PROCESSING',
          metadata: {
            ingestionJobOwner: actualOwner,
            ingestionLeaseGeneration: 1,
            ingestionLeaseExpiresAt: new Date(Date.now() - 1000).toISOString(),
          } as any,
        },
      });

      const wrongOwner: IngestionJobOwner = {
        workspaceId: testWorkspaceId,
        queueName: 'bull:document-processing:ws-phase-b-test:cloud', // Wrong queue
        jobId: `proc_${documentId}`,
      };

      const synchronized = await dbService.syncTerminalJobFailure({
        documentId,
        workspaceId: testWorkspaceId,
        owner: wrongOwner,
        sanitizedError: 'Queue mismatch failure',
        expectedGeneration: 1,
      });

      expect(synchronized).toBe(false);
      const doc = await prisma.document.findUnique({ where: { id: documentId } });
      expect(doc?.status).toBe('PROCESSING');
    });

    it('16. Refuses synchronization when jobId does not match', async () => {
      const documentId = `doc-job-iso-${Date.now()}`;
      const actualOwner: IngestionJobOwner = {
        workspaceId: testWorkspaceId,
        queueName: 'bull:document-processing:ws-phase-b-test:cloud',
        jobId: 'job-real-123',
      };

      await prisma.document.create({
        data: {
          id: documentId,
          workspaceId: testWorkspaceId,
          uploadedById: testUserId,
          originalName: 'job-iso.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 50n,
          checksum: `chk-${Date.now()}`,
          storageKey: `test/${documentId}.txt`,
          status: 'PROCESSING',
          metadata: {
            ingestionJobOwner: actualOwner,
            ingestionLeaseGeneration: 1,
            ingestionLeaseExpiresAt: new Date(Date.now() - 1000).toISOString(),
          } as any,
        },
      });

      const wrongOwner: IngestionJobOwner = {
        ...actualOwner,
        jobId: 'job-stray-999',
      };

      const synchronized = await dbService.syncTerminalJobFailure({
        documentId,
        workspaceId: testWorkspaceId,
        owner: wrongOwner,
        sanitizedError: 'Job ID mismatch failure',
        expectedGeneration: 1,
      });

      expect(synchronized).toBe(false);
      const doc = await prisma.document.findUnique({ where: { id: documentId } });
      expect(doc?.status).toBe('PROCESSING');
    });

    it('17. Refuses synchronization when document is already COMPLETED', async () => {
      const documentId = `doc-completed-${Date.now()}`;
      const owner: IngestionJobOwner = {
        workspaceId: testWorkspaceId,
        queueName: 'bull:document-processing:ws-phase-b-test:cloud',
        jobId: `proc_${documentId}`,
      };

      await prisma.document.create({
        data: {
          id: documentId,
          workspaceId: testWorkspaceId,
          uploadedById: testUserId,
          originalName: 'comp.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 50n,
          checksum: `chk-${Date.now()}`,
          storageKey: `test/${documentId}.txt`,
          status: 'COMPLETED',
          metadata: {
            processingStage: 'COMPLETED',
            ingestionJobOwner: owner,
            ingestionLeaseGeneration: 1,
          } as any,
        },
      });

      const synchronized = await dbService.syncTerminalJobFailure({
        documentId,
        workspaceId: testWorkspaceId,
        owner,
        sanitizedError: 'Delayed terminal error',
        expectedGeneration: 1,
      });

      expect(synchronized).toBe(false);
      const doc = await prisma.document.findUnique({ where: { id: documentId } });
      expect(doc?.status).toBe('COMPLETED');
    });

    it('18. Refuses synchronization when document is DELETING', async () => {
      const documentId = `doc-deleting-${Date.now()}`;
      const owner: IngestionJobOwner = {
        workspaceId: testWorkspaceId,
        queueName: 'bull:document-processing:ws-phase-b-test:cloud',
        jobId: `proc_${documentId}`,
      };

      await prisma.document.create({
        data: {
          id: documentId,
          workspaceId: testWorkspaceId,
          uploadedById: testUserId,
          originalName: 'del.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 50n,
          checksum: `chk-${Date.now()}`,
          storageKey: `test/${documentId}.txt`,
          status: 'DELETING',
          metadata: {
            ingestionJobOwner: owner,
            ingestionLeaseGeneration: 1,
          } as any,
        },
      });

      const synchronized = await dbService.syncTerminalJobFailure({
        documentId,
        workspaceId: testWorkspaceId,
        owner,
        sanitizedError: 'Failed during deletion',
        expectedGeneration: 1,
      });

      expect(synchronized).toBe(false);
      const doc = await prisma.document.findUnique({ where: { id: documentId } });
      expect(doc?.status).toBe('DELETING');
    });

    it('19. Operation is idempotent on duplicate terminal failure calls', async () => {
      const documentId = `doc-idemp-${Date.now()}`;
      const owner: IngestionJobOwner = {
        workspaceId: testWorkspaceId,
        queueName: 'bull:document-processing:ws-phase-b-test:cloud',
        jobId: `proc_${documentId}`,
      };

      await prisma.document.create({
        data: {
          id: documentId,
          workspaceId: testWorkspaceId,
          uploadedById: testUserId,
          originalName: 'idemp.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 50n,
          checksum: `chk-${Date.now()}`,
          storageKey: `test/${documentId}.txt`,
          status: 'PROCESSING',
          metadata: {
            ingestionJobOwner: owner,
            ingestionLeaseGeneration: 1,
            ingestionLeaseExpiresAt: new Date(Date.now() - 1000).toISOString(),
          } as any,
        },
      });

      // First call succeeds
      const call1 = await dbService.syncTerminalJobFailure({
        documentId,
        workspaceId: testWorkspaceId,
        owner,
        sanitizedError: 'Duplicate failure test',
        expectedGeneration: 1,
      });
      expect(call1).toBe(true);

      // Second identical call is a safe no-op
      const call2 = await dbService.syncTerminalJobFailure({
        documentId,
        workspaceId: testWorkspaceId,
        owner,
        sanitizedError: 'Duplicate failure test',
        expectedGeneration: 1,
      });
      expect(call2).toBe(false);
    });

    it('20. DuplicateActiveLeaseCapError from a competing owner does not terminate active owner document', async () => {
      const documentId = `doc-compete-${Date.now()}`;
      const legitimateOwner: IngestionJobOwner = {
        workspaceId: testWorkspaceId,
        queueName: 'bull:document-processing:ws-phase-b-test:cloud',
        jobId: 'job-legitimate',
      };

      // Document is currently held by legitimate owner with active lease
      await prisma.document.create({
        data: {
          id: documentId,
          workspaceId: testWorkspaceId,
          uploadedById: testUserId,
          originalName: 'compete.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 50n,
          checksum: `chk-${Date.now()}`,
          storageKey: `test/${documentId}.txt`,
          status: 'PROCESSING',
          metadata: {
            ingestionJobOwner: legitimateOwner,
            ingestionLeaseGeneration: 1,
            ingestionAttemptToken: 'legit-token',
            ingestionLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
          } as any,
        },
      });

      // Competing duplicate job B fails with DuplicateActiveLeaseCapError
      const competingJobOwner: IngestionJobOwner = {
        workspaceId: testWorkspaceId,
        queueName: 'bull:document-processing:ws-phase-b-test:cloud',
        jobId: 'job-duplicate-b',
      };

      const syncResult = await dbService.syncTerminalJobFailure({
        documentId,
        workspaceId: testWorkspaceId,
        owner: competingJobOwner,
        sanitizedError: 'DuplicateActiveLeaseCapError: exceeded different-owner deferral cap',
        expectedGeneration: 1,
      });

      expect(syncResult).toBe(false);

      const doc = await prisma.document.findUnique({ where: { id: documentId } });
      expect(doc?.status).toBe('PROCESSING');
      const meta = doc?.metadata as any;
      expect(meta.ingestionJobOwner.jobId).toBe('job-legitimate');
      expect(meta.ingestionAttemptToken).toBe('legit-token');
    });

    it('21. Fences out generation mismatch when expected generation is provided', async () => {
      const documentId = `doc-gen-mismatch-${Date.now()}`;
      const owner: IngestionJobOwner = {
        workspaceId: testWorkspaceId,
        queueName: 'bull:document-processing:ws-phase-b-test:cloud',
        jobId: `proc_${documentId}`,
      };

      await prisma.document.create({
        data: {
          id: documentId,
          workspaceId: testWorkspaceId,
          uploadedById: testUserId,
          originalName: 'gen-mismatch.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 50n,
          checksum: `chk-${Date.now()}`,
          storageKey: `test/${documentId}.txt`,
          status: 'PROCESSING',
          metadata: {
            ingestionJobOwner: owner,
            ingestionLeaseGeneration: 5,
            ingestionLeaseExpiresAt: new Date(Date.now() - 1000).toISOString(),
          } as any,
        },
      });

      // Stale attempt thinking it was generation 4 tries to synchronize
      const syncResult = await dbService.syncTerminalJobFailure({
        documentId,
        workspaceId: testWorkspaceId,
        owner,
        sanitizedError: 'Stale attempt generation 4 error',
        expectedGeneration: 4,
      });

      expect(syncResult).toBe(false);

      // But when matching generation 5 is provided, it succeeds
      const matchingSyncResult = await dbService.syncTerminalJobFailure({
        documentId,
        workspaceId: testWorkspaceId,
        owner,
        sanitizedError: 'Legitimate generation 5 error',
        expectedGeneration: 5,
      });

      expect(matchingSyncResult).toBe(true);
    });
  });

  // =========================================================================
  // Section 4: Worker handleTerminalJobFailure Integration & Rerouting Tests (§4 & §7)
  // =========================================================================
  describe('Worker handleTerminalJobFailure Integration', () => {
    it('22. Safely handles missing/invalid job payload IDs without DB mutation', async () => {
      const workerService = new WorkerService(undefined, undefined, undefined, undefined, undefined, dbService);

      // Missing job
      expect(
        await workerService.handleTerminalJobFailure(undefined, 'test-q', new Error('fail')),
      ).toBe(false);

      // Missing documentId
      const badJob1: any = {
        id: '123',
        attemptsMade: 1,
        opts: { attempts: 1 },
        data: { workspaceId: testWorkspaceId },
      };
      expect(
        await workerService.handleTerminalJobFailure(badJob1, 'test-q', new Error('fail')),
      ).toBe(false);

      // Missing workspaceId
      const badJob2: any = {
        id: '123',
        attemptsMade: 1,
        opts: { attempts: 1 },
        data: { documentId: 'doc-1' },
      };
      expect(
        await workerService.handleTerminalJobFailure(badJob2, 'test-q', new Error('fail')),
      ).toBe(false);
    });

    it('23. Ignores intermediate failure in worker handler (attempt 1 of 3)', async () => {
      const workerService = new WorkerService(undefined, undefined, undefined, undefined, undefined, dbService);
      const documentId = `doc-inter-${Date.now()}`;

      const job: any = {
        id: `proc_${documentId}`,
        attemptsMade: 1,
        opts: { attempts: 3 },
        data: {
          documentId,
          workspaceId: testWorkspaceId,
        },
      };

      const result = await workerService.handleTerminalJobFailure(
        job,
        'document-processing:ws-phase-b-test:cloud',
        new Error('Temporary 503 error'),
      );

      expect(result).toBe(false);
    });

    it('24. Rerouting: Cloud source job failing before acquiring ownership cannot mark document FAILED', async () => {
      const workerService = new WorkerService(undefined, undefined, undefined, undefined, undefined, dbService);
      const documentId = `doc-reroute-iso-${Date.now()}`;

      // Document is in QUEUED state in PostgreSQL (cloud worker reroutes without claiming DB lease)
      await prisma.document.create({
        data: {
          id: documentId,
          workspaceId: testWorkspaceId,
          uploadedById: testUserId,
          originalName: 'reroute.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 50n,
          checksum: `chk-${Date.now()}`,
          storageKey: `test/${documentId}.txt`,
          status: 'QUEUED',
          metadata: {},
        },
      });

      // Cloud job fails on target queue enqueue error
      const cloudJob: any = {
        id: `proc_${documentId}`,
        attemptsMade: 1,
        opts: { attempts: 1 },
        data: {
          documentId,
          workspaceId: testWorkspaceId,
          capability: 'cloud',
          requiresLocal: true,
        },
      };

      const result = await workerService.handleTerminalJobFailure(
        cloudJob,
        `document-processing:${testWorkspaceId}:cloud`,
        new Error('Failed to connect to local target queue'),
      );

      // Fails closed because status is QUEUED and owner is not the cloud worker
      expect(result).toBe(false);
      const doc = await prisma.document.findUnique({ where: { id: documentId } });
      expect(doc?.status).toBe('QUEUED');
    });

    it('25. Rerouting: Local target job failing under matching local ownership synchronizes FAILED', async () => {
      const workerService = new WorkerService(undefined, undefined, undefined, undefined, undefined, dbService);
      const documentId = `doc-local-target-${Date.now()}`;
      const localQueueName = `document-processing:${testWorkspaceId}:local`;

      const localOwner: IngestionJobOwner = {
        workspaceId: testWorkspaceId,
        queueName: toBullQueueName(localQueueName),
        jobId: `proc_${documentId}`,
      };

      // Document was claimed by local worker
      await prisma.document.create({
        data: {
          id: documentId,
          workspaceId: testWorkspaceId,
          uploadedById: testUserId,
          originalName: 'local.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 50n,
          checksum: `chk-${Date.now()}`,
          storageKey: `test/${documentId}.txt`,
          status: 'PROCESSING',
          metadata: {
            processingStage: 'EXTRACTING',
            ingestionJobOwner: localOwner,
            ingestionLeaseGeneration: 1,
            ingestionLeaseExpiresAt: new Date(Date.now() - 5000).toISOString(),
          } as any,
        },
      });

      const localJob: any = {
        id: `proc_${documentId}`,
        attemptsMade: 3,
        opts: { attempts: 3 },
        data: {
          documentId,
          workspaceId: testWorkspaceId,
          capability: 'local',
          requiresLocal: true,
        },
      };

      const localErr = new Error('Local OCR engine crashed');
      workerService.bindExecutionReceiptToError(localErr, {
        documentId,
        workspaceId: testWorkspaceId,
        queueName: toBullQueueName(localQueueName),
        jobId: `proc_${documentId}`,
        generation: 1,
      });

      const result = await workerService.handleTerminalJobFailure(
        localJob,
        localQueueName,
        localErr,
      );

      expect(result).toBe(true);
      const doc = await prisma.document.findUnique({ where: { id: documentId } });
      expect(doc?.status).toBe('FAILED');
      expect(doc?.errorMessage).toBe('Local OCR engine crashed');
    });
  });
});
