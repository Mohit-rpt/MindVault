/**
 * MindVault — Worker: Periodic Document Ingestion Reconciliation Service (Phase C)
 *
 * Implements the decoupled two-phase periodic reconciler audited across Phase C:
 * - Phase A (PostgreSQL-only interactive transaction under pg_try_advisory_xact_lock(10064, 3)):
 *   Selects FIFO-ordered candidates (UPLOADED past 30s grace, QUEUED, PROCESSING), ignoring
 *   uploadAborted / COMPLETED / DELETING / FAILED rows, and stamps a durable reconcilerClaim
 *   (TTL 180s) WITHOUT advancing lastReconciledAt.
 * - Phase B (Outside DB transactions, best-effort bounded within 110s soft deadline):
 *   Inspects BullMQ/Redis state with 5s timeouts, uses race-free safeEnsureJobEnqueued
 *   (no updateData()), enforces recovery ceiling (MAX_RECONCILIATION_COUNT = 3) with
 *   active-lease exclusion, and commits every transition under strict CAS fencing.
 * - Shutdown & Redis outage cleanup: releases uninspected claims without advancing
 *   lastReconciledAt so FIFO ordering is preserved across restarts/outages.
 */

import crypto from 'node:crypto';
import os from 'node:os';
import { PrismaClient } from '@prisma/client';
import { Queue } from 'bullmq';
import {
  DEFAULT_REDIS_OP_TIMEOUT_MS,
  DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
  getDocumentQueueName,
  inspectQueueJobSafely,
  isValidDispatchIntentToken,
  isValidRoutingEpoch,
  parseRedisUrl,
  safeEnsureJobEnqueued,
  toBullQueueName,
  type BullMQQueueLike,
  type IngestionDispatchIntent,
  type IngestionJobOwner,
  type IngestionRoutingAuthority,
  type ProcessDocumentJobPayload,
} from '@mindvault/shared';
import { Logger } from '../utils/logger.js';
import { sanitizeErrorMessage } from './dispatch-recovery.service.js';
import { env } from '../config/env.js';
import { PrismaWorkerDatabaseService, type ReconcilerCandidateRow } from '../lib/db.js';
import { prisma as defaultPrisma } from '../lib/prisma.js';
import {
  MAX_RECONCILIATION_COUNT,
  RECONCILER_BATCH_SIZE,
  RECONCILER_CLAIM_TTL_MS,
  RECONCILER_SOFT_DEADLINE_MS,
  UPLOAD_DISPATCH_GRACE_MS,
} from '../lib/ingestion-lease.js';

export interface IngestionReconciliationSweepResult {
  locked: boolean;
  sweepToken: string;
  claimedCount: number;
  inspectedCount: number;
  confirmedUploadedCount: number;
  recoveredUploadedCount: number;
  recoveredQueuedCount: number;
  recoveredProcessingCount: number;
  ceilingFailedCount: number;
  touchedHealthyCount: number;
  releasedUninspectedCount: number;
  abortedEarlyReason: 'shutdown' | 'deadline' | 'claim_lost' | 'redis_error' | null;
  errors: string[];
}

export interface IngestionReconciliationOptions {
  batchSize?: number;
  claimTtlMs?: number;
  softDeadlineMs?: number;
  uploadGraceMs?: number;
  redisTimeoutMs?: number;
  instanceId?: string;
  workspaceIds?: string[];
  queueFactory?: (bullQueueName: string) => BullMQQueueLike<ProcessDocumentJobPayload>;
  onBeforeCandidateInspect?: (
    candidate: ReconcilerCandidateRow,
    sweepToken: string,
    index: number,
  ) => Promise<void> | void;
  onAfterCandidateRedisEnsure?: (
    candidate: ReconcilerCandidateRow,
    sweepToken: string,
    index: number,
  ) => Promise<void> | void;
}

function parseSafeNonNegInt(val: unknown): number {
  if (typeof val === 'number') {
    return Number.isSafeInteger(val) && val >= 0 ? val : 0;
  }
  if (typeof val === 'string' && /^[0-9]{1,9}$/.test(val)) {
    const parsed = Number(val);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
  }
  return 0;
}

function parseSafeFutureIsoMs(val: unknown): number | null {
  if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(val)) {
    return null;
  }
  const ms = Date.parse(val);
  return Number.isFinite(ms) ? ms : null;
}

