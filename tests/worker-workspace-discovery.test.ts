import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import {
  getDocumentQueueName,
  getGraphQueueName,
  toBullQueueName,
  type ProcessDocumentJobPayload,
} from '@mindvault/shared';
import { BullMQDocumentQueue } from '../apps/api/src/modules/document/document.queue.js';
import { WorkerService } from '../apps/worker/src/worker.js';
import { GraphExtractionWorker } from '../apps/worker/src/modules/graph/worker/graph-extraction.worker.js';
import { prisma } from '../apps/worker/src/lib/prisma.js';

const LOCAL_REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';

describe('MindVault — Workspace Queue Discovery & Ghost Validation Suite (Scope D)', () => {
  let redisClient: Redis;
  let testUserId: string;
  const createdWorkspaceIds: string[] = [];

  const originalEnv = {
    AUTHORIZED_WORKSPACE_ID: process.env.AUTHORIZED_WORKSPACE_ID,
    AUTHORIZED_WORKSPACE_IDS: process.env.AUTHORIZED_WORKSPACE_IDS,
    WORKER_TYPE: process.env.WORKER_TYPE,
    REDIS_URL: process.env.REDIS_URL,
  };

  beforeAll(async () => {
    redisClient = new Redis(LOCAL_REDIS_URL, { maxRetriesPerRequest: 1 });
    const pong = await redisClient.ping();
    expect(pong).toBe('PONG');

    // Find or create a test owner for test workspaces
    let user = await prisma.user.findFirst({ select: { id: true } });
    if (!user) {
      user = await prisma.user.create({
        data: {
          id: `usr-test-${Date.now()}`,
          name: 'Test Worker User',
          email: `test_worker_${Date.now()}@test.local`,
          passwordHash: 'dummy_hash_for_test',
        },
        select: { id: true },
      });
    }
    testUserId = user.id;
  });

  afterAll(async () => {
    // Clean up test workspaces from database
    if (createdWorkspaceIds.length > 0) {
      await prisma.workspace.deleteMany({
        where: { id: { in: createdWorkspaceIds } },
      });
    }

    // Clean up test queues in Redis
    for (const wsId of createdWorkspaceIds) {
      const qCloud = `bull:${toBullQueueName(getDocumentQueueName(wsId, 'cloud'))}`;
      const qLocal = `bull:${toBullQueueName(getDocumentQueueName(wsId, 'local'))}`;
      const keys = await redisClient.keys(`${qCloud}*`);
      const localKeys = await redisClient.keys(`${qLocal}*`);
      const allKeys = [...keys, ...localKeys];
      if (allKeys.length > 0) {
        await redisClient.del(...allKeys);
      }
    }

    await redisClient.quit();

    // Restore environment
    for (const [key, val] of Object.entries(originalEnv)) {
      if (val !== undefined) {
        process.env[key] = val;
      } else {
        delete process.env[key];
      }
    }
  });

  beforeEach(() => {
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    process.env.REDIS_URL = LOCAL_REDIS_URL;
  });

  afterEach(() => {
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
  });

  // =========================================================================
  // Test 1 — Ghost workspace rejection
  // =========================================================================
  it('Test 1: Ghost workspace — A nonexistent configured workspace is rejected with a clear error', async () => {
    const phantomId = `phantom-ws-${Date.now()}-nonexistent`;
    process.env.AUTHORIZED_WORKSPACE_ID = phantomId;
    process.env.WORKER_TYPE = 'cloud';

    const worker = new WorkerService();

    // 1. resolveWorkspaces fails closed
    await expect(worker.resolveWorkspaces()).rejects.toThrow(
      `Configured AUTHORIZED_WORKSPACE_ID "${phantomId}" does not exist in the database.`,
    );

    // 2. worker.start fails closed and does not report readiness
    await expect(worker.start({ forceLiveBullMQ: true })).rejects.toThrow(
      `Configured AUTHORIZED_WORKSPACE_ID "${phantomId}" does not exist in the database.`,
    );

    expect(worker.getRegisteredWorkspaces()).toHaveLength(0);
    expect(worker.getActiveStatus()).toBe(false);
  });

  // =========================================================================
  // Test 2 — Valid restricted workspace
  // =========================================================================
  it('Test 2: Valid restricted workspace — A real configured workspace remains restricted correctly, preserving companion isolation', async () => {
    const validWs = await prisma.workspace.create({
      data: {
        id: `ws-restricted-${Date.now()}`,
        name: 'Restricted Test WS',
        slug: `restricted-ws-${Date.now()}`,
        members: {
          create: {
            userId: testUserId,
            role: 'OWNER',
          },
        },
      },
    });
    createdWorkspaceIds.push(validWs.id);

    process.env.AUTHORIZED_WORKSPACE_ID = validWs.id;
    process.env.WORKER_TYPE = 'local';

    const worker = new WorkerService();
    await worker.start({ forceLiveBullMQ: true });

    try {
      // 1. Worker is registered strictly for the authorized workspace
      expect(worker.getRegisteredWorkspaces()).toEqual([validWs.id]);

      // 2. Attempt to register a foreign workspace is defensively rejected
      const foreignWsId = `ws-foreign-${Date.now()}`;
      await worker.registerWorkspace(foreignWsId);
      expect(worker.getRegisteredWorkspaces()).toEqual([validWs.id]);
      expect(worker.getRegisteredWorkspaces()).not.toContain(foreignWsId);
    } finally {
      await worker.stop();
    }
  });

  // =========================================================================
  // Test 3 — Unrestricted cloud discovery
  // =========================================================================
  it('Test 3: Unrestricted cloud discovery — When workspace restriction is absent and WORKER_TYPE=cloud, multiple valid database workspaces are discovered and registered', async () => {
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    process.env.WORKER_TYPE = 'cloud';

    const ws1 = await prisma.workspace.create({
      data: {
        id: `ws-cloud-disc-1-${Date.now()}`,
        name: 'Cloud Discovery WS 1',
        slug: `cloud-disc-1-${Date.now()}`,
        members: {
          create: {
            userId: testUserId,
            role: 'OWNER',
          },
        },
      },
    });
    const ws2 = await prisma.workspace.create({
      data: {
        id: `ws-cloud-disc-2-${Date.now()}`,
        name: 'Cloud Discovery WS 2',
        slug: `cloud-disc-2-${Date.now()}`,
        members: {
          create: {
            userId: testUserId,
            role: 'OWNER',
          },
        },
      },
    });
    createdWorkspaceIds.push(ws1.id, ws2.id);

    const worker = new WorkerService();
    await worker.start({ forceLiveBullMQ: true });

    try {
      const registered = worker.getRegisteredWorkspaces();
      expect(registered).toContain(ws1.id);
      expect(registered).toContain(ws2.id);
      expect(registered.length).toBeGreaterThanOrEqual(2);

      const registeredQueues = worker.getRegisteredQueues();
      expect(registeredQueues).toContain(getDocumentQueueName(ws1.id, 'cloud'));
      expect(registeredQueues).toContain(getDocumentQueueName(ws2.id, 'cloud'));
    } finally {
      await worker.stop();
    }
  });

  // =========================================================================
  // Test 4 — Queue-consumption regression
  // =========================================================================
  it('Test 4: Queue-consumption regression — Jobs enqueued using the existing API queue naming convention can be consumed by the discovered worker queues', async () => {
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    process.env.WORKER_TYPE = 'cloud';

    const testWs = await prisma.workspace.create({
      data: {
        id: `ws-consumption-${Date.now()}`,
        name: 'Consumption Test WS',
        slug: `consumption-ws-${Date.now()}`,
        members: {
          create: {
            userId: testUserId,
            role: 'OWNER',
          },
        },
      },
    });
    createdWorkspaceIds.push(testWs.id);

    const processedDocIds: string[] = [];
    let resolveJob: () => void;
    const jobPromise = new Promise<void>((resolve) => {
      resolveJob = resolve;
    });

    const mockPipeline: any = {
      processDocument: async (payload: ProcessDocumentJobPayload) => {
        processedDocIds.push(payload.documentId);
        resolveJob();
      },
    };

    const worker = new WorkerService(mockPipeline);
    await worker.start({ forceLiveBullMQ: true });

    const docQueue = new BullMQDocumentQueue(true);
    const targetDocId = `doc-consumption-${Date.now()}`;

    try {
      // Enqueue job using the exact API BullMQ producer method
      await docQueue.enqueue({
        documentId: targetDocId,
        workspaceId: testWs.id,
        userId: testUserId,
        capability: 'cloud',
        requiresLocal: false,
      });

      // Await consumption by the worker
      await jobPromise;
      expect(processedDocIds).toContain(targetDocId);
    } finally {
      await docQueue.close();
      await worker.stop();
    }
  });

  // =========================================================================
  // Test 5 — Dynamic discovery
  // =========================================================================
  it('Test 5: Dynamic discovery — A workspace created after worker startup is registered through the existing discovery mechanism', async () => {
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    process.env.WORKER_TYPE = 'cloud';

    const worker = new WorkerService();
    await worker.start({ forceLiveBullMQ: true, enableDiscoveryTimer: false });

    try {
      // Workspace created AFTER worker has already started
      const lateWs = await prisma.workspace.create({
        data: {
          id: `ws-late-${Date.now()}`,
          name: 'Late Created WS',
          slug: `late-ws-${Date.now()}`,
          members: {
            create: {
              userId: testUserId,
              role: 'OWNER',
            },
          },
        },
      });
      createdWorkspaceIds.push(lateWs.id);

      // Verify not yet registered
      expect(worker.getRegisteredWorkspaces()).not.toContain(lateWs.id);

      // Trigger dynamic discovery sweep (the function invoked by the 30s timer)
      await worker.discoverWorkspaces();

      // Verify newly discovered workspace was registered on the fly
      expect(worker.getRegisteredWorkspaces()).toContain(lateWs.id);
      expect(worker.getRegisteredQueues()).toContain(getDocumentQueueName(lateWs.id, 'cloud'));
    } finally {
      await worker.stop();
    }
  });

  // =========================================================================
  // Test 6 — Graph worker consistency
  // =========================================================================
  it('Test 6: Graph worker consistency — GraphExtractionWorker follows intended workspace-resolution rules and validates ghost workspace configuration consistently', async () => {
    const phantomGraphId = `phantom-graph-ws-${Date.now()}`;
    process.env.AUTHORIZED_WORKSPACE_ID = phantomGraphId;
    process.env.WORKER_TYPE = 'cloud';

    const graphWorker = new GraphExtractionWorker();

    // 1. Rejects ghost workspace ID
    await expect(graphWorker.resolveWorkspaces()).rejects.toThrow(
      `Configured AUTHORIZED_WORKSPACE_ID "${phantomGraphId}" does not exist in the database.`,
    );

    // 2. Unrestricted discovery returns valid database workspaces
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    const discovered = await graphWorker.resolveWorkspaces();
    expect(discovered.length).toBeGreaterThanOrEqual(1);
  });

  // =========================================================================
  // Test 7 — Isolation
  // =========================================================================
  it('Test 7: Isolation — Cloud worker does not subscribe to or consume local-companion queues', async () => {
    delete process.env.AUTHORIZED_WORKSPACE_ID;
    delete process.env.AUTHORIZED_WORKSPACE_IDS;
    process.env.WORKER_TYPE = 'cloud';

    const testWs = await prisma.workspace.create({
      data: {
        id: `ws-isolation-test-${Date.now()}`,
        name: 'Isolation Test WS',
        slug: `isolation-ws-${Date.now()}`,
        members: {
          create: {
            userId: testUserId,
            role: 'OWNER',
          },
        },
      },
    });
    createdWorkspaceIds.push(testWs.id);

    const worker = new WorkerService();
    await worker.start({ forceLiveBullMQ: true });

    try {
      // Cloud worker must register cloud queue, NOT local queue
      const registeredQueues = worker.getRegisteredQueues();
      expect(registeredQueues).toContain(getDocumentQueueName(testWs.id, 'cloud'));
      expect(registeredQueues).not.toContain(getDocumentQueueName(testWs.id, 'local'));

      // Enqueue job directly into the local queue
      const safeLocalQueue = toBullQueueName(getDocumentQueueName(testWs.id, 'local'));
      const localQueue = new Queue(safeLocalQueue, {
        connection: { host: '127.0.0.1', port: 6379 },
      });

      const docLocalId = `doc-local-job-${Date.now()}`;
      await localQueue.add('process-document', {
        documentId: docLocalId,
        workspaceId: testWs.id,
        capability: 'local',
        requiresLocal: true,
      });

      // Wait 1.5 seconds to ensure cloud worker never consumes local job
      await new Promise((r) => setTimeout(r, 1500));

      const waitingCount = await localQueue.getWaitingCount();
      expect(waitingCount).toBe(1);

      await localQueue.close();
    } finally {
      await worker.stop();
    }
  });
});
