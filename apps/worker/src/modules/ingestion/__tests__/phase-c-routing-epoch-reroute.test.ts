import crypto from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Queue, Worker } from 'bullmq';
import {
  DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
  getDocumentQueueName,
  parseRedisUrl,
  toBullQueueName,
  type DocumentStorageProvider,
  type EmbeddingProvider,
  type ProcessDocumentJobPayload,
} from '@mindvault/shared';
import { prisma } from '../../../lib/prisma.js';
import { PrismaWorkerDatabaseService } from '../../../lib/db.js';
import {
  buildCanonicalIngestionOwner,
  evaluateConsumerAuthority,
} from '../../../lib/ingestion-lease.js';
import { DocumentIngestionPipeline } from '../pipeline.js';
import { IngestionReconciliationService } from '../../../services/ingestion-reconciliation.service.js';
import {
  WorkerService,
  createBullMQDelayedError,
  isBullMQDelayedError,
} from '../../../worker.js';

describe('Phase C — Audits B & C & Category F: Routing Epoch, Reroute CAS, & Non-Resurrection', () => {
  const createdWorkspaces: string[] = [];
  const createdUsers: string[] = [];
  const queuesToClean: Queue<any>[] = [];
  const workersToClose: Worker<any>[] = [];
  const workerServicesToStop: WorkerService[] = [];

  let db: PrismaWorkerDatabaseService;
  let workspaceId: string;
  let userId: string;
  let origWorkerType: string | undefined;

  const dummyStorage = {
    exists: vi.fn().mockResolvedValue(true),
    read: vi.fn().mockResolvedValue(Buffer.from('phase c test content')),
    save: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
  } as unknown as DocumentStorageProvider;

  const dummyEmbeddings = {
    modelName: 'test-model',
    dimension: 3,
    embedBatch: vi.fn().mockResolvedValue([[0.1, 0.2, 0.3]]),
    embedQuery: vi.fn().mockResolvedValue([0.1, 0.2, 0.3]),
  } as unknown as EmbeddingProvider;

  function cloudQueueName(ws = workspaceId): string {
    return toBullQueueName(getDocumentQueueName(ws, 'cloud'));
  }

  function localQueueName(ws = workspaceId): string {
    return toBullQueueName(getDocumentQueueName(ws, 'local'));
  }

  function makeRedisConn(role: 'producer' | 'consumer') {
    return parseRedisUrl(process.env.REDIS_URL || 'redis://localhost:6379', role);
  }

  async function seedModernDoc(opts: {
    id?: string;
    status?: 'UPLOADED' | 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'DELETING' | 'FAILED';
    capability?: 'cloud' | 'local';
    queueName?: string;
    routingEpoch?: number;
    intentToken?: string;
    enqueuedAt?: string | null;
    revokedAt?: string | null;
    uploadAborted?: boolean;
    leaseGeneration?: number;
    attemptToken?: string | null;
    leaseExpiresAt?: string | null;
    extraMetadata?: Record<string, unknown>;
  }) {
    const id = opts.id || `doc-pc-${crypto.randomUUID().slice(0, 8)}`;
    const capability = opts.capability || 'cloud';
    const queueName = opts.queueName || toBullQueueName(getDocumentQueueName(workspaceId, capability));
    const intentToken = opts.intentToken ?? crypto.randomUUID();
    const epoch = opts.routingEpoch ?? 1;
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
        status: opts.status || 'QUEUED',
        metadata: {
          capability,
          requiresLocal: capability === 'local',
          dispatchIntent: {
            intentToken,
            jobId: `proc_${id}`,
            queueName,
            createdAt: nowIso,
            enqueuedAt: opts.enqueuedAt !== undefined ? opts.enqueuedAt : nowIso,
            ...(opts.revokedAt ? { revokedAt: opts.revokedAt } : {}),
          },
          routingAuthority: {
            capability,
            queueName,
            routingEpoch: epoch,
            updatedAt: nowIso,
          },
          ...(opts.uploadAborted ? { uploadAborted: true } : {}),
          ...(opts.leaseGeneration !== undefined
            ? { ingestionLeaseGeneration: opts.leaseGeneration }
            : {}),
          ...(opts.attemptToken !== undefined && opts.attemptToken !== null
            ? { ingestionAttemptToken: opts.attemptToken }
            : {}),
          ...(opts.leaseExpiresAt !== undefined && opts.leaseExpiresAt !== null
            ? { ingestionLeaseExpiresAt: opts.leaseExpiresAt }
            : {}),
          ...(opts.status === 'PROCESSING'
            ? {
                ingestionJobOwner: buildCanonicalIngestionOwner({
                  workspaceId,
                  queueName,
                  jobId: `proc_${id}`,
                }),
              }
            : {}),
          ...(opts.extraMetadata || {}),
        } as any,
      },
    });

    return { id, queueName, intentToken, epoch };
  }

  beforeEach(async () => {
    origWorkerType = process.env.WORKER_TYPE;
    db = new PrismaWorkerDatabaseService(prisma);

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    userId = `user-pc-rr-${suffix}`;
    workspaceId = `ws-pc-rr-${suffix}`;
    createdUsers.push(userId);
    createdWorkspaces.push(workspaceId);

    await prisma.user.create({
      data: {
        id: userId,
        email: `${userId}@example.com`,
        name: 'Phase C Reroute Tester',
        passwordHash: 'hashed_pw',
      },
    });

    await prisma.workspace.create({
      data: {
        id: workspaceId,
        name: `Phase C RR WS ${suffix}`,
        slug: workspaceId,
      },
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (origWorkerType !== undefined) {
      process.env.WORKER_TYPE = origWorkerType;
    } else {
      delete process.env.WORKER_TYPE;
    }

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

  describe('Worker Dispatch-Intent & Adversarial Routing Epoch Rules (A-T1..A-T3, B-T1..B-T8)', () => {
    it('A-T1 & B-T1 & B-T8: Matching dispatchIntentToken, routingEpoch, and queueName claims cleanly', async () => {
      const seeded = await seedModernDoc({
        routingEpoch: 3,
        capability: 'cloud',
      });

      const owner = buildCanonicalIngestionOwner({
        workspaceId,
        queueName: seeded.queueName,
        jobId: `proc_${seeded.id}`,
      });

      const claim = await db.claimDocumentIngestionAttempt({
        documentId: seeded.id,
        workspaceId,
        owner,
        dispatchIntentToken: seeded.intentToken,
        routingEpoch: 3,
      });

      expect(claim.kind).toBe('CLAIMED');
      if (claim.kind !== 'CLAIMED') throw new Error('Expected CLAIMED');
      expect(claim.lease.leaseGeneration).toBe(1);
    });

    it('A-T2 & A-T3: Rejects superseded (T1 vs T2) and missing/null/malformed dispatchIntentToken without bypass', async () => {
      const token2 = crypto.randomUUID();
      const seeded = await seedModernDoc({
        routingEpoch: 1,
        intentToken: token2,
      });
      const owner = buildCanonicalIngestionOwner({
        workspaceId,
        queueName: seeded.queueName,
        jobId: `proc_${seeded.id}`,
      });

      // A-T2: Stale token T1 against DB T2
      const staleClaim = await db.claimDocumentIngestionAttempt({
        documentId: seeded.id,
        workspaceId,
        owner,
        dispatchIntentToken: crypto.randomUUID(),
        routingEpoch: 1,
      });
      expect(staleClaim.kind).toBe('STALE_DISPATCH_INTENT');

      // A-T3: Missing, null, empty, whitespace, aborted_ token against modern DB
      for (const badToken of [undefined, null, '', '   ', `aborted_${token2}`]) {
        const res = await db.claimDocumentIngestionAttempt({
          documentId: seeded.id,
          workspaceId,
          owner,
          dispatchIntentToken: badToken,
          routingEpoch: 1,
        });
        expect(res.kind).toBe('STALE_DISPATCH_INTENT');
      }

      // Pipeline returns clean exit without failing job or touching PG status
      const pipeline = new DocumentIngestionPipeline(dummyStorage, dummyEmbeddings, db as any);
      const pipeRes = await pipeline.processDocument(
        {
          documentId: seeded.id,
          workspaceId,
          userId,
          capability: 'cloud',
          routingEpoch: 1,
          dispatchIntentToken: 'old-stale-t1',
        },
        {
          jobContext: {
            jobId: `proc_${seeded.id}`,
            queueName: seeded.queueName,
            attemptsMade: 0,
            maxAttempts: 3,
          },
        },
      );
      expect(pipeRes).toEqual({ status: 'stale_dispatch_ignored' });
      const docAfter = await prisma.document.findUnique({ where: { id: seeded.id } });
      expect(docAfter?.status).toBe('QUEUED');
    });

    it('B-T2 & B-T3 & B-T4 & B-T5 & B-T6 & B-T7: Enforces all strict routing epoch & queue identity rules', async () => {
      // B-T2: Stale payload epoch (3) vs DB epoch (5)
      const docB2 = await seedModernDoc({ routingEpoch: 5 });
      const ownerB2 = buildCanonicalIngestionOwner({
        workspaceId,
        queueName: docB2.queueName,
        jobId: `proc_${docB2.id}`,
      });
      const resB2 = await db.claimDocumentIngestionAttempt({
        documentId: docB2.id,
        workspaceId,
        owner: ownerB2,
        routingEpoch: 3,
        dispatchIntentToken: docB2.intentToken,
      });
      expect(resB2.kind).toBe('STALE_ROUTING_EPOCH');

      // B-T3: Missing payload epoch when DB has routingAuthority
      const resB3 = await db.claimDocumentIngestionAttempt({
        documentId: docB2.id,
        workspaceId,
        owner: ownerB2,
        routingEpoch: undefined,
        dispatchIntentToken: docB2.intentToken,
      });
      expect(resB3.kind).toBe('STALE_ROUTING_EPOCH');

      // B-T6: Type-unsafe payload epochs -> ALL rejected
      for (const badEpoch of [null, 'five', -1, 0, NaN, 1.5, Infinity, -Infinity, {}] as any[]) {
        const resB6 = await db.claimDocumentIngestionAttempt({
          documentId: docB2.id,
          workspaceId,
          owner: ownerB2,
          routingEpoch: badEpoch,
          dispatchIntentToken: docB2.intentToken,
        });
        expect(resB6.kind).toBe('STALE_ROUTING_EPOCH');
      }

      // B-T7: Wrong queue (local consumer attempting claim on cloud-assigned doc)
      const wrongQueueOwner = buildCanonicalIngestionOwner({
        workspaceId,
        queueName: localQueueName(),
        jobId: `proc_${docB2.id}`,
      });
      const resB7 = await db.claimDocumentIngestionAttempt({
        documentId: docB2.id,
        workspaceId,
        owner: wrongQueueOwner,
        routingEpoch: 5,
        dispatchIntentToken: docB2.intentToken,
      });
      expect(resB7.kind).toBe('WRONG_QUEUE');

      // Legacy DB document (no routingAuthority, no dispatchIntent)
      const legacyId = `doc-legacy-${crypto.randomUUID().slice(0, 8)}`;
      await prisma.document.create({
        data: {
          id: legacyId,
          workspaceId,
          uploadedById: userId,
          originalName: 'legacy.txt',
          mimeType: 'text/plain',
          extension: '.txt',
          sizeBytes: 32n,
          checksum: `chk-${legacyId}`,
          storageKey: `${workspaceId}/${legacyId}/doc.txt`,
          status: 'QUEUED',
          metadata: { capability: 'cloud' },
        },
      });
      const legacyOwner = buildCanonicalIngestionOwner({
        workspaceId,
        queueName: cloudQueueName(),
        jobId: `proc_${legacyId}`,
      });

      // B-T4: Modern payload carrying epoch/intent against legacy null-authority DB -> rejected
      const resB4 = await db.claimDocumentIngestionAttempt({
        documentId: legacyId,
        workspaceId,
        owner: legacyOwner,
        routingEpoch: 1,
        dispatchIntentToken: crypto.randomUUID(),
      });
      expect(resB4.kind).toBe('STALE_ROUTING_EPOCH');

      // Also partial legacy check: only token without epoch against legacy DB
      const resB4b = await db.claimDocumentIngestionAttempt({
        documentId: legacyId,
        workspaceId,
        owner: legacyOwner,
        routingEpoch: undefined,
        dispatchIntentToken: crypto.randomUUID(),
      });
      expect(resB4b.kind).toBe('STALE_DISPATCH_INTENT');

      // B-T5: Legacy payload (both omitted) against legacy DB (both null) -> CLAIMED!
      const resB5 = await db.claimDocumentIngestionAttempt({
        documentId: legacyId,
        workspaceId,
        owner: legacyOwner,
      });
      expect(resB5.kind).toBe('CLAIMED');
    });

    it('EvaluateConsumerAuthority unit matrix confirms empty/corrupt routingAuthority fails closed', () => {
      const evalCorrupt = evaluateConsumerAuthority({
        metadata: { routingAuthority: 'corrupt', dispatchIntent: {} },
        actualQueueName: cloudQueueName(),
        payloadRoutingEpoch: 1,
        payloadDispatchIntentToken: 'tok-1',
      });
      expect(evalCorrupt.allowed).toBe(false);
    });
  });

  describe('Reroute Source Authority CAS & Non-Resurrection (B-T9..B-T10, C-T1..C-T6)', () => {
    it('B-T9 & C-T5: handleDbFirstReroute runs atomic authorizeDocumentReroute -> safeEnsureJobEnqueued on real Redis -> confirmDocumentRerouteDispatched', async () => {
      process.env.WORKER_TYPE = 'cloud';
      const seeded = await seedModernDoc({
        capability: 'cloud',
        queueName: cloudQueueName(),
        routingEpoch: 1,
      });

      const targetQ = new Queue<ProcessDocumentJobPayload>(localQueueName(), {
        connection: makeRedisConn('producer') as any,
      });
      queuesToClean.push(targetQ);

      const pipeline = new DocumentIngestionPipeline(dummyStorage, dummyEmbeddings, db as any);
      const res = await pipeline.processDocument(
        {
          documentId: seeded.id,
          workspaceId,
          userId,
          capability: 'cloud',
          requiresLocal: true,
          dispatchIntentToken: seeded.intentToken,
          routingEpoch: 1,
        },
        {
          jobContext: {
            jobId: `proc_${seeded.id}`,
            queueName: cloudQueueName(),
            attemptsMade: 0,
            maxAttempts: 3,
          },
          rerouteQueueOverride: targetQ,
        },
      );

      expect(res).toEqual({ status: 'rerouted_to_local', targetWorkspaceId: workspaceId });

      // Check PG updated atomically to epoch 2, target queue, confirmed enqueuedAt
      const doc = await prisma.document.findUnique({ where: { id: seeded.id } });
      const meta = doc?.metadata as any;
      expect(meta.routingAuthority.routingEpoch).toBe(2);
      expect(meta.routingAuthority.queueName).toBe(localQueueName());
      expect(meta.routingAuthority.capability).toBe('local');
      expect(meta.dispatchIntent.queueName).toBe(localQueueName());
      expect(meta.dispatchIntent.enqueuedAt).toBeTruthy();
      expect(meta.dispatchIntent.intentToken).not.toBe(seeded.intentToken);

      // Check real Redis target job carries epoch 2, new intentToken, and _rerouteCount=1
      const targetJob = await targetQ.getJob(`proc_${seeded.id}`);
      expect(targetJob).toBeTruthy();
      expect(targetJob!.data.routingEpoch).toBe(2);
      expect(targetJob!.data.dispatchIntentToken).toBe(meta.dispatchIntent.intentToken);
      expect(targetJob!.data._rerouteCount).toBe(1);
      expect(targetJob!.data.requiresLocal).toBe(true);
    });

    it('B-T10: Concurrent reroute attempts race on live PG FOR UPDATE -> only one wins CAS', async () => {
      const seeded = await seedModernDoc({
        capability: 'cloud',
        queueName: cloudQueueName(),
        routingEpoch: 1,
      });

      const [r1, r2] = await Promise.all([
        db.authorizeDocumentReroute({
          documentId: seeded.id,
          workspaceId,
          sourceQueueName: cloudQueueName(),
          targetQueueName: localQueueName(),
          targetCapability: 'local',
          payloadRoutingEpoch: 1,
          payloadDispatchIntentToken: seeded.intentToken,
        }),
        db.authorizeDocumentReroute({
          documentId: seeded.id,
          workspaceId,
          sourceQueueName: cloudQueueName(),
          targetQueueName: localQueueName(),
          targetCapability: 'local',
          payloadRoutingEpoch: 1,
          payloadDispatchIntentToken: seeded.intentToken,
        }),
      ]);

      const authorized = [r1, r2].filter((r) => r.kind === 'AUTHORIZED');
      const rejected = [r1, r2].filter((r) => r.kind !== 'AUTHORIZED');
      expect(authorized).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      if (authorized[0].kind === 'AUTHORIZED') {
        expect(authorized[0].targetEpoch).toBe(2);
      }
      expect(['WRONG_QUEUE', 'STALE_ROUTING_EPOCH', 'STALE_DISPATCH_INTENT']).toContain(
        rejected[0].kind,
      );
    });

    it('C-T1, C-T2, C-T3, C-T4: Reroute enforces NOT_FOUND, DELETING, COMPLETED, and LEASE_ACTIVE fences', async () => {
      process.env.WORKER_TYPE = 'cloud';
      const pipeline = new DocumentIngestionPipeline(dummyStorage, dummyEmbeddings, db as any);
      const baseCtx = {
        jobId: 'proc_missing',
        queueName: cloudQueueName(),
        attemptsMade: 0,
        maxAttempts: 3,
      };

      // C-T1: Hard-deleted -> UnrecoverableError
      await expect(
        pipeline.processDocument(
          {
            documentId: 'nonexistent-doc',
            workspaceId,
            userId,
            capability: 'cloud',
            requiresLocal: true,
          },
          { jobContext: baseCtx },
        ),
      ).rejects.toThrow(/not found/i);

      // C-T2: DELETING
      const delDoc = await seedModernDoc({ status: 'DELETING' });
      const resDel = await pipeline.processDocument(
        {
          documentId: delDoc.id,
          workspaceId,
          userId,
          capability: 'cloud',
          requiresLocal: true,
          routingEpoch: 1,
          dispatchIntentToken: delDoc.intentToken,
        },
        { jobContext: { ...baseCtx, jobId: `proc_${delDoc.id}` } },
      );
      expect(resDel).toEqual({ status: 'cancelled_deleted' });

      // C-T3: COMPLETED
      const compDoc = await seedModernDoc({ status: 'COMPLETED' });
      const resComp = await pipeline.processDocument(
        {
          documentId: compDoc.id,
          workspaceId,
          userId,
          capability: 'cloud',
          requiresLocal: true,
          routingEpoch: 1,
          dispatchIntentToken: compDoc.intentToken,
        },
        { jobContext: { ...baseCtx, jobId: `proc_${compDoc.id}` } },
      );
      expect(resComp).toEqual({ status: 'already_completed' });

      // C-T4: Active lease -> LEASE_ACTIVE -> deferJob triggers DelayedError, zero target add
      const activeDoc = await seedModernDoc({
        status: 'PROCESSING',
        leaseGeneration: 1,
        attemptToken: 'active-reroute-tok',
        leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const addSpy = vi.fn();
      let caughtErr: unknown;
      try {
        await pipeline.processDocument(
          {
            documentId: activeDoc.id,
            workspaceId,
            userId,
            capability: 'cloud',
            requiresLocal: true,
            routingEpoch: 1,
            dispatchIntentToken: activeDoc.intentToken,
          },
          {
            jobContext: {
              ...baseCtx,
              jobId: `proc_${activeDoc.id}`,
              deferJob: vi.fn().mockRejectedValue(createBullMQDelayedError()),
            },
            rerouteQueueOverride: { getJob: vi.fn().mockResolvedValue(null), add: addSpy },
          },
        );
      } catch (e) {
        caughtErr = e;
      }
      expect(isBullMQDelayedError(caughtErr)).toBe(true);
      expect(addSpy).not.toHaveBeenCalled();
    });

    it('C-T6: Concurrent reroute + claim on same document serializes cleanly under PG FOR UPDATE (exactly one wins)', async () => {
      const seeded = await seedModernDoc({
        capability: 'cloud',
        queueName: cloudQueueName(),
        routingEpoch: 1,
      });

      const owner = buildCanonicalIngestionOwner({
        workspaceId,
        queueName: cloudQueueName(),
        jobId: `proc_${seeded.id}`,
      });

      const [rerouteRes, claimRes] = await Promise.all([
        db.authorizeDocumentReroute({
          documentId: seeded.id,
          workspaceId,
          sourceQueueName: cloudQueueName(),
          targetQueueName: localQueueName(),
          targetCapability: 'local',
          payloadRoutingEpoch: 1,
          payloadDispatchIntentToken: seeded.intentToken,
        }),
        db.claimDocumentIngestionAttempt({
          documentId: seeded.id,
          workspaceId,
          owner,
          routingEpoch: 1,
          dispatchIntentToken: seeded.intentToken,
        }),
      ]);

      const rerouteWon = rerouteRes.kind === 'AUTHORIZED';
      const claimWon = claimRes.kind === 'CLAIMED';

      // Strictly mutually exclusive: exactly ONE succeeds!
      expect(rerouteWon !== claimWon).toBe(true);
      if (rerouteWon) {
        expect(['WRONG_QUEUE', 'STALE_ROUTING_EPOCH', 'STALE_DISPATCH_INTENT']).toContain(
          claimRes.kind,
        );
      } else {
        expect(rerouteRes.kind).toBe('LEASE_ACTIVE');
      }
    });

    it('Aborted Upload Non-Resurrection: Failed/aborted document refuses claim, reroute, retry, & manual replay', async () => {
      const originalToken = crypto.randomUUID();
      const seeded = await seedModernDoc({
        status: 'FAILED',
        uploadAborted: true,
        intentToken: `aborted_${originalToken}`,
        revokedAt: new Date().toISOString(),
        routingEpoch: 1,
      });

      const owner = buildCanonicalIngestionOwner({
        workspaceId,
        queueName: seeded.queueName,
        jobId: `proc_${seeded.id}`,
      });

      // Replay with original token T1 OR literal aborted_T1 token
      for (const tok of [originalToken, `aborted_${originalToken}`, undefined]) {
        const claimRes = await db.claimDocumentIngestionAttempt({
          documentId: seeded.id,
          workspaceId,
          owner,
          routingEpoch: 1,
          dispatchIntentToken: tok,
        });
        expect(claimRes.kind).toBe('STALE_DISPATCH_INTENT');

        const rerouteRes = await db.authorizeDocumentReroute({
          documentId: seeded.id,
          workspaceId,
          sourceQueueName: cloudQueueName(),
          targetQueueName: localQueueName(),
          targetCapability: 'local',
          payloadRoutingEpoch: 1,
          payloadDispatchIntentToken: tok,
        });
        expect(rerouteRes.kind).toBe('STALE_DISPATCH_INTENT');
      }

      // Pipeline under cloud reroute AND direct claim returns upload_aborted_ignored cleanly
      const pipeline = new DocumentIngestionPipeline(dummyStorage, dummyEmbeddings, db as any);
      const directRes = await pipeline.processDocument(
        {
          documentId: seeded.id,
          workspaceId,
          userId,
          capability: 'cloud',
          routingEpoch: 1,
          dispatchIntentToken: originalToken,
        },
        {
          jobContext: {
            jobId: `proc_${seeded.id}`,
            queueName: cloudQueueName(),
            attemptsMade: 0,
            maxAttempts: 3,
          },
        },
      );
      expect(directRes).toEqual({ status: 'upload_aborted_ignored' });

      const finalDoc = await prisma.document.findUnique({ where: { id: seeded.id } });
      expect(finalDoc?.status).toBe('FAILED');
      expect((finalDoc?.metadata as any).uploadAborted).toBe(true);
    });
  });

  describe('Category F: Live PG + Real BullMQ Worker/Redis Reroute Crash Window & WRONG_QUEUE', () => {
    it('Reroute crash window (post-CAS, pre-target-enqueue) is recovered cleanly to epoch 2 on real Redis by reconciler', async () => {
      process.env.WORKER_TYPE = 'cloud';
      const seeded = await seedModernDoc({
        capability: 'cloud',
        queueName: cloudQueueName(),
        routingEpoch: 1,
      });

      const localQ = new Queue<ProcessDocumentJobPayload>(localQueueName(), {
        connection: makeRedisConn('producer') as any,
      });
      queuesToClean.push(localQ);

      const pipeline = new DocumentIngestionPipeline(dummyStorage, dummyEmbeddings, db as any);
      await expect(
        pipeline.processDocument(
          {
            documentId: seeded.id,
            workspaceId,
            userId,
            capability: 'cloud',
            requiresLocal: true,
            routingEpoch: 1,
            dispatchIntentToken: seeded.intentToken,
          },
          {
            jobContext: {
              jobId: `proc_${seeded.id}`,
              queueName: cloudQueueName(),
              attemptsMade: 0,
              maxAttempts: 3,
            },
            rerouteQueueOverride: localQ,
            onRerouteAuthorized: () => {
              throw new Error('Simulated crash after DB CAS before target Redis enqueue');
            },
          },
        ),
      ).rejects.toThrow('Simulated crash after DB CAS');

      // Reconciler sweep finds QUEUED doc with routingEpoch=2 and enqueuedAt=null -> dispatches target job onto Redis local queue
      const reconciler = new IngestionReconciliationService(db, {
        workspaceIds: [workspaceId],
        uploadGraceMs: 0,
        queueFactory: (bullName) => {
          if (bullName === localQueueName()) return localQ as any;
          throw new Error(`Unexpected queue requested: ${bullName}`);
        },
      });
      let sweep = await reconciler.executeSweep();
      for (let attempt = 0; attempt < 40 && !sweep.locked; attempt++) {
        await new Promise((r) => setTimeout(r, 25));
        sweep = await reconciler.executeSweep();
      }
      expect(sweep.locked).toBe(true);
      expect(sweep.recoveredQueuedCount).toBeGreaterThanOrEqual(1);

      const afterDoc = await prisma.document.findUnique({ where: { id: seeded.id } });
      const afterMeta = afterDoc?.metadata as any;
      expect(afterMeta.routingAuthority.routingEpoch).toBe(2);
      expect(afterMeta.dispatchIntent.enqueuedAt).toBeTruthy();

      const recoveredJob = await localQ.getJob(`proc_${seeded.id}`);
      expect(recoveredJob).toBeTruthy();
      expect(recoveredJob!.data.routingEpoch).toBe(2);
      expect(recoveredJob!.data.dispatchIntentToken).toBe(afterMeta.dispatchIntent.intentToken);

      // Local worker claim with recovered Redis job succeeds cleanly!
      const localClaim = await db.claimDocumentIngestionAttempt({
        documentId: seeded.id,
        workspaceId,
        owner: buildCanonicalIngestionOwner({
          workspaceId,
          queueName: localQueueName(),
          jobId: `proc_${seeded.id}`,
        }),
        routingEpoch: recoveredJob!.data.routingEpoch,
        dispatchIntentToken: recoveredJob!.data.dispatchIntentToken,
      });
      expect(localClaim.kind).toBe('CLAIMED');
    });

    it('WRONG_QUEUE in real BullMQ Worker completes cleanly with zero DB mutation', async () => {
      delete process.env.WORKER_TYPE;
      const seeded = await seedModernDoc({
        capability: 'local',
        queueName: localQueueName(),
        routingEpoch: 2,
      });

      const wrongCloudQ = new Queue<ProcessDocumentJobPayload>(cloudQueueName(), {
        connection: makeRedisConn('producer') as any,
      });
      queuesToClean.push(wrongCloudQ);

      const pipeline = new DocumentIngestionPipeline(dummyStorage, dummyEmbeddings, db as any);

      let completedPromiseResolve: () => void = () => {};
      const completedPromise = new Promise<void>((resolve) => {
        completedPromiseResolve = resolve;
      });
      let workerResult: any = null;

      const worker = new Worker<ProcessDocumentJobPayload>(
        cloudQueueName(),
        async (job) => {
          workerResult = await pipeline.processDocument(job.data, {
            jobContext: {
              jobId: String(job.id),
              queueName: cloudQueueName(),
              attemptsMade: job.attemptsMade,
              maxAttempts: 1,
            },
          });
          return workerResult;
        },
        { connection: makeRedisConn('consumer') as any },
      );
      workersToClose.push(worker);
      worker.on('completed', () => completedPromiseResolve());

      await wrongCloudQ.add(
        'process-document',
        {
          documentId: seeded.id,
          workspaceId,
          userId,
          capability: 'local',
          requiresLocal: true,
          routingEpoch: 2,
          dispatchIntentToken: seeded.intentToken,
        },
        {
          jobId: `proc_${seeded.id}`,
          ...DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
        },
      );

      await completedPromise;
      expect(workerResult).toEqual({ status: 'wrong_queue_ignored' });

      const after = await prisma.document.findUnique({ where: { id: seeded.id } });
      expect(after?.status).toBe('QUEUED');
      expect((after?.metadata as any).routingAuthority.routingEpoch).toBe(2);
      expect((after?.metadata as any).routingAuthority.queueName).toBe(localQueueName());
    });
  });
});
