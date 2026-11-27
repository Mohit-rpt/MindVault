import crypto from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  getDocumentQueueName,
  toBullQueueName,
  type IngestionDispatchIntent,
  type IngestionJobOwner,
  type IngestionRoutingAuthority,
} from '@mindvault/shared';
import type { IngestionDatabaseService } from '../modules/ingestion/pipeline.js';
import { LeaseLostError } from '../modules/ingestion/errors.js';
import {
  ACTIVE_LEASE_WHERE_SQL,
  EXPIRED_LEASE_WHERE_SQL,
  INGESTION_LEASE_TTL_MS,
  MAX_RECONCILIATION_COUNT,
  NON_ABORTED_DOCUMENT_WHERE_SQL,
  RECONCILER_ADVISORY_LOCK_CLASS_ID,
  RECONCILER_ADVISORY_LOCK_OBJ_ID,
  RECONCILER_BATCH_SIZE,
  RECONCILER_CLAIM_TTL_MS,
  SAFE_LAST_RECONCILED_AT_SQL,
  SAFE_LEASE_EXPIRES_AT_SQL,
  SAFE_LEASE_GENERATION_SQL,
  SAFE_RECONCILER_CLAIM_EXPIRES_AT_SQL,
  SAFE_RECONCILIATION_COUNT_SQL,
  SAFE_ROUTING_EPOCH_SQL,
  UPLOAD_DISPATCH_GRACE_MS,
  buildActiveLeaseWhereSql,
  buildActiveReconcilerClaimWhereSql,
  buildCanonicalIngestionOwner,
  buildClaimAuthorityWhereSql,
  buildIdentityFenceWhereSql,
  buildTerminalFailureWhereSql,
  evaluateConsumerAuthority,
  type AuthorizeRerouteResult,
  type ClaimAttemptResult,
  type IngestionDocumentSnapshot,
  type IngestionLeaseHandle,
} from './ingestion-lease.js';
import { prisma as defaultPrisma } from './prisma.js';

export interface ReconcilerCandidateRow {
  id: string;
  workspaceId: string;
  status: string;
  extension: string;
  uploadedById: string;
  metadata: Record<string, any>;
  createdAt: Date;
}

export interface FinalizeIngestionParams {
  chunks: any[];
  pageCount: number;
  chunkCount: number;
  embeddingModel: string;
  embeddingDimension: number;
  completionMetadataPatch: Record<string, unknown>;
}

export class PrismaWorkerDatabaseService implements IngestionDatabaseService {
  private prisma: PrismaClient;

  constructor(prismaClient?: PrismaClient) {
    this.prisma = prismaClient || defaultPrisma;
  }

  async findDocumentById(id: string): Promise<any> {
    return this.prisma.document.findUnique({
      where: { id },
    });
  }

