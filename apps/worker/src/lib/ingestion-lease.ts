import { Prisma } from '@prisma/client';
import {
  type IngestionDispatchIntent,
  type IngestionJobOwner,
  type IngestionReconcilerClaim,
  type IngestionRoutingAuthority,
  isValidDispatchIntentToken,
  isValidRoutingEpoch,
  toBullQueueName,
} from '@mindvault/shared';

export const INGESTION_LEASE_TTL_MS = 90_000;
export const INGESTION_RENEWAL_INTERVAL_MS = 30_000;
export const INGESTION_RENEWAL_RETRY_DELAY_MS = 10_000;
export const INGESTION_LEASE_SAFETY_MARGIN_MS = 5_000;

export const BULLMQ_LOCK_DURATION_MS = 90_000;
export const BULLMQ_STALLED_INTERVAL_MS = 30_000;
export const BULLMQ_MAX_STALLED_COUNT = 3;
export const BULLMQ_WATCHDOG_RTT_MARGIN_MS = 5_000;
export const BULLMQ_WATCHDOG_EXIT_BUFFER_MS = 2_000;

export const MAX_DIFFERENT_OWNER_DEFERRAL_COUNT = 20;
export const MAX_DIFFERENT_OWNER_DEFERRAL_MS = 600_000;
export const MIN_DIFFERENT_OWNER_DELAY_MS = 5_000;
export const MIN_SAME_OWNER_DELAY_MS = 3_000;
export const MAX_DEFERRAL_DELAY_MS = 30_000;

// Phase C: Periodic Document Ingestion Reconciler & Authority Constants
export const RECONCILER_ADVISORY_LOCK_CLASS_ID = 10064;
export const RECONCILER_ADVISORY_LOCK_OBJ_ID = 3;
export const MAX_RECONCILIATION_COUNT = 3;
export const RECONCILER_BATCH_SIZE = 25;
export const RECONCILER_CLAIM_TTL_MS = 180_000;
export const RECONCILER_SOFT_DEADLINE_MS = 110_000;
export const UPLOAD_DISPATCH_GRACE_MS = 30_000;

export interface IngestionLeaseHandle {
  documentId: string;
  workspaceId: string;
  owner: IngestionJobOwner;
  attemptToken: string;
  leaseGeneration: number;
  leaseExpiresAt: string;
  ttlMs: number;
}

export interface IngestionDocumentSnapshot {
  id: string;
  workspaceId: string;
  status: string;
  storageKey: string;
  extension: string;
  mimeType: string;
  checksum: string;
  metadata: Record<string, any>;
  isLeaseActive: boolean;
  activeOwner: IngestionJobOwner | null;
  remainingLeaseMs: number;
  leaseGeneration: number;
}

export type ClaimAttemptResult =
  | { kind: 'CLAIMED'; lease: IngestionLeaseHandle; document: IngestionDocumentSnapshot }
  | {
      kind: 'LEASE_ACTIVE';
      activeOwner: IngestionJobOwner | null;
      remainingLeaseMs: number;
      document: IngestionDocumentSnapshot;
    }
  | { kind: 'COMPLETED'; document: IngestionDocumentSnapshot }
  | { kind: 'DELETING' }
  | { kind: 'NOT_FOUND' }
  | { kind: 'WORKSPACE_MISMATCH'; documentWorkspaceId: string }
  | { kind: 'WRONG_QUEUE'; expectedQueueName: string; actualQueueName: string }
  | { kind: 'STALE_ROUTING_EPOCH'; expectedEpoch: number | null; actualEpoch: unknown }
  | {
      kind: 'STALE_DISPATCH_INTENT';
      expectedIntentToken: string | null;
      actualIntentToken: unknown;
      uploadAborted?: boolean;
    };

