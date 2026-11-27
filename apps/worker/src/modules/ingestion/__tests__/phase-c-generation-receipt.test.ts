import crypto from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Queue, Worker, UnrecoverableError } from 'bullmq';
import {
  getDocumentQueueName,
  parseRedisUrl,
  toBullQueueName,
  type ProcessDocumentJobPayload,
} from '@mindvault/shared';
import { prisma } from '../../../lib/prisma.js';
import { PrismaWorkerDatabaseService } from '../../../lib/db.js';
import {
  buildCanonicalIngestionOwner,
  buildTerminalFailureWhereSql,
} from '../../../lib/ingestion-lease.js';
import { WorkerService } from '../../../worker.js';
import { DocumentIngestionPipeline } from '../pipeline.js';
import { IngestionReconciliationService } from '../../../services/ingestion-reconciliation.service.js';

describe('Phase C — Audit C2 & Category B: Execution-Bound Generation Receipt & Live BullMQ Barriers', () => {
  const createdWorkspaces: string[] = [];
  const createdUsers: string[] = [];
  const queuesToClean: Queue<any>[] = [];
  const workersToClose: Worker<any>[] = [];
  const workerServicesToStop: WorkerService[] = [];

  let db: PrismaWorkerDatabaseService;
  let workspaceId: string;
  let userId: string;

  function makeRedisConn(role: 'producer' | 'consumer') {
    return parseRedisUrl(process.env.REDIS_URL || 'redis://localhost:6379', role);
  }

  function cloudQueueName(ws = workspaceId): string {
    return toBullQueueName(getDocumentQueueName(ws, 'cloud'));
  }

  async function seedProcessingDoc(opts: {
    id?: string;
    generation?: number;
    expired?: boolean;
    queueName?: string;
    attemptToken?: string;
    status?: 'PROCESSING' | 'QUEUED';
    routingEpoch?: number;
    intentToken?: string;
  }) {
    const id = opts.id || `doc-gen-${crypto.randomUUID().slice(0, 8)}`;
    const queueName = opts.queueName || cloudQueueName();
    const generation = opts.generation ?? 1;
    const owner = buildCanonicalIngestionOwner({
      workspaceId,
      queueName,
      jobId: `proc_${id}`,
    });
    const expiresAt = opts.expired
      ? new Date(Date.now() - 10_000).toISOString()
      : new Date(Date.now() + 90_000).toISOString();
    const nowIso = new Date().toISOString();

    await prisma.document.create({
      data: {
        id,
        workspaceId,
        uploadedById: userId,
        originalName: `${id}.txt`,
        mimeType: 'text/plain',
        extension: '.txt',
        sizeBytes: 64n,
        checksum: `chk-${id}-${Date.now()}`,
        storageKey: `${workspaceId}/${id}/doc.txt`,
        status: opts.status || 'PROCESSING',
        metadata: {
          capability: 'cloud',
          ingestionJobOwner: owner,
          ingestionLeaseGeneration: generation,
          ingestionAttemptToken: opts.attemptToken ?? `att-${generation}`,
          ingestionLeaseExpiresAt: expiresAt,
          ...(opts.routingEpoch && opts.intentToken
            ? {
                routingAuthority: {
                  capability: 'cloud',
                  queueName,
                  routingEpoch: opts.routingEpoch,
                  updatedAt: nowIso,
                },
                dispatchIntent: {
                  intentToken: opts.intentToken,
                  jobId: `proc_${id}`,
                  queueName,
                  createdAt: nowIso,
                  enqueuedAt: nowIso,
                },
              }
            : {}),
        } as any,
      },
    });

    return { id, queueName, owner, generation };
  }

  function createMockServices(overrideDb?: PrismaWorkerDatabaseService) {
    const mockGraphWorker = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      isOperational: () => true,
      isDegraded: () => false,
    } as any;
    const mockRecovery = { start: vi.fn(), stop: vi.fn().mockResolvedValue(undefined) } as any;
    const mockGraphRec = {
      executeStartupReconciliation: vi.fn().mockResolvedValue({ locked: true, reconciledCount: 0 }),
      start: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
    } as any;
    const mockHeartbeat = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      recordJobActivity: vi.fn(),
    } as any;
    const mockIngRec = { start: vi.fn(), stop: vi.fn().mockResolvedValue(undefined) } as any;

    return {
      mockGraphWorker,
      mockRecovery,
      mockGraphRec,
      mockHeartbeat,
      mockIngRec,
      dbToUse: overrideDb || db,
    };
  }

  beforeEach(async () => {
    db = new PrismaWorkerDatabaseService(prisma);

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    userId = `user-pc-gen-${suffix}`;
    workspaceId = `ws-pc-gen-${suffix}`;
    createdUsers.push(userId);
    createdWorkspaces.push(workspaceId);

    await prisma.user.create({
      data: {
        id: userId,
        email: `${userId}@example.com`,
        name: 'Phase C Gen Receipt Tester',
        passwordHash: 'hashed_pw',
      },
    });

    await prisma.workspace.create({
      data: {
        id: workspaceId,
        name: `Phase C Gen WS ${suffix}`,
        slug: workspaceId,
      },
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();

    for (const ws of workerServicesToStop.splice(0)) {
      await ws.stop('test-cleanup').catch(() => {});
    }
    for (const w of workersToClose.splice(0)) {
      await w.close(true).catch(() => {});
    }
    for (const q of queuesToClean.splice(0)) {
      await q.obliterate({ force: true }).catch(() => {});
      await q.close().catch(() => {});
    }

    if (workspaceId) {
      await prisma.documentChunk.deleteMany({ where: { workspaceId } }).catch(() => {});
      await prisma.document.deleteMany({ where: { workspaceId } }).catch(() => {});
    }
    for (const ws of createdWorkspaces.splice(0)) {
      await prisma.documentChunk.deleteMany({ where: { workspaceId: ws } }).catch(() => {});
      await prisma.document.deleteMany({ where: { workspaceId: ws } }).catch(() => {});
      await prisma.workspace.deleteMany({ where: { id: ws } }).catch(() => {});
    }
    for (const uid of createdUsers.splice(0)) {
      await prisma.user.deleteMany({ where: { id: uid } }).catch(() => {});
    }
  });

  it('G-T1 & G-T2: Captures execution generation receipt on thrown error via WeakMap across finally without mutating job or calling updateData()', async () => {
    const seeded = await seedProcessingDoc({ generation: 1, expired: true });

    const pipeline = {
      processDocument: vi.fn(async (_payload: ProcessDocumentJobPayload, opts: any) => {
        opts.jobContext.onLeaseClaimed(1, 'attempt-tok-1');
        throw new UnrecoverableError('Simulated parse failure at gen 1');
      }),
    } as unknown as DocumentIngestionPipeline;

    const mocks = createMockServices();
    const workerService = new WorkerService(
      pipeline,
      mocks.mockGraphWorker,
      mocks.mockRecovery,
      mocks.mockGraphRec,
      mocks.mockHeartbeat,
      mocks.dbToUse,
      mocks.mockIngRec,
    );

    const processor = (workerService as any).createProcessor(seeded.queueName);
    const updateDataSpy = vi.fn();
    const jobObj: any = {
      id: `proc_${seeded.id}`,
      queueName: seeded.queueName,
      attemptsMade: 1,
      opts: { attempts: 1 },
      data: {
        documentId: seeded.id,
        workspaceId,
        userId,
        capability: 'cloud',
      },
      updateData: updateDataSpy,
    };

    let thrownErr: any;
    try {
      await processor(jobObj);
    } catch (e) {
      thrownErr = e;
    }

    expect(thrownErr).toBeInstanceOf(Error);
    // Zero job property mutation & zero Redis updateData() mutation!
    expect(jobObj.__mindvault_claimed_generation).toBeUndefined();
    expect(updateDataSpy).not.toHaveBeenCalled();

    // Even long after processor + finally returned, error-bound WeakMap retains Gen 1 receipt
    const synced = await workerService.handleTerminalJobFailure(jobObj, seeded.queueName, thrownErr);
    expect(synced).toBe(true);

    const row = await prisma.document.findUnique({ where: { id: seeded.id } });
    expect(row?.status).toBe('FAILED');
  });

  it('G-T3: Dual-generation same-jobId receipts remain isolated on same WorkerService; mismatched receipt fields fail closed', async () => {
    const doc = await seedProcessingDoc({ generation: 2, expired: true });

    const mocks = createMockServices();
    const workerService = new WorkerService(
      undefined,
      mocks.mockGraphWorker,
      mocks.mockRecovery,
      mocks.mockGraphRec,
      mocks.mockHeartbeat,
      mocks.dbToUse,
      mocks.mockIngRec,
    );

    const errGen1 = new Error('Gen 1 delayed error');
    const errGen2 = new Error('Gen 2 error');

    // Bind both distinct error instances for the SAME jobId & WorkerService
    workerService.bindExecutionReceiptToError(errGen1, {
      documentId: doc.id,
      workspaceId,
      queueName: doc.queueName,
      jobId: `proc_${doc.id}`,
      generation: 1,
    });
    workerService.bindExecutionReceiptToError(errGen2, {
      documentId: doc.id,
      workspaceId,
      queueName: doc.queueName,
      jobId: `proc_${doc.id}`,
      generation: 2,
    });

    const jobStub: any = {
      id: `proc_${doc.id}`,
      attemptsMade: 1,
      opts: { attempts: 1 },
      data: { documentId: doc.id, workspaceId, capability: 'cloud' },
    };

    // Wrong queue/doc/workspace/jobId/generation receipt fails closed
    const badReceiptErr = new Error('Mismatched receipt');
    workerService.bindExecutionReceiptToError(badReceiptErr, {
      documentId: 'other-doc',
      workspaceId,
      queueName: doc.queueName,
      jobId: `proc_${doc.id}`,
      generation: 2,
    });
    expect(await workerService.handleTerminalJobFailure(jobStub, doc.queueName, badReceiptErr)).toBe(
      false,
    );

    // Delayed Gen 1 error cannot clobber DB at generation 2!
    expect(await workerService.handleTerminalJobFailure(jobStub, doc.queueName, errGen1)).toBe(
      false,
    );
    const afterGen1 = await prisma.document.findUnique({ where: { id: doc.id } });
    expect(afterGen1?.status).toBe('PROCESSING');

    // Matching Gen 2 error succeeds cleanly!
    expect(await workerService.handleTerminalJobFailure(jobStub, doc.queueName, errGen2)).toBe(
      true,
    );
    const afterGen2 = await prisma.document.findUnique({ where: { id: doc.id } });
    expect(afterGen2?.status).toBe('FAILED');
  });

  it('G-T4 & G-T5: Enforces mandatory expectedGeneration with NO Prisma.empty fallback', async () => {
    const seeded = await seedProcessingDoc({ generation: 4, expired: true });

    // Missing/negative/NaN expectedGeneration throws in buildTerminalFailureWhereSql & returns false in syncTerminalJobFailure
    for (const badGen of [undefined, null, -1, 1.5, NaN, '4'] as any[]) {
      expect(() =>
        buildTerminalFailureWhereSql({
          documentId: seeded.id,
          workspaceId,
          owner: seeded.owner,
          expectedGeneration: badGen,
        }),
      ).toThrow();

      expect(
        await db.syncTerminalJobFailure({
          documentId: seeded.id,
          workspaceId,
          owner: seeded.owner,
          sanitizedError: 'Missing generation must fail closed',
          expectedGeneration: badGen,
        }),
      ).toBe(false);
    }

    // Wrong generation (3 vs 4) fails closed
    expect(
      await db.syncTerminalJobFailure({
        documentId: seeded.id,
        workspaceId,
        owner: seeded.owner,
        sanitizedError: 'Wrong generation 3',
        expectedGeneration: 3,
      }),
    ).toBe(false);

    // Matching generation (4) succeeds
    expect(
      await db.syncTerminalJobFailure({
        documentId: seeded.id,
        workspaceId,
        owner: seeded.owner,
        sanitizedError: 'Exact generation 4',
        expectedGeneration: 4,
      }),
    ).toBe(true);
  });

  it('G-T6 & Category B3 (Real BullMQ Worker stalled exhaustion across workers): Fails closed without receipt & reconciler recovers cleanly', async () => {
    const docId = `doc-b3-${crypto.randomUUID().slice(0, 8)}`;
    const qName = cloudQueueName();
    const intentToken = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    await prisma.document.create({
      data: {
        id: docId,
        workspaceId,
        uploadedById: userId,
        originalName: 'stall-exhaust.txt',
        mimeType: 'text/plain',
        extension: '.txt',
        sizeBytes: 64n,
        checksum: `chk-${docId}`,
        storageKey: `${workspaceId}/${docId}/doc.txt`,
        status: 'QUEUED',
        metadata: {
          capability: 'cloud',
          routingAuthority: {
            capability: 'cloud',
            queueName: qName,
            routingEpoch: 1,
            updatedAt: nowIso,
          },
          dispatchIntent: {
            intentToken,
            jobId: `proc_${docId}`,
            queueName: qName,
            createdAt: nowIso,
            enqueuedAt: nowIso,
          },
        } as any,
      },
    });

    const q = new Queue<ProcessDocumentJobPayload>(qName, {
      connection: makeRedisConn('producer') as any,
    });
    queuesToClean.push(q);

    // Worker 1 claims Gen 1 in real PG with short 150ms lease TTL, then hangs forever (simulating crash/freeze)
    let w1ClaimedResolve: () => void = () => {};
    const w1ClaimedPromise = new Promise<void>((r) => (w1ClaimedResolve = r));
    let w1FreezeResolve: () => void = () => {};
    const w1FreezePromise = new Promise<void>((r) => (w1FreezeResolve = r));

    const w1 = new Worker<ProcessDocumentJobPayload>(
      qName,
      async (job) => {
        const claim = await db.claimDocumentIngestionAttempt({
          documentId: docId,
          workspaceId,
          owner: buildCanonicalIngestionOwner({
            workspaceId,
            queueName: qName,
            jobId: String(job.id),
          }),
          leaseTtlMs: 700,
          routingEpoch: job.data.routingEpoch,
          dispatchIntentToken: job.data.dispatchIntentToken,
        });
        expect(claim.kind).toBe('CLAIMED');
        w1ClaimedResolve();
        // Hang past BullMQ lockDuration without releasing lock
        await w1FreezePromise;
      },
      {
        connection: makeRedisConn('consumer') as any,
        lockDuration: 200,
        lockRenewTime: 60_000,
        stalledInterval: 80,
        maxStalledCount: 0,
      },
    );
    workersToClose.push(w1);

    // Worker 2 setup & stalled detection deferred until AFTER Worker 1 claims Gen 1
    // so w2 never races to pull and complete the initial job before w1 hangs.
    await w1.waitUntilReady();

    await q.add(
      'process-document',
      {
        documentId: docId,
        workspaceId,
        userId,
        capability: 'cloud',
        routingEpoch: 1,
        dispatchIntentToken: intentToken,
      },
      {
        jobId: `proc_${docId}`,
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: false,
      },
    );

    await w1ClaimedPromise;

    const mocks = createMockServices();
    const workerService2 = new WorkerService(
      undefined,
      mocks.mockGraphWorker,
      mocks.mockRecovery,
      mocks.mockGraphRec,
      mocks.mockHeartbeat,
      db,
      mocks.mockIngRec,
    );

    let w2FailedResolve: (v: { synced: boolean; err: Error }) => void = () => {};
    const w2FailedPromise = new Promise<{ synced: boolean; err: Error }>(
      (r) => (w2FailedResolve = r),
    );

    const w2 = new Worker<ProcessDocumentJobPayload>(
      qName,
      async () => {
        // Never called because maxStalledCount=0 exhausts stalled count directly in moveStalledJobsToWait
      },
      {
        connection: makeRedisConn('consumer') as any,
        lockDuration: 200,
        stalledInterval: 80,
        maxStalledCount: 0,
      },
    );
    workersToClose.push(w2);

    w2.on('failed', async (job, err) => {
      const synced = await workerService2.handleTerminalJobFailure(job, qName, err);
      w2FailedResolve({ synced, err });
    });

    // Wait for Worker 2 stalled detection to move job to failed with internal BullMQ UnrecoverableError
    const { synced, err } = await w2FailedPromise;
    expect(err.message.toLowerCase()).toContain('stalled');
    // Fails closed! Because BullMQ created internal UnrecoverableError without processor execution, no WeakMap receipt exists
    expect(synced).toBe(false);

    // Document remains PROCESSING (Gen 1) and was NOT blindly corrupted to FAILED
    const docDuring = await prisma.document.findUnique({ where: { id: docId } });
    expect(docDuring?.status).toBe('PROCESSING');
    expect((docDuring?.metadata as any).ingestionLeaseGeneration).toBe(1);

    // Release hung worker 1, close both workers so w2 doesn't consume the recovered job,
    // wait for short 700ms lease expiry, then reconciler cleanly recovers failed job
    w1FreezeResolve();
    await Promise.all([w1.close(true), w2.close(true)]);
    await new Promise((r) => setTimeout(r, 750));

    const reconciler = new IngestionReconciliationService(db, {
      workspaceIds: [workspaceId],
      uploadGraceMs: 0,
      queueFactory: () => q as any,
    });
    let sweep = await reconciler.executeSweep();
    for (let attempt = 0; attempt < 40 && !sweep.locked; attempt++) {
      await new Promise((r) => setTimeout(r, 25));
      sweep = await reconciler.executeSweep();
    }
    expect(sweep.locked).toBe(true);
    expect(sweep.recoveredProcessingCount).toBe(1);

    const docAfter = await prisma.document.findUnique({ where: { id: docId } });
    expect(docAfter?.status).toBe('QUEUED');
    expect((docAfter?.metadata as any).reconciliationCount).toBe(1);
    const recoveredJob = await q.getJob(`proc_${docId}`);
    expect(recoveredJob).toBeTruthy();
    expect(await recoveredJob!.getState()).toBe('waiting');
  });

  it('Category B1 & B2 (Live BullMQ Worker barrier): Delayed Gen 1 vs active Gen 2 same jobId AND Attempt 2 pre-claim crash both fail closed', async () => {
    const docId = `doc-b12-${crypto.randomUUID().slice(0, 8)}`;
    const qName = cloudQueueName();
    const intentToken = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    await prisma.document.create({
      data: {
        id: docId,
        workspaceId,
        uploadedById: userId,
        originalName: 'live-barrier.txt',
        mimeType: 'text/plain',
        extension: '.txt',
        sizeBytes: 64n,
        checksum: `chk-${docId}`,
        storageKey: `${workspaceId}/${docId}/doc.txt`,
        status: 'QUEUED',
        metadata: {
          capability: 'cloud',
          routingAuthority: {
            capability: 'cloud',
            queueName: qName,
            routingEpoch: 1,
            updatedAt: nowIso,
          },
          dispatchIntent: {
            intentToken,
            jobId: `proc_${docId}`,
            queueName: qName,
            createdAt: nowIso,
            enqueuedAt: nowIso,
          },
        } as any,
      },
    });

    const q = new Queue<ProcessDocumentJobPayload>(qName, {
      connection: makeRedisConn('producer') as any,
    });
    queuesToClean.push(q);

    let attemptNum = 0;
    let releaseGen1SyncBarrier: () => void = () => {};
    const gen1SyncBarrier = new Promise<void>((r) => (releaseGen1SyncBarrier = r));
    let gen1EnteredSyncResolve: () => void = () => {};
    const gen1EnteredSync = new Promise<void>((r) => (gen1EnteredSyncResolve = r));
    let attempt2FinishedResolve: () => void = () => {};
    const attempt2Finished = new Promise<void>((r) => (attempt2FinishedResolve = r));

    const wrappedDb = new PrismaWorkerDatabaseService(prisma);
    const origSync = wrappedDb.syncTerminalJobFailure.bind(wrappedDb);
    const syncResults: Array<{ expectedGen: number; synced: boolean }> = [];
    vi.spyOn(wrappedDb, 'syncTerminalJobFailure').mockImplementation(async (params) => {
      if (params.expectedGeneration === 1) {
        gen1EnteredSyncResolve();
        await gen1SyncBarrier; // Hold Gen 1 failure listener behind barrier while Gen 2 runs!
      }
      const res = await origSync(params);
      syncResults.push({ expectedGen: params.expectedGeneration, synced: res });
      return res;
    });

    const mocks = createMockServices(wrappedDb);
    const workerService = new WorkerService(
      undefined,
      mocks.mockGraphWorker,
      mocks.mockRecovery,
      mocks.mockGraphRec,
      mocks.mockHeartbeat,
      wrappedDb,
      mocks.mockIngRec,
    );

    const w = new Worker<ProcessDocumentJobPayload>(
      qName,
      async (job) => {
        attemptNum += 1;
        const jobIdStr = String(job.id);
        if (attemptNum === 1) {
          const claim = await wrappedDb.claimDocumentIngestionAttempt({
            documentId: docId,
            workspaceId,
            owner: buildCanonicalIngestionOwner({ workspaceId, queueName: qName, jobId: jobIdStr }),
            leaseTtlMs: 120,
            routingEpoch: job.data.routingEpoch,
            dispatchIntentToken: job.data.dispatchIntentToken,
          });
          expect(claim.kind).toBe('CLAIMED');
          if (claim.kind !== 'CLAIMED') throw new Error('Expected CLAIMED');
          const err1 = new UnrecoverableError('Gen 1 processing crash');
          workerService.bindExecutionReceiptToError(err1, {
            documentId: docId,
            workspaceId,
            queueName: qName,
            jobId: jobIdStr,
            generation: claim.lease.leaseGeneration, // 1
          });
          throw err1;
        }

        if (attemptNum === 2) {
          // B1: Reclaim SAME jobId at Generation 2 with active long lease!
          const claim2 = await wrappedDb.claimDocumentIngestionAttempt({
            documentId: docId,
            workspaceId,
            owner: buildCanonicalIngestionOwner({ workspaceId, queueName: qName, jobId: jobIdStr }),
            leaseTtlMs: 90_000,
            routingEpoch: job.data.routingEpoch,
            dispatchIntentToken: job.data.dispatchIntentToken,
          });
          expect(claim2.kind).toBe('CLAIMED');
          if (claim2.kind !== 'CLAIMED') throw new Error('Expected CLAIMED Gen 2');
          expect(claim2.lease.leaseGeneration).toBe(2);
          attempt2FinishedResolve();
          return { ok: true };
        }

        // B2: Attempt 3 crashes BEFORE calling claimDocumentIngestionAttempt (no receipt bound)
        throw new UnrecoverableError('Attempt 3 crashed before claim');
      },
      { connection: makeRedisConn('consumer') as any },
    );
    workersToClose.push(w);

    let b2HandleResult: boolean | null = null;
    let b2Resolve: () => void = () => {};
    const b2Done = new Promise<void>((r) => (b2Resolve = r));
    let failedCount = 0;

    w.on('failed', async (job, err) => {
      failedCount += 1;
      const synced = await workerService.handleTerminalJobFailure(job, qName, err);
      if (failedCount === 2) {
        b2HandleResult = synced;
        b2Resolve();
      }
    });

    await q.add(
      'process-document',
      {
        documentId: docId,
        workspaceId,
        userId,
        capability: 'cloud',
        routingEpoch: 1,
        dispatchIntentToken: intentToken,
      },
      { jobId: `proc_${docId}`, attempts: 1, removeOnComplete: true, removeOnFail: false },
    );

    // Wait for Attempt 1 to pause in delayed failed listener, and let Attempt 1's 120ms lease expire
    await gen1EnteredSync;
    await new Promise((r) => setTimeout(r, 150));

    // Re-add SAME jobId -> claims Gen 2 in real BullMQ Worker!
    const failedJob1 = await q.getJob(`proc_${docId}`);
    await failedJob1!.retry('failed', { resetAttemptsMade: true, resetAttemptsStarted: true });
    await attempt2Finished;

    // Release delayed Gen 1 listener NOW while Gen 2 holds active lease
    releaseGen1SyncBarrier();
    await new Promise((r) => setTimeout(r, 100));

    // Gen 1 listener ran CAS with expectedGeneration=1 -> MUST return false and leave Gen 2 PROCESSING!
    expect(syncResults.some((s) => s.expectedGen === 1 && s.synced === false)).toBe(true);
    const docGen2 = await prisma.document.findUnique({ where: { id: docId } });
    expect(docGen2?.status).toBe('PROCESSING');
    expect((docGen2?.metadata as any).ingestionLeaseGeneration).toBe(2);

    // B2: Enqueue Attempt 3 with SAME jobId, which throws BEFORE claiming -> fails closed without calling DB!
    await q.add(
      'process-document',
      {
        documentId: docId,
        workspaceId,
        userId,
        capability: 'cloud',
        routingEpoch: 1,
        dispatchIntentToken: intentToken,
      },
      { jobId: `proc_${docId}`, attempts: 1, removeOnComplete: true, removeOnFail: false },
    );
    await b2Done;
    expect(b2HandleResult).toBe(false);

    const docAfterB2 = await prisma.document.findUnique({ where: { id: docId } });
    expect(docAfterB2?.status).toBe('PROCESSING');
    expect((docAfterB2?.metadata as any).ingestionLeaseGeneration).toBe(2);
  });
});
