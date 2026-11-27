import crypto from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Queue, Worker } from 'bullmq';
import {
  DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
  getDocumentQueueName,
  parseRedisUrl,
  safeEnsureJobEnqueued,
  toBullQueueName,
  type ProcessDocumentJobPayload,
} from '@mindvault/shared';
import { prisma } from '../../lib/prisma.js';
import { PrismaWorkerDatabaseService } from '../../lib/db.js';
import { buildCanonicalIngestionOwner } from '../../lib/ingestion-lease.js';
import { IngestionReconciliationService } from '../ingestion-reconciliation.service.js';

describe('Phase C — Audit D/Cat A, C, D & Case D E2E: Periodic Ingestion Reconciler', () => {
  const createdWorkspaces: string[] = [];
  const createdUsers: string[] = [];
  const queuesToClean: Queue<any>[] = [];

  let db: PrismaWorkerDatabaseService;
  let workspaceId: string;
  let userId: string;

  function makeRedisConn(role: 'producer' | 'consumer' = 'producer') {
    return parseRedisUrl(process.env.REDIS_URL || 'redis://localhost:6379', role);
  }

  function cloudQueueName(ws = workspaceId): string {
    return toBullQueueName(getDocumentQueueName(ws, 'cloud'));
  }

  async function executeSweepUntilLocked(reconciler: IngestionReconciliationService) {
    let res = await reconciler.executeSweep();
    for (let i = 0; i < 60 && !res.locked; i++) {
      await new Promise((r) => setTimeout(r, 25));
      res = await reconciler.executeSweep();
    }
    return res;
  }

  async function clearWorkspaceAndStaleTestDocs() {
    // Ensure isolated FIFO testing against our test workspace rows only by cleaning any stale test docs if needed,
    // while keeping strict workspaceId scoping on all test assertions.
    if (workspaceId) {
      await prisma.documentChunk.deleteMany({ where: { workspaceId } }).catch(() => {});
      await prisma.document.deleteMany({ where: { workspaceId } }).catch(() => {});
    }
  }

  beforeEach(async () => {
    db = new PrismaWorkerDatabaseService(prisma);

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    userId = `user-pc-rec-${suffix}`;
    workspaceId = `ws-pc-rec-${suffix}`;
    createdUsers.push(userId);
    createdWorkspaces.push(workspaceId);

    await prisma.user.create({
      data: {
        id: userId,
        email: `${userId}@example.com`,
        name: 'Phase C Reconciler Tester',
        passwordHash: 'hashed_pw',
      },
    });

    await prisma.workspace.create({
      data: {
        id: workspaceId,
        name: `Phase C Rec WS ${suffix}`,
        slug: workspaceId,
      },
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const q of queuesToClean.splice(0)) {
      await q.obliterate({ force: true }).catch(() => {});
      await q.close().catch(() => {});
    }

    await clearWorkspaceAndStaleTestDocs();
    for (const ws of createdWorkspaces.splice(0)) {
      await prisma.documentChunk.deleteMany({ where: { workspaceId: ws } }).catch(() => {});
      await prisma.document.deleteMany({ where: { workspaceId: ws } }).catch(() => {});
      await prisma.workspace.deleteMany({ where: { id: ws } }).catch(() => {});
    }
    for (const uid of createdUsers.splice(0)) {
      await prisma.user.deleteMany({ where: { id: uid } }).catch(() => {});
    }
  });

  describe('Category A: PG 16+ Poisoned JSONB SQL Immunity & Live Heartbeat Exclusion', () => {
    it('PG 16+ pg_input_is_valid safe casting survives poisoned JSONB metadata values without SQL cast errors', async () => {
      await expect(db.assertPostgresVersion16Plus()).resolves.toBeGreaterThanOrEqual(160000);

      const qName = cloudQueueName();
      const poisonDocs = [
        {
          id: `doc-poison-1-${Date.now()}`,
          metadata: {
            capability: 'cloud',
            reconciliationCount: 'not-a-number',
            ingestionLeaseGeneration: '99999999999999999999999999999',
            ingestionLeaseExpiresAt: 'infinity',
            lastReconciledAt: 'infinity',
            reconcilerClaim: { expiresAt: 'now' },
            routingAuthority: 'scalar-corrupt',
          },
        },
        {
          id: `doc-poison-2-${Date.now()}`,
          metadata: {
            capability: 'cloud',
            reconciliationCount: -5,
            ingestionLeaseGeneration: true,
            ingestionLeaseExpiresAt: '2026-02-30T00:00:00Z', // Invalid calendar date!
            lastReconciledAt: 'epoch',
            reconcilerClaim: { expiresAt: 'not-a-timestamp' },
            routingAuthority: { queueName: qName, routingEpoch: '999999999999999999999999999' },
          },
        },
      ];

      for (const pd of poisonDocs) {
        await prisma.document.create({
          data: {
            id: pd.id,
            workspaceId,
            uploadedById: userId,
            originalName: `${pd.id}.txt`,
            mimeType: 'text/plain',
            extension: '.txt',
            sizeBytes: 32n,
            checksum: `chk-${pd.id}`,
            storageKey: `${workspaceId}/${pd.id}/doc.txt`,
            status: 'PROCESSING',
            metadata: pd.metadata as any,
          },
        });
      }

      const q = new Queue<ProcessDocumentJobPayload>(qName, {
        connection: makeRedisConn() as any,
      });
      queuesToClean.push(q);

      const reconciler = new IngestionReconciliationService(db, {
        workspaceIds: [workspaceId],
        uploadGraceMs: 0,
        batchSize: 50,
        queueFactory: () => q as any,
      });

      const sweep = await executeSweepUntilLocked(reconciler);
      expect(sweep.errors).toEqual([]);
      expect(sweep.claimedCount).toBeGreaterThanOrEqual(2);
      expect(sweep.recoveredProcessingCount).toBeGreaterThanOrEqual(2);

      // Both poisoned docs cleanly recovered to QUEUED with valid epoch & generation reset/intact
      for (const pd of poisonDocs) {
        const after = await prisma.document.findUnique({ where: { id: pd.id } });
        expect(after?.status).toBe('QUEUED');
        expect((after?.metadata as any).reconciliationCount).toBe(1);
        expect((after?.metadata as any).reconcilerClaim).toBeUndefined();
      }
    });

    it('Live worker lease heartbeat renewal during Phase B blocks failReconciliationCeiling via EXPIRED_LEASE_WHERE_SQL', async () => {
      const qName = cloudQueueName();
      const docId = `doc-hb-race-${crypto.randomUUID().slice(0, 8)}`;
      const owner = buildCanonicalIngestionOwner({
        workspaceId,
        queueName: qName,
        jobId: `proc_${docId}`,
      });
      const attemptToken = 'hb-active-tok';
      const intentToken = crypto.randomUUID();
      const nowIso = new Date().toISOString();

      // Seed PROCESSING at ceiling=3, expired lease at sweep start
      await prisma.document.create({
        data: {
          id: docId,
          workspaceId,
          uploadedById: userId,
          originalName: 'hb-race.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 32n,
          checksum: `chk-${docId}`,
          storageKey: `${workspaceId}/${docId}/doc.txt`,
          status: 'PROCESSING',
          metadata: {
            capability: 'cloud',
            reconciliationCount: 3,
            ingestionJobOwner: owner,
            ingestionLeaseGeneration: 2,
            ingestionAttemptToken: attemptToken,
            ingestionLeaseExpiresAt: new Date(Date.now() - 5000).toISOString(),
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
        connection: makeRedisConn() as any,
      });
      queuesToClean.push(q);

      // Just before Phase B inspects/fails ceiling, live worker renews its lease heartbeat in PG!
      const reconciler = new IngestionReconciliationService(db, {
        workspaceIds: [workspaceId],
        uploadGraceMs: 0,
        batchSize: 50,
        queueFactory: () => q as any,
        onBeforeCandidateInspect: async (cand) => {
          if (cand.id === docId) {
            await prisma.$executeRaw`
              UPDATE "documents"
              SET "metadata" = jsonb_set(
                "metadata",
                '{ingestionLeaseExpiresAt}',
                to_jsonb(${new Date(Date.now() + 90_000).toISOString()}::text),
                true
              )
              WHERE "id" = ${docId};
            `;
          }
        },
      });

      const sweep = await executeSweepUntilLocked(reconciler);
      expect(sweep.ceilingFailedCount).toBe(0);

      // Also verify direct DB CAS failReconciliationCeiling returns false when lease is active!
      const directFail = await db.failReconciliationCeiling({
        documentId: docId,
        workspaceId,
        sweepToken: 'fake-token',
        observedStatus: 'PROCESSING',
        observedGeneration: 2,
        observedAttemptToken: attemptToken,
        observedOwner: owner,
        observedIntentToken: intentToken,
        observedEpoch: 1,
      });
      expect(directFail).toBe(false);

      const after = await prisma.document.findUnique({ where: { id: docId } });
      expect(after?.status).toBe('PROCESSING');
      expect((after?.metadata as any).ingestionAttemptToken).toBe(attemptToken);
    });
  });

  describe('Category C: Real Redis Lua State-Conditional Replacement & Concurrent Conflict Fence', () => {
    it('Removes real Redis completed job, failed job, and unlisted unknown orphan hash atomically before re-adding & verifying', async () => {
      const qName = cloudQueueName();
      const q = new Queue<ProcessDocumentJobPayload>(qName, {
        connection: makeRedisConn() as any,
      });
      queuesToClean.push(q);
      await q.waitUntilReady();
      const client = await (q as any).getBackend().connection.client;

      // Drive jobs into real completed and failed states through a genuine BullMQ Worker
      const docCompleted = `doc-c-comp-${Date.now()}`;
      const jobIdComp = `proc_${docCompleted}`;
      const docFailed = `doc-c-fail-${Date.now()}`;
      const jobIdFail = `proc_${docFailed}`;
      const docRace = `doc-c-race-${Date.now()}`;
      const jobIdRace = `proc_${docRace}`;
      const staleTok = crypto.randomUUID();
      const freshTokComp = crypto.randomUUID();
      const freshTokFail = crypto.randomUUID();

      let compDone!: () => void;
      const compPromise = new Promise<void>((r) => (compDone = r));
      let failDone!: () => void;
      const failPromise = new Promise<void>((r) => (failDone = r));
      let raceFailDone!: () => void;
      const raceFailPromise = new Promise<void>((r) => (raceFailDone = r));

      const helperWorker = new Worker<ProcessDocumentJobPayload>(
        qName,
        async (job) => {
          if (job.id === jobIdComp) return { completed: true };
          throw new Error('forced real failed state');
        },
        { connection: makeRedisConn('consumer') as any },
      );
      helperWorker.on('completed', (job) => {
        if (job.id === jobIdComp) compDone();
      });
      helperWorker.on('failed', (job) => {
        if (job?.id === jobIdFail) failDone();
        if (job?.id === jobIdRace) raceFailDone();
      });

      await q.add(
        'process-document',
        {
          documentId: docCompleted,
          workspaceId,
          userId,
          capability: 'cloud',
          dispatchIntentToken: staleTok,
          routingEpoch: 1,
        },
        { jobId: jobIdComp, attempts: 1, removeOnComplete: false },
      );
      await q.add(
        'process-document',
        {
          documentId: docFailed,
          workspaceId,
          userId,
          capability: 'cloud',
          dispatchIntentToken: staleTok,
          routingEpoch: 1,
        },
        { jobId: jobIdFail, attempts: 1, removeOnFail: false },
      );
      await q.add(
        'process-document',
        {
          documentId: docRace,
          workspaceId,
          userId,
          capability: 'cloud',
          dispatchIntentToken: staleTok,
          routingEpoch: 1,
        },
        { jobId: jobIdRace, attempts: 1, removeOnFail: false },
      );

      await Promise.all([compPromise, failPromise, raceFailPromise]);
      await helperWorker.close(true);

      expect(await (await q.getJob(jobIdComp))!.getState()).toBe('completed');
      expect(await (await q.getJob(jobIdFail))!.getState()).toBe('failed');
      expect(await (await q.getJob(jobIdRace))!.getState()).toBe('failed');

      const resComp = await safeEnsureJobEnqueued({
        queue: q as any,
        jobName: 'process-document',
        jobId: jobIdComp,
        payload: {
          documentId: docCompleted,
          workspaceId,
          userId,
          capability: 'cloud',
          dispatchIntentToken: freshTokComp,
          routingEpoch: 2,
        },
        jobOptions: DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
      });
      expect(resComp.runnable).toBe(true);
      expect(resComp.matchesIntent).toBe(true);
      expect(resComp.action).toBe('replaced_finished');
      expect((await q.getJob(jobIdComp))?.data.dispatchIntentToken).toBe(freshTokComp);

      const resFail = await safeEnsureJobEnqueued({
        queue: q as any,
        jobName: 'process-document',
        jobId: jobIdFail,
        payload: {
          documentId: docFailed,
          workspaceId,
          userId,
          capability: 'cloud',
          dispatchIntentToken: freshTokFail,
          routingEpoch: 2,
        },
        jobOptions: DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
      });
      expect(resFail.runnable).toBe(true);
      expect(resFail.matchesIntent).toBe(true);
      expect(resFail.action).toBe('replaced_finished');
      expect(await (await q.getJob(jobIdFail))!.getState()).toBe('waiting');

      // 3. Unlisted 'unknown' orphan BullMQ hash key in Redis (present hash with no list/zset membership)
      const docOrphan = `doc-c-orphan-${Date.now()}`;
      const jobIdOrphan = `proc_${docOrphan}`;
      const freshTokOrphan = crypto.randomUUID();
      await client.hset(q.toKey(jobIdOrphan), {
        name: 'process-document',
        data: JSON.stringify({
          documentId: docOrphan,
          workspaceId,
          userId,
          capability: 'cloud',
        }),
        opts: '{}',
        timestamp: String(Date.now()),
      });
      const orphanJob = await q.getJob(jobIdOrphan);
      expect(orphanJob).toBeTruthy();
      expect(await orphanJob!.getState()).toBe('unknown');

      const resOrphan = await safeEnsureJobEnqueued({
        queue: q as any,
        jobName: 'process-document',
        jobId: jobIdOrphan,
        payload: {
          documentId: docOrphan,
          workspaceId,
          userId,
          capability: 'cloud',
          dispatchIntentToken: freshTokOrphan,
          routingEpoch: 1,
        },
        jobOptions: DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
      });
      expect(resOrphan.runnable).toBe(true);
      expect(resOrphan.matchesIntent).toBe(true);
      expect(resOrphan.action).toBe('removed_orphan_and_added');

      // 4. Concurrent T_concurrent winning between remove & add -> refuses overwrite & detects concurrent_state_conflict!
      const reconcilerTok = crypto.randomUUID();
      const concurrentTok = crypto.randomUUID();

      const resRace = await safeEnsureJobEnqueued({
        queue: q as any,
        jobName: 'process-document',
        jobId: jobIdRace,
        payload: {
          documentId: docRace,
          workspaceId,
          userId,
          capability: 'cloud',
          dispatchIntentToken: reconcilerTok,
          routingEpoch: 2,
        },
        jobOptions: DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
        betweenRemoveAndAddHook: async () => {
          // Competing producer wins Redis add before reconciler's add!
          await q.add(
            'process-document',
            {
              documentId: docRace,
              workspaceId,
              userId,
              capability: 'cloud',
              dispatchIntentToken: concurrentTok,
              routingEpoch: 3,
            },
            { jobId: jobIdRace, ...DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS },
          );
        },
      });

      expect(resRace.runnable).toBe(true);
      expect(resRace.matchesIntent).toBe(false);
      expect(resRace.action).toBe('concurrent_state_conflict');
      // Concurrent token in Redis MUST remain intact (zero updateData overwrite!)
      expect((await q.getJob(jobIdRace))?.data.dispatchIntentToken).toBe(concurrentTok);
    });
  });

  describe('Category D & Audit A-T4 Case D E2E: Concurrency, Takeover, FIFO Fairness, Outage & Shutdown', () => {
    it('Two reconcilers synchronize Phase A advisory lock and fence short-TTL expired claim takeover cleanly', async () => {
      const qName = cloudQueueName();
      const q = new Queue<ProcessDocumentJobPayload>(qName, {
        connection: makeRedisConn() as any,
      });
      queuesToClean.push(q);

      const docId = `doc-takeover-${crypto.randomUUID().slice(0, 8)}`;
      const t1 = crypto.randomUUID();
      const pastIso = new Date(Date.now() - 60_000).toISOString();

      await prisma.document.create({
        data: {
          id: docId,
          workspaceId,
          uploadedById: userId,
          originalName: 'takeover.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 32n,
          checksum: `chk-${docId}`,
          storageKey: `${workspaceId}/${docId}/doc.txt`,
          status: 'UPLOADED',
          createdAt: new Date(Date.now() - 60_000),
          metadata: {
            capability: 'cloud',
            routingAuthority: { capability: 'cloud', queueName: qName, routingEpoch: 1, updatedAt: pastIso },
            dispatchIntent: { intentToken: t1, jobId: `proc_${docId}`, queueName: qName, createdAt: pastIso, enqueuedAt: null },
          } as any,
        },
      });

      let r2Promise: Promise<any> | null = null;
      const r2 = new IngestionReconciliationService(db, {
        workspaceIds: [workspaceId],
        instanceId: 'reconciler-2',
        uploadGraceMs: 0,
        batchSize: 50,
        claimTtlMs: 30_000,
        queueFactory: () => q as any,
      });

      const r1 = new IngestionReconciliationService(db, {
        workspaceIds: [workspaceId],
        instanceId: 'reconciler-1',
        uploadGraceMs: 0,
        batchSize: 50,
        claimTtlMs: 1000, // Minimum 1s TTL in PG
        queueFactory: () => q as any,
        onBeforeCandidateInspect: async (cand) => {
          if (cand.id === docId) {
            // Sleep 1150ms so R1's 1000ms claim TTL expires, then run R2 before R1 proceeds!
            await new Promise((r) => setTimeout(r, 1150));
            r2Promise = executeSweepUntilLocked(r2);
            await r2Promise;
          }
        },
      });

      const res1 = await executeSweepUntilLocked(r1);
      const res2 = await r2Promise!;

      // R2 took over expired claim and recovered doc cleanly
      expect(res2.locked).toBe(true);
      expect(res2.recoveredUploadedCount).toBe(1);

      // R1 saw claim lost / CAS fence miss and released cleanly without corrupting R2's QUEUED doc
      expect(res1.recoveredUploadedCount).toBe(0);
      const finalDoc = await prisma.document.findUnique({ where: { id: docId } });
      expect(finalDoc?.status).toBe('QUEUED');
      expect((finalDoc?.metadata as any).reconcilerClaim).toBeUndefined();
    });

    it('FIFO fairness promotes inspected docs via lastReconciledAt; Redis outage & shutdown release claims WITHOUT advancing lastReconciledAt', async () => {
      const qName = cloudQueueName();
      const realQ = new Queue<ProcessDocumentJobPayload>(qName, {
        connection: makeRedisConn() as any,
      });
      queuesToClean.push(realQ);

      const now = Date.now();
      const docIds = ['fifo-0', 'fifo-1', 'fifo-2'].map((p) => `doc-${p}-${now}`);
      for (let i = 0; i < docIds.length; i++) {
        const id = docIds[i];
        const created = new Date(now - (120 - i * 10) * 1000);
        const tok = crypto.randomUUID();
        await prisma.document.create({
          data: {
            id,
            workspaceId,
            uploadedById: userId,
            originalName: `${id}.txt`,
            mimeType: 'text/plain',
            extension: '.txt',
            sizeBytes: 32n,
            checksum: `chk-${id}`,
            storageKey: `${workspaceId}/${id}/doc.txt`,
            status: 'QUEUED',
            createdAt: created,
            metadata: {
              capability: 'cloud',
              routingAuthority: { capability: 'cloud', queueName: qName, routingEpoch: 1, updatedAt: created.toISOString() },
              dispatchIntent: { intentToken: tok, jobId: `proc_${id}`, queueName: qName, createdAt: created.toISOString(), enqueuedAt: created.toISOString() },
            } as any,
          },
        });
        // Put healthy jobs in Redis for all 3
        await realQ.add(
          'process-document',
          { documentId: id, workspaceId, userId, capability: 'cloud', dispatchIntentToken: tok, routingEpoch: 1 },
          { jobId: `proc_${id}`, ...DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS },
        );
      }

      // 1. Outage mid-batch on candidate index 1: item 0 gets touched, items 1 & 2 keep lastReconciledAt=NULL!
      let callCount = 0;
      const outageQueueProxy = {
        name: realQ.name,
        toKey: realQ.toKey.bind(realQ),
        getBackend: () => (realQ as any).getBackend(),
        get client() {
          return (realQ as any).getBackend().queue.client;
        },
        getJob: vi.fn(async (jobId: string) => {
          callCount += 1;
          if (callCount >= 2) {
            throw new Error('ECONNRESET: Redis outage mid-batch');
          }
          return realQ.getJob(jobId);
        }),
        add: realQ.add.bind(realQ),
      };

      const recOutage = new IngestionReconciliationService(db, {
        workspaceIds: [workspaceId],
        batchSize: 50,
        queueFactory: () => outageQueueProxy as any,
      });
      const outageRes = await executeSweepUntilLocked(recOutage);
      expect(outageRes.abortedEarlyReason).toBe('redis_error');
      expect(outageRes.touchedHealthyCount).toBe(1);
      expect(outageRes.releasedUninspectedCount).toBeGreaterThanOrEqual(2);

      const d0AfterOutage = await prisma.document.findUnique({ where: { id: docIds[0] } });
      const d1AfterOutage = await prisma.document.findUnique({ where: { id: docIds[1] } });
      const d2AfterOutage = await prisma.document.findUnique({ where: { id: docIds[2] } });
      expect((d0AfterOutage?.metadata as any).lastReconciledAt).toBeTruthy();
      expect((d1AfterOutage?.metadata as any).lastReconciledAt).toBeUndefined();
      expect((d2AfterOutage?.metadata as any).lastReconciledAt).toBeUndefined();
      expect((d1AfterOutage?.metadata as any).reconcilerClaim).toBeUndefined();

      // 2. FIFO order next sweep (batchSize=2) MUST pick d1 and d2 BEFORE d0 (not starved by d0)!
      const inspectedOrder: string[] = [];
      const recFifo = new IngestionReconciliationService(db, {
        workspaceIds: [workspaceId],
        batchSize: 2,
        queueFactory: () => realQ as any,
        onBeforeCandidateInspect: (cand) => {
          inspectedOrder.push(cand.id);
        },
      });
      const fifoRes = await executeSweepUntilLocked(recFifo);
      expect(fifoRes.locked).toBe(true);
      expect(inspectedOrder).toEqual([docIds[1], docIds[2]]);

      // 3. Shutdown stop() mid-batch stops before remaining items and releases uninspected claims
      const shutdownOrder: string[] = [];
      const recShutdown = new IngestionReconciliationService(db, {
        workspaceIds: [workspaceId],
        batchSize: 3,
        queueFactory: () => realQ as any,
        onBeforeCandidateInspect: async (cand) => {
          shutdownOrder.push(cand.id);
          if (shutdownOrder.length === 1) {
            void recShutdown.stop();
          }
        },
      });
      const stopSweepPromise = executeSweepUntilLocked(recShutdown);
      const stopRes = await stopSweepPromise;
      expect(stopRes.abortedEarlyReason).toBe('shutdown');
      expect(stopRes.inspectedCount).toBe(1);
      expect(stopRes.releasedUninspectedCount).toBe(2);
    });

    it('Case D E2E Convergence: Unresolved UPLOADED recovers to QUEUED if runnable/re-queued OR transitions -> FAILED at ceiling 3 releasing quota', async () => {
      const qName = cloudQueueName();
      const q = new Queue<ProcessDocumentJobPayload>(qName, {
        connection: makeRedisConn() as any,
      });
      queuesToClean.push(q);

      const pastIso = new Date(Date.now() - 60_000).toISOString();

      // Doc 1: Case D lost-ACK (job IS in Redis matching T1 -> confirms UPLOADED -> QUEUED without bumping count)
      const docAckLost = `doc-e2e-ack-${crypto.randomUUID().slice(0, 8)}`;
      const tAck = crypto.randomUUID();
      await prisma.document.create({
        data: {
          id: docAckLost,
          workspaceId,
          uploadedById: userId,
          originalName: 'ack-lost.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 40n,
          checksum: `chk-${docAckLost}`,
          storageKey: `${workspaceId}/${docAckLost}/doc.txt`,
          status: 'UPLOADED',
          createdAt: new Date(Date.now() - 60_000),
          metadata: {
            capability: 'cloud',
            routingAuthority: { capability: 'cloud', queueName: qName, routingEpoch: 1, updatedAt: pastIso },
            dispatchIntent: { intentToken: tAck, jobId: `proc_${docAckLost}`, queueName: qName, createdAt: pastIso, enqueuedAt: null, ambiguousEnqueueAt: pastIso },
          } as any,
        },
      });
      await q.add(
        'process-document',
        { documentId: docAckLost, workspaceId, userId, capability: 'cloud', dispatchIntentToken: tAck, routingEpoch: 1 },
        { jobId: `proc_${docAckLost}`, ...DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS },
      );

      // Doc 2: Case D never reached Redis, currently at ceiling=3 -> fails cleanly and releases quota
      const docCeiling = `doc-e2e-ceil-${crypto.randomUUID().slice(0, 8)}`;
      const tCeil = crypto.randomUUID();
      await prisma.document.create({
        data: {
          id: docCeiling,
          workspaceId,
          uploadedById: userId,
          originalName: 'ceil-3.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 60n,
          checksum: `chk-${docCeiling}`,
          storageKey: `${workspaceId}/${docCeiling}/doc.txt`,
          status: 'UPLOADED',
          createdAt: new Date(Date.now() - 60_000),
          metadata: {
            capability: 'cloud',
            reconciliationCount: 3,
            routingAuthority: { capability: 'cloud', queueName: qName, routingEpoch: 1, updatedAt: pastIso },
            dispatchIntent: { intentToken: tCeil, jobId: `proc_${docCeiling}`, queueName: qName, createdAt: pastIso, enqueuedAt: null, ambiguousEnqueueAt: pastIso },
          } as any,
        },
      });

      // Before sweep: both UPLOADED docs count toward PG quota (100 bytes)
      const activeBefore = await prisma.document.aggregate({
        where: { workspaceId, status: { not: 'FAILED' } },
        _count: { id: true },
        _sum: { sizeBytes: true },
      });
      expect(activeBefore._count.id).toBe(2);
      expect(Number(activeBefore._sum.sizeBytes)).toBe(100);

      const reconciler = new IngestionReconciliationService(db, {
        workspaceIds: [workspaceId],
        uploadGraceMs: 0,
        batchSize: 50,
        queueFactory: () => q as any,
      });
      const sweep = await executeSweepUntilLocked(reconciler);
      expect(sweep.locked).toBe(true);
      expect(sweep.confirmedUploadedCount).toBe(1);
      expect(sweep.ceilingFailedCount).toBe(1);

      const rowAck = await prisma.document.findUnique({ where: { id: docAckLost } });
      expect(rowAck?.status).toBe('QUEUED');
      expect((rowAck?.metadata as any).dispatchIntent.enqueuedAt).toBeTruthy();

      const rowCeil = await prisma.document.findUnique({ where: { id: docCeiling } });
      expect(rowCeil?.status).toBe('FAILED');
      expect(rowCeil?.errorMessage).toContain('ceiling');

      // After sweep: only Doc 1 holds quota (40 bytes); Doc 2 quota released!
      const activeAfter = await prisma.document.aggregate({
        where: { workspaceId, status: { not: 'FAILED' } },
        _count: { id: true },
        _sum: { sizeBytes: true },
      });
      expect(activeAfter._count.id).toBe(1);
      expect(Number(activeAfter._sum.sizeBytes)).toBe(40);
    });
  });
});