  async findDocumentByIdAndWorkspace(
    id: string,
    workspaceId: string,
  ): Promise<IngestionDocumentSnapshot | null> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        workspaceId: string;
        status: string;
        storageKey: string;
        extension: string;
        mimeType: string;
        checksum: string;
        metadata: any;
        isLeaseActive: boolean;
        remainingLeaseMs: any;
        leaseGeneration: any;
      }>
    >`
      SELECT
        "id",
        "workspaceId",
        "status"::text AS "status",
        "storageKey",
        "extension",
        "mimeType",
        "checksum",
        "metadata",
        (
          "status" = 'PROCESSING'::"DocumentStatus"
          AND ${ACTIVE_LEASE_WHERE_SQL}
        ) AS "isLeaseActive",
        GREATEST(
          0,
          COALESCE(
            EXTRACT(EPOCH FROM (${SAFE_LEASE_EXPIRES_AT_SQL} - clock_timestamp())) * 1000,
            0
          )
        ) AS "remainingLeaseMs",
        ${SAFE_LEASE_GENERATION_SQL} AS "leaseGeneration"
      FROM "documents"
      WHERE "id" = ${id} AND "workspaceId" = ${workspaceId};
    `;

    if (!rows || rows.length === 0) {
      return null;
    }

    const row = rows[0];
    return this.mapSnapshotRow(row);
  }

  async updateDocument(id: string, data: any): Promise<any> {
    return this.prisma.document.update({
      where: { id },
      data,
    });
  }

  async createDocumentChunks(chunks: any[]): Promise<void> {
    if (chunks.length === 0) return;
    const documentId = chunks[0].documentId;
    const workspaceId = chunks[0].workspaceId;

    await this.prisma.$transaction(async (tx) => {
      await tx.documentChunk.deleteMany({
        where: workspaceId ? { documentId, workspaceId } : { documentId },
      });
      await this.insertChunkRows(tx, chunks);
    });
  }

  async claimDocumentIngestionAttempt(params: {
    documentId: string;
    workspaceId: string;
    owner: IngestionJobOwner;
    leaseTtlMs?: number;
    dispatchIntentToken?: unknown;
    routingEpoch?: unknown;
  }): Promise<ClaimAttemptResult> {
    const canonicalOwner = buildCanonicalIngestionOwner(params.owner);
    if (canonicalOwner.workspaceId !== params.workspaceId) {
      return {
        kind: 'WORKSPACE_MISMATCH',
        documentWorkspaceId: params.workspaceId,
      };
    }

    const ttlMs = params.leaseTtlMs ?? INGESTION_LEASE_TTL_MS;

    return this.prisma.$transaction(
      async (tx) => {
        const lockedRows = await tx.$queryRaw<
          Array<{
            id: string;
            workspaceId: string;
            status: string;
            storageKey: string;
            extension: string;
            mimeType: string;
            checksum: string;
            metadata: any;
            isLeaseActive: boolean;
            remainingLeaseMs: any;
            leaseGeneration: any;
          }>
        >`
          SELECT
            "id",
            "workspaceId",
            "status"::text AS "status",
            "storageKey",
            "extension",
            "mimeType",
            "checksum",
            "metadata",
            (
              "status" = 'PROCESSING'::"DocumentStatus"
              AND ${ACTIVE_LEASE_WHERE_SQL}
            ) AS "isLeaseActive",
            GREATEST(
              0,
              COALESCE(
                EXTRACT(EPOCH FROM (${SAFE_LEASE_EXPIRES_AT_SQL} - clock_timestamp())) * 1000,
                0
              )
            ) AS "remainingLeaseMs",
            ${SAFE_LEASE_GENERATION_SQL} AS "leaseGeneration"
          FROM "documents"
          WHERE "id" = ${params.documentId} AND "workspaceId" = ${params.workspaceId}
          FOR UPDATE;
        `;

        if (!lockedRows || lockedRows.length === 0) {
          const foreignRows = await tx.$queryRaw<Array<{ id: string; workspaceId: string }>>`
            SELECT "id", "workspaceId" FROM "documents" WHERE "id" = ${params.documentId};
          `;
          if (foreignRows && foreignRows.length > 0) {
            return {
              kind: 'WORKSPACE_MISMATCH',
              documentWorkspaceId: foreignRows[0].workspaceId,
            };
          }
          return { kind: 'NOT_FOUND' };
        }

        const snap = this.mapSnapshotRow(lockedRows[0]);
        if (snap.status === 'DELETING') {
          return { kind: 'DELETING' };
        }
        if (snap.status === 'COMPLETED') {
          return { kind: 'COMPLETED', document: snap };
        }

        // Enforce Phase C non-bypassable routing authority, epoch, dispatch intent & abort fences
        // BEFORE active-lease deferral or claiming so superseded/wrong-queue jobs exit immediately
        // with zero DB mutations.
        const authEval = evaluateConsumerAuthority({
          metadata: snap.metadata,
          actualQueueName: canonicalOwner.queueName,
          payloadRoutingEpoch: params.routingEpoch,
          payloadDispatchIntentToken: params.dispatchIntentToken,
        });

        if (!authEval.allowed) {
          return authEval.rejection;
        }

        if (snap.status === 'PROCESSING' && snap.isLeaseActive) {
          return {
            kind: 'LEASE_ACTIVE',
            activeOwner: snap.activeOwner,
            remainingLeaseMs: snap.remainingLeaseMs,
            document: snap,
          };
        }

        const attemptToken = crypto.randomUUID();
        const ownerPatch = {
          processingStage: 'EXTRACTING',
          ingestionJobOwner: canonicalOwner,
          ingestionAttemptToken: attemptToken,
        };
        const authorityWhereSql = buildClaimAuthorityWhereSql({
          actualQueueName: canonicalOwner.queueName,
          validatedPayloadEpoch: authEval.validatedPayloadEpoch,
          validatedPayloadIntentToken: authEval.validatedPayloadIntentToken,
        });

        const claimedRows = await tx.$queryRaw<
          Array<{
            leaseExpiresAt: string;
            leaseGeneration: any;
            metadata: any;
          }>
        >`
          UPDATE "documents"
          SET
            "status" = 'PROCESSING'::"DocumentStatus",
            "errorMessage" = NULL,
            "metadata" = (
              COALESCE("metadata", '{}'::jsonb) || ${JSON.stringify(ownerPatch)}::jsonb
            ) || jsonb_build_object(
              'ingestionLeaseGeneration',
              (${SAFE_LEASE_GENERATION_SQL}) + 1,
              'ingestionLeaseExpiresAt',
              to_char(
                (clock_timestamp() AT TIME ZONE 'UTC') + (${ttlMs}::bigint * interval '1 millisecond'),
                'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
              )
            ),
            "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
          WHERE "id" = ${params.documentId}
            AND "workspaceId" = ${params.workspaceId}
            AND (
              "status" IN ('UPLOADED'::"DocumentStatus", 'QUEUED'::"DocumentStatus", 'FAILED'::"DocumentStatus")
              OR (
                "status" = 'PROCESSING'::"DocumentStatus"
                AND ${EXPIRED_LEASE_WHERE_SQL}
              )
            )
            ${authorityWhereSql}
          RETURNING
            "metadata"->>'ingestionLeaseExpiresAt' AS "leaseExpiresAt",
            (${SAFE_LEASE_GENERATION_SQL})::bigint AS "leaseGeneration",
            "metadata";
        `;

        if (!claimedRows || claimedRows.length === 0) {
          return {
            kind: 'LEASE_ACTIVE',
            activeOwner: snap.activeOwner,
            remainingLeaseMs: snap.remainingLeaseMs,
            document: snap,
          };
        }

        const claimed = claimedRows[0];
        const leaseGeneration = Number(claimed.leaseGeneration);
        const lease: IngestionLeaseHandle = {
          documentId: params.documentId,
          workspaceId: params.workspaceId,
          owner: canonicalOwner,
          attemptToken,
          leaseGeneration,
          leaseExpiresAt: claimed.leaseExpiresAt,
          ttlMs,
        };

        return {
          kind: 'CLAIMED',
          lease,
          document: {
            ...snap,
            status: 'PROCESSING',
            metadata: claimed.metadata || snap.metadata,
            isLeaseActive: true,
            activeOwner: canonicalOwner,
            remainingLeaseMs: ttlMs,
            leaseGeneration,
          },
        };
      },
      {
        maxWait: 5000,
        timeout: 10000,
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      },
    );
  }

  async renewDocumentIngestionLease(
    lease: IngestionLeaseHandle,
  ): Promise<{ renewed: boolean; leaseExpiresAt?: string }> {
    const activeFenceSql = buildActiveLeaseWhereSql(lease);
    const rows = await this.prisma.$queryRaw<Array<{ leaseExpiresAt: string }>>`
      UPDATE "documents"
      SET
        "metadata" = jsonb_set(
          COALESCE("metadata", '{}'::jsonb),
          '{ingestionLeaseExpiresAt}',
          to_jsonb(
            to_char(
              (clock_timestamp() AT TIME ZONE 'UTC') + (${lease.ttlMs}::bigint * interval '1 millisecond'),
              'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
            )
          ),
          true
        ),
        "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      WHERE ${activeFenceSql}
      RETURNING "metadata"->>'ingestionLeaseExpiresAt' AS "leaseExpiresAt";
    `;

    if (!rows || rows.length === 0) {
      return { renewed: false };
    }

    lease.leaseExpiresAt = rows[0].leaseExpiresAt;
    return { renewed: true, leaseExpiresAt: rows[0].leaseExpiresAt };
  }

  async updateDocumentIngestionStage(
    lease: IngestionLeaseHandle,
    metadataPatch: Record<string, unknown>,
  ): Promise<void> {
    const activeFenceSql = buildActiveLeaseWhereSql(lease);
    const sanitizedPatch = { ...metadataPatch };
    delete sanitizedPatch.ingestionJobOwner;
    delete sanitizedPatch.ingestionAttemptToken;
    delete sanitizedPatch.ingestionLeaseGeneration;
    delete sanitizedPatch.ingestionLeaseExpiresAt;
    delete sanitizedPatch.dispatchIntent;
    delete sanitizedPatch.routingAuthority;
    delete sanitizedPatch.reconcilerClaim;
    delete sanitizedPatch.uploadAborted;

    const updatedCount = await this.prisma.$executeRaw`
      UPDATE "documents"
      SET
        "metadata" = COALESCE("metadata", '{}'::jsonb) || ${JSON.stringify(sanitizedPatch)}::jsonb,
        "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      WHERE ${activeFenceSql};
    `;

    if (Number(updatedCount) === 0) {
      throw new LeaseLostError(
        `Ingestion lease lost before stage update (${String(metadataPatch.processingStage || 'unknown')}) for document ${lease.documentId}`,
      );
    }
  }

  async checkDocumentLeaseAndActiveStatus(
    lease: IngestionLeaseHandle,
  ): Promise<{ exists: boolean; status: string | null; leaseValid: boolean }> {
    const ownerJson = JSON.stringify(buildCanonicalIngestionOwner(lease.owner));
    const rows = await this.prisma.$queryRaw<Array<{ status: string; leaseValid: boolean }>>`
      SELECT
        "status"::text AS "status",
        (
          "status" = 'PROCESSING'::"DocumentStatus"
          AND ("metadata"->'ingestionJobOwner') = ${ownerJson}::jsonb
          AND ("metadata"->>'ingestionAttemptToken') = ${lease.attemptToken}
          AND ${SAFE_LEASE_GENERATION_SQL} = ${lease.leaseGeneration}::bigint
          AND ${ACTIVE_LEASE_WHERE_SQL}
        ) AS "leaseValid"
      FROM "documents"
      WHERE "id" = ${lease.documentId} AND "workspaceId" = ${lease.workspaceId};
    `;

    if (!rows || rows.length === 0) {
      return { exists: false, status: null, leaseValid: false };
    }

    return {
      exists: true,
      status: rows[0].status,
      leaseValid: Boolean(rows[0].leaseValid),
    };
  }

  async finalizeDocumentChunksAndComplete(
    lease: IngestionLeaseHandle,
    params: FinalizeIngestionParams,
  ): Promise<void> {
    const activeFenceSql = buildActiveLeaseWhereSql(lease);
    const cleanPatch = { ...params.completionMetadataPatch };
    delete cleanPatch.rawContentBase64;
    delete cleanPatch.ingestionAttemptToken;
    delete cleanPatch.ingestionLeaseExpiresAt;
    delete cleanPatch.ingestionJobOwner;
    delete cleanPatch.ingestionLeaseGeneration;
    delete cleanPatch.dispatchIntent;
    delete cleanPatch.routingAuthority;
    delete cleanPatch.reconcilerClaim;
    delete cleanPatch.uploadAborted;

    await this.prisma.$transaction(
      async (tx) => {
        const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM "documents"
          WHERE ${activeFenceSql}
          FOR UPDATE;
        `;

        if (!lockedRows || lockedRows.length === 0) {
          throw new LeaseLostError(
            `Ingestion lease lost or expired before finalizing chunks and COMPLETED status for document ${lease.documentId}`,
          );
        }

        await tx.$executeRaw`
          DELETE FROM "document_chunks"
          WHERE "documentId" = ${lease.documentId}
            AND "workspaceId" = ${lease.workspaceId};
        `;

        await this.insertChunkRows(tx, params.chunks);

        const updatedRows = await tx.$executeRaw`
          UPDATE "documents"
          SET
            "status" = 'COMPLETED'::"DocumentStatus",
            "errorMessage" = NULL,
            "pageCount" = ${params.pageCount}::integer,
            "chunkCount" = ${params.chunkCount}::integer,
            "embeddingModel" = ${params.embeddingModel},
            "embeddingDimension" = ${params.embeddingDimension}::integer,
            "processedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3),
            "metadata" = (
              (COALESCE("metadata", '{}'::jsonb) - 'rawContentBase64' - 'ingestionAttemptToken' - 'ingestionLeaseExpiresAt' - 'reconcilerClaim')
              || ${JSON.stringify(cleanPatch)}::jsonb
            ),
            "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
          WHERE ${activeFenceSql};
        `;

        if (Number(updatedRows) === 0) {
          throw new LeaseLostError(
            `Ingestion lease verification failed during COMPLETED commit for document ${lease.documentId}`,
          );
        }
      },
      {
        maxWait: 5000,
        timeout: 30000,
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      },
    );
  }

  async markDocumentGraphDispatched(params: {
    documentId: string;
    workspaceId: string;
    extractionRunId: string;
    enqueuedAtIso: string;
  }): Promise<boolean> {
    const updatedRows = await this.prisma.$executeRaw`
      UPDATE "documents"
      SET
        "metadata" = jsonb_set(
          "metadata",
          '{pendingDispatch,enqueuedAt}',
          to_jsonb(${params.enqueuedAtIso}::text),
          true
        ),
        "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      WHERE "id" = ${params.documentId}
        AND "workspaceId" = ${params.workspaceId}
        AND "status" = 'COMPLETED'::"DocumentStatus"
        AND ("metadata"->>'extractionRunId') = ${params.extractionRunId}
        AND ("metadata"->'pendingDispatch'->>'enqueuedAt') IS NULL;
    `;

    return Number(updatedRows) > 0;
  }

  async releaseDocumentIngestionLease(
    lease: IngestionLeaseHandle,
    options?: {
      sanitizedError?: string;
      processingStage?: string;
    },
  ): Promise<boolean> {
    const identityFenceSql = buildIdentityFenceWhereSql(lease);
    const metadataPatch: Record<string, unknown> = {};
    if (options?.processingStage) {
      metadataPatch.processingStage = options.processingStage;
    }
    if (options?.sanitizedError) {
      metadataPatch.lastRetryableError = options.sanitizedError;
      metadataPatch.lastRetryableErrorAt = new Date().toISOString();
    }

    const updatedRows = await this.prisma.$executeRaw`
      UPDATE "documents"
      SET
        "metadata" = (
          (COALESCE("metadata", '{}'::jsonb) - 'ingestionAttemptToken' - 'ingestionLeaseExpiresAt')
          || ${JSON.stringify(metadataPatch)}::jsonb
        ),
        "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      WHERE ${identityFenceSql};
    `;

    return Number(updatedRows) > 0;
  }

  async failDocumentIngestionAttempt(
    lease: IngestionLeaseHandle,
    params: {
      sanitizedError: string;
      warnings?: string[];
    },
  ): Promise<boolean> {
    const activeFenceSql = buildActiveLeaseWhereSql(lease);
    const failPatch: Record<string, unknown> = {
      processingStage: 'FAILED',
      ...(params.warnings && params.warnings.length > 0 ? { warnings: params.warnings } : {}),
    };

    const updatedRows = await this.prisma.$executeRaw`
      UPDATE "documents"
      SET
        "status" = 'FAILED'::"DocumentStatus",
        "errorMessage" = ${params.sanitizedError},
        "metadata" = (
          (COALESCE("metadata", '{}'::jsonb) - 'ingestionAttemptToken' - 'ingestionLeaseExpiresAt')
          || ${JSON.stringify(failPatch)}::jsonb
        ),
        "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      WHERE ${activeFenceSql};
    `;

    return Number(updatedRows) > 0;
  }

  async syncTerminalJobFailure(params: {
    documentId: string;
    workspaceId: string;
    owner: IngestionJobOwner;
    sanitizedError: string;
    expectedGeneration: number;
    warnings?: string[];
  }): Promise<boolean> {
    if (
      !params.documentId ||
      !params.workspaceId ||
      !params.owner ||
      typeof params.expectedGeneration !== 'number' ||
      !Number.isSafeInteger(params.expectedGeneration) ||
      params.expectedGeneration < 0
    ) {
      return false;
    }

    const terminalFenceSql = buildTerminalFailureWhereSql({
      documentId: params.documentId,
      workspaceId: params.workspaceId,
      owner: params.owner,
      expectedGeneration: params.expectedGeneration,
    });

    const failPatch: Record<string, unknown> = {
      processingStage: 'FAILED',
      ...(params.warnings && params.warnings.length > 0 ? { warnings: params.warnings } : {}),
    };

    const updatedRows = await this.prisma.$executeRaw`
      UPDATE "documents"
      SET
        "status" = 'FAILED'::"DocumentStatus",
        "errorMessage" = ${params.sanitizedError},
        "metadata" = (
          (COALESCE("metadata", '{}'::jsonb) - 'ingestionAttemptToken' - 'ingestionLeaseExpiresAt' - 'reconcilerClaim')
          || ${JSON.stringify(failPatch)}::jsonb
        ),
        "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      WHERE ${terminalFenceSql};
    `;

    return Number(updatedRows) > 0;
  }

  /**
   * Phase C Atomic Reroute Source-Fence + Target-Intent CAS (Audit 2 / Audit C):
   * - Validates non-aborted state, queue identity, routingEpoch, & dispatchIntentToken under FOR UPDATE.
   * - Refuses if another owner holds an active DB lease.
   * - Atomically increments routingEpoch & leaseGeneration, strips any old attempt token/expiry,
   *   updates routingAuthority & ingestionJobOwner to targetQueueName, and creates fresh target dispatchIntent.
   */
  async authorizeDocumentReroute(params: {
    documentId: string;
    workspaceId: string;
    sourceQueueName: string;
    targetQueueName: string;
    targetCapability: 'local' | 'cloud';
    payloadRoutingEpoch?: unknown;
    payloadDispatchIntentToken?: unknown;
  }): Promise<AuthorizeRerouteResult> {
    const normalizedSourceQueue = toBullQueueName(params.sourceQueueName);
    const normalizedTargetQueue = toBullQueueName(params.targetQueueName);
    const jobId = `proc_${params.documentId}`;

    return this.prisma.$transaction(
      async (tx) => {
        const lockedRows = await tx.$queryRaw<
          Array<{
            id: string;
            workspaceId: string;
            status: string;
            storageKey: string;
            extension: string;
            mimeType: string;
            checksum: string;
            metadata: any;
            isLeaseActive: boolean;
            remainingLeaseMs: any;
            leaseGeneration: any;
          }>
        >`
          SELECT
            "id",
            "workspaceId",
            "status"::text AS "status",
            "storageKey",
            "extension",
            "mimeType",
            "checksum",
            "metadata",
            (
              "status" = 'PROCESSING'::"DocumentStatus"
              AND ${ACTIVE_LEASE_WHERE_SQL}
            ) AS "isLeaseActive",
            GREATEST(
              0,
              COALESCE(
                EXTRACT(EPOCH FROM (${SAFE_LEASE_EXPIRES_AT_SQL} - clock_timestamp())) * 1000,
                0
              )
            ) AS "remainingLeaseMs",
            ${SAFE_LEASE_GENERATION_SQL} AS "leaseGeneration"
          FROM "documents"
          WHERE "id" = ${params.documentId} AND "workspaceId" = ${params.workspaceId}
          FOR UPDATE;
        `;

        if (!lockedRows || lockedRows.length === 0) {
          const foreignRows = await tx.$queryRaw<Array<{ id: string; workspaceId: string }>>`
            SELECT "id", "workspaceId" FROM "documents" WHERE "id" = ${params.documentId};
          `;
          if (foreignRows && foreignRows.length > 0) {
            return {
              kind: 'WORKSPACE_MISMATCH',
              documentWorkspaceId: foreignRows[0].workspaceId,
            };
          }
          return { kind: 'NOT_FOUND' };
        }

        const snap = this.mapSnapshotRow(lockedRows[0]);
        if (snap.status === 'DELETING') {
          return { kind: 'DELETING' };
        }
        if (snap.status === 'COMPLETED') {
          return { kind: 'COMPLETED' };
        }

        const authEval = evaluateConsumerAuthority({
          metadata: snap.metadata,
          actualQueueName: normalizedSourceQueue,
          payloadRoutingEpoch: params.payloadRoutingEpoch,
          payloadDispatchIntentToken: params.payloadDispatchIntentToken,
        });

        if (!authEval.allowed) {
          return authEval.rejection;
        }

        if (snap.status === 'PROCESSING' && snap.isLeaseActive) {
          return {
            kind: 'LEASE_ACTIVE',
            activeOwner: snap.activeOwner,
            remainingLeaseMs: snap.remainingLeaseMs,
          };
        }

        const nowIso = new Date().toISOString();
        const targetEpoch = (authEval.dbEpoch ?? 0) + 1;
        const targetIntentToken = crypto.randomUUID();
        const targetAuthority: IngestionRoutingAuthority = {
          capability: params.targetCapability,
          queueName: normalizedTargetQueue,
          routingEpoch: targetEpoch,
          updatedAt: nowIso,
        };
        const targetIntent: IngestionDispatchIntent = {
          intentToken: targetIntentToken,
          jobId,
          queueName: normalizedTargetQueue,
          createdAt: nowIso,
          enqueuedAt: null,
        };
        const targetOwner = buildCanonicalIngestionOwner({
          workspaceId: params.workspaceId,
          queueName: normalizedTargetQueue,
          jobId,
        });

        const authorityWhereSql = buildClaimAuthorityWhereSql({
          actualQueueName: normalizedSourceQueue,
          validatedPayloadEpoch: authEval.validatedPayloadEpoch,
          validatedPayloadIntentToken: authEval.validatedPayloadIntentToken,
        });

        const reroutedPatch = {
          capability: params.targetCapability,
          requiresLocal: params.targetCapability === 'local',
          routingAuthority: targetAuthority,
          dispatchIntent: targetIntent,
          ingestionJobOwner: targetOwner,
          reroutedAt: nowIso,
        };

        const updatedRows = await tx.$queryRaw<Array<{ leaseGeneration: any }>>`
          UPDATE "documents"
          SET
            "status" = 'QUEUED'::"DocumentStatus",
            "errorMessage" = NULL,
            "metadata" = (
              (COALESCE("metadata", '{}'::jsonb) - 'ingestionAttemptToken' - 'ingestionLeaseExpiresAt' - 'reconcilerClaim')
              || ${JSON.stringify(reroutedPatch)}::jsonb
              || jsonb_build_object(
                'ingestionLeaseGeneration',
                (${SAFE_LEASE_GENERATION_SQL}) + 1
              )
            ),
            "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
          WHERE "id" = ${params.documentId}
            AND "workspaceId" = ${params.workspaceId}
            AND "status" IN ('UPLOADED'::"DocumentStatus", 'QUEUED'::"DocumentStatus", 'FAILED'::"DocumentStatus", 'PROCESSING'::"DocumentStatus")
            AND (
              "status" <> 'PROCESSING'::"DocumentStatus"
              OR ${EXPIRED_LEASE_WHERE_SQL}
            )
            AND ${SAFE_LEASE_GENERATION_SQL} = ${snap.leaseGeneration}::bigint
            ${authorityWhereSql}
          RETURNING (${SAFE_LEASE_GENERATION_SQL})::bigint AS "leaseGeneration";
        `;

        if (!updatedRows || updatedRows.length === 0) {
          return {
            kind: 'STALE_DISPATCH_INTENT',
            expectedIntentToken: authEval.dbIntentToken,
            actualIntentToken: params.payloadDispatchIntentToken,
          };
        }

        return {
          kind: 'AUTHORIZED',
          targetQueueName: normalizedTargetQueue,
          targetCapability: params.targetCapability,
          targetIntentToken,
          targetEpoch,
          leaseGeneration: Number(updatedRows[0].leaseGeneration),
        };
      },
      {
        maxWait: 5000,
        timeout: 10000,
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      },
    );
  }

  /**
   * Confirms dispatchIntent.enqueuedAt after target BullMQ enqueue & runnable verification succeed.
   * Updates only enqueuedAt, never overwriting PROCESSING/COMPLETED if target worker already started.
   */
  async confirmDocumentRerouteDispatched(params: {
    documentId: string;
    workspaceId: string;
    intentToken: string;
    routingEpoch: number;
    enqueuedAtIso?: string;
  }): Promise<boolean> {
    const enqueuedAtIso = params.enqueuedAtIso || new Date().toISOString();
    const updatedRows = await this.prisma.$executeRaw`
      UPDATE "documents"
      SET
        "metadata" = jsonb_set(
          "metadata",
          '{dispatchIntent,enqueuedAt}',
          to_jsonb(${enqueuedAtIso}::text),
          true
        ),
        "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      WHERE "id" = ${params.documentId}
        AND "workspaceId" = ${params.workspaceId}
        AND ${NON_ABORTED_DOCUMENT_WHERE_SQL}
        AND jsonb_typeof("metadata"->'dispatchIntent') = 'object'
        AND ("metadata"->'dispatchIntent'->>'intentToken') = ${params.intentToken}
        AND ${SAFE_ROUTING_EPOCH_SQL} = ${params.routingEpoch}::bigint;
    `;

    return Number(updatedRows) > 0;
  }

  // ==========================================================================
  // Phase C: Periodic Document Ingestion Reconciler Atomic PG Methods
  // ==========================================================================

  async assertPostgresVersion16Plus(): Promise<number> {
    const rows = await this.prisma.$queryRaw<Array<{ versionNum: number }>>`
      SELECT current_setting('server_version_num')::integer AS "versionNum";
    `;
    const versionNum = Number(rows?.[0]?.versionNum || 0);
    if (versionNum < 160000) {
      throw new Error(
        `Phase C IngestionReconciliationService requires PostgreSQL 16+ (pg_input_is_valid); detected server_version_num=${versionNum}`,
      );
    }
    return versionNum;
  }

  async claimReconciliationCandidates(params: {
    sweepToken: string;
    ownerId: string;
    batchSize?: number;
    claimTtlMs?: number;
    uploadGraceMs?: number;
    workspaceIds?: string[];
  }): Promise<{ locked: boolean; candidates: ReconcilerCandidateRow[] }> {
    const batchSize = Math.max(1, Math.floor(params.batchSize ?? RECONCILER_BATCH_SIZE));
    const claimTtlMs = Math.max(1000, Math.floor(params.claimTtlMs ?? RECONCILER_CLAIM_TTL_MS));
    const uploadGraceMs = Math.max(0, Math.floor(params.uploadGraceMs ?? UPLOAD_DISPATCH_GRACE_MS));
    const workspaceFilterSql =
      params.workspaceIds && params.workspaceIds.length > 0
        ? Prisma.sql`AND "workspaceId" = ANY(${params.workspaceIds}::text[])`
        : Prisma.empty;

    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('statement_timeout', '5000', true);`;

        const lockRows = await tx.$queryRaw<Array<{ locked: boolean }>>`
          SELECT pg_try_advisory_xact_lock(
            ${RECONCILER_ADVISORY_LOCK_CLASS_ID}::integer,
            ${RECONCILER_ADVISORY_LOCK_OBJ_ID}::integer
          ) AS "locked";
        `;

        if (!lockRows?.[0]?.locked) {
          return { locked: false, candidates: [] };
        }

        const candidates = await tx.$queryRaw<ReconcilerCandidateRow[]>`
          WITH candidates AS (
            SELECT "id"
            FROM "documents"
            WHERE "status" IN ('UPLOADED'::"DocumentStatus", 'QUEUED'::"DocumentStatus", 'PROCESSING'::"DocumentStatus")
              ${workspaceFilterSql}
              AND ${NON_ABORTED_DOCUMENT_WHERE_SQL}
              AND (
                "status" <> 'UPLOADED'::"DocumentStatus"
                OR "createdAt" <= clock_timestamp() - (${uploadGraceMs}::bigint * interval '1 millisecond')
              )
              AND (
                "metadata"->'reconcilerClaim'->>'expiresAt' IS NULL
                OR ${SAFE_RECONCILER_CLAIM_EXPIRES_AT_SQL} IS NULL
                OR ${SAFE_RECONCILER_CLAIM_EXPIRES_AT_SQL} <= clock_timestamp()
              )
            ORDER BY
              COALESCE(${SAFE_LAST_RECONCILED_AT_SQL}, "createdAt") ASC,
              "id" ASC
            LIMIT ${batchSize}::integer
            FOR UPDATE SKIP LOCKED
          )
          UPDATE "documents" d
          SET "metadata" = jsonb_set(
            COALESCE(d."metadata", '{}'::jsonb),
            '{reconcilerClaim}',
            jsonb_build_object(
              'token', ${params.sweepToken}::text,
              'ownerId', ${params.ownerId}::text,
              'claimedAt', to_char((clock_timestamp() AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
              'expiresAt', to_char((clock_timestamp() AT TIME ZONE 'UTC') + (${claimTtlMs}::bigint * interval '1 millisecond'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            ),
            true
          )
          FROM candidates c
          WHERE d."id" = c."id"
          RETURNING
            d."id",
            d."workspaceId",
            d."status"::text AS "status",
            d."extension",
            d."uploadedById",
            d."metadata",
            d."createdAt";
        `;

        return { locked: true, candidates };
      },
      {
        maxWait: 5000,
        timeout: 10000,
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      },
    );
  }

  async confirmUploadedIntentDispatched(params: {
    documentId: string;
    workspaceId: string;
    sweepToken: string;
    expectedIntentToken: string | null;
    expectedEpoch: number | null;
  }): Promise<boolean> {
    const claimFenceSql = buildActiveReconcilerClaimWhereSql(params.sweepToken);
    const updatedRows = await this.prisma.$executeRaw`
      UPDATE "documents"
      SET
        "status" = 'QUEUED'::"DocumentStatus",
        "metadata" = (
          jsonb_set(
            jsonb_set(
              jsonb_set(
                COALESCE("metadata", '{}'::jsonb) - 'reconcilerClaim',
                '{queuedAt}',
                to_jsonb(to_char((clock_timestamp() AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
                true
              ),
              '{lastReconciledAt}',
              to_jsonb(to_char((clock_timestamp() AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
              true
            ),
            '{dispatchIntent}',
            COALESCE("metadata"->'dispatchIntent', '{}'::jsonb) || jsonb_build_object(
              'enqueuedAt',
              to_char((clock_timestamp() AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            ),
            true
          )
        ),
        "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      WHERE "id" = ${params.documentId}
        AND "workspaceId" = ${params.workspaceId}
        AND "status" = 'UPLOADED'::"DocumentStatus"
        AND ${NON_ABORTED_DOCUMENT_WHERE_SQL}
        AND ("metadata"->'dispatchIntent'->>'intentToken') IS NOT DISTINCT FROM ${params.expectedIntentToken}
        AND ${SAFE_ROUTING_EPOCH_SQL} IS NOT DISTINCT FROM ${params.expectedEpoch}::bigint
        AND ${claimFenceSql};
    `;
    return Number(updatedRows) > 0;
  }

  async rotateUploadDispatchIntent(params: {
    documentId: string;
    workspaceId: string;
    sweepToken: string;
    observedIntentToken: string | null;
    observedEpoch: number | null;
    newDispatchIntent: IngestionDispatchIntent;
    routingAuthority: IngestionRoutingAuthority;
  }): Promise<boolean> {
    const claimFenceSql = buildActiveReconcilerClaimWhereSql(params.sweepToken);
    const updatedRows = await this.prisma.$executeRaw`
      UPDATE "documents"
      SET
        "metadata" = (
          COALESCE("metadata", '{}'::jsonb) || jsonb_build_object(
            'dispatchIntent', ${JSON.stringify(params.newDispatchIntent)}::jsonb,
            'routingAuthority', ${JSON.stringify(params.routingAuthority)}::jsonb
          )
        ),
        "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      WHERE "id" = ${params.documentId}
        AND "workspaceId" = ${params.workspaceId}
        AND "status" = 'UPLOADED'::"DocumentStatus"
        AND ${NON_ABORTED_DOCUMENT_WHERE_SQL}
        AND ("metadata"->'dispatchIntent'->>'intentToken') IS NOT DISTINCT FROM ${params.observedIntentToken}
        AND ${SAFE_ROUTING_EPOCH_SQL} IS NOT DISTINCT FROM ${params.observedEpoch}::bigint
        AND ${claimFenceSql}
        AND ${SAFE_RECONCILIATION_COUNT_SQL} < ${MAX_RECONCILIATION_COUNT}::integer;
    `;
    return Number(updatedRows) > 0;
  }

  async commitUploadedRecovery(params: {
    documentId: string;
    workspaceId: string;
    sweepToken: string;
    expectedIntentToken: string;
    expectedEpoch: number;
  }): Promise<boolean> {
    const claimFenceSql = buildActiveReconcilerClaimWhereSql(params.sweepToken);
    const updatedRows = await this.prisma.$executeRaw`
      UPDATE "documents"
      SET
        "status" = CASE
          WHEN "status" = 'UPLOADED'::"DocumentStatus" THEN 'QUEUED'::"DocumentStatus"
          ELSE "status"
        END,
        "metadata" = (
          jsonb_set(
            jsonb_set(
              jsonb_set(
                COALESCE("metadata", '{}'::jsonb) - 'reconcilerClaim',
                '{reconciliationCount}',
                to_jsonb((${SAFE_RECONCILIATION_COUNT_SQL}) + 1),
                true
              ),
              '{lastReconciledAt}',
              to_jsonb(to_char((clock_timestamp() AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
              true
            ),
            '{dispatchIntent}',
            COALESCE("metadata"->'dispatchIntent', '{}'::jsonb) || jsonb_build_object(
              'enqueuedAt',
              to_char((clock_timestamp() AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            ),
            true
          )
        ),
        "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      WHERE "id" = ${params.documentId}
        AND "workspaceId" = ${params.workspaceId}
        AND "status" IN ('UPLOADED'::"DocumentStatus", 'QUEUED'::"DocumentStatus", 'PROCESSING'::"DocumentStatus", 'COMPLETED'::"DocumentStatus")
        AND ${NON_ABORTED_DOCUMENT_WHERE_SQL}
        AND ("metadata"->'dispatchIntent'->>'intentToken') = ${params.expectedIntentToken}
        AND ${SAFE_ROUTING_EPOCH_SQL} = ${params.expectedEpoch}::bigint
        AND ${claimFenceSql}
        AND ${SAFE_RECONCILIATION_COUNT_SQL} < ${MAX_RECONCILIATION_COUNT}::integer;
    `;
    return Number(updatedRows) > 0;
  }

  async stageQueuedRecovery(params: {
    documentId: string;
    workspaceId: string;
    sweepToken: string;
    observedGeneration: number;
    observedIntentToken: string | null;
    observedEpoch: number | null;
    newDispatchIntent: IngestionDispatchIntent;
    routingAuthority: IngestionRoutingAuthority;
  }): Promise<boolean> {
    const claimFenceSql = buildActiveReconcilerClaimWhereSql(params.sweepToken);
    const updatedRows = await this.prisma.$executeRaw`
      UPDATE "documents"
      SET
        "metadata" = (
          COALESCE("metadata", '{}'::jsonb) || jsonb_build_object(
            'ingestionLeaseGeneration', (${SAFE_LEASE_GENERATION_SQL}) + 1,
            'dispatchIntent', ${JSON.stringify(params.newDispatchIntent)}::jsonb,
            'routingAuthority', ${JSON.stringify(params.routingAuthority)}::jsonb
          )
        ),
        "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      WHERE "id" = ${params.documentId}
        AND "workspaceId" = ${params.workspaceId}
        AND "status" = 'QUEUED'::"DocumentStatus"
        AND ${NON_ABORTED_DOCUMENT_WHERE_SQL}
        AND ${SAFE_LEASE_GENERATION_SQL} = ${params.observedGeneration}::bigint
        AND ("metadata"->'dispatchIntent'->>'intentToken') IS NOT DISTINCT FROM ${params.observedIntentToken}
        AND ${SAFE_ROUTING_EPOCH_SQL} IS NOT DISTINCT FROM ${params.observedEpoch}::bigint
        AND ${claimFenceSql}
        AND ${SAFE_RECONCILIATION_COUNT_SQL} < ${MAX_RECONCILIATION_COUNT}::integer;
    `;
    return Number(updatedRows) > 0;
  }

  async stageProcessingRecovery(params: {
    documentId: string;
    workspaceId: string;
    sweepToken: string;
    observedGeneration: number;
    observedAttemptToken: string | null;
    observedIntentToken: string | null;
    observedEpoch: number | null;
    newDispatchIntent: IngestionDispatchIntent;
    routingAuthority: IngestionRoutingAuthority;
  }): Promise<boolean> {
    const claimFenceSql = buildActiveReconcilerClaimWhereSql(params.sweepToken);
    const updatedRows = await this.prisma.$executeRaw`
      UPDATE "documents"
      SET
        "status" = 'QUEUED'::"DocumentStatus",
        "metadata" = (
          (COALESCE("metadata", '{}'::jsonb) - 'ingestionAttemptToken' - 'ingestionLeaseExpiresAt')
          || jsonb_build_object(
            'processingStage', 'QUEUED',
            'ingestionLeaseGeneration', (${SAFE_LEASE_GENERATION_SQL}) + 1,
            'dispatchIntent', ${JSON.stringify(params.newDispatchIntent)}::jsonb,
            'routingAuthority', ${JSON.stringify(params.routingAuthority)}::jsonb
          )
        ),
        "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      WHERE "id" = ${params.documentId}
        AND "workspaceId" = ${params.workspaceId}
        AND "status" = 'PROCESSING'::"DocumentStatus"
        AND ${NON_ABORTED_DOCUMENT_WHERE_SQL}
        AND ${SAFE_LEASE_GENERATION_SQL} = ${params.observedGeneration}::bigint
        AND ("metadata"->>'ingestionAttemptToken') IS NOT DISTINCT FROM ${params.observedAttemptToken}
        AND ("metadata"->'dispatchIntent'->>'intentToken') IS NOT DISTINCT FROM ${params.observedIntentToken}
        AND ${SAFE_ROUTING_EPOCH_SQL} IS NOT DISTINCT FROM ${params.observedEpoch}::bigint
        AND ${EXPIRED_LEASE_WHERE_SQL}
        AND ${claimFenceSql}
        AND ${SAFE_RECONCILIATION_COUNT_SQL} < ${MAX_RECONCILIATION_COUNT}::integer;
    `;
    return Number(updatedRows) > 0;
  }

  async confirmRecoveryDispatch(params: {
    documentId: string;
    workspaceId: string;
    sweepToken: string;
    expectedIntentToken: string;
    expectedEpoch: number;
  }): Promise<boolean> {
    const claimFenceSql = buildActiveReconcilerClaimWhereSql(params.sweepToken);
    const updatedRows = await this.prisma.$executeRaw`
      UPDATE "documents"
      SET
        "metadata" = (
          jsonb_set(
            jsonb_set(
              jsonb_set(
                COALESCE("metadata", '{}'::jsonb) - 'reconcilerClaim',
                '{reconciliationCount}',
                to_jsonb((${SAFE_RECONCILIATION_COUNT_SQL}) + 1),
                true
              ),
              '{lastReconciledAt}',
              to_jsonb(to_char((clock_timestamp() AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
              true
            ),
            '{dispatchIntent}',
            COALESCE("metadata"->'dispatchIntent', '{}'::jsonb) || jsonb_build_object(
              'enqueuedAt',
              to_char((clock_timestamp() AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            ),
            true
          )
        ),
        "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      WHERE "id" = ${params.documentId}
        AND "workspaceId" = ${params.workspaceId}
        AND "status" IN ('QUEUED'::"DocumentStatus", 'PROCESSING'::"DocumentStatus", 'COMPLETED'::"DocumentStatus")
        AND ${NON_ABORTED_DOCUMENT_WHERE_SQL}
        AND ("metadata"->'dispatchIntent'->>'intentToken') = ${params.expectedIntentToken}
        AND ${SAFE_ROUTING_EPOCH_SQL} = ${params.expectedEpoch}::bigint
        AND ${claimFenceSql}
        AND ${SAFE_RECONCILIATION_COUNT_SQL} < ${MAX_RECONCILIATION_COUNT}::integer;
    `;
    return Number(updatedRows) > 0;
  }

  async failReconciliationCeiling(params: {
    documentId: string;
    workspaceId: string;
    sweepToken: string;
    observedStatus: 'UPLOADED' | 'QUEUED' | 'PROCESSING';
    observedGeneration: number;
    observedAttemptToken: string | null;
    observedOwner: IngestionJobOwner | null;
    observedIntentToken: string | null;
    observedEpoch: number | null;
  }): Promise<boolean> {
    const claimFenceSql = buildActiveReconcilerClaimWhereSql(params.sweepToken);
    const ownerFenceSql =
      params.observedStatus === 'PROCESSING'
        ? params.observedOwner
          ? Prisma.sql`AND ("metadata"->'ingestionJobOwner') = ${JSON.stringify(buildCanonicalIngestionOwner(params.observedOwner))}::jsonb`
          : Prisma.sql`AND ("metadata"->'ingestionJobOwner') IS NULL`
        : Prisma.empty;

    const processingFenceSql =
      params.observedStatus === 'PROCESSING'
        ? Prisma.sql`
            AND ${SAFE_LEASE_GENERATION_SQL} = ${params.observedGeneration}::bigint
            AND ("metadata"->>'ingestionAttemptToken') IS NOT DISTINCT FROM ${params.observedAttemptToken}
            ${ownerFenceSql}
            AND ${EXPIRED_LEASE_WHERE_SQL}
          `
        : params.observedStatus === 'QUEUED'
          ? Prisma.sql`
              AND ${SAFE_LEASE_GENERATION_SQL} = ${params.observedGeneration}::bigint
            `
          : Prisma.empty;

    const ceilingMsg = `Reconciliation ceiling exceeded: recovery attempted ${MAX_RECONCILIATION_COUNT} times without completion`;

    const updatedRows = await this.prisma.$executeRaw`
      UPDATE "documents"
      SET
        "status" = 'FAILED'::"DocumentStatus",
        "errorMessage" = ${ceilingMsg},
        "metadata" = (
          jsonb_set(
            (COALESCE("metadata", '{}'::jsonb) - 'reconcilerClaim' - 'ingestionAttemptToken' - 'ingestionLeaseExpiresAt')
            || '{"processingStage":"FAILED"}'::jsonb,
            '{lastReconciledAt}',
            to_jsonb(to_char((clock_timestamp() AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
            true
          )
        ),
        "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      WHERE "id" = ${params.documentId}
        AND "workspaceId" = ${params.workspaceId}
        AND "status" = ${params.observedStatus}::"DocumentStatus"
        AND ${NON_ABORTED_DOCUMENT_WHERE_SQL}
        ${processingFenceSql}
        AND ("metadata"->'dispatchIntent'->>'intentToken') IS NOT DISTINCT FROM ${params.observedIntentToken}
        AND ${SAFE_ROUTING_EPOCH_SQL} IS NOT DISTINCT FROM ${params.observedEpoch}::bigint
        AND ${claimFenceSql}
        AND ${SAFE_RECONCILIATION_COUNT_SQL} >= ${MAX_RECONCILIATION_COUNT}::integer;
    `;
    return Number(updatedRows) > 0;
  }

  async touchAndReleaseReconcilerClaim(params: {
    documentId: string;
    workspaceId: string;
    sweepToken: string;
  }): Promise<boolean> {
    const claimFenceSql = buildActiveReconcilerClaimWhereSql(params.sweepToken);
    const updatedRows = await this.prisma.$executeRaw`
      UPDATE "documents"
      SET
        "metadata" = jsonb_set(
          COALESCE("metadata", '{}'::jsonb) - 'reconcilerClaim',
          '{lastReconciledAt}',
          to_jsonb(to_char((clock_timestamp() AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
          true
        )
      WHERE "id" = ${params.documentId}
        AND "workspaceId" = ${params.workspaceId}
        AND ${claimFenceSql};
    `;
    return Number(updatedRows) > 0;
  }

  async releaseUninspectedReconcilerClaims(params: {
    documentIds: string[];
    sweepToken: string;
  }): Promise<number> {
    if (!params.documentIds || params.documentIds.length === 0) {
      return 0;
    }
    const updatedRows = await this.prisma.$executeRaw`
      UPDATE "documents"
      SET
        "metadata" = COALESCE("metadata", '{}'::jsonb) - 'reconcilerClaim'
      WHERE "id" = ANY(${params.documentIds}::text[])
        AND ("metadata"->'reconcilerClaim'->>'token') = ${params.sweepToken};
    `;
    return Number(updatedRows);
  }



  private mapSnapshotRow(row: {
    id: string;
    workspaceId: string;
    status: string;
    storageKey: string;
    extension: string;
    mimeType: string;
    checksum: string;
    metadata: any;
    isLeaseActive: boolean;
    remainingLeaseMs: any;
    leaseGeneration: any;
  }): IngestionDocumentSnapshot {
    const metadata = (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<
      string,
      any
    >;
    const rawOwner = metadata.ingestionJobOwner;
    const activeOwner: IngestionJobOwner | null =
      rawOwner &&
      typeof rawOwner.workspaceId === 'string' &&
      typeof rawOwner.queueName === 'string' &&
      typeof rawOwner.jobId === 'string'
        ? {
            workspaceId: rawOwner.workspaceId,
            queueName: rawOwner.queueName,
            jobId: rawOwner.jobId,
          }
        : null;

    return {
      id: row.id,
      workspaceId: row.workspaceId,
      status: row.status,
      storageKey: row.storageKey,
      extension: row.extension,
      mimeType: row.mimeType,
      checksum: row.checksum,
      metadata,
      isLeaseActive: Boolean(row.isLeaseActive),
      activeOwner,
      remainingLeaseMs: Math.max(0, Math.ceil(Number(row.remainingLeaseMs) || 0)),
      leaseGeneration: Number(row.leaseGeneration || 0),
    };
  }

  private async insertChunkRows(tx: Prisma.TransactionClient, chunks: any[]): Promise<void> {
    for (const chunk of chunks) {
      const chunkId = chunk.id || `chk_${crypto.randomBytes(6).toString('hex')}`;
      if (chunk.embedding && chunk.embedding.length > 0) {
        const vectorStr = `[${chunk.embedding.join(',')}]`;
        await tx.$executeRaw`
          INSERT INTO "document_chunks" ("id", "documentId", "workspaceId", "chunkIndex", "content", "tokenCount", "pageStart", "pageEnd", "metadata", "embedding", "createdAt")
          VALUES (${chunkId}, ${chunk.documentId}, ${chunk.workspaceId}, ${chunk.chunkIndex}, ${chunk.content}, ${chunk.tokenCount}, ${chunk.pageStart}, ${chunk.pageEnd}, ${JSON.stringify(chunk.metadata || {})}::jsonb, ${vectorStr}::vector, (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3))
        `;
      } else {
        await tx.documentChunk.create({
          data: {
            id: chunkId,
            documentId: chunk.documentId,
            workspaceId: chunk.workspaceId,
            chunkIndex: chunk.chunkIndex,
            content: chunk.content,
            tokenCount: chunk.tokenCount,
            pageStart: chunk.pageStart,
            pageEnd: chunk.pageEnd,
            metadata: chunk.metadata || {},
          },
        });
      }
    }
  }
}
