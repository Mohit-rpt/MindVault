import { sanitizeAndBoundErrorMessage } from '@mindvault/shared';
import {
  BULLMQ_LOCK_DURATION_MS,
  BULLMQ_WATCHDOG_EXIT_BUFFER_MS,
  BULLMQ_WATCHDOG_RTT_MARGIN_MS,
  INGESTION_LEASE_SAFETY_MARGIN_MS,
  INGESTION_RENEWAL_INTERVAL_MS,
  INGESTION_RENEWAL_RETRY_DELAY_MS,
  type IngestionLeaseHandle,
} from '../../lib/ingestion-lease.js';
import { LeaseLostError, QueueLockLostError } from './errors.js';

export interface LockCallbackRegistration {
  onLockRenewed: () => void;
  onLockRenewalFailed: () => void;
}

export interface LeaseControllerOptions {
  lease: IngestionLeaseHandle;
  renewLease: (lease: IngestionLeaseHandle) => Promise<{ renewed: boolean; leaseExpiresAt?: string }>;
  renewalIntervalMs?: number;
  renewalRetryDelayMs?: number;
  leaseSafetyMarginMs?: number;
  lockDurationMs?: number;
  watchdogRttMarginMs?: number;
  watchdogExitBufferMs?: number;
  processedOnMs?: number;
  nowPerf?: () => number;
  nowWall?: () => number;
  registerLockCallbacks?: (callbacks: LockCallbackRegistration) => () => void;
  logger?: { warn: (msg: string) => void };
}

/**
 * Coordinates periodic PostgreSQL attempt-lease renewals alongside Policy B BullMQ
 * lock-loss detection (confirmed `lockRenewalFailed` or conservative monotonic watchdog).
 */
export class IngestionAttemptLeaseController {
  private readonly lease: IngestionLeaseHandle;
  private readonly renewLease: LeaseControllerOptions['renewLease'];
  private readonly renewalIntervalMs: number;
  private readonly renewalRetryDelayMs: number;
  private readonly leaseSafetyMarginMs: number;
  private readonly lockDurationMs: number;
  private readonly watchdogRttMarginMs: number;
  private readonly watchdogExitBufferMs: number;
  private readonly nowPerf: () => number;
  private readonly nowWall: () => number;
  private readonly registerLockCallbacks?: LeaseControllerOptions['registerLockCallbacks'];
  private readonly logger?: LeaseControllerOptions['logger'];

  private readonly abortController = new AbortController();
  private started = false;
  private stopped = false;

  private lastDbLeaseConfirmedPerfMs: number;
  private lastQueueLockConfirmedPerfMs: number;
  private queueLockLossSource: 'lockRenewalFailed' | 'watchdog' | null = null;
  private queueLockSafeToThrowPerfMs: number | null = null;
  private lockWaitResolvers: Array<() => void> = [];

  private dbTimer: NodeJS.Timeout | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private unregisterLockCallbacks: (() => void) | null = null;
  private renewalInFlight: Promise<void> | null = null;

  constructor(options: LeaseControllerOptions) {
    this.lease = options.lease;
    this.renewLease = options.renewLease;
    this.renewalIntervalMs = options.renewalIntervalMs ?? INGESTION_RENEWAL_INTERVAL_MS;
    this.renewalRetryDelayMs = options.renewalRetryDelayMs ?? INGESTION_RENEWAL_RETRY_DELAY_MS;
    this.leaseSafetyMarginMs = options.leaseSafetyMarginMs ?? INGESTION_LEASE_SAFETY_MARGIN_MS;
    this.lockDurationMs = options.lockDurationMs ?? BULLMQ_LOCK_DURATION_MS;
    this.watchdogRttMarginMs = options.watchdogRttMarginMs ?? BULLMQ_WATCHDOG_RTT_MARGIN_MS;
    this.watchdogExitBufferMs = options.watchdogExitBufferMs ?? BULLMQ_WATCHDOG_EXIT_BUFFER_MS;
    this.nowPerf = options.nowPerf ?? (() => performance.now());
    this.nowWall = options.nowWall ?? (() => Date.now());
    this.registerLockCallbacks = options.registerLockCallbacks;
    this.logger = options.logger;

    const currentPerf = this.nowPerf();
    this.lastDbLeaseConfirmedPerfMs = currentPerf;

    const initialLockElapsedMs =
      typeof options.processedOnMs === 'number' && Number.isFinite(options.processedOnMs)
        ? Math.max(0, Math.min(this.lockDurationMs, this.nowWall() - options.processedOnMs))
        : 0;
    this.lastQueueLockConfirmedPerfMs = currentPerf - initialLockElapsedMs;
  }

