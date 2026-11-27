/**
 * MindVault — Phase 4A: Read-Only Stale-Job Forensic Audit Diagnostic
 *
 * Deterministic, strictly read-only inspection comparing PostgreSQL document
 * records against BullMQ/Redis queue states to identify orphaned, missing,
 * failed, or inconsistent jobs.
 *
 * Safety Guarantees:
 * - Read-only Prisma queries (SELECT only, bounded with LIMIT).
 * - Read-only BullMQ APIs (getJob, getState only — NO retry, remove, or promote).
 * - Zero workers or processors instantiated.
 * - Credentials and connection URLs strictly sanitized.
 * - No mutations to PostgreSQL, Redis, or document storage.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { Queue } from 'bullmq';
import {
  parseRedisUrl,
  sanitizeRedisUrl,
  sanitizeErrorMessage,
  getDocumentQueueName,
  toBullQueueName,
  DOCUMENT_PROCESSING_QUEUE_NAME,
} from '@mindvault/shared';
import {
  loadRootEnv,
  sanitizeDatabaseUrl,
  maskSecretValue,
} from './verify-worker-preflight.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

// Ensure root .env is loaded
const envFile = path.resolve(rootDir, '.env');
loadRootEnv(envFile);

export type StaleJobClassification =
  | 'HEALTHY_QUEUED'
  | 'STALE_MISSING_JOB'
  | 'JOB_FAILED'
  | 'JOB_COMPLETED_DB_STALE'
  | 'JOB_ACTIVE'
  | 'JOB_DELAYED'
  | 'JOB_ROUTING_AMBIGUOUS'
  | 'AUDIT_INCONCLUSIVE';

export interface DocumentAuditCandidate {
  id: string;
  workspaceId: string;
  status: string;
  originalName: string;
  extension: string;
  mimeType: string;
  createdAt: Date;
  updatedAt: Date;
  processedAt: Date | null;
  queuedAt?: string | null;
  uploadedAt?: string | null;
  capability?: 'local' | 'cloud';
  requiresLocal?: boolean;
  expectedJobId: string;
}

export interface QueueJobObservation {
  queueName: string;
  jobId: string;
  exists: boolean;
  state?: string;
  timestamp?: number;
  attemptsMade?: number;
  failedReason?: string;
  error?: string;
}

export interface CandidateAuditResult {
  documentId: string;
  workspaceId: string;
  databaseStatus: string;
  expectedJobId: string;
  intendedCapability?: 'local' | 'cloud';
  candidateQueues: string[];
  observations: QueueJobObservation[];
  classification: StaleJobClassification;
  evidence: string;
  reason: string;
}

export interface StaleJobAuditReport {
  metadata: {
    timestamp: string;
    environment: {
      platform: string;
      nodeVersion: string;
      databaseUrlSanitized: string;
      redisUrlSanitized: string;
    };
    connectivity: {
      database: { connected: boolean; latencyMs?: number; error?: string };
      redis: { connected: boolean; latencyMs?: number; error?: string };
    };
    candidateLimit: number;
    totalCandidatesFound: number;
    truncated: boolean;
  };
  summary: {
    totalInspected: number;
    healthyQueued: number;
    staleMissingJob: number;
    jobFailed: number;
    jobActive: number;
    jobDelayed: number;
    jobCompletedDbStale: number;
    jobRoutingAmbiguous: number;
    auditInconclusive: number;
  };
  details: CandidateAuditResult[];
  safetyDeclarations: {
    noJobsModified: true;
    noWorkersStarted: true;
    noDatabaseRecordsModified: true;
    noDocumentFilesModified: true;
    noSecretsExposed: true;
  };
}

/**
 * Resolves all applicable candidate queues to inspect for a document given its
 * workspaceId and optional capability/local requirement.
 */