export class IngestionReconciliationService {
  private readonly logger = new Logger('IngestionReconciliationService');
  private readonly prisma: PrismaClient;
  private readonly db: PrismaWorkerDatabaseService;
  private readonly batchSize: number;
  private readonly claimTtlMs: number;
  private readonly softDeadlineMs: number;
  private readonly uploadGraceMs: number;
  private readonly redisTimeoutMs: number;
  private readonly instanceId: string;
  private readonly workspaceIds?: string[];
  private readonly queueFactory?: (bullQueueName: string) => BullMQQueueLike<ProcessDocumentJobPayload>;
  private readonly onBeforeCandidateInspect?: IngestionReconciliationOptions['onBeforeCandidateInspect'];
  private readonly onAfterCandidateRedisEnsure?: IngestionReconciliationOptions['onAfterCandidateRedisEnsure'];

  private readonly ownedQueues = new Map<string, BullMQQueueLike<ProcessDocumentJobPayload>>();
  private isRunning = false;
  private isStopping = false;
  private pgVersionChecked = false;
  private timer: NodeJS.Timeout | null = null;
  private activeSweepPromise: Promise<IngestionReconciliationSweepResult> | null = null;

  constructor(
    prismaOrDb?: PrismaClient | PrismaWorkerDatabaseService,
    options?: IngestionReconciliationOptions,
  ) {
    if (prismaOrDb instanceof PrismaWorkerDatabaseService) {
      this.db = prismaOrDb;
      this.prisma = (prismaOrDb as any).prisma || defaultPrisma;
    } else {
      this.prisma = prismaOrDb || defaultPrisma;
      this.db = new PrismaWorkerDatabaseService(this.prisma);
    }

    this.batchSize = options?.batchSize ?? RECONCILER_BATCH_SIZE;
    this.claimTtlMs = options?.claimTtlMs ?? RECONCILER_CLAIM_TTL_MS;
    this.softDeadlineMs = options?.softDeadlineMs ?? RECONCILER_SOFT_DEADLINE_MS;
    this.uploadGraceMs = options?.uploadGraceMs ?? UPLOAD_DISPATCH_GRACE_MS;
    this.redisTimeoutMs = options?.redisTimeoutMs ?? DEFAULT_REDIS_OP_TIMEOUT_MS;
    this.instanceId =
      options?.instanceId ||
      `reconciler:${os.hostname()}:${process.pid}:${crypto.randomUUID().slice(0, 8)}`;
    this.workspaceIds = options?.workspaceIds;
    this.queueFactory = options?.queueFactory;
    this.onBeforeCandidateInspect = options?.onBeforeCandidateInspect;
    this.onAfterCandidateRedisEnsure = options?.onAfterCandidateRedisEnsure;
  }

  public start(intervalMs = 60_000): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.isStopping = false;
    this.logger.info(`Starting IngestionReconciliationService (interval: ${intervalMs}ms)`);