export type AuthorizeRerouteResult =
  | {
      kind: 'AUTHORIZED';
      targetQueueName: string;
      targetCapability: 'local' | 'cloud';
      targetIntentToken: string;
      targetEpoch: number;
      leaseGeneration: number;
    }
  | {
      kind: 'LEASE_ACTIVE';
      activeOwner: IngestionJobOwner | null;
      remainingLeaseMs: number;
    }
  | { kind: 'COMPLETED' }
  | { kind: 'DELETING' }
  | { kind: 'NOT_FOUND' }
  | { kind: 'WORKSPACE_MISMATCH'; documentWorkspaceId: string }
  | { kind: 'WRONG_QUEUE'; expectedQueueName: string; actualQueueName: string }
  | { kind: 'STALE_ROUTING_EPOCH'; expectedEpoch: number | null; actualEpoch: unknown }
  | {
      kind: 'STALE_DISPATCH_INTENT';
      expectedIntentToken: string | null;
      actualIntentToken: unknown;
      uploadAborted?: boolean;
    };

export type { IngestionDispatchIntent, IngestionReconcilerClaim, IngestionRoutingAuthority };

/**
 * Validates and constructs a canonical structured composite owner object.
 * Never concatenates fields with ':' or arbitrary delimiters.
 */
export function buildCanonicalIngestionOwner(owner: IngestionJobOwner): IngestionJobOwner {
  const workspaceId = typeof owner?.workspaceId === 'string' ? owner.workspaceId.trim() : '';
  const queueName = typeof owner?.queueName === 'string' ? owner.queueName.trim() : '';
  const jobId = typeof owner?.jobId === 'string' ? owner.jobId.trim() : '';

  if (!workspaceId || !queueName || !jobId) {
    throw new Error(
      `Invalid IngestionJobOwner: workspaceId="${workspaceId}", queueName="${queueName}", jobId="${jobId}"`,
    );
  }

  return {
    workspaceId,
    queueName,
    jobId,
  };
}

/**
 * Compares two composite owners structurally across all three identity dimensions.
 */
export function areIngestionOwnersEqual(
  a?: Partial<IngestionJobOwner> | null,
  b?: Partial<IngestionJobOwner> | null,
): boolean {
  if (!a || !b) return false;
  return (
    typeof a.workspaceId === 'string' &&
    typeof a.queueName === 'string' &&
    typeof a.jobId === 'string' &&
    typeof b.workspaceId === 'string' &&
    typeof b.queueName === 'string' &&
    typeof b.jobId === 'string' &&
    a.workspaceId === b.workspaceId &&
    a.queueName === b.queueName &&
    a.jobId === b.jobId
  );
}

// ============================================================================
// PostgreSQL 16+ Poison-Immune JSONB Safe Casting SQL Fragments
// Verified against PG 16.15: CASE evaluates WHEN (jsonb_typeof + regex + pg_input_is_valid)
// before THEN, rejecting 'infinity', 'now', 'epoch', invalid calendar dates, & numeric overflow.
// ============================================================================

export const SAFE_RECONCILIATION_COUNT_SQL = Prisma.raw(`(
  CASE
    WHEN jsonb_typeof("metadata"->'reconciliationCount') IN ('number', 'string')
     AND ("metadata"->>'reconciliationCount') ~ '^[0-9]{1,4}$'
     AND pg_input_is_valid("metadata"->>'reconciliationCount', 'integer')
    THEN ("metadata"->>'reconciliationCount')::integer
    ELSE 0
  END
)`);

export const SAFE_LEASE_GENERATION_SQL = Prisma.raw(`(
  CASE
    WHEN jsonb_typeof("metadata"->'ingestionLeaseGeneration') IN ('number', 'string')
     AND ("metadata"->>'ingestionLeaseGeneration') ~ '^[0-9]{1,18}$'
     AND pg_input_is_valid("metadata"->>'ingestionLeaseGeneration', 'bigint')
    THEN ("metadata"->>'ingestionLeaseGeneration')::bigint
    ELSE 0::bigint
  END
)`);