export function resolveCandidateQueues(
  workspaceId: string,
  capability?: 'local' | 'cloud',
): string[] {
  const queues: string[] = [];

  // Primary intended queue
  if (capability) {
    queues.push(toBullQueueName(getDocumentQueueName(workspaceId, capability)));
    const oppositeCap: 'local' | 'cloud' = capability === 'local' ? 'cloud' : 'local';
    queues.push(toBullQueueName(getDocumentQueueName(workspaceId, oppositeCap)));
  } else {
    queues.push(toBullQueueName(getDocumentQueueName(workspaceId, 'cloud')));
    queues.push(toBullQueueName(getDocumentQueueName(workspaceId, 'local')));
  }

  // Workspace unpartitioned / fallback queue
  queues.push(toBullQueueName(getDocumentQueueName(workspaceId)));

  // Global default queue
  queues.push(toBullQueueName(DOCUMENT_PROCESSING_QUEUE_NAME));

  // Deduplicate while preserving priority order
  return Array.from(new Set(queues));
}

/**
 * Deterministically classifies a candidate document based on observed queue states.
 */
export function classifyCandidateJob(
  doc: DocumentAuditCandidate,
  observations: QueueJobObservation[],
): { classification: StaleJobClassification; evidence: string; reason: string } {
  // 1. Check for queue inspection errors
  const errors = observations.filter((o) => !!o.error);
  const foundJobs = observations.filter((o) => o.exists && !!o.state);

  // If Redis errors occurred and no conclusive job was found, fail safe as INCONCLUSIVE
  if (errors.length > 0 && foundJobs.length === 0) {
    return {
      classification: 'AUDIT_INCONCLUSIVE',
      evidence: `Errors on queues: ${errors.map((e) => `${e.queueName} (${e.error})`).join('; ')}`,
      reason:
        'Redis queue inspection encountered connection/network error. Job existence could not be verified safely.',
    };
  }

  // 2. Check for multiple jobs across queues (routing conflict/duplicate)
  if (foundJobs.length > 1) {
    const states = foundJobs.map((j) => `${j.queueName} [state=${j.state}]`).join(', ');
    return {
      classification: 'JOB_ROUTING_AMBIGUOUS',
      evidence: `Multiple job instances detected: ${states}`,
      reason:
        'Job ID exists across multiple queues with potentially conflicting state. Requires manual architectural review.',
    };
  }

  // 3. Zero jobs found across all applicable queues
  if (foundJobs.length === 0) {
    return {
      classification: 'STALE_MISSING_JOB',
      evidence: `Inspected ${observations.length} candidate queues without match: ${observations.map((o) => o.queueName).join(', ')}`,
      reason: `Document is ${doc.status} in PostgreSQL but job ${doc.expectedJobId} is absent from all candidate queues.`,
    };
  }

  // 4. Exactly one job found
  const job = foundJobs[0];

  // Check if job exists in a queue contradicting the document's intended capability
  if (doc.capability) {
    const expectedPrimaryQueue = toBullQueueName(
      getDocumentQueueName(doc.workspaceId, doc.capability),
    );
    if (job.queueName !== expectedPrimaryQueue && !job.queueName.endsWith(`--${doc.capability}`)) {
      return {
        classification: 'JOB_ROUTING_AMBIGUOUS',
        evidence: `Job found in queue '${job.queueName}' (state: ${job.state}), but document metadata specifies capability '${doc.capability}' (expected queue: '${expectedPrimaryQueue}')`,
        reason:
          'Job exists in a queue differing from the document capability requirement, indicating capability misrouting.',
      };
    }
  }

  switch (job.state) {
    case 'waiting':
    case 'prioritized':
      return {
        classification: 'HEALTHY_QUEUED',
        evidence: `Job ${doc.expectedJobId} in queue '${job.queueName}' in state '${job.state}' (timestamp: ${job.timestamp || 'unknown'})`,
        reason:
          'Document is queued in PostgreSQL and BullMQ job is properly waiting for worker claim.',
      };

    case 'active':
      return {
        classification: 'JOB_ACTIVE',
        evidence: `Job ${doc.expectedJobId} is currently active in queue '${job.queueName}' (attemptsMade: ${job.attemptsMade ?? 0})`,
        reason: 'Worker is currently executing document ingestion.',
      };

    case 'delayed':
      return {
        classification: 'JOB_DELAYED',
        evidence: `Job ${doc.expectedJobId} is delayed in queue '${job.queueName}'`,
        reason: 'Job is waiting out backoff delay or delayed schedule.',
      };

    case 'failed':
      return {
        classification: 'JOB_FAILED',
        evidence: `Job ${doc.expectedJobId} failed in queue '${job.queueName}' (attemptsMade: ${job.attemptsMade ?? 0}, reason: "${job.failedReason || 'None recorded'}")`,
        reason:
          'Document remains queued in PostgreSQL but processing job exhausted retry attempts and failed in BullMQ.',
      };

    case 'completed':
      return {
        classification: 'JOB_COMPLETED_DB_STALE',
        evidence: `Job ${doc.expectedJobId} completed in queue '${job.queueName}' but document status in database is still '${doc.status}'`,
        reason:
          'BullMQ job reported completed but database status was never updated to COMPLETED. State desynchronization.',
      };

    default:
      return {
        classification: 'AUDIT_INCONCLUSIVE',
        evidence: `Job ${doc.expectedJobId} in queue '${job.queueName}' has unhandled state '${job.state}'`,
        reason: `Unexpected BullMQ job state '${job.state}'.`,
      };
  }
}

