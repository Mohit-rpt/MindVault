import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { Queue } from 'bullmq';
import {
  DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
  getDocumentQueueName,
  parseRedisUrl,
  toBullQueueName,
  type ProcessDocumentJobPayload,
} from '@mindvault/shared';
import { PrismaDatabaseService, setDatabaseService } from '../../../lib/db.js';
import { prisma } from '../../../lib/prisma.js';
import { quotaService } from '../../../services/quota.service.js';
import { DocumentService } from '../document.service.js';
import { InMemoryStorageProvider } from '../document.storage.js';
import { BullMQDocumentQueue, type IDocumentQueue } from '../document.queue.js';

describe('Phase C — Audit A & Category E: Dispatch-Intent Ownership & Timeout Quota Accounting', () => {
  const createdWorkspaces: string[] = [];
  const createdUsers: string[] = [];
  const realQueuesToClean: Queue<any>[] = [];

  let db: PrismaDatabaseService;
  let storage: InMemoryStorageProvider;
  let workspaceId: string;
  let userId: string;

  beforeEach(async () => {
    db = new PrismaDatabaseService();
    setDatabaseService(db);
    storage = new InMemoryStorageProvider();

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    userId = `user-phasec-api-${suffix}`;
    workspaceId = `ws-phasec-api-${suffix}`;
    createdUsers.push(userId);
    createdWorkspaces.push(workspaceId);

    await prisma.user.create({
      data: {
        id: userId,
        email: `${userId}@example.com`,
        name: 'Phase C API Tester',
        passwordHash: 'hashed_pw',
      },
    });

    await prisma.workspace.create({
      data: {
        id: workspaceId,
        name: `Phase C API WS ${suffix}`,
        slug: workspaceId,
      },
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();

    for (const q of realQueuesToClean.splice(0)) {
      try {
        await q.obliterate({ force: true });
      } catch {
        // Ignore cleanup errors
      }
      try {
        await q.close();
      } catch {
        // Ignore close errors
      }
    }

    if (workspaceId) {
      await prisma.documentChunk.deleteMany({ where: { workspaceId } }).catch(() => {});
      await prisma.document.deleteMany({ where: { workspaceId } }).catch(() => {});
    }
  });

  afterAll(async () => {
    for (const ws of createdWorkspaces.splice(0)) {
      await prisma.documentChunk.deleteMany({ where: { workspaceId: ws } }).catch(() => {});
      await prisma.document.deleteMany({ where: { workspaceId: ws } }).catch(() => {});
      await prisma.workspace.deleteMany({ where: { id: ws } }).catch(() => {});
    }
    for (const uid of createdUsers.splice(0)) {
      await prisma.user.deleteMany({ where: { id: uid } }).catch(() => {});
    }
  });

  function spyQuotaReservation() {
    const commit = vi.fn().mockResolvedValue(undefined);
    const release = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(quotaService, 'reserveUploadQuota').mockResolvedValue({
      workspaceId,
      fileSizeBytes: 32,
      commit,
      release,
    });
    return { commit, release };
  }

  it('A-T1 (Audit A Case A): Enqueue ACK timeout with runnable T1 job in Redis commits quota and transitions UPLOADED -> QUEUED', async () => {
    const { commit, release } = spyQuotaReservation();
    const realBull = new BullMQDocumentQueue(true);
    const underlyingQueue = realBull.getQueue(workspaceId, 'cloud')!;
    expect(underlyingQueue).toBeTruthy();
    realQueuesToClean.push(underlyingQueue);

    const capturedPayloads: ProcessDocumentJobPayload[] = [];
    const timeoutAckQueue: IDocumentQueue = {
      enqueue: vi.fn().mockImplementation(async (payload) => {
        capturedPayloads.push(payload);
        // Real Redis write succeeds via BullMQ, then network ACK drops/times out before API sees resolution
        await underlyingQueue.add(
          'process-document',
          { ...payload, capability: payload.capability || 'cloud' },
          {
            jobId: `proc_${payload.documentId}`,
            ...DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
          },
        );
        const err = new Error('Command timed out after 5000ms awaiting BullMQ ACK');
        (err as any).code = 'ETIMEDOUT';
        throw err;
      }),
      inspectJob: (ws, docId, cap, expected) => realBull.inspectJob(ws, docId, cap, expected),
      cancelJob: (ws, docId, cap) => realBull.cancelJob(ws, docId, cap),
      close: () => realBull.close(),
    };

    const service = new DocumentService(db, storage, timeoutAckQueue);
    const dto = await service.uploadDocument({
      workspaceId,
      uploadedById: userId,
      originalName: 'case-a.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Case A real Redis ACK drop recovery'),
    });

    expect(dto.status).toBe('QUEUED');
    expect(commit).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    expect(capturedPayloads).toHaveLength(1);
    const capturedPayload = capturedPayloads[0];
    expect(capturedPayload.dispatchIntentToken).toBeTruthy();
    expect(capturedPayload.routingEpoch).toBe(1);

    const row = await prisma.document.findUnique({ where: { id: dto.id } });
    expect(row?.status).toBe('QUEUED');
    const meta = row?.metadata as any;
    expect(meta.uploadAborted).toBeUndefined();
    expect(meta.dispatchIntent.intentToken).toBe(capturedPayload.dispatchIntentToken);
    expect(meta.dispatchIntent.enqueuedAt).toBeTruthy();
    expect(meta.routingAuthority.routingEpoch).toBe(1);

    // Real Redis job matches T1
    const redisJob = await underlyingQueue.getJob(`proc_${dto.id}`);
    expect(redisJob?.data.dispatchIntentToken).toBe(capturedPayload.dispatchIntentToken);
    expect(redisJob?.data.routingEpoch).toBe(1);

    await realBull.close();
  });

  it('A-T2 (Audit A Case B): Concurrent superseding T2 during T1 timeout never overwrites T2 and does not release quota', async () => {
    const { commit, release } = spyQuotaReservation();
    const realBull = new BullMQDocumentQueue(true);
    const underlyingQueue = realBull.getQueue(workspaceId, 'cloud')!;
    realQueuesToClean.push(underlyingQueue);

    const token2 = '22222222-2222-4222-8222-222222222222';
    let token1Captured = '';

    const supersededQueue: IDocumentQueue = {
      enqueue: vi.fn().mockImplementation(async (payload) => {
        token1Captured = payload.dispatchIntentToken!;
        const queueName = toBullQueueName(getDocumentQueueName(workspaceId, 'cloud'));

        // Concurrent newer dispatcher supersedes DB & Redis with T2 before T1 inspect runs
        await underlyingQueue.add(
          'process-document',
          {
            documentId: payload.documentId,
            workspaceId,
            userId,
            capability: 'cloud',
            requiresLocal: false,
            dispatchIntentToken: token2,
            routingEpoch: 2,
          },
          {
            jobId: `proc_${payload.documentId}`,
            ...DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
          },
        );

        await prisma.$executeRaw`
          UPDATE "documents"
          SET
            "status" = 'QUEUED'::"DocumentStatus",
            "metadata" = jsonb_set(
              jsonb_set(
                COALESCE("metadata", '{}'::jsonb),
                '{dispatchIntent}',
                jsonb_build_object(
                  'intentToken', ${token2}::text,
                  'jobId', ${`proc_${payload.documentId}`}::text,
                  'queueName', ${queueName}::text,
                  'createdAt', ${new Date().toISOString()}::text,
                  'enqueuedAt', ${new Date().toISOString()}::text
                ),
                true
              ),
              '{routingAuthority}',
              jsonb_build_object(
                'capability', 'cloud',
                'queueName', ${queueName}::text,
                'routingEpoch', 2,
                'updatedAt', ${new Date().toISOString()}::text
              ),
              true
            )
          WHERE "id" = ${payload.documentId} AND "workspaceId" = ${workspaceId};
        `;

        const err = new Error('Timed out awaiting T1 enqueue ACK');
        (err as any).code = 'ETIMEDOUT';
        throw err;
      }),
      inspectJob: (ws, docId, cap, expected) => realBull.inspectJob(ws, docId, cap, expected),
      cancelJob: (ws, docId, cap) => realBull.cancelJob(ws, docId, cap),
      close: () => realBull.close(),
    };

    const service = new DocumentService(db, storage, supersededQueue);
    const dto = await service.uploadDocument({
      workspaceId,
      uploadedById: userId,
      originalName: 'case-b-supersede.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Superseded T2 wins safely'),
    });

    expect(dto.status).toBe('QUEUED');
    expect(commit).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();

    // T1 cannot regress DB from T2
    const casWithOldT1 = await db.markDocumentQueuedFromUploaded(
      dto.id,
      workspaceId,
      new Date().toISOString(),
      token1Captured,
    );
    expect((casWithOldT1?.metadata as any).dispatchIntent.intentToken).toBe(token2);
    expect((casWithOldT1?.metadata as any).routingAuthority.routingEpoch).toBe(2);

    const row = await prisma.document.findUnique({ where: { id: dto.id } });
    const meta = row?.metadata as any;
    expect(meta.dispatchIntent.intentToken).toBe(token2);
    expect(meta.routingAuthority.routingEpoch).toBe(2);

    await realBull.close();
  });

  it('A-T3 (Audit A Case C): Timeout seeing runnable job with missing/mismatched token aborts upload cleanly & releases quota', async () => {
    const { commit, release } = spyQuotaReservation();
    const realBull = new BullMQDocumentQueue(true);
    const underlyingQueue = realBull.getQueue(workspaceId, 'cloud')!;
    realQueuesToClean.push(underlyingQueue);

    let capturedDocId = '';
    let capturedT1 = '';

    const staleRedisQueue: IDocumentQueue = {
      enqueue: vi.fn().mockImplementation(async (payload) => {
        capturedDocId = payload.documentId;
        capturedT1 = payload.dispatchIntentToken!;
        // Put a runnable job into Redis WITHOUT dispatchIntentToken (malformed/stale)
        await underlyingQueue.add(
          'process-document',
          {
            documentId: payload.documentId,
            workspaceId,
            userId,
            capability: 'cloud',
          },
          {
            jobId: `proc_${payload.documentId}`,
            ...DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
          },
        );
        const err = new Error('Timed out after malformed write');
        (err as any).code = 'ETIMEDOUT';
        throw err;
      }),
      inspectJob: (ws, docId, cap, expected) => realBull.inspectJob(ws, docId, cap, expected),
      cancelJob: (ws, docId, cap) => realBull.cancelJob(ws, docId, cap),
      close: () => realBull.close(),
    };

    const service = new DocumentService(db, storage, staleRedisQueue);
    await expect(
      service.uploadDocument({
        workspaceId,
        uploadedById: userId,
        originalName: 'case-c-malformed.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Malformed Redis payload rejected'),
      }),
    ).rejects.toThrow('Timed out after malformed write');

    expect(release).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();

    const row = await prisma.document.findUnique({ where: { id: capturedDocId } });
    expect(row?.status).toBe('FAILED');
    const meta = row?.metadata as any;
    expect(meta.uploadAborted).toBe(true);
    expect(meta.dispatchIntent.intentToken).toBe(`aborted_${capturedT1}`);
    expect(meta.dispatchIntent.revokedAt).toBeTruthy();

    // T1 CAS cannot revive aborted document
    const lateCas = await db.markDocumentQueuedFromUploaded(
      capturedDocId,
      workspaceId,
      new Date().toISOString(),
      capturedT1,
    );
    expect(lateCas?.status).toBe('FAILED');
    expect((lateCas?.metadata as any).uploadAborted).toBe(true);
    expect((lateCas?.metadata as any).dispatchIntent.intentToken).toBe(`aborted_${capturedT1}`);

    await realBull.close();
  });

  it('A-T4 (Audit A Case D): Ambiguous timeout + unreachable Redis never releases PG quota, keeps UPLOADED for reconciler, and frees quota only when marked FAILED', async () => {
    const content = Buffer.from('Case D quota preservation across unreachable Redis');
    const usageBefore = await quotaService.getWorkspaceUsage(workspaceId);
    expect(usageBefore.documentCount).toBe(0);
    expect(usageBefore.storageBytes).toBe(0);

    // Spy commit/release while still delegating to real reserveUploadQuota so PG aggregate is real
    const realReserve = quotaService.reserveUploadQuota.bind(quotaService);
    const spyCommits: ReturnType<typeof vi.fn>[] = [];
    const spyReleases: ReturnType<typeof vi.fn>[] = [];
    vi.spyOn(quotaService, 'reserveUploadQuota').mockImplementation(async (ws, sz) => {
      const res = await realReserve(ws, sz);
      const cSpy = vi.fn(async () => res.commit());
      const rSpy = vi.fn(async () => res.release());
      spyCommits.push(cSpy);
      spyReleases.push(rSpy);
      return {
        workspaceId: res.workspaceId,
        fileSizeBytes: res.fileSizeBytes,
        commit: cSpy,
        release: rSpy,
      };
    });

    const unreachableQueue: IDocumentQueue = {
      enqueue: vi.fn().mockRejectedValue(Object.assign(new Error('Redis read timeout'), { code: 'ETIMEDOUT' })),
      inspectJob: vi.fn().mockResolvedValue({
        status: 'unreachable',
        runnable: false,
        matchesIntent: false,
        error: 'Redis still unreachable during inspection',
      }),
      cancelJob: vi.fn().mockResolvedValue({ removed: false }),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const service = new DocumentService(db, storage, unreachableQueue);
    const dto = await service.uploadDocument({
      workspaceId,
      uploadedById: userId,
      originalName: 'case-d-ambiguous.txt',
      mimeType: 'text/plain',
      buffer: content,
    });

    // Returns 202-compatible DTO in UPLOADED state
    expect(dto.status).toBe('UPLOADED');
    expect(spyCommits[0]).toHaveBeenCalledTimes(1);
    expect(spyReleases[0]).not.toHaveBeenCalled();

    // Real PostgreSQL document holds UPLOADED + ambiguousEnqueueAt + null enqueuedAt
    const row = await prisma.document.findUnique({ where: { id: dto.id } });
    expect(row?.status).toBe('UPLOADED');
    const meta = row?.metadata as any;
    expect(meta.uploadAborted).toBeUndefined();
    expect(meta.dispatchIntent.enqueuedAt).toBeNull();
    expect(meta.dispatchIntent.ambiguousEnqueueAt).toBeTruthy();

    // Real QuotaService usage counts UPLOADED document -> ZERO quota bypass/leak!
    const usageDuringAmbiguity = await quotaService.getWorkspaceUsage(workspaceId);
    expect(usageDuringAmbiguity.documentCount).toBe(1);
    expect(usageDuringAmbiguity.storageBytes).toBe(content.length);

    // When reconciler later hits ceiling and marks FAILED, PG quota is released cleanly
    await prisma.document.update({
      where: { id: dto.id },
      data: { status: 'FAILED', errorMessage: 'Reconciliation ceiling reached' },
    });
    const usageAfterTerminalFail = await quotaService.getWorkspaceUsage(workspaceId);
    expect(usageAfterTerminalFail.documentCount).toBe(0);
    expect(usageAfterTerminalFail.storageBytes).toBe(0);
  });

  it('A-T5 (Definite pre-enqueue refusal): ECONNREFUSED/QUEUE_UNAVAILABLE revokes intent, marks FAILED + uploadAborted=true, and releases quota', async () => {
    const { commit, release } = spyQuotaReservation();

    const deadQueue: IDocumentQueue = {
      enqueue: vi.fn().mockRejectedValue(
        Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6379'), { code: 'ECONNREFUSED' }),
      ),
      inspectJob: vi.fn().mockResolvedValue({
        status: 'unreachable',
        runnable: false,
        matchesIntent: false,
        error: 'ECONNREFUSED',
      }),
      cancelJob: vi.fn().mockResolvedValue({ removed: false }),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const service = new DocumentService(db, storage, deadQueue);
    await expect(
      service.uploadDocument({
        workspaceId,
        uploadedById: userId,
        originalName: 'conn-refused.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Immediate refusal releases quota cleanly'),
      }),
    ).rejects.toThrow('ECONNREFUSED');

    expect(release).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();

    const docs = await prisma.document.findMany({ where: { workspaceId } });
    expect(docs).toHaveLength(1);
    expect(docs[0].status).toBe('FAILED');
    const meta = docs[0].metadata as any;
    expect(meta.uploadAborted).toBe(true);
    expect(String(meta.dispatchIntent.intentToken)).toMatch(/^aborted_/);
    expect(meta.dispatchIntent.revokedAt).toBeTruthy();

    // Real quota check confirms zero quota consumed
    const usage = await quotaService.getWorkspaceUsage(workspaceId);
    expect(usage.documentCount).toBe(0);
  });

  it('Category E: Real BullMQDocumentQueue enqueues dispatchIntentToken & routingEpoch=1 into live Redis and inspectJob verifies exact match vs wrong capability queue', async () => {
    const { commit, release } = spyQuotaReservation();
    const realBull = new BullMQDocumentQueue(true);
    const cloudQueue = realBull.getQueue(workspaceId, 'cloud')!;
    const localQueue = realBull.getQueue(workspaceId, 'local')!;
    realQueuesToClean.push(cloudQueue, localQueue);

    const service = new DocumentService(db, storage, realBull);
    const dto = await service.uploadDocument({
      workspaceId,
      uploadedById: userId,
      originalName: 'live-e2e-redis.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Live BullMQ + PG dispatch intent persistence'),
    });

    expect(dto.status).toBe('QUEUED');
    expect(commit).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();

    const row = await prisma.document.findUnique({ where: { id: dto.id } });
    const meta = row?.metadata as any;
    const intentToken = meta.dispatchIntent.intentToken;
    const expectedCloudBullName = toBullQueueName(getDocumentQueueName(workspaceId, 'cloud'));

    expect(meta.dispatchIntent.queueName).toBe(expectedCloudBullName);
    expect(meta.routingAuthority.queueName).toBe(expectedCloudBullName);
    expect(meta.routingAuthority.routingEpoch).toBe(1);

    // Matching inspection returns runnable + matchesIntent = true
    const goodInspect = await realBull.inspectJob(workspaceId, dto.id, 'cloud', {
      dispatchIntentToken: intentToken,
      routingEpoch: 1,
      expectedQueueName: expectedCloudBullName,
    });
    expect(goodInspect.status).toBe('present');
    expect(goodInspect.runnable).toBe(true);
    expect(goodInspect.matchesIntent).toBe(true);

    // Wrong queue check (local vs cloud) returns absent cleanly
    const wrongQueueInspect = await realBull.inspectJob(workspaceId, dto.id, 'local', {
      dispatchIntentToken: intentToken,
      routingEpoch: 1,
    });
    expect(wrongQueueInspect.status).toBe('absent');

    // Also verify Redis connection directly using raw Queue matches payload
    const connOpts = parseRedisUrl(process.env.REDIS_URL || 'redis://localhost:6379', 'producer');
    const directQ = new Queue(expectedCloudBullName, { connection: connOpts as any });
    realQueuesToClean.push(directQ);
    const directJob = await directQ.getJob(`proc_${dto.id}`);
    expect(directJob?.data.dispatchIntentToken).toBe(intentToken);
    expect(directJob?.data.routingEpoch).toBe(1);

    await realBull.close();
  });
});