export const SAFE_ROUTING_EPOCH_SQL = Prisma.raw(`(
  CASE
    WHEN jsonb_typeof("metadata"->'routingAuthority') = 'object'
     AND jsonb_typeof("metadata"->'routingAuthority'->'routingEpoch') IN ('number', 'string')
     AND ("metadata"->'routingAuthority'->>'routingEpoch') ~ '^[1-9][0-9]{0,17}$'
     AND pg_input_is_valid("metadata"->'routingAuthority'->>'routingEpoch', 'bigint')
    THEN ("metadata"->'routingAuthority'->>'routingEpoch')::bigint
    ELSE NULL::bigint
  END
)`);

export const SAFE_LEASE_EXPIRES_AT_SQL = Prisma.raw(`(
  CASE
    WHEN jsonb_typeof("metadata"->'ingestionLeaseExpiresAt') = 'string'
     AND ("metadata"->>'ingestionLeaseExpiresAt') ~ '^\\d{4}-\\d{2}-\\d{2}T'
     AND pg_input_is_valid("metadata"->>'ingestionLeaseExpiresAt', 'timestamptz')
    THEN ("metadata"->>'ingestionLeaseExpiresAt')::timestamptz
    ELSE NULL::timestamptz
  END
)`);

export const SAFE_LAST_RECONCILED_AT_SQL = Prisma.raw(`(
  CASE
    WHEN jsonb_typeof("metadata"->'lastReconciledAt') = 'string'
     AND ("metadata"->>'lastReconciledAt') ~ '^\\d{4}-\\d{2}-\\d{2}T'
     AND pg_input_is_valid("metadata"->>'lastReconciledAt', 'timestamptz')
    THEN ("metadata"->>'lastReconciledAt')::timestamptz
    ELSE NULL::timestamptz
  END
)`);

export const SAFE_RECONCILER_CLAIM_EXPIRES_AT_SQL = Prisma.raw(`(
  CASE
    WHEN jsonb_typeof("metadata"->'reconcilerClaim') = 'object'
     AND jsonb_typeof("metadata"->'reconcilerClaim'->'expiresAt') = 'string'
     AND ("metadata"->'reconcilerClaim'->>'expiresAt') ~ '^\\d{4}-\\d{2}-\\d{2}T'
     AND pg_input_is_valid("metadata"->'reconcilerClaim'->>'expiresAt', 'timestamptz')
    THEN ("metadata"->'reconcilerClaim'->>'expiresAt')::timestamptz
    ELSE NULL::timestamptz
  END
)`);

export const EXPIRED_LEASE_WHERE_SQL = Prisma.sql`(${SAFE_LEASE_EXPIRES_AT_SQL} IS NULL OR ${SAFE_LEASE_EXPIRES_AT_SQL} <= clock_timestamp())`;

export const ACTIVE_LEASE_WHERE_SQL = Prisma.sql`("metadata"->>'ingestionAttemptToken') IS NOT NULL AND ${SAFE_LEASE_EXPIRES_AT_SQL} IS NOT NULL AND ${SAFE_LEASE_EXPIRES_AT_SQL} > clock_timestamp()`;

export const NON_ABORTED_DOCUMENT_WHERE_SQL = Prisma.sql`
  COALESCE("metadata"->>'uploadAborted', 'false') <> 'true'
  AND ("metadata"->'dispatchIntent'->>'revokedAt') IS NULL
  AND COALESCE("metadata"->'dispatchIntent'->>'intentToken', '') NOT LIKE 'aborted_%'
`;

export function buildActiveReconcilerClaimWhereSql(sweepToken: string): Prisma.Sql {
  return Prisma.sql`
    ("metadata"->'reconcilerClaim'->>'token') = ${sweepToken}
    AND ${SAFE_RECONCILER_CLAIM_EXPIRES_AT_SQL} IS NOT NULL
    AND ${SAFE_RECONCILER_CLAIM_EXPIRES_AT_SQL} > clock_timestamp()
  `;
}