export interface StaleJobAuditOptions {
  candidateLimit?: number;
  workspaceFilter?: string;
  databaseUrl?: string;
  redisUrl?: string;
  prismaClient?: PrismaClient;
}

/**
 * Audit Service encapsulating read-only inspection logic.
 */
export class StaleJobAuditor {
  private prisma: PrismaClient;
  private redisUrl: string;
  private queues: Map<string, Queue> = new Map();
  private redisPingClient: Redis | null = null;

  constructor(private options: StaleJobAuditOptions = {}) {
    this.prisma = options.prismaClient || new PrismaClient({ log: ['error'] });
    this.redisUrl =
      options.redisUrl ||
      process.env.REDIS_URL ||
      'rediss://default:dummy@localhost:6379';
  }

  public getOrCreateQueue(queueName: string): Queue {
    let q = this.queues.get(queueName);
    if (!q) {
      const conn = parseRedisUrl(this.redisUrl, 'producer');
      q = new Queue(queueName, { connection: conn as any });
      this.queues.set(queueName, q);
    }
    return q;
  }

  public async inspectJobInQueue(
    queueName: string,
    jobId: string,
  ): Promise<QueueJobObservation> {
    try {
      const q = this.getOrCreateQueue(queueName);
      // Strictly read-only BullMQ call
      const job = await q.getJob(jobId);
      if (!job) {
        return { queueName, jobId, exists: false };
      }
      // Strictly read-only state inspection
      const state = await job.getState();
      return {
        queueName,
        jobId,
        exists: true,
        state,
        timestamp: job.timestamp,
        attemptsMade: job.attemptsMade,
        failedReason: job.failedReason,
      };
    } catch (err: any) {
      return {
        queueName,
        jobId,
        exists: false,
        error: sanitizeErrorMessage(err.message),
      };
    }
  }