    this.timer = setInterval(() => {
      this.executeSweep().catch((err) => {
        this.logger.error(
          `Periodic ingestion reconciliation sweep failed: ${sanitizeErrorMessage(err?.message)}`,
        );
      });
    }, intervalMs);
    this.timer.unref?.();
  }

  public async stop(): Promise<void> {
    this.isStopping = true;
    this.isRunning = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    if (this.activeSweepPromise) {
      this.logger.info('Awaiting in-flight ingestion reconciliation sweep before stopping...');
      try {
        await this.activeSweepPromise;
      } catch {
        // Ignore sweep error during shutdown
      }
    }

    await this.closeOwnedQueues();
    this.logger.info('IngestionReconciliationService stopped cleanly');
  }

  public async executeSweep(): Promise<IngestionReconciliationSweepResult> {
    if (this.activeSweepPromise) {
      return this.activeSweepPromise;
    }
    this.activeSweepPromise = this.internalExecuteSweep().finally(() => {
      this.activeSweepPromise = null;
    });
    return this.activeSweepPromise;
  }

  private getTargetQueue(bullQueueName: string): BullMQQueueLike<ProcessDocumentJobPayload> {
    const normalized = toBullQueueName(bullQueueName);
    const cached = this.ownedQueues.get(normalized);
    if (cached) {
      return cached;
    }

    if (this.queueFactory) {
      const customQ = this.queueFactory(normalized);
      this.ownedQueues.set(normalized, customQ);
      return customQ;
    }

    const redisUrl = process.env.REDIS_URL || env.REDIS_URL;
    const conn = parseRedisUrl(redisUrl, 'producer');
    const q = new Queue<ProcessDocumentJobPayload>(normalized, {
      connection: {
        ...conn,
        commandTimeout: this.redisTimeoutMs,
      } as any,
    }) as unknown as BullMQQueueLike<ProcessDocumentJobPayload>;
    this.ownedQueues.set(normalized, q);
    return q;
  }

  private async closeOwnedQueues(): Promise<void> {
    for (const q of this.ownedQueues.values()) {
      const closable = q as BullMQQueueLike<any> & { close?: () => Promise<void> };
      if (typeof closable.close === 'function') {
        try {
          await closable.close();
        } catch {
          // ignore close error
        }
      }
    }
    this.ownedQueues.clear();
  }

  private async releaseUninspectedIds(ids: string[], sweepToken: string): Promise<number> {
    if (ids.length === 0) return 0;
    try {
      return await this.db.releaseUninspectedReconcilerClaims({
        documentIds: ids,
        sweepToken,
      });
    } catch (err: any) {
      this.logger.warn(
        `Failed to release uninspected reconciler claims: ${sanitizeErrorMessage(err?.message)}`,
      );
      return 0;
    }
  }

  private async isClaimStillHeld(documentId: string, sweepToken: string): Promise<boolean> {
    try {
      const doc = await this.db.findDocumentById(documentId);
      const claim = doc?.metadata?.reconcilerClaim;
      if (!claim || typeof claim !== 'object') return false;
      if (claim.token !== sweepToken) return false;
      const expMs = parseSafeFutureIsoMs(claim.expiresAt);
      return expMs !== null && expMs > Date.now();
    } catch {
      return false;
    }
  }

  private async internalExecuteSweep(): Promise<IngestionReconciliationSweepResult> {
    const sweepToken = crypto.randomUUID();
    const result: IngestionReconciliationSweepResult = {
      locked: false,
      sweepToken,
      claimedCount: 0,
      inspectedCount: 0,
      confirmedUploadedCount: 0,
      recoveredUploadedCount: 0,
      recoveredQueuedCount: 0,
      recoveredProcessingCount: 0,
      ceilingFailedCount: 0,
      touchedHealthyCount: 0,
      releasedUninspectedCount: 0,
      abortedEarlyReason: null,
      errors: [],
    };

    if (this.isStopping) {
      result.abortedEarlyReason = 'shutdown';
      return result;
    }

    try {
      if (!this.pgVersionChecked) {
        await this.db.assertPostgresVersion16Plus();
        this.pgVersionChecked = true;
      }

      // Phase A: PostgreSQL-only leader election & durable FIFO claim
      const claimPhase = await this.db.claimReconciliationCandidates({
        sweepToken,
        ownerId: this.instanceId,
        batchSize: this.batchSize,
        claimTtlMs: this.claimTtlMs,
        uploadGraceMs: this.uploadGraceMs,
        workspaceIds: this.workspaceIds,
      });

      result.locked = claimPhase.locked;
      if (!claimPhase.locked || claimPhase.candidates.length === 0) {
        return result;
      }

      const candidates = claimPhase.candidates;
      result.claimedCount = candidates.length;

      // Phase B: Redis & atomic standalone CAS mutations outside transactions
      const sweepStartMs = Date.now();
      for (let idx = 0; idx < candidates.length; idx++) {
        if (this.isStopping) {
          result.abortedEarlyReason = 'shutdown';
          const remainingIds = candidates.slice(idx).map((c) => c.id);
          result.releasedUninspectedCount += await this.releaseUninspectedIds(
            remainingIds,
            sweepToken,
          );
          break;
        }

        if (Date.now() - sweepStartMs >= this.softDeadlineMs) {
          result.abortedEarlyReason = 'deadline';
          const remainingIds = candidates.slice(idx).map((c) => c.id);
          result.releasedUninspectedCount += await this.releaseUninspectedIds(
            remainingIds,
            sweepToken,
          );
          break;
        }

        const doc = candidates[idx];
        result.inspectedCount++;

        if (this.onBeforeCandidateInspect) {
          await this.onBeforeCandidateInspect(doc, sweepToken, idx);
        }

        const outcome = await this.reconcileSingleCandidate(doc, sweepToken, idx, result);
        if (outcome === 'abort_redis_error') {
          result.abortedEarlyReason = 'redis_error';
          // Preserve FIFO position for this and all remaining candidates
          const remainingIds = candidates.slice(idx).map((c) => c.id);
          result.releasedUninspectedCount += await this.releaseUninspectedIds(
            remainingIds,
            sweepToken,
          );
          break;
        }
        if (outcome === 'abort_claim_lost') {
          result.abortedEarlyReason = 'claim_lost';
          const remainingIds = candidates.slice(idx + 1).map((c) => c.id);
          result.releasedUninspectedCount += await this.releaseUninspectedIds(
            remainingIds,
            sweepToken,
          );
          break;
        }
      }
    } catch (err: any) {
      const sanitized = sanitizeErrorMessage(err?.message || 'Ingestion reconciliation error');
      result.errors.push(sanitized);
      this.logger.error(`Ingestion reconciliation sweep failed: ${sanitized}`);
    }

    return result;
  }

  private async reconcileSingleCandidate(
    doc: ReconcilerCandidateRow,
    sweepToken: string,
    index: number,
    result: IngestionReconciliationSweepResult,
  ): Promise<'continue' | 'abort_redis_error' | 'abort_claim_lost'> {
    const meta = (doc.metadata && typeof doc.metadata === 'object' ? doc.metadata : {}) as Record<
      string,
      any
    >;

    if (meta.uploadAborted === true || meta.dispatchIntent?.revokedAt) {
      await this.releaseUninspectedIds([doc.id], sweepToken);
      return 'continue';
    }

    const safeCount = parseSafeNonNegInt(meta.reconciliationCount);
    const safeGen = parseSafeNonNegInt(meta.ingestionLeaseGeneration);

    const rawAuth = meta.routingAuthority;
    const hasValidAuth =
      Boolean(rawAuth && typeof rawAuth === 'object' && !Array.isArray(rawAuth)) &&
      typeof rawAuth.queueName === 'string' &&
      rawAuth.queueName.trim().length > 0 &&
      isValidRoutingEpoch(rawAuth.routingEpoch);

    const observedEpoch: number | null = hasValidAuth ? rawAuth.routingEpoch : null;
    const capability: 'local' | 'cloud' = hasValidAuth
      ? rawAuth.capability === 'local'
        ? 'local'
        : 'cloud'
      : meta.requiresLocal === true || meta.capability === 'local'
        ? 'local'
        : 'cloud';

    const targetQueueName = hasValidAuth
      ? toBullQueueName(rawAuth.queueName)
      : toBullQueueName(getDocumentQueueName(doc.workspaceId, capability));

    const rawIntent = meta.dispatchIntent;
    const observedIntentToken: string | null =
      rawIntent && typeof rawIntent === 'object' && isValidDispatchIntentToken(rawIntent.intentToken)
        ? rawIntent.intentToken
        : null;

    const observedAttemptToken =
      typeof meta.ingestionAttemptToken === 'string' ? meta.ingestionAttemptToken : null;
    const observedOwner =
      meta.ingestionJobOwner &&
      typeof meta.ingestionJobOwner === 'object' &&
      meta.ingestionJobOwner.workspaceId &&
      meta.ingestionJobOwner.queueName &&
      meta.ingestionJobOwner.jobId
        ? (meta.ingestionJobOwner as IngestionJobOwner)
        : null;

    // Live worker check before hitting Redis when PROCESSING lease clearly unexpired
    if (doc.status === 'PROCESSING' && observedAttemptToken) {
      const expMs = parseSafeFutureIsoMs(meta.ingestionLeaseExpiresAt);
      if (expMs !== null && expMs > Date.now() + 2000) {
        const touched = await this.db.touchAndReleaseReconcilerClaim({
          documentId: doc.id,
          workspaceId: doc.workspaceId,
          sweepToken,
        });
        if (!touched && !(await this.isClaimStillHeld(doc.id, sweepToken))) {
          return 'abort_claim_lost';
        }
        if (touched) result.touchedHealthyCount++;
        return 'continue';
      }
    }

    const jobId = `proc_${doc.id}`;
    const targetQueue = this.getTargetQueue(targetQueueName);

    const inspection = await inspectQueueJobSafely(
      targetQueue,
      jobId,
      {
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        dispatchIntentToken: observedIntentToken ?? undefined,
        routingEpoch: observedEpoch ?? undefined,
        expectedQueueName: targetQueueName,
      },
      this.redisTimeoutMs,
    );

    if (inspection.status === 'unreachable') {
      const errMsg = sanitizeErrorMessage(inspection.error || 'Redis unreachable during inspect');
      result.errors.push(errMsg);
      return 'abort_redis_error';
    }

    // ----------------------------------------------------------------------
    // Branch 1: UPLOADED (past grace period)
    // ----------------------------------------------------------------------
    if (doc.status === 'UPLOADED') {
      const matchesLegacy =
        observedIntentToken === null &&
        observedEpoch === null &&
        inspection.jobData?.dispatchIntentToken === undefined &&
        inspection.jobData?.routingEpoch === undefined;

      if (
        inspection.status === 'present' &&
        inspection.runnable &&
        (observedIntentToken !== null ? inspection.matchesIntent : matchesLegacy)
      ) {
        // Lost ACK recovery: job already runnable with matching intent -> commit QUEUED
        const confirmed = await this.db.confirmUploadedIntentDispatched({
          documentId: doc.id,
          workspaceId: doc.workspaceId,
          sweepToken,
          expectedIntentToken: observedIntentToken,
          expectedEpoch: observedEpoch,
        });
        if (confirmed) {
          result.confirmedUploadedCount++;
          return 'continue';
        }
        return (await this.isClaimStillHeld(doc.id, sweepToken)) ? 'continue' : 'abort_claim_lost';
      }

      if (safeCount >= MAX_RECONCILIATION_COUNT) {
        const failedAtCeiling = await this.db.failReconciliationCeiling({
          documentId: doc.id,
          workspaceId: doc.workspaceId,
          sweepToken,
          observedStatus: 'UPLOADED',
          observedGeneration: safeGen,
          observedAttemptToken: null,
          observedOwner: null,
          observedIntentToken,
          observedEpoch,
        });
        if (failedAtCeiling) {
          result.ceilingFailedCount++;
          return 'continue';
        }
        return (await this.isClaimStillHeld(doc.id, sweepToken)) ? 'continue' : 'abort_claim_lost';
      }

      // Rotate dispatch intent in DB BEFORE touching Redis so stale T1 cannot race
      const nowIso = new Date().toISOString();
      const targetEpoch = observedEpoch ?? 1;
      const newIntentToken = crypto.randomUUID();
      const nextAuthority: IngestionRoutingAuthority = {
        capability,
        queueName: targetQueueName,
        routingEpoch: targetEpoch,
        updatedAt: nowIso,
      };
      const nextIntent: IngestionDispatchIntent = {
        intentToken: newIntentToken,
        jobId,
        queueName: targetQueueName,
        createdAt: nowIso,
        enqueuedAt: null,
      };

      const rotated = await this.db.rotateUploadDispatchIntent({
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        sweepToken,
        observedIntentToken,
        observedEpoch,
        newDispatchIntent: nextIntent,
        routingAuthority: nextAuthority,
      });
      if (!rotated) {
        return (await this.isClaimStillHeld(doc.id, sweepToken)) ? 'continue' : 'abort_claim_lost';
      }

      const payload: ProcessDocumentJobPayload = {
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        userId: doc.uploadedById,
        capability,
        requiresLocal: capability === 'local',
        dispatchIntentToken: newIntentToken,
        routingEpoch: targetEpoch,
      };

      const ensureRes = await safeEnsureJobEnqueued({
        queue: targetQueue,
        jobName: 'process-document',
        jobId,
        payload,
        jobOptions: DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
        timeoutMs: this.redisTimeoutMs,
        allowMockRemoveFallback: Boolean(this.queueFactory),
      });

      if (this.onAfterCandidateRedisEnsure) {
        await this.onAfterCandidateRedisEnsure(doc, sweepToken, index);
      }

      if (ensureRes.state === 'unreachable') {
        result.errors.push(sanitizeErrorMessage(ensureRes.error || 'Redis enqueue unreachable'));
        return 'abort_redis_error';
      }

      if (!ensureRes.runnable || !ensureRes.matchesIntent) {
        // Do NOT commit DB queued/enqueuedAt when verification fails
        await this.releaseUninspectedIds([doc.id], sweepToken);
        return 'continue';
      }

      const committed = await this.db.commitUploadedRecovery({
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        sweepToken,
        expectedIntentToken: newIntentToken,
        expectedEpoch: targetEpoch,
      });
      if (committed) {
        result.recoveredUploadedCount++;
        return 'continue';
      }
      return (await this.isClaimStillHeld(doc.id, sweepToken)) ? 'continue' : 'abort_claim_lost';
    }

    // ----------------------------------------------------------------------
    // Branch 2: QUEUED
    // ----------------------------------------------------------------------
    if (doc.status === 'QUEUED') {
      const isRunnableInQueue = inspection.status === 'present' && inspection.runnable;
      if (isRunnableInQueue) {
        // Either healthy matching job OR stale runnable job being drained by consumer STALE_DISPATCH_INTENT fence
        const touched = await this.db.touchAndReleaseReconcilerClaim({
          documentId: doc.id,
          workspaceId: doc.workspaceId,
          sweepToken,
        });
        if (!touched && !(await this.isClaimStillHeld(doc.id, sweepToken))) {
          return 'abort_claim_lost';
        }
        if (touched) result.touchedHealthyCount++;
        return 'continue';
      }

      if (safeCount >= MAX_RECONCILIATION_COUNT) {
        const failedAtCeiling = await this.db.failReconciliationCeiling({
          documentId: doc.id,
          workspaceId: doc.workspaceId,
          sweepToken,
          observedStatus: 'QUEUED',
          observedGeneration: safeGen,
          observedAttemptToken: null,
          observedOwner: null,
          observedIntentToken,
          observedEpoch,
        });
        if (failedAtCeiling) {
          result.ceilingFailedCount++;
          return 'continue';
        }
        return (await this.isClaimStillHeld(doc.id, sweepToken)) ? 'continue' : 'abort_claim_lost';
      }

      const nowIso = new Date().toISOString();
      const targetEpoch = observedEpoch ?? 1;
      const newIntentToken = crypto.randomUUID();
      const nextAuthority: IngestionRoutingAuthority = {
        capability,
        queueName: targetQueueName,
        routingEpoch: targetEpoch,
        updatedAt: nowIso,
      };
      const nextIntent: IngestionDispatchIntent = {
        intentToken: newIntentToken,
        jobId,
        queueName: targetQueueName,
        createdAt: nowIso,
        enqueuedAt: null,
      };

      const staged = await this.db.stageQueuedRecovery({
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        sweepToken,
        observedGeneration: safeGen,
        observedIntentToken,
        observedEpoch,
        newDispatchIntent: nextIntent,
        routingAuthority: nextAuthority,
      });
      if (!staged) {
        return (await this.isClaimStillHeld(doc.id, sweepToken)) ? 'continue' : 'abort_claim_lost';
      }

      const payload: ProcessDocumentJobPayload = {
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        userId: doc.uploadedById,
        capability,
        requiresLocal: capability === 'local',
        dispatchIntentToken: newIntentToken,
        routingEpoch: targetEpoch,
      };

      const ensureRes = await safeEnsureJobEnqueued({
        queue: targetQueue,
        jobName: 'process-document',
        jobId,
        payload,
        jobOptions: DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
        timeoutMs: this.redisTimeoutMs,
        allowMockRemoveFallback: Boolean(this.queueFactory),
      });

      if (this.onAfterCandidateRedisEnsure) {
        await this.onAfterCandidateRedisEnsure(doc, sweepToken, index);
      }

      if (ensureRes.state === 'unreachable') {
        result.errors.push(sanitizeErrorMessage(ensureRes.error || 'Redis enqueue unreachable'));
        return 'abort_redis_error';
      }

      if (!ensureRes.runnable || !ensureRes.matchesIntent) {
        await this.releaseUninspectedIds([doc.id], sweepToken);
        return 'continue';
      }

      const confirmed = await this.db.confirmRecoveryDispatch({
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        sweepToken,
        expectedIntentToken: newIntentToken,
        expectedEpoch: targetEpoch,
      });
      if (confirmed) {
        result.recoveredQueuedCount++;
        return 'continue';
      }
      return (await this.isClaimStillHeld(doc.id, sweepToken)) ? 'continue' : 'abort_claim_lost';
    }

    // ----------------------------------------------------------------------
    // Branch 3: PROCESSING
    // ----------------------------------------------------------------------
    if (doc.status === 'PROCESSING') {
      const isRunnableMatching =
        inspection.status === 'present' && inspection.runnable && inspection.matchesIntent;

      if (isRunnableMatching) {
        // Active / delayed retry job exists matching DB authority
        const touched = await this.db.touchAndReleaseReconcilerClaim({
          documentId: doc.id,
          workspaceId: doc.workspaceId,
          sweepToken,
        });
        if (!touched && !(await this.isClaimStillHeld(doc.id, sweepToken))) {
          return 'abort_claim_lost';
        }
        if (touched) result.touchedHealthyCount++;
        return 'continue';
      }

      if (safeCount >= MAX_RECONCILIATION_COUNT) {
        const failedAtCeiling = await this.db.failReconciliationCeiling({
          documentId: doc.id,
          workspaceId: doc.workspaceId,
          sweepToken,
          observedStatus: 'PROCESSING',
          observedGeneration: safeGen,
          observedAttemptToken,
          observedOwner,
          observedIntentToken,
          observedEpoch,
        });
        if (failedAtCeiling) {
          result.ceilingFailedCount++;
          return 'continue';
        }
        return (await this.isClaimStillHeld(doc.id, sweepToken)) ? 'continue' : 'abort_claim_lost';
      }

      const nowIso = new Date().toISOString();
      const targetEpoch = observedEpoch ?? 1;
      const newIntentToken = crypto.randomUUID();
      const nextAuthority: IngestionRoutingAuthority = {
        capability,
        queueName: targetQueueName,
        routingEpoch: targetEpoch,
        updatedAt: nowIso,
      };
      const nextIntent: IngestionDispatchIntent = {
        intentToken: newIntentToken,
        jobId,
        queueName: targetQueueName,
        createdAt: nowIso,
        enqueuedAt: null,
      };

      const staged = await this.db.stageProcessingRecovery({
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        sweepToken,
        observedGeneration: safeGen,
        observedAttemptToken,
        observedIntentToken,
        observedEpoch,
        newDispatchIntent: nextIntent,
        routingAuthority: nextAuthority,
      });
      if (!staged) {
        return (await this.isClaimStillHeld(doc.id, sweepToken)) ? 'continue' : 'abort_claim_lost';
      }

      const payload: ProcessDocumentJobPayload = {
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        userId: doc.uploadedById,
        capability,
        requiresLocal: capability === 'local',
        dispatchIntentToken: newIntentToken,
        routingEpoch: targetEpoch,
      };

      const ensureRes = await safeEnsureJobEnqueued({
        queue: targetQueue,
        jobName: 'process-document',
        jobId,
        payload,
        jobOptions: DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS,
        timeoutMs: this.redisTimeoutMs,
        allowMockRemoveFallback: Boolean(this.queueFactory),
      });

      if (this.onAfterCandidateRedisEnsure) {
        await this.onAfterCandidateRedisEnsure(doc, sweepToken, index);
      }

      if (ensureRes.state === 'unreachable') {
        result.errors.push(sanitizeErrorMessage(ensureRes.error || 'Redis enqueue unreachable'));
        return 'abort_redis_error';
      }

      if (!ensureRes.runnable || !ensureRes.matchesIntent) {
        await this.releaseUninspectedIds([doc.id], sweepToken);
        return 'continue';
      }

      const confirmed = await this.db.confirmRecoveryDispatch({
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        sweepToken,
        expectedIntentToken: newIntentToken,
        expectedEpoch: targetEpoch,
      });
      if (confirmed) {
        result.recoveredProcessingCount++;
        return 'continue';
      }
      return (await this.isClaimStillHeld(doc.id, sweepToken)) ? 'continue' : 'abort_claim_lost';
    }

    await this.releaseUninspectedIds([doc.id], sweepToken);
    return 'continue';
  }
}