export type AuthorityEvaluationResult =
  | {
      allowed: true;
      mode: 'modern' | 'legacy';
      dbEpoch: number | null;
      dbQueueName: string | null;
      dbIntentToken: string | null;
      validatedPayloadEpoch?: number;
      validatedPayloadIntentToken?: string;
    }
  | {
      allowed: false;
      rejection:
        | { kind: 'WRONG_QUEUE'; expectedQueueName: string; actualQueueName: string }
        | { kind: 'STALE_ROUTING_EPOCH'; expectedEpoch: number | null; actualEpoch: unknown }
        | {
            kind: 'STALE_DISPATCH_INTENT';
            expectedIntentToken: string | null;
            actualIntentToken: unknown;
            uploadAborted?: boolean;
          };
    };

/**
 * Evaluates strict non-bypassable Phase C authority rules (Audit B 10 cases + Audit C abort fence):
 * - Aborted uploads (`uploadAborted === true`, `revokedAt != null`, or `'aborted_*'` token) ALWAYS rejected.
 * - Corrupt/partial DB `routingAuthority` (present without valid queueName/routingEpoch) fails closed.
 * - Queue mismatch fails with WRONG_QUEUE.
 * - Modern DB (`routingAuthority` present): payload MUST supply valid integer routingEpoch matching DB.
 * - Legacy DB (`routingAuthority` absent): allowed ONLY when payload ALSO omits routingEpoch (narrow legacy rule).
 * - Dispatch intent: if DB has `dispatchIntent` (or payload sends `dispatchIntentToken`), exact non-aborted string match required.
 */