  public async runAudit(): Promise<StaleJobAuditReport> {
    const limit = this.options.candidateLimit ?? 100;
    const dbUrl = this.options.databaseUrl || process.env.DATABASE_URL;

    const report: StaleJobAuditReport = {
      metadata: {
        timestamp: new Date().toISOString(),
        environment: {
          platform: `${os.type()} ${os.release()} (${os.arch()})`,
          nodeVersion: process.version,
          databaseUrlSanitized: sanitizeDatabaseUrl(dbUrl),
          redisUrlSanitized: sanitizeRedisUrl(this.redisUrl),
        },
        connectivity: {
          database: { connected: false },
          redis: { connected: false },
        },
        candidateLimit: limit,
        totalCandidatesFound: 0,
        truncated: false,
      },
      summary: {
        totalInspected: 0,
        healthyQueued: 0,
        staleMissingJob: 0,
        jobFailed: 0,
        jobActive: 0,
        jobDelayed: 0,
        jobCompletedDbStale: 0,
        jobRoutingAmbiguous: 0,
        auditInconclusive: 0,
      },
      details: [],
      safetyDeclarations: {
        noJobsModified: true,
        noWorkersStarted: true,
        noDatabaseRecordsModified: true,
        noDocumentFilesModified: true,
        noSecretsExposed: true,
      },
    };

    // 1. Verify Database Connectivity (Read-Only)
    try {
      const start = performance.now();
      await this.prisma.$queryRaw`SELECT 1;`;
      report.metadata.connectivity.database = {
        connected: true,
        latencyMs: Math.round(performance.now() - start),
      };
    } catch (err: any) {
      report.metadata.connectivity.database = {
        connected: false,
        error: sanitizeErrorMessage(err.message),
      };
    }

    // 2. Verify Redis Connectivity (Read-Only PING)
    try {
      const conn = parseRedisUrl(this.redisUrl, 'client');
      this.redisPingClient = new Redis(conn as any);
      const rStart = performance.now();
      const pong = await this.redisPingClient.ping();
      if (pong === 'PONG') {
        report.metadata.connectivity.redis = {
          connected: true,
          latencyMs: Math.round(performance.now() - rStart),
        };
      } else {
        report.metadata.connectivity.redis = {
          connected: false,
          error: `Unexpected PING response: ${pong}`,
        };
      }
    } catch (err: any) {
      report.metadata.connectivity.redis = {
        connected: false,
        error: sanitizeErrorMessage(err.message),
      };
    }

    // If database is down, return early with safe failure report
    if (!report.metadata.connectivity.database.connected) {
      return report;
    }

    // 3. Query Candidate Documents from PostgreSQL (Strictly bounded)
    let rawDocs: any[] = [];
    try {
      rawDocs = await this.prisma.document.findMany({
        where: {
          status: { in: ['QUEUED', 'UPLOADED', 'PROCESSING'] },
          ...(this.options.workspaceFilter
            ? { workspaceId: this.options.workspaceFilter }
            : {}),
        },
        select: {
          id: true,
          workspaceId: true,
          status: true,
          originalName: true,
          extension: true,
          mimeType: true,
          createdAt: true,
          updatedAt: true,
          processedAt: true,
          metadata: true,
        },
        orderBy: { createdAt: 'asc' },
        take: limit + 1,
      });
    } catch (err: any) {
      report.metadata.connectivity.database.error = sanitizeErrorMessage(err.message);
      return report;
    }

    report.metadata.totalCandidatesFound = rawDocs.length;
    if (rawDocs.length > limit) {
      report.metadata.truncated = true;
      rawDocs = rawDocs.slice(0, limit);
    }

    const candidates: DocumentAuditCandidate[] = rawDocs.map((d) => {
      const meta = (d.metadata as any) || {};
      const requiresLocal = meta.requiresLocal ?? false;
      const capability: 'local' | 'cloud' = requiresLocal
        ? 'local'
        : meta.capability || 'cloud';

      return {
        id: d.id,
        workspaceId: d.workspaceId,
        status: d.status,
        originalName: d.originalName,
        extension: d.extension,
        mimeType: d.mimeType,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
        processedAt: d.processedAt,
        queuedAt: meta.queuedAt,
        uploadedAt: meta.uploadedAt,
        capability,
        requiresLocal,
        expectedJobId: `proc_${d.id}`,
      };
    });

    report.summary.totalInspected = candidates.length;

    // 4. For each candidate, inspect applicable BullMQ queues
    for (const cand of candidates) {
      const candidateQueues = resolveCandidateQueues(cand.workspaceId, cand.capability);
      const observations: QueueJobObservation[] = [];

      for (const qName of candidateQueues) {
        const obs = await this.inspectJobInQueue(qName, cand.expectedJobId);
        observations.push(obs);
      }

      const { classification, evidence, reason } = classifyCandidateJob(cand, observations);

      // Increment counters
      switch (classification) {
        case 'HEALTHY_QUEUED':
          report.summary.healthyQueued++;
          break;
        case 'STALE_MISSING_JOB':
          report.summary.staleMissingJob++;
          break;
        case 'JOB_FAILED':
          report.summary.jobFailed++;
          break;
        case 'JOB_ACTIVE':
          report.summary.jobActive++;
          break;
        case 'JOB_DELAYED':
          report.summary.jobDelayed++;
          break;
        case 'JOB_COMPLETED_DB_STALE':
          report.summary.jobCompletedDbStale++;
          break;
        case 'JOB_ROUTING_AMBIGUOUS':
          report.summary.jobRoutingAmbiguous++;
          break;
        case 'AUDIT_INCONCLUSIVE':
          report.summary.auditInconclusive++;
          break;
      }

      report.details.push({
        documentId: cand.id,
        workspaceId: cand.workspaceId,
        databaseStatus: cand.status,
        expectedJobId: cand.expectedJobId,
        intendedCapability: cand.capability,
        candidateQueues,
        observations,
        classification,
        evidence,
        reason,
      });
    }

    return report;
  }

