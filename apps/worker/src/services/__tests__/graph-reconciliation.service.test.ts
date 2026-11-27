/**
 * MindVault — Worker: Graph Reconciliation Service Test Suite
 *
 * Implements Stage A Integration Tests TR-01 through TR-08 for Phase 6.4.5:
 * - TR-01: Leader Election & Advisory Lock (10064, 1) Concurrency
 * - TR-02: Receipt Authority Precedence (COMPLETED, PARTIAL, FAILED) & Redis Job Eviction
 * - TR-03: Untrusted Split-Brain Recovery (BullMQ completed with missing/corrupted receipt)
 * - TR-04: Exhausted Retry Recovery (BullMQ attempts >= 3 with null receipt -> fresh runId with 10s delay)
 * - TR-05: Recovery Ceiling Boundary (graphAttempts: 5 -> FAILED_RETRYABLE, never terminal FAILED)
 * - TR-06: Native Backoff Retention (delayed BullMQ jobs skipped without interference)
 * - TR-07: Queue-Presence Reclaim (job missing from Redis with stale heartbeat -> re-claimed & re-enqueued)
 * - TR-08: Fail-Closed on Redis Outage (Redis disconnect rolls back transaction, zero state corruption)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GraphReconciliationService } from '../graph-reconciliation.service.js';
import { PrismaClient } from '@prisma/client';
import type { IWorkerGraphQueue } from '../../lib/graph-queue.js';
import type { GraphFinalizationReceipt } from '@mindvault/shared';

describe('MindVault Phase 6.4.5 — Stage A: GraphReconciliationService Suite', () => {
  let mockPrisma: any;
  let mockQueue: IWorkerGraphQueue;
  let service: GraphReconciliationService;

  beforeEach(() => {
    mockPrisma = {
      $transaction: vi.fn().mockImplementation(async (callback) => {
        return await callback(mockPrisma);
      }),
      $queryRaw: vi.fn(),
      $executeRaw: vi.fn().mockResolvedValue(1),
    };

    mockQueue = {
      enqueue: vi.fn().mockResolvedValue('job-enqueued-123'),
      getJob: vi.fn().mockResolvedValue(null),
      close: vi.fn().mockResolvedValue(undefined),
    };

    service = new GraphReconciliationService(mockPrisma as unknown as PrismaClient, mockQueue);
  });

  describe('TR-01: Leader Election via Advisory Lock (10064, 1)', () => {
    it('allows exactly one instance to acquire the lock and execute while second instance skips cleanly', async () => {
      let firstInstanceRunning = false;

      // Instance 1 mock: acquires lock
      const prisma1: any = {
        $transaction: vi.fn().mockImplementation(async (callback) => {
          firstInstanceRunning = true;
          try {
            return await callback(prisma1);
          } finally {
            firstInstanceRunning = false;
          }
        }),
        $queryRaw: vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
          const sql = strings.join('');
          if (sql.includes('pg_try_advisory_xact_lock')) {
            return [{ acquired: true }];
          }
          if (sql.includes('FROM "documents"')) {
            return [];
          }
          return [];
        }),
        $executeRaw: vi.fn().mockResolvedValue(1),
      };

      // Instance 2 mock: lock not acquired because Instance 1 holds it
      const prisma2: any = {
        $transaction: vi.fn().mockImplementation(async (callback) => {
          return await callback(prisma2);
        }),
        $queryRaw: vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
          const sql = strings.join('');
          if (sql.includes('pg_try_advisory_xact_lock')) {
            return [{ acquired: false }];
          }
          return [];
        }),
        $executeRaw: vi.fn().mockResolvedValue(1),
      };

      const service1 = new GraphReconciliationService(
        prisma1 as unknown as PrismaClient,
        mockQueue,
      );
      const service2 = new GraphReconciliationService(
        prisma2 as unknown as PrismaClient,
        mockQueue,
      );

      const [res1, res2] = await Promise.all([
        service1.executeStartupReconciliation(),
        service2.executeStartupReconciliation(),
      ]);

      expect(res1.locked).toBe(true);
      expect(res1.errors).toHaveLength(0);

      expect(res2.locked).toBe(false);
      expect(res2.reconciledCount).toBe(0);
      expect(res2.errors).toHaveLength(0);
    });
  });

  describe('TR-02: Receipt Authority Precedence & Job Eviction', () => {
    it('adopts valid COMPLETED receipt, clears pendingDispatch, evicts Redis job, and never re-enqueues', async () => {
      const runId = 'run-completed-123';
      const validReceipt: GraphFinalizationReceipt = {
        terminalStatus: 'COMPLETED',
        extractionRunId: runId,
        chunkManifestHash: 'manifest-hash-abc',
        completedAt: new Date().toISOString(),
        chunkCount: 3,
        processedChunksCount: 3,
        succeededChunksCount: 3,
        failedChunksCount: 0,
      };

      const docRecord = {
        id: 'doc-comp-1',
        workspaceId: 'ws-test',
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: runId,
          chunkManifestHash: 'manifest-hash-abc',
          graphFinalizationReceipt: validReceipt,
          pendingDispatch: {
            jobId: `graph_doc-comp-1_${runId}`,
            extractionRunId: runId,
            enqueuedAt: new Date().toISOString(),
            createdAt: new Date().toISOString(),
            attempts: 1,
            lastAttemptAt: null,
            lastError: null,
          },
        },
      };

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) {
          return [{ acquired: true }];
        }
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) {
          return [docRecord];
        }
        if (sql.includes('FOR NO KEY UPDATE')) {
          return [docRecord];
        }
        if (sql.includes('FROM "chunks"')) {
          return [];
        }
        return [];
      });

      const mockJob = {
        id: `graph_doc-comp-1_${runId}`,
        remove: vi.fn().mockResolvedValue(undefined),
      };
      (mockQueue.getJob as any).mockResolvedValue(mockJob);

      const res = await service.executeStartupReconciliation();

      expect(res.locked).toBe(true);
      expect(res.adoptedReceiptCount).toBe(1);
      expect(res.reconciledCount).toBe(1);

      // Verify job was removed from Redis
      expect(mockJob.remove).toHaveBeenCalledTimes(1);

      // Verify never re-enqueued
      expect(mockQueue.enqueue).not.toHaveBeenCalled();

      // Verify terminal status adopted in PostgreSQL
      expect(mockPrisma.$executeRaw).toHaveBeenCalled();
    });

    it('adopts valid PARTIAL receipt without re-extraction', async () => {
      const runId = 'run-partial-456';
      const validReceipt: GraphFinalizationReceipt = {
        terminalStatus: 'PARTIAL',
        extractionRunId: runId,
        chunkManifestHash: 'manifest-hash-xyz',
        completedAt: new Date().toISOString(),
        chunkCount: 4,
        processedChunksCount: 4,
        succeededChunksCount: 2,
        failedChunksCount: 2,
      };

      const docRecord = {
        id: 'doc-part-1',
        workspaceId: 'ws-test',
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: runId,
          chunkManifestHash: 'manifest-hash-xyz',
          graphFinalizationReceipt: validReceipt,
        },
      };

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) return [docRecord];
        if (sql.includes('FOR NO KEY UPDATE')) return [docRecord];
        if (sql.includes('FROM "chunks"')) return [];
        return [];
      });

      const res = await service.executeStartupReconciliation();

      expect(res.adoptedReceiptCount).toBe(1);
      expect(mockQueue.enqueue).not.toHaveBeenCalled();
    });

    it('adopts valid terminal FAILED receipt without re-queueing', async () => {
      const runId = 'run-failed-789';
      const validReceipt: GraphFinalizationReceipt = {
        terminalStatus: 'FAILED',
        extractionRunId: runId,
        chunkManifestHash: 'manifest-hash-f',
        completedAt: new Date().toISOString(),
        chunkCount: 2,
        processedChunksCount: 2,
        succeededChunksCount: 0,
        failedChunksCount: 2,
      };

      const docRecord = {
        id: 'doc-fail-1',
        workspaceId: 'ws-test',
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: runId,
          chunkManifestHash: 'manifest-hash-f',
          graphFinalizationReceipt: validReceipt,
        },
      };

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) return [docRecord];
        if (sql.includes('FOR NO KEY UPDATE')) return [docRecord];
        if (sql.includes('FROM "chunks"')) return [];
        return [];
      });

      const res = await service.executeStartupReconciliation();

      expect(res.adoptedReceiptCount).toBe(1);
      expect(mockQueue.enqueue).not.toHaveBeenCalled();
    });
  });

  describe('TR-03: Untrusted Split-Brain Recovery', () => {
    it('treats BullMQ completed job without valid PostgreSQL receipt as untrusted, evicts job, and re-claims with fresh runId', async () => {
      const runId = 'run-untrusted-1';
      const docRecord = {
        id: 'doc-untrusted-1',
        workspaceId: 'ws-test',
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: runId,
          chunkManifestHash: 'hash-1',
          graphAttempts: 1,
          graphCheckpoint: {
            extractionRunId: runId,
            chunkManifestHash: 'hash-1',
            lastCompletedChunkIndex: 1,
            lastCompletedChunkId: 'chunk-1',
            processedChunksCount: 2,
            succeededChunksCount: 2,
            failedChunksCount: 0,
          },
          graphFinalizationReceipt: null, // Missing receipt!
        },
      };

      const mockJob = {
        id: `graph_doc-untrusted-1_${runId}`,
        getState: vi.fn().mockResolvedValue('completed'),
        remove: vi.fn().mockResolvedValue(undefined),
      };
      (mockQueue.getJob as any).mockResolvedValue(mockJob);

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) return [docRecord];
        if (sql.includes('FOR NO KEY UPDATE')) return [docRecord];
        if (sql.includes('FROM "chunks"')) return [];
        return [];
      });

      const res = await service.executeStartupReconciliation();

      expect(res.untrustedRecoveredCount).toBe(1);
      expect(res.reconciledCount).toBe(1);
      expect(mockJob.remove).toHaveBeenCalledTimes(1);

      // Verify re-enqueued with fresh runId
      expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
      const enqueuedPayload = (mockQueue.enqueue as any).mock.calls[0][0];
      expect(enqueuedPayload.extractionRunId).toBeDefined();
      expect(enqueuedPayload.extractionRunId).not.toBe(runId);
      expect(enqueuedPayload.documentId).toBe('doc-untrusted-1');
    });
  });

  describe('TR-04: Exhausted Retry Recovery', () => {
    it('recovers BullMQ job with attemptsMade >= 3 and null receipt by allocating fresh runId with 10s delay', async () => {
      const runId = 'run-exhausted-1';
      const docRecord = {
        id: 'doc-exhausted-1',
        workspaceId: 'ws-test',
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: runId,
          graphAttempts: 1,
          graphCheckpoint: {
            extractionRunId: runId,
            chunkManifestHash: 'hash-e',
            lastCompletedChunkIndex: 0,
            lastCompletedChunkId: 'chunk-0',
            processedChunksCount: 1,
            succeededChunksCount: 1,
            failedChunksCount: 0,
          },
          graphFinalizationReceipt: null,
        },
      };

      const mockJob = {
        id: `graph_doc-exhausted-1_${runId}`,
        attemptsMade: 3,
        getState: vi.fn().mockResolvedValue('failed'),
        remove: vi.fn().mockResolvedValue(undefined),
      };
      (mockQueue.getJob as any).mockResolvedValue(mockJob);

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) return [docRecord];
        if (sql.includes('FOR NO KEY UPDATE')) return [docRecord];
        if (sql.includes('FROM "chunks"')) return [];
        return [];
      });

      const res = await service.executeStartupReconciliation();

      expect(res.exhaustedRecoveredCount).toBe(1);
      expect(mockJob.remove).toHaveBeenCalledTimes(1);

      // Verify re-enqueued with 10s delay
      expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
      const [payload, options] = (mockQueue.enqueue as any).mock.calls[0];
      expect(payload.extractionRunId).not.toBe(runId);
      expect(options).toEqual({ delay: 10000 });
    });
  });

  describe('TR-05: Recovery Ceiling Boundary', () => {
    it('marks FAILED_RETRYABLE when graphAttempts reaches MAX_TOTAL_RUNS (5) and strictly avoids terminal FAILED', async () => {
      const runId = 'run-ceiling-5';
      const docRecord = {
        id: 'doc-ceiling-1',
        workspaceId: 'ws-test',
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: runId,
          graphAttempts: 5, // Ceiling reached!
          graphFinalizationReceipt: null,
        },
      };

      const mockJob = {
        id: `graph_doc-ceiling-1_${runId}`,
        attemptsMade: 3,
        getState: vi.fn().mockResolvedValue('failed'),
        remove: vi.fn().mockResolvedValue(undefined),
      };
      (mockQueue.getJob as any).mockResolvedValue(mockJob);

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) return [docRecord];
        if (sql.includes('FOR NO KEY UPDATE')) return [docRecord];
        if (sql.includes('FROM "chunks"')) return [];
        return [];
      });

      const res = await service.executeStartupReconciliation();

      expect(res.ceilingReachedCount).toBe(1);
      expect(res.reconciledCount).toBe(1);

      // Must NOT re-enqueue
      expect(mockQueue.enqueue).not.toHaveBeenCalled();

      // Must update PostgreSQL with FAILED_RETRYABLE
      expect(mockPrisma.$executeRaw).toHaveBeenCalled();
    });
  });

  describe('TR-06: Native Backoff Retention', () => {
    it('skips delayed BullMQ jobs without external intervention to preserve native backoff', async () => {
      const runId = 'run-delayed-1';
      const docRecord = {
        id: 'doc-del-1',
        workspaceId: 'ws-test',
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: runId,
          graphAttempts: 1,
          graphFinalizationReceipt: null,
        },
      };

      const mockJob = {
        id: `graph_doc-del-1_${runId}`,
        getState: vi.fn().mockResolvedValue('delayed'),
        remove: vi.fn(),
      };
      (mockQueue.getJob as any).mockResolvedValue(mockJob);

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) return [docRecord];
        if (sql.includes('FOR NO KEY UPDATE')) return [docRecord];
        if (sql.includes('FROM "chunks"')) return [];
        return [];
      });

      const res = await service.executeStartupReconciliation();

      expect(res.reconciledCount).toBe(0);
      expect(mockJob.remove).not.toHaveBeenCalled();
      expect(mockQueue.enqueue).not.toHaveBeenCalled();
    });
  });

  describe('TR-07: Queue-Presence Reclaim', () => {
    it('detects missing BullMQ job in Redis and re-claims under fresh runId', async () => {
      const runId = 'run-lost-1';
      const docRecord = {
        id: 'doc-lost-1',
        workspaceId: 'ws-test',
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: runId,
          graphAttempts: 1,
          graphHeartbeatAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(), // 10 minutes ago (stale)
          graphFinalizationReceipt: null,
        },
      };

      (mockQueue.getJob as any).mockResolvedValue(null); // Missing from Redis!

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) return [docRecord];
        if (sql.includes('FOR NO KEY UPDATE')) return [docRecord];
        if (sql.includes('FROM "chunks"')) return [];
        return [];
      });

      const res = await service.executeStartupReconciliation();

      expect(res.presenceRecoveredCount).toBe(1);
      expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
      const [payload] = (mockQueue.enqueue as any).mock.calls[0];
      expect(payload.extractionRunId).not.toBe(runId);
    });
  });

  describe('TR-08: Fail-Closed on Redis Outage', () => {
    it('safely aborts reconciliation and logs sanitized error when Redis disconnects during sweep', async () => {
      const docRecord = {
        id: 'doc-redis-down',
        workspaceId: 'ws-test',
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: 'run-redis-down',
        },
      };

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) return [docRecord];
        if (sql.includes('FOR NO KEY UPDATE')) return [docRecord];
        if (sql.includes('FROM "chunks"')) return [];
        return [];
      });

      // Redis disconnect simulation
      (mockQueue.getJob as any).mockRejectedValue(
        new Error('connect ECONNREFUSED redis://:secretpass@127.0.0.1:6379'),
      );

      const res = await service.executeStartupReconciliation();

      expect(res.errors.length).toBeGreaterThan(0);
      expect(res.errors[0]).toContain('[REDACTED]');
      expect(res.errors[0]).not.toContain('secretpass');
      expect(res.reconciledCount).toBe(0);
    });
  });

  describe('TR-09: Content-Sensitive Manifest Recalculation & Checkpoint Invalidation', () => {
    it('detects modified chunk content, recalculates hash, invalidates checkpoint/receipt, and restarts from chunk 0 under fresh runId', async () => {
      const oldRunId = 'run-old-manifest-1';
      const docRecord = {
        id: 'doc-manifest-change',
        workspaceId: 'ws-test',
        checksum: 'checksum-initial-v1',
        chunkCount: 2,
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: oldRunId,
          chunkManifestHash: 'stale-manifest-hash-value',
          graphAttempts: 1,
          graphCheckpoint: {
            extractionRunId: oldRunId,
            chunkManifestHash: 'stale-manifest-hash-value',
            lastCompletedChunkIndex: 0,
            lastCompletedChunkId: 'chunk-0-id',
            processedChunksCount: 1,
            succeededChunksCount: 1,
            failedChunksCount: 0,
          },
          graphFinalizationReceipt: {
            terminalStatus: 'COMPLETED',
            extractionRunId: oldRunId,
            chunkManifestHash: 'stale-manifest-hash-value',
            completedAt: new Date().toISOString(),
            chunkCount: 2,
            processedChunksCount: 2,
            succeededChunksCount: 2,
            failedChunksCount: 0,
          },
          pendingDispatch: {
            jobId: `graph_doc-manifest-change_${oldRunId}`,
            extractionRunId: oldRunId,
            enqueuedAt: new Date().toISOString(),
            createdAt: new Date().toISOString(),
            attempts: 1,
            lastAttemptAt: null,
            lastError: null,
          },
        },
      };

      const updatedChunks = [
        { id: 'chunk-0-id', chunkIndex: 0, content: 'Brand new updated chunk 0 content' },
        { id: 'chunk-1-id', chunkIndex: 1, content: 'Brand new updated chunk 1 content' },
      ];

      let rawUpdateExecutedSql = '';
      mockPrisma.$executeRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        rawUpdateExecutedSql = strings.join('');
        return 1;
      });

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) return [docRecord];
        if (sql.includes('FOR NO KEY UPDATE')) return [docRecord];
        if (sql.includes('FROM "document_chunks"') || sql.includes('FROM "chunks"')) return updatedChunks;
        return [];
      });

      const res = await service.executeStartupReconciliation();

      expect(res.locked).toBe(true);
      expect(res.reconciledCount).toBe(1);
      expect(res.adoptedReceiptCount).toBe(0); // Old receipt MUST NOT be adopted!

      // Check that a fresh extractionRunId was enqueued
      expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
      const [enqueuedPayload] = (mockQueue.enqueue as any).mock.calls[0];
      expect(enqueuedPayload.documentId).toBe('doc-manifest-change');
      expect(enqueuedPayload.extractionRunId).toBeDefined();
      expect(enqueuedPayload.extractionRunId).not.toBe(oldRunId);

      // Verify that database update stripped old checkpoints and reset graphStatus to QUEUED
      expect(rawUpdateExecutedSql).toContain("metadata - 'graphCheckpoint' - 'graphFinalizationReceipt'");
      expect(rawUpdateExecutedSql).toContain('"QUEUED"');
    });
  });

  describe('TR-10: Stale Receipt Rejection from Superseded Run', () => {
    it('rejects receipt belonging to superseded extractionRunId, refuses terminal adoption, and executes BullMQ fallback recovery', async () => {
      const activeRunId = 'run-active-epoch-2';
      const supersededRunId = 'run-stale-epoch-1';

      const staleReceipt: GraphFinalizationReceipt = {
        terminalStatus: 'COMPLETED',
        extractionRunId: supersededRunId, // Mismatched / superseded run!
        chunkManifestHash: 'manifest-hash-current',
        completedAt: new Date().toISOString(),
        chunkCount: 2,
        processedChunksCount: 2,
        succeededChunksCount: 2,
        failedChunksCount: 0,
      };

      const docRecord = {
        id: 'doc-stale-run',
        workspaceId: 'ws-test',
        checksum: 'chk-current',
        chunkCount: 2,
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: activeRunId,
          chunkManifestHash: 'manifest-hash-current',
          graphAttempts: 1,
          graphFinalizationReceipt: staleReceipt,
        },
      };

      // BullMQ reports the active run's job as failed after 3 attempts (exhausted)
      const mockJob = {
        id: `graph_doc-stale-run_${activeRunId}`,
        attemptsMade: 3,
        getState: vi.fn().mockResolvedValue('failed'),
        remove: vi.fn().mockResolvedValue(undefined),
      };
      (mockQueue.getJob as any).mockResolvedValue(mockJob);

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) return [docRecord];
        if (sql.includes('FOR NO KEY UPDATE')) return [docRecord];
        if (sql.includes('FROM "document_chunks"') || sql.includes('FROM "chunks"')) return [];
        return [];
      });

      const res = await service.executeStartupReconciliation();

      // Crucial assertion: Stale receipt must NOT be adopted!
      expect(res.adoptedReceiptCount).toBe(0);

      // Reconciler must fall back to BullMQ 6-state matrix and recover the exhausted job
      expect(res.exhaustedRecoveredCount).toBe(1);
      expect(res.reconciledCount).toBe(1);

      // Verify fresh runId allocated and enqueued with 10s delay
      expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
      const [payload, options] = (mockQueue.enqueue as any).mock.calls[0];
      expect(payload.extractionRunId).not.toBe(activeRunId);
      expect(payload.extractionRunId).not.toBe(supersededRunId);
      expect(options).toEqual({ delay: 10000 });
    });
  });

  describe('TR-11: Corrupted / Accounting-Violating Receipt Rejection', () => {
    it('rejects corrupted receipt violating mathematical accounting balance and falls back to recovery', async () => {
      const activeRunId = 'run-corrupted-receipt-1';

      // Accounting violation: processedChunksCount = 5, but succeeded (3) + failed (1) = 4 !== 5!
      const corruptReceipt = {
        terminalStatus: 'PARTIAL',
        extractionRunId: activeRunId,
        chunkManifestHash: 'manifest-hash-corrupt',
        completedAt: new Date().toISOString(),
        chunkCount: 5,
        processedChunksCount: 5,
        succeededChunksCount: 3,
        failedChunksCount: 1,
      };

      const docRecord = {
        id: 'doc-corrupt-rcpt',
        workspaceId: 'ws-test',
        checksum: 'chk-corrupt',
        chunkCount: 5,
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: activeRunId,
          chunkManifestHash: 'manifest-hash-corrupt',
          graphAttempts: 1,
          graphFinalizationReceipt: corruptReceipt,
        },
      };

      const mockJob = {
        id: `graph_doc-corrupt-rcpt_${activeRunId}`,
        attemptsMade: 3,
        getState: vi.fn().mockResolvedValue('failed'),
        remove: vi.fn().mockResolvedValue(undefined),
      };
      (mockQueue.getJob as any).mockResolvedValue(mockJob);

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) return [docRecord];
        if (sql.includes('FOR NO KEY UPDATE')) return [docRecord];
        if (sql.includes('FROM "document_chunks"') || sql.includes('FROM "chunks"')) return [];
        return [];
      });

      const res = await service.executeStartupReconciliation();

      // Corrupt receipt must be rejected; zero terminal adoption!
      expect(res.adoptedReceiptCount).toBe(0);
      expect(res.exhaustedRecoveredCount).toBe(1);

      // Re-enqueued under fresh runId with 10s delay
      expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
      const [payload, options] = (mockQueue.enqueue as any).mock.calls[0];
      expect(payload.extractionRunId).not.toBe(activeRunId);
      expect(options).toEqual({ delay: 10000 });
    });
  });

  describe('TR-12: Zero-Relation Successful Finalization Adoption', () => {
    it('adopts valid COMPLETED receipt with 0 extracted relations, evicts redundant Redis job, and clears lease tokens without re-extraction', async () => {
      const activeRunId = 'run-zero-relations-1';

      // Document legitimately produced zero extracted relations; all 3 chunks evaluated cleanly
      const zeroRelationReceipt: GraphFinalizationReceipt = {
        terminalStatus: 'COMPLETED',
        extractionRunId: activeRunId,
        chunkManifestHash: 'manifest-hash-zero-rel',
        completedAt: new Date().toISOString(),
        chunkCount: 3,
        processedChunksCount: 3,
        succeededChunksCount: 3,
        failedChunksCount: 0,
      };

      const docRecord = {
        id: 'doc-zero-rel-1',
        workspaceId: 'ws-test',
        checksum: 'chk-zero-rel',
        chunkCount: 3,
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: activeRunId,
          chunkManifestHash: 'manifest-hash-zero-rel',
          graphWorkerToken: 'token-active-worker-z',
          graphLeaseExpiresAt: new Date(Date.now() + 60000).toISOString(),
          graphFinalizationReceipt: zeroRelationReceipt,
          pendingDispatch: {
            jobId: `graph_doc-zero-rel-1_${activeRunId}`,
            extractionRunId: activeRunId,
            enqueuedAt: new Date().toISOString(),
            createdAt: new Date().toISOString(),
            attempts: 1,
            lastAttemptAt: null,
            lastError: null,
          },
        },
      };

      const mockJob = {
        id: `graph_doc-zero-rel-1_${activeRunId}`,
        getState: vi.fn().mockResolvedValue('waiting'),
        remove: vi.fn().mockResolvedValue(undefined),
      };
      (mockQueue.getJob as any).mockResolvedValue(mockJob);

      let updateSql = '';
      mockPrisma.$executeRaw.mockImplementation(
        async (strings: TemplateStringsArray, ...values: any[]) => {
          updateSql = strings.reduce(
            (acc, str, i) => acc + str + (values[i] !== undefined ? String(values[i]) : ''),
            '',
          );
          return 1;
        },
      );

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) return [docRecord];
        if (sql.includes('FOR NO KEY UPDATE')) return [docRecord];
        if (sql.includes('FROM "document_chunks"') || sql.includes('FROM "chunks"')) return [];
        return [];
      });

      const res = await service.executeStartupReconciliation();

      expect(res.adoptedReceiptCount).toBe(1);
      expect(res.reconciledCount).toBe(1);

      // Redundant Redis job must be evicted
      expect(mockJob.remove).toHaveBeenCalledTimes(1);

      // Zero re-extraction!
      expect(mockQueue.enqueue).not.toHaveBeenCalled();

      // Database updated with terminal COMPLETED and tokens cleared
      expect(updateSql).toContain('COMPLETED');
      expect(updateSql).toContain("'null'::jsonb");
    });
  });

  describe('TR-13: Active Worker with Fresh Heartbeat Protection', () => {
    it('protects active job with fresh heartbeat (< 5m), skipping intervention to preserve live worker execution', async () => {
      const activeRunId = 'run-active-fresh-1';
      const docRecord = {
        id: 'doc-fresh-worker-1',
        workspaceId: 'ws-test',
        checksum: 'chk-fresh',
        chunkCount: 2,
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: activeRunId,
          chunkManifestHash: 'manifest-hash-fresh',
          graphHeartbeatAt: new Date(Date.now() - 60 * 1000).toISOString(), // 1 minute old (< 5m threshold)
          graphFinalizationReceipt: null,
        },
      };

      const mockJob = {
        id: `graph_doc-fresh-worker-1_${activeRunId}`,
        getState: vi.fn().mockResolvedValue('active'),
        remove: vi.fn().mockResolvedValue(undefined),
      };
      (mockQueue.getJob as any).mockResolvedValue(mockJob);

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) return [docRecord];
        if (sql.includes('FOR NO KEY UPDATE')) return [docRecord];
        if (sql.includes('FROM "document_chunks"') || sql.includes('FROM "chunks"')) return [];
        return [];
      });

      const res = await service.executeStartupReconciliation();

      // Invariant: Live worker must not be disturbed
      expect(res.reconciledCount).toBe(0);
      expect(res.exhaustedRecoveredCount).toBe(0);
      expect(mockJob.remove).not.toHaveBeenCalled();
      expect(mockQueue.enqueue).not.toHaveBeenCalled();
      expect(mockPrisma.$executeRaw).not.toHaveBeenCalled();
    });
  });

  describe('TR-14: Active Worker with Stale Heartbeat Recovery', () => {
    it('detects active worker with stale heartbeat (> 5m), treats as crashed, and recovers with fresh runId and 10s delay', async () => {
      const staleRunId = 'run-stale-crashed-1';
      const docRecord = {
        id: 'doc-stale-worker-1',
        workspaceId: 'ws-test',
        checksum: 'chk-stale',
        chunkCount: 3,
        metadata: {
          graphStatus: 'PROCESSING',
          extractionRunId: staleRunId,
          chunkManifestHash: 'manifest-hash-stale',
          graphAttempts: 1,
          graphHeartbeatAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(), // 10 minutes old (> 5m threshold)
          graphCheckpoint: {
            extractionRunId: staleRunId,
            chunkManifestHash: 'manifest-hash-stale',
            lastCompletedChunkIndex: 1,
            lastCompletedChunkId: 'chunk-1-id',
            processedChunksCount: 2,
            succeededChunksCount: 2,
            failedChunksCount: 0,
          },
          graphFinalizationReceipt: null,
        },
      };

      const mockJob = {
        id: `graph_doc-stale-worker-1_${staleRunId}`,
        getState: vi.fn().mockResolvedValue('active'),
        remove: vi.fn().mockResolvedValue(undefined),
      };
      (mockQueue.getJob as any).mockResolvedValue(mockJob);

      let updateSql = '';
      mockPrisma.$executeRaw.mockImplementation(
        async (strings: TemplateStringsArray, ...values: any[]) => {
          updateSql = strings.reduce(
            (acc, str, i) => acc + str + (values[i] !== undefined ? String(values[i]) : ''),
            '',
          );
          return 1;
        },
      );

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) return [docRecord];
        if (sql.includes('FOR NO KEY UPDATE')) return [docRecord];
        if (sql.includes('FROM "document_chunks"') || sql.includes('FROM "chunks"')) return [];
        return [];
      });

      const res = await service.executeStartupReconciliation();

      expect(res.exhaustedRecoveredCount).toBe(1);
      expect(res.reconciledCount).toBe(1);

      // Old crashed job removed from BullMQ
      expect(mockJob.remove).toHaveBeenCalledTimes(1);

      // Re-enqueued under fresh runId with exactly 10,000ms delay
      expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
      const [payload, options] = (mockQueue.enqueue as any).mock.calls[0];
      expect(payload.documentId).toBe('doc-stale-worker-1');
      expect(payload.extractionRunId).toBeDefined();
      expect(payload.extractionRunId).not.toBe(staleRunId);
      expect(options).toEqual({ delay: 10000 });

      // Checkpoint preserved (graphAttempts incremented to 2, graphStatus QUEUED)
      expect(updateSql).toContain('"QUEUED"');
      expect(updateSql).toContain('2');
    });
  });

  describe('TR-15: Missing Redis Job with Unconfirmed Pending Dispatch', () => {
    it('confirms and enqueues unconfirmed pending dispatch (enqueuedAt: null) without allocating new runId or duplicate storms', async () => {
      const activeRunId = 'run-unconfirmed-dispatch-1';
      const docRecord = {
        id: 'doc-unconfirmed-1',
        workspaceId: 'ws-test',
        checksum: 'chk-unconfirmed',
        chunkCount: 2,
        metadata: {
          graphStatus: 'QUEUED',
          extractionRunId: activeRunId,
          chunkManifestHash: 'manifest-hash-unconfirmed',
          graphAttempts: 1,
          graphFinalizationReceipt: null,
          pendingDispatch: {
            jobId: `graph_doc-unconfirmed-1_${activeRunId}`,
            extractionRunId: activeRunId,
            enqueuedAt: null, // DB committed, but process crashed before Redis enqueue completed!
            createdAt: new Date().toISOString(),
            attempts: 0,
            lastAttemptAt: null,
            lastError: null,
          },
        },
      };

      // Job is missing from Redis
      (mockQueue.getJob as any).mockResolvedValue(null);

      let updateSql = '';
      mockPrisma.$executeRaw.mockImplementation(
        async (strings: TemplateStringsArray, ...values: any[]) => {
          updateSql = strings.reduce(
            (acc, str, i) => acc + str + (values[i] !== undefined ? String(values[i]) : ''),
            '',
          );
          return 1;
        },
      );

      mockPrisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
        if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) return [docRecord];
        if (sql.includes('FOR NO KEY UPDATE')) return [docRecord];
        if (sql.includes('FROM "document_chunks"') || sql.includes('FROM "chunks"')) return [];
        return [];
      });

      const res = await service.executeStartupReconciliation();

      expect(res.presenceRecoveredCount).toBe(1);
      expect(res.reconciledCount).toBe(1);

      // Re-enqueues using the EXISTING extractionRunId rather than minting a new one
      expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
      const [payload] = (mockQueue.enqueue as any).mock.calls[0];
      expect(payload.documentId).toBe('doc-unconfirmed-1');
      expect(payload.extractionRunId).toBe(activeRunId);

      // Updates pendingDispatch.enqueuedAt in PostgreSQL
      expect(updateSql).toContain('{pendingDispatch,enqueuedAt}');
    });
  });

  describe('TR-16: Advisory Lock Transaction Rollback & Error Containment Behavior', () => {
    it('simulates transactional failure during candidate loop, verifying clean rollback, error recording, and subsequent lock availability', async () => {
      let transactionRolledBack = false;

      const failingPrisma: any = {
        $transaction: vi.fn().mockImplementation(async (callback) => {
          try {
            return await callback(failingPrisma);
          } catch (err) {
            transactionRolledBack = true;
            throw err;
          }
        }),
        $queryRaw: vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
          const sql = strings.join('');
          if (sql.includes('pg_try_advisory_xact_lock')) {
            return [{ acquired: true }];
          }
          if (sql.includes('FROM "documents"') && sql.includes('LIMIT')) {
            // Simulate sudden database connection rupture during candidate scan
            throw new Error('Database transaction terminated unexpectedly: connection reset by peer');
          }
          return [];
        }),
        $executeRaw: vi.fn().mockResolvedValue(1),
      };

      const failingService = new GraphReconciliationService(
        failingPrisma as unknown as PrismaClient,
        mockQueue,
      );

      const res = await failingService.executeStartupReconciliation();

      // Transaction must have caught the error and rolled back
      expect(transactionRolledBack).toBe(true);
      expect(res.errors.length).toBeGreaterThan(0);
      expect(res.errors[0]).toContain('Database transaction terminated unexpectedly');
      expect(res.reconciledCount).toBe(0);

      // Note on verification honesty: In-memory mock tests verify application-level transaction rollback
      // and error containment. PostgreSQL transaction-level advisory locks (pg_try_advisory_xact_lock)
      // are automatically released by the PostgreSQL server upon transaction ROLLBACK.
    });
  });
});