export function evaluateConsumerAuthority(params: {
  metadata: Record<string, any> | null | undefined;
  actualQueueName: string;
  payloadRoutingEpoch?: unknown;
  payloadDispatchIntentToken?: unknown;
}): AuthorityEvaluationResult {
  const meta = (params.metadata && typeof params.metadata === 'object' ? params.metadata : {}) as Record<
    string,
    any
  >;
  const actualQueueName = toBullQueueName(params.actualQueueName);

  // 1. Aborted-upload fence (NEVER revivable by retries, stalls, retained jobs, manual replay, or reconciler)
  const rawIntent = meta.dispatchIntent;
  const dbIntentTokenRaw =
    rawIntent && typeof rawIntent === 'object' && !Array.isArray(rawIntent)
      ? rawIntent.intentToken
      : undefined;
  const isUploadAborted =
    meta.uploadAborted === true ||
    Boolean(rawIntent && typeof rawIntent === 'object' && rawIntent.revokedAt) ||
    (typeof dbIntentTokenRaw === 'string' && dbIntentTokenRaw.startsWith('aborted_'));

  if (isUploadAborted) {
    return {
      allowed: false,
      rejection: {
        kind: 'STALE_DISPATCH_INTENT',
        expectedIntentToken: typeof dbIntentTokenRaw === 'string' ? dbIntentTokenRaw : null,
        actualIntentToken: params.payloadDispatchIntentToken,
        uploadAborted: true,
      },
    };
  }

  // 2. Routing authority & routing epoch validation (Audit B 10 adversarial cases)
  const rawAuth = meta.routingAuthority;
  let dbEpoch: number | null = null;
  let dbQueueName: string | null = null;

  if (rawAuth !== undefined && rawAuth !== null) {
    if (typeof rawAuth !== 'object' || Array.isArray(rawAuth)) {
      return {
        allowed: false,
        rejection: {
          kind: 'STALE_ROUTING_EPOCH',
          expectedEpoch: null,
          actualEpoch: params.payloadRoutingEpoch,
        },
      };
    }

    const rawQ = typeof rawAuth.queueName === 'string' ? rawAuth.queueName.trim() : '';
    const rawEpoch = rawAuth.routingEpoch;
    if (!rawQ || !isValidRoutingEpoch(rawEpoch)) {
      // Case 8: Routing authority present in DB, but epoch/queueName missing or malformed -> fail closed
      return {
        allowed: false,
        rejection: {
          kind: 'STALE_ROUTING_EPOCH',
          expectedEpoch: null,
          actualEpoch: params.payloadRoutingEpoch,
        },
      };
    }

    dbQueueName = toBullQueueName(rawQ);
    dbEpoch = rawEpoch;

    // Case 9: Queue identity check before/alongside epoch check
    if (dbQueueName !== actualQueueName) {
      return {
        allowed: false,
        rejection: {
          kind: 'WRONG_QUEUE',
          expectedQueueName: dbQueueName,
          actualQueueName,
        },
      };
    }

    // Cases 1-5: Modern DB requires valid positive integer payload routingEpoch matching DB
    if (!isValidRoutingEpoch(params.payloadRoutingEpoch) || params.payloadRoutingEpoch !== dbEpoch) {
      return {
        allowed: false,
        rejection: {
          kind: 'STALE_ROUTING_EPOCH',
          expectedEpoch: dbEpoch,
          actualEpoch: params.payloadRoutingEpoch,
        },
      };
    }
  } else {
    // Cases 6 & 7: Legacy DB record without routingAuthority
    if (params.payloadRoutingEpoch !== undefined) {
      // Case 7: Reject unexpected/null/malformed routingEpoch on legacy DB row (narrow legacy boundary)
      return {
        allowed: false,
        rejection: {
          kind: 'STALE_ROUTING_EPOCH',
          expectedEpoch: null,
          actualEpoch: params.payloadRoutingEpoch,
        },
      };
    }
  }

  // 3. Dispatch-intent token validation (Case 10 & Audit 1)
  let dbIntentToken: string | null = null;
  if (rawIntent !== undefined && rawIntent !== null) {
    if (
      typeof rawIntent !== 'object' ||
      Array.isArray(rawIntent) ||
      !isValidDispatchIntentToken(rawIntent.intentToken)
    ) {
      return {
        allowed: false,
        rejection: {
          kind: 'STALE_DISPATCH_INTENT',
          expectedIntentToken: null,
          actualIntentToken: params.payloadDispatchIntentToken,
        },
      };
    }
    dbIntentToken = rawIntent.intentToken;

    if (
      !isValidDispatchIntentToken(params.payloadDispatchIntentToken) ||
      params.payloadDispatchIntentToken !== dbIntentToken
    ) {
      return {
        allowed: false,
        rejection: {
          kind: 'STALE_DISPATCH_INTENT',
          expectedIntentToken: dbIntentToken,
          actualIntentToken: params.payloadDispatchIntentToken,
        },
      };
    }
  } else if (params.payloadDispatchIntentToken !== undefined) {
    // Legacy DB record without dispatchIntent rejects unexpected/null/malformed payload token
    return {
      allowed: false,
      rejection: {
        kind: 'STALE_DISPATCH_INTENT',
        expectedIntentToken: null,
        actualIntentToken: params.payloadDispatchIntentToken,
      },
    };
  }

  return {
    allowed: true,
    mode: dbEpoch !== null || dbIntentToken !== null ? 'modern' : 'legacy',
    dbEpoch,
    dbQueueName,
    dbIntentToken,
    validatedPayloadEpoch: isValidRoutingEpoch(params.payloadRoutingEpoch)
      ? params.payloadRoutingEpoch
      : undefined,
    validatedPayloadIntentToken: isValidDispatchIntentToken(params.payloadDispatchIntentToken)
      ? params.payloadDispatchIntentToken
      : undefined,
  };
}

/**
 * SQL predicate mirroring evaluateConsumerAuthority for defense-in-depth inside UPDATE ... WHERE.
 */