  public get signal(): AbortSignal {
    return this.abortController.signal;
  }

  public get isAborted(): boolean {
    return this.abortController.signal.aborted;
  }

  public get abortReason(): unknown {
    return this.abortController.signal.reason;
  }

  public get lostQueueLockSource(): 'lockRenewalFailed' | 'watchdog' | null {
    return this.queueLockLossSource;
  }

  public start(): void {
    if (this.started || this.stopped) return;
    this.started = true;

    if (this.registerLockCallbacks) {
      this.unregisterLockCallbacks = this.registerLockCallbacks({
        onLockRenewed: () => this.handleQueueLockRenewed(),
        onLockRenewalFailed: () => this.handleQueueLockRenewalFailed(),
      });
    }

    this.scheduleNextDbRenewal(this.renewalIntervalMs);
    this.scheduleQueueLockWatchdog();
  }

  public async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;

    if (this.dbTimer) {
      clearTimeout(this.dbTimer);
      this.dbTimer = null;
    }
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.unregisterLockCallbacks) {
      try {
        this.unregisterLockCallbacks();
      } catch {
        // ignore cleanup error
      }
      this.unregisterLockCallbacks = null;
    }
    this.resolveQueueLockWaiters();

    if (this.renewalInFlight) {
      try {
        await this.renewalInFlight;
      } catch {
        // ignore stopped renewal settlement
      }
    }
  }

  /**
   * Checks monotonic DB and BullMQ lock deadlines synchronously before any sensitive
   * pipeline mutation, throwing if ownership is expired or cancelled.
   */
  public throwIfAborted(): void {
    if (this.abortController.signal.aborted) {
      throw this.abortController.signal.reason instanceof Error
        ? this.abortController.signal.reason
        : new LeaseLostError('Ingestion attempt aborted');
    }

    if (this.stopped) return;

    const now = this.nowPerf();
    const dbDeadline =
      this.lastDbLeaseConfirmedPerfMs + Math.max(1000, this.lease.ttlMs - this.leaseSafetyMarginMs);
    if (now >= dbDeadline) {
      const err = new LeaseLostError(
        `DB ingestion lease safety deadline reached (${Math.round(now - this.lastDbLeaseConfirmedPerfMs)}ms elapsed)`,
      );
      this.abortWithReason(err);
      throw err;
    }

    if (this.registerLockCallbacks) {
      const queueAbortThresholdMs = Math.max(1000, this.lockDurationMs - this.watchdogRttMarginMs);
      if (now >= this.lastQueueLockConfirmedPerfMs + queueAbortThresholdMs) {
        this.triggerQueueWatchdogAbort();
        throw this.abortController.signal.reason;
      }
    }
  }

  /**
   * When Policy B was triggered by the local watchdog rather than Redis `'lockRenewalFailed'`,
   * delays processor throw until `lastQueueLockConfirmedPerfMs + lockDurationMs + exitBuffer`
   * so BullMQ's own failure transition sees an expired Redis lock (`-2`/`-6`) and does not
   * consume an ordinary retry attempt.
   */
  public async waitUntilQueueLockSafeToThrow(): Promise<void> {
    if (
      !this.queueLockLossSource ||
      this.queueLockLossSource === 'lockRenewalFailed' ||
      this.queueLockSafeToThrowPerfMs === null
    ) {
      return;
    }

    const remainingMs = Math.ceil(this.queueLockSafeToThrowPerfMs - this.nowPerf());
    if (remainingMs <= 0) {
      return;
    }

    await new Promise<void>((resolve) => {
      let timer: NodeJS.Timeout | null = null;
      const done = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        resolve();
      };
      this.lockWaitResolvers.push(done);
      timer = setTimeout(done, remainingMs);
      timer.unref?.();
    });
  }

  private handleQueueLockRenewed(): void {
    if (this.stopped || this.abortController.signal.aborted) return;
    this.lastQueueLockConfirmedPerfMs = this.nowPerf();
    this.scheduleQueueLockWatchdog();
  }

  private handleQueueLockRenewalFailed(): void {
    if (this.stopped) return;
    this.queueLockLossSource = 'lockRenewalFailed';
    this.queueLockSafeToThrowPerfMs = this.nowPerf();
    this.resolveQueueLockWaiters();
    this.abortWithReason(
      new QueueLockLostError(
        'lockRenewalFailed',
        `BullMQ lock renewal failed for document ${this.lease.documentId} (job ${this.lease.owner.jobId})`,
      ),
    );
  }

  private triggerQueueWatchdogAbort(): void {
    if (this.stopped) return;
    if (!this.queueLockLossSource) {
      this.queueLockLossSource = 'watchdog';
      this.queueLockSafeToThrowPerfMs =
        this.lastQueueLockConfirmedPerfMs + this.lockDurationMs + this.watchdogExitBufferMs;
    }
    this.abortWithReason(
      new QueueLockLostError(
        'watchdog',
        `BullMQ lock watchdog expired for document ${this.lease.documentId} (job ${this.lease.owner.jobId})`,
      ),
    );
  }

  private scheduleQueueLockWatchdog(): void {
    if (this.stopped || this.abortController.signal.aborted || !this.registerLockCallbacks) {
      return;
    }
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }

    const abortThresholdMs = Math.max(1000, this.lockDurationMs - this.watchdogRttMarginMs);
    const remainingMs = Math.max(
      1,
      Math.ceil(this.lastQueueLockConfirmedPerfMs + abortThresholdMs - this.nowPerf()),
    );

    this.watchdogTimer = setTimeout(() => {
      if (this.stopped || this.abortController.signal.aborted) return;
      if (this.nowPerf() >= this.lastQueueLockConfirmedPerfMs + abortThresholdMs) {
        this.triggerQueueWatchdogAbort();
      } else {
        this.scheduleQueueLockWatchdog();
      }
    }, remainingMs);
    this.watchdogTimer.unref?.();
  }

  private scheduleNextDbRenewal(delayMs: number): void {
    if (this.stopped || this.abortController.signal.aborted) return;
    if (this.dbTimer) {
      clearTimeout(this.dbTimer);
      this.dbTimer = null;
    }

    this.dbTimer = setTimeout(() => {
      this.renewalInFlight = this.executeDbRenewalTick().finally(() => {
        this.renewalInFlight = null;
      });
    }, Math.max(1, delayMs));
    this.dbTimer.unref?.();
  }

  private async executeDbRenewalTick(): Promise<void> {
    if (this.stopped || this.abortController.signal.aborted) return;

    const dbDeadline =
      this.lastDbLeaseConfirmedPerfMs + Math.max(1000, this.lease.ttlMs - this.leaseSafetyMarginMs);
    const attemptStartPerf = this.nowPerf();
    if (attemptStartPerf >= dbDeadline) {
      this.abortWithReason(
        new LeaseLostError(
          `DB ingestion lease deadline exceeded before renewal (${Math.round(attemptStartPerf - this.lastDbLeaseConfirmedPerfMs)}ms elapsed)`,
        ),
      );
      return;
    }

    try {
      const result = await this.renewLease(this.lease);
      if (this.stopped || this.abortController.signal.aborted) return;

      if (!result.renewed) {
        this.abortWithReason(
          new LeaseLostError(
            `DB ingestion lease renewal rejected for document ${this.lease.documentId} (gen ${this.lease.leaseGeneration})`,
          ),
        );
        return;
      }

      this.lastDbLeaseConfirmedPerfMs = attemptStartPerf;
      this.scheduleNextDbRenewal(this.renewalIntervalMs);
    } catch (err: any) {
      if (this.stopped || this.abortController.signal.aborted) return;

      const now = this.nowPerf();
      this.logger?.warn(
        `Transient DB lease renewal error for document ${this.lease.documentId}: ${sanitizeAndBoundErrorMessage(err?.message)}`,
      );

      if (now >= dbDeadline) {
        this.abortWithReason(
          new LeaseLostError(
            `DB ingestion lease renewal failed past local safety deadline for document ${this.lease.documentId}`,
          ),
        );
        return;
      }

      const nextRetryDelay = Math.min(this.renewalRetryDelayMs, Math.max(50, dbDeadline - now));
      this.scheduleNextDbRenewal(nextRetryDelay);
    }
  }

  private abortWithReason(reason: Error): void {
    if (this.dbTimer) {
      clearTimeout(this.dbTimer);
      this.dbTimer = null;
    }
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (!this.abortController.signal.aborted) {
      this.abortController.abort(reason);
    }
  }

  private resolveQueueLockWaiters(): void {
    const waiters = this.lockWaitResolvers.splice(0, this.lockWaitResolvers.length);
    for (const resolve of waiters) {
      resolve();
    }
  }
}
