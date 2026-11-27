import { UnrecoverableError } from 'bullmq';
import type { IngestionJobOwner } from '@mindvault/shared';

/**
 * Thrown when PostgreSQL lease ownership is lost, expired, or superseded by a newer generation.
 * Non-terminal for the document: stale attempts MUST NOT mark the document FAILED.
 */
export class LeaseLostError extends Error {
  public readonly reason: string;

  constructor(reason = 'PostgreSQL ingestion lease lost or expired') {
    super(reason);
    this.name = 'LeaseLostError';
    this.reason = reason;
  }
}

/**
 * Thrown under Policy B when BullMQ queue lock loss is confirmed (`lockRenewalFailed` or
 * monotonic lock-expiry watchdog). Triggers cooperative abort and fenced DB lease release
 * while leaving document status PROCESSING for recovery.
 */
export class QueueLockLostError extends Error {
  public readonly source: 'lockRenewalFailed' | 'watchdog';

  constructor(
    source: 'lockRenewalFailed' | 'watchdog',
    message = `BullMQ lock lost (${source}); relinquishing database ingestion lease`,
  ) {
    super(message);
    this.name = 'QueueLockLostError';
    this.source = source;
  }
}

/**
 * Thrown when a duplicate/different-owner BullMQ job hits the bounded deferral cap while
 * another legitimate job owner still holds an active PostgreSQL attempt lease.
 * Unrecoverable for the duplicate queue job, leaving the legitimate owner's DB row untouched.
 */
export class DuplicateActiveLeaseCapError extends UnrecoverableError {
  public readonly activeOwner: IngestionJobOwner | null;

  constructor(
    message: string,
    activeOwner: IngestionJobOwner | null = null,
  ) {
    super(message);
    this.name = 'DuplicateActiveLeaseCapError';
    this.activeOwner = activeOwner;
  }
}

/**
 * Thrown when a document processing job exceeds the single-hop reroute ceiling.
 */
export class MaxRerouteHopsError extends UnrecoverableError {
  constructor(message: string) {
    super(message);
    this.name = 'MaxRerouteHopsError';
  }
}