export function buildClaimAuthorityWhereSql(params: {
  actualQueueName: string;
  validatedPayloadEpoch?: number;
  validatedPayloadIntentToken?: string;
}): Prisma.Sql {
  const normalizedQueue = toBullQueueName(params.actualQueueName);

  const routingSql =
    params.validatedPayloadEpoch !== undefined
      ? Prisma.sql`
          AND jsonb_typeof("metadata"->'routingAuthority') = 'object'
          AND ("metadata"->'routingAuthority'->>'queueName') = ${normalizedQueue}
          AND ${SAFE_ROUTING_EPOCH_SQL} = ${params.validatedPayloadEpoch}::bigint
        `
      : Prisma.sql`
          AND ("metadata"->'routingAuthority') IS NULL
        `;

  const intentSql =
    params.validatedPayloadIntentToken !== undefined
      ? Prisma.sql`
          AND jsonb_typeof("metadata"->'dispatchIntent') = 'object'
          AND ("metadata"->'dispatchIntent'->>'intentToken') = ${params.validatedPayloadIntentToken}
        `
      : Prisma.sql`
          AND ("metadata"->'dispatchIntent') IS NULL
        `;

  return Prisma.sql`
    AND ${NON_ABORTED_DOCUMENT_WHERE_SQL}
    ${routingSql}
    ${intentSql}
  `;
}

/**
 * SQL predicate verifying full identity + token + generation ownership without checking expiry.
 * Used when releasing a lease during Policy B or retryable cleanup when expiry may have just elapsed.
 */
export function buildIdentityFenceWhereSql(lease: IngestionLeaseHandle): Prisma.Sql {
  const ownerJson = JSON.stringify(buildCanonicalIngestionOwner(lease.owner));
  return Prisma.sql`
    "id" = ${lease.documentId}
    AND "workspaceId" = ${lease.workspaceId}
    AND "status" = 'PROCESSING'::"DocumentStatus"
    AND ("metadata"->'ingestionJobOwner') = ${ownerJson}::jsonb
    AND ("metadata"->>'ingestionAttemptToken') = ${lease.attemptToken}
    AND ${SAFE_LEASE_GENERATION_SQL} = ${lease.leaseGeneration}::bigint
  `;
}

/**
 * SQL predicate enforcing the complete active-lease fence:
 * documentId + workspaceId + PROCESSING + owner + token + generation + clock_timestamp() expiry.
 */
export function buildActiveLeaseWhereSql(lease: IngestionLeaseHandle): Prisma.Sql {
  const identitySql = buildIdentityFenceWhereSql(lease);
  return Prisma.sql`
    ${identitySql}
    AND ${ACTIVE_LEASE_WHERE_SQL}
  `;
}

/**
 * SQL predicate enforcing Phase C mandatory generation-bound terminal failure synchronization:
 * 1. Exact document ID
 * 2. Exact workspace ID
 * 3. Current document status is PROCESSING
 * 4. Exact canonical ingestionJobOwner JSON match
 * 5. Mandatory integer expectedGeneration match (no empty fallback — fail closed when absent)
 * 6. Active lease exclusion (ingestionLeaseExpiresAt IS NULL OR ingestionLeaseExpiresAt <= clock_timestamp())
 */
export function buildTerminalFailureWhereSql(params: {
  documentId: string;
  workspaceId: string;
  owner: IngestionJobOwner;
  expectedGeneration: number;
}): Prisma.Sql {
  if (
    typeof params.expectedGeneration !== 'number' ||
    !Number.isSafeInteger(params.expectedGeneration) ||
    params.expectedGeneration < 0
  ) {
    throw new Error(
      `buildTerminalFailureWhereSql requires a valid non-negative integer expectedGeneration; received ${String(params.expectedGeneration)}`,
    );
  }

  const ownerJson = JSON.stringify(buildCanonicalIngestionOwner(params.owner));

  return Prisma.sql`
    "id" = ${params.documentId}
    AND "workspaceId" = ${params.workspaceId}
    AND "status" = 'PROCESSING'::"DocumentStatus"
    AND ("metadata"->'ingestionJobOwner') = ${ownerJson}::jsonb
    AND ${SAFE_LEASE_GENERATION_SQL} = ${params.expectedGeneration}::bigint
    AND ${EXPIRED_LEASE_WHERE_SQL}
  `;
}