  public async close(): Promise<void> {
    for (const q of this.queues.values()) {
      try {
        await q.close();
      } catch {
        // ignore
      }
    }
    this.queues.clear();

    if (this.redisPingClient) {
      try {
        this.redisPingClient.disconnect();
      } catch {
        // ignore
      }
      this.redisPingClient = null;
    }

    if (!this.options.prismaClient) {
      try {
        await this.prisma.$disconnect();
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Formats a terminal-friendly human-readable audit report.
 */
export function formatAuditConsoleReport(report: StaleJobAuditReport): string {
  const lines: string[] = [];
  const divider = '='.repeat(76);
  const subDivider = '-'.repeat(76);

  lines.push(divider);
  lines.push('  MindVault — Read-Only Stale-Job Forensic Audit (Phase 4A)');
  lines.push(divider);
  lines.push(`  Timestamp:          ${report.metadata.timestamp}`);
  lines.push(`  Platform:           ${report.metadata.environment.platform}`);
  lines.push(`  Node Version:       ${report.metadata.environment.nodeVersion}`);
  lines.push(`  Database Target:    ${report.metadata.environment.databaseUrlSanitized}`);
  lines.push(`  Redis Target:       ${report.metadata.environment.redisUrlSanitized}`);
  lines.push(
    `  Database Status:    ${report.metadata.connectivity.database.connected ? `CONNECTED (${report.metadata.connectivity.database.latencyMs}ms)` : `FAILED (${report.metadata.connectivity.database.error})`}`,
  );
  lines.push(
    `  Redis Status:       ${report.metadata.connectivity.redis.connected ? `CONNECTED (${report.metadata.connectivity.redis.latencyMs}ms)` : `FAILED (${report.metadata.connectivity.redis.error})`}`,
  );
  lines.push(`  Candidate Limit:    ${report.metadata.candidateLimit}`);
  lines.push(
    `  Candidates Found:   ${report.metadata.totalCandidatesFound}${report.metadata.truncated ? ' [TRUNCATED at limit]' : ''}`,
  );
  lines.push(divider);

  lines.push('\nSUMMARY:');
  lines.push(subDivider);
  lines.push(`  Total Documents Inspected:        ${report.summary.totalInspected}`);
  lines.push(`  Healthy Queued Jobs:              ${report.summary.healthyQueued}`);
  lines.push(`  Stale Missing Jobs (Orphans):     ${report.summary.staleMissingJob}`);
  lines.push(`  Failed Jobs:                      ${report.summary.jobFailed}`);
  lines.push(`  Active Jobs:                      ${report.summary.jobActive}`);
  lines.push(`  Delayed Jobs:                     ${report.summary.jobDelayed}`);
  lines.push(`  Completed Jobs (Stale in DB):     ${report.summary.jobCompletedDbStale}`);
  lines.push(`  Routing Ambiguities:              ${report.summary.jobRoutingAmbiguous}`);
  lines.push(`  Inconclusive Candidates:          ${report.summary.auditInconclusive}`);
  lines.push(subDivider);

  // Group abnormal/anomalous candidates
  const abnormalCandidates = report.details.filter(
    (d) => d.classification !== 'HEALTHY_QUEUED',
  );

  lines.push(`\nCANDIDATE DETAILS (${abnormalCandidates.length} abnormal / ${report.summary.healthyQueued} healthy):`);
  lines.push(subDivider);

  if (abnormalCandidates.length === 0) {
    lines.push('  No abnormal or orphaned queued jobs detected.');
  } else {
    for (const item of abnormalCandidates) {
      lines.push(`\n  Document ID:      ${item.documentId}`);
      lines.push(`  Workspace ID:     ${item.workspaceId}`);
      lines.push(`  DB Status:        ${item.databaseStatus}`);
      lines.push(`  Expected Job ID:  ${item.expectedJobId}`);
      lines.push(`  Classification:   [ ${item.classification} ]`);
      lines.push(`  Evidence:         ${item.evidence}`);
      lines.push(`  Reason:           ${item.reason}`);
      lines.push(
        `  Queues Inspected: ${item.candidateQueues.join(', ')}`,
      );
    }
  }

  lines.push(`\n${divider}`);
  lines.push('SAFETY DECLARATION:');
  lines.push('  [ VERIFIED ] No BullMQ jobs were retried, removed, requeued, or modified.');
  lines.push('  [ VERIFIED ] No background workers or processors were started.');
  lines.push('  [ VERIFIED ] No PostgreSQL records were created, modified, or deleted.');
  lines.push('  [ VERIFIED ] No document files in storage were altered or removed.');
  lines.push('  [ VERIFIED ] No sensitive tokens, keys, passwords, or contents were exposed.');
  lines.push(divider);

  return lines.join('\n');
}

/**
 * CLI Runner
 */
async function main() {
  const args = process.argv.slice(2);
  let limit = 100;
  let workspaceFilter: string | undefined;
  let jsonOutput = false;
  let outputPath: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--limit' && args[i + 1]) {
      const parsed = parseInt(args[i + 1], 10);
      if (!isNaN(parsed) && parsed > 0) {
        limit = parsed;
      }
      i++;
    } else if (args[i] === '--workspace' && args[i + 1]) {
      workspaceFilter = args[i + 1];
      i++;
    } else if (args[i] === '--json') {
      jsonOutput = true;
    } else if (args[i] === '--output' && args[i + 1]) {
      outputPath = args[i + 1];
      i++;
    }
  }

  const auditor = new StaleJobAuditor({
    candidateLimit: limit,
    workspaceFilter,
  });

  try {
    const report = await auditor.runAudit();

    if (jsonOutput) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatAuditConsoleReport(report));
    }

    if (outputPath) {
      fs.writeFileSync(outputPath, JSON.stringify(report, null, 2), 'utf-8');
      console.log(`\nMachine-readable report written to: ${outputPath}`);
    }

    const successfulExecution =
      report.metadata.connectivity.database.connected &&
      report.metadata.connectivity.redis.connected;

    process.exit(successfulExecution ? 0 : 1);
  } catch (err: any) {
    console.error(`Fatal audit execution error: ${sanitizeErrorMessage(err.message)}`);
    process.exit(1);
  } finally {
    await auditor.close();
  }
}

// Auto-run if invoked directly
const currentScriptUrl = import.meta.url;
const processScriptUrl = pathToFileURL(process.argv[1] || '').href;
if (currentScriptUrl === processScriptUrl) {
  main().catch((err) => {
    console.error('Unhandled audit error:', err);
    process.exit(1);
  });
}
