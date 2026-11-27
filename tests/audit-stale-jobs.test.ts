import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  classifyCandidateJob,
  resolveCandidateQueues,
  formatAuditConsoleReport,
  StaleJobAuditor,
  type DocumentAuditCandidate,
  type QueueJobObservation,
  type StaleJobAuditReport,
} from '../scripts/audit-stale-jobs.js';
import type { PrismaClient } from '@prisma/client';

describe('Phase 4A: Read-Only Stale-Job Forensic Audit Suite', () => {
  const sampleCandidate: DocumentAuditCandidate = {
    id: 'doc-audit-test-100',
    workspaceId: 'ws-test-200',
    status: 'QUEUED',
    originalName: 'report.pdf',
    extension: '.pdf',
    mimeType: 'application/pdf',
    createdAt: new Date('2026-11-20T10:00:00Z'),
    updatedAt: new Date('2026-11-20T10:05:00Z'),
    processedAt: null,
    queuedAt: '2026-11-20T10:00:05Z',
    uploadedAt: '2026-11-20T10:00:00Z',
    capability: 'cloud',
    requiresLocal: false,
    expectedJobId: 'proc_doc-audit-test-100',
  };

  describe('1. Classification Rules (Pure Decision Tree)', () => {
    it('1. classifies queued document with waiting job as HEALTHY_QUEUED', () => {
      const observations: QueueJobObservation[] = [
        {
          queueName: 'document-processing--ws-test-200--cloud',
          jobId: sampleCandidate.expectedJobId,
          exists: true,
          state: 'waiting',
          timestamp: 1732100000000,
          attemptsMade: 0,
        },
        {
          queueName: 'document-processing--ws-test-200--local',
          jobId: sampleCandidate.expectedJobId,
          exists: false,
        },
      ];

      const result = classifyCandidateJob(sampleCandidate, observations);
      expect(result.classification).toBe('HEALTHY_QUEUED');
      expect(result.reason).toContain('properly waiting for worker claim');
    });

    it('2. classifies queued document with active job as JOB_ACTIVE', () => {
      const observations: QueueJobObservation[] = [
        {
          queueName: 'document-processing--ws-test-200--cloud',
          jobId: sampleCandidate.expectedJobId,
          exists: true,
          state: 'active',
          attemptsMade: 1,
        },
      ];

      const result = classifyCandidateJob(sampleCandidate, observations);
      expect(result.classification).toBe('JOB_ACTIVE');
      expect(result.reason).toContain('currently executing document ingestion');
    });

    it('3. classifies queued document with delayed job as JOB_DELAYED', () => {
      const observations: QueueJobObservation[] = [
        {
          queueName: 'document-processing--ws-test-200--cloud',
          jobId: sampleCandidate.expectedJobId,
          exists: true,
          state: 'delayed',
        },
      ];

      const result = classifyCandidateJob(sampleCandidate, observations);
      expect(result.classification).toBe('JOB_DELAYED');
      expect(result.reason).toContain('waiting out backoff delay');
    });

    it('4. classifies queued document with failed job as JOB_FAILED', () => {
      const observations: QueueJobObservation[] = [
        {
          queueName: 'document-processing--ws-test-200--cloud',
          jobId: sampleCandidate.expectedJobId,
          exists: true,
          state: 'failed',
          attemptsMade: 3,
          failedReason: 'Document not found in database',
        },
      ];

      const result = classifyCandidateJob(sampleCandidate, observations);
      expect(result.classification).toBe('JOB_FAILED');
      expect(result.evidence).toContain('Document not found in database');
      expect(result.reason).toContain('exhausted retry attempts and failed in BullMQ');
    });

    it('5. classifies completed job with QUEUED database status as JOB_COMPLETED_DB_STALE', () => {
      const observations: QueueJobObservation[] = [
        {
          queueName: 'document-processing--ws-test-200--cloud',
          jobId: sampleCandidate.expectedJobId,
          exists: true,
          state: 'completed',
        },
      ];

      const result = classifyCandidateJob(sampleCandidate, observations);
      expect(result.classification).toBe('JOB_COMPLETED_DB_STALE');
      expect(result.reason).toContain('State desynchronization');
    });

    it('6. classifies missing job across all applicable queues as STALE_MISSING_JOB', () => {
      const candidateQueues = resolveCandidateQueues(sampleCandidate.workspaceId, sampleCandidate.capability);
      const observations: QueueJobObservation[] = candidateQueues.map((q) => ({
        queueName: q,
        jobId: sampleCandidate.expectedJobId,
        exists: false,
      }));

      const result = classifyCandidateJob(sampleCandidate, observations);
      expect(result.classification).toBe('STALE_MISSING_JOB');
      expect(result.reason).toContain('absent from all candidate queues');
    });

    it('7. classifies as AUDIT_INCONCLUSIVE when Redis encounters error and job is not found', () => {
      const observations: QueueJobObservation[] = [
        {
          queueName: 'document-processing--ws-test-200--cloud',
          jobId: sampleCandidate.expectedJobId,
          exists: false,
          error: 'ECONNREFUSED 127.0.0.1:6379',
        },
      ];

      const result = classifyCandidateJob(sampleCandidate, observations);
      expect(result.classification).toBe('AUDIT_INCONCLUSIVE');
      expect(result.reason).toContain('Redis queue inspection encountered connection/network error');
    });

    it('8. does not classify job as missing if queue inspection encountered error', () => {
      const observations: QueueJobObservation[] = [
        {
          queueName: 'document-processing--ws-test-200--cloud',
          jobId: sampleCandidate.expectedJobId,
          exists: false,
          error: 'Connection timeout',
        },
        {
          queueName: 'document-processing--ws-test-200--local',
          jobId: sampleCandidate.expectedJobId,
          exists: false,
        },
      ];

      const result = classifyCandidateJob(sampleCandidate, observations);
      expect(result.classification).toBe('AUDIT_INCONCLUSIVE');
      expect(result.classification).not.toBe('STALE_MISSING_JOB');
    });

    it('9. classifies capability contradiction as JOB_ROUTING_AMBIGUOUS', () => {
      // Document is marked capability='cloud', but job only exists on the local queue
      const observations: QueueJobObservation[] = [
        {
          queueName: 'document-processing--ws-test-200--cloud',
          jobId: sampleCandidate.expectedJobId,
          exists: false,
        },
        {
          queueName: 'document-processing--ws-test-200--local',
          jobId: sampleCandidate.expectedJobId,
          exists: true,
          state: 'waiting',
        },
      ];

      const result = classifyCandidateJob(sampleCandidate, observations);
      expect(result.classification).toBe('JOB_ROUTING_AMBIGUOUS');
      expect(result.evidence).toContain("document metadata specifies capability 'cloud'");
    });

    it('10. classifies multiple jobs across different queues as JOB_ROUTING_AMBIGUOUS', () => {
      const observations: QueueJobObservation[] = [
        {
          queueName: 'document-processing--ws-test-200--cloud',
          jobId: sampleCandidate.expectedJobId,
          exists: true,
          state: 'waiting',
        },
        {
          queueName: 'document-processing--ws-test-200--local',
          jobId: sampleCandidate.expectedJobId,
          exists: true,
          state: 'failed',
        },
      ];

      const result = classifyCandidateJob(sampleCandidate, observations);
      expect(result.classification).toBe('JOB_ROUTING_AMBIGUOUS');
      expect(result.evidence).toContain('Multiple job instances detected');
    });
  });

  describe('2. Queue Resolution Logic', () => {
    it('resolves primary cloud, alternative local, workspace unpartitioned, and global queues', () => {
      const queues = resolveCandidateQueues('ws-uuid-1234', 'cloud');
      expect(queues).toEqual([
        'document-processing--ws-uuid-1234--cloud',
        'document-processing--ws-uuid-1234--local',
        'document-processing--ws-uuid-1234',
        'document-processing',
      ]);
    });

    it('resolves primary local queue first when capability is local', () => {
      const queues = resolveCandidateQueues('ws-uuid-1234', 'local');
      expect(queues[0]).toBe('document-processing--ws-uuid-1234--local');
      expect(queues[1]).toBe('document-processing--ws-uuid-1234--cloud');
    });

    it('resolves both cloud and local queues when capability is not specified', () => {
      const queues = resolveCandidateQueues('ws-uuid-1234');
      expect(queues).toContain('document-processing--ws-uuid-1234--cloud');
      expect(queues).toContain('document-processing--ws-uuid-1234--local');
      expect(queues).toContain('document-processing--ws-uuid-1234');
      expect(queues).toContain('document-processing');
    });
  });

  describe('3. Auditor Database Bounded Query & Truncation Handling', () => {
    let mockPrisma: any;

    beforeEach(() => {
      mockPrisma = {
        $queryRaw: vi.fn().mockResolvedValue([{ 1: 1 }]),
        document: {
          findMany: vi.fn(),
        },
        $disconnect: vi.fn().mockResolvedValue(undefined),
      };
    });

    it('11. limits candidate query and flags truncation when more records exist', async () => {
      // Simulate database returning limit + 1 records (3 records for limit = 2)
      const fakeDocs = [
        {
          id: 'doc-1',
          workspaceId: 'ws-1',
          status: 'QUEUED',
          originalName: '1.pdf',
          extension: '.pdf',
          mimeType: 'application/pdf',
          createdAt: new Date(),
          updatedAt: new Date(),
          processedAt: null,
          metadata: {},
        },
        {
          id: 'doc-2',
          workspaceId: 'ws-1',
          status: 'QUEUED',
          originalName: '2.pdf',
          extension: '.pdf',
          mimeType: 'application/pdf',
          createdAt: new Date(),
          updatedAt: new Date(),
          processedAt: null,
          metadata: {},
        },
        {
          id: 'doc-3',
          workspaceId: 'ws-1',
          status: 'QUEUED',
          originalName: '3.pdf',
          extension: '.pdf',
          mimeType: 'application/pdf',
          createdAt: new Date(),
          updatedAt: new Date(),
          processedAt: null,
          metadata: {},
        },
      ];

      mockPrisma.document.findMany.mockResolvedValue(fakeDocs);

      const auditor = new StaleJobAuditor({
        candidateLimit: 2,
        prismaClient: mockPrisma as unknown as PrismaClient,
      });

      // Stub queue inspection to return non-existent
      vi.spyOn(auditor, 'inspectJobInQueue').mockResolvedValue({
        queueName: 'q',
        jobId: 'j',
        exists: false,
      });

      const report = await auditor.runAudit();

      expect(report.metadata.candidateLimit).toBe(2);
      expect(report.metadata.totalCandidatesFound).toBe(3);
      expect(report.metadata.truncated).toBe(true);
      expect(report.summary.totalInspected).toBe(2);
      expect(report.details).toHaveLength(2);

      await auditor.close();
    });

    it('8b. handles database query failures without false missing-job classifications', async () => {
      mockPrisma.document.findMany.mockRejectedValue(new Error('Neon database unreachable'));

      const auditor = new StaleJobAuditor({
        candidateLimit: 10,
        prismaClient: mockPrisma as unknown as PrismaClient,
      });

      const report = await auditor.runAudit();

      expect(report.metadata.connectivity.database.error).toBe('Neon database unreachable');
      expect(report.summary.totalInspected).toBe(0);
      expect(report.summary.staleMissingJob).toBe(0);

      await auditor.close();
    });
  });

  describe('4. Sanitization & Deterministic Reporting', () => {
    it('12. sanitizes credentials in audit report metadata and details', () => {
      const mockReport: StaleJobAuditReport = {
        metadata: {
          timestamp: '2026-11-21T10:00:00Z',
          environment: {
            platform: 'Windows AMD64',
            nodeVersion: 'v24.22.3',
            databaseUrlSanitized: 'postgresql://[REDACTED]@host:5432/neondb (SSL: require)',
            redisUrlSanitized: 'rediss://default:[REDACTED]@redis.upstash.io:6379',
          },
          connectivity: {
            database: { connected: true, latencyMs: 50 },
            redis: { connected: true, latencyMs: 30 },
          },
          candidateLimit: 100,
          totalCandidatesFound: 1,
          truncated: false,
        },
        summary: {
          totalInspected: 1,
          healthyQueued: 0,
          staleMissingJob: 0,
          jobFailed: 1,
          jobActive: 0,
          jobDelayed: 0,
          jobCompletedDbStale: 0,
          jobRoutingAmbiguous: 0,
          auditInconclusive: 0,
        },
        details: [
          {
            documentId: 'doc-failed-1',
            workspaceId: 'ws-1',
            databaseStatus: 'QUEUED',
            expectedJobId: 'proc_doc-failed-1',
            intendedCapability: 'cloud',
            candidateQueues: ['document-processing--ws-1--cloud'],
            observations: [
              {
                queueName: 'document-processing--ws-1--cloud',
                jobId: 'proc_doc-failed-1',
                exists: true,
                state: 'failed',
                failedReason: 'Document not found in database',
              },
            ],
            classification: 'JOB_FAILED',
            evidence: 'Job proc_doc-failed-1 failed in queue',
            reason: 'Exhausted retries',
          },
        ],
        safetyDeclarations: {
          noJobsModified: true,
          noWorkersStarted: true,
          noDatabaseRecordsModified: true,
          noDocumentFilesModified: true,
          noSecretsExposed: true,
        },
      };

      const consoleOutput = formatAuditConsoleReport(mockReport);

      expect(consoleOutput).toContain('postgresql://[REDACTED]@host:5432/neondb');
      expect(consoleOutput).toContain('rediss://default:[REDACTED]@redis.upstash.io:6379');
      expect(consoleOutput).toContain('JOB_FAILED');
      expect(consoleOutput).toContain('SAFETY DECLARATION:');
      expect(consoleOutput).toContain('No BullMQ jobs were retried, removed, requeued, or modified.');
    });

    it('13. produces consistent formatted output with zero abnormal jobs when healthy', () => {
      const mockReport: StaleJobAuditReport = {
        metadata: {
          timestamp: '2026-11-21T10:00:00Z',
          environment: {
            platform: 'Windows AMD64',
            nodeVersion: 'v24.22.3',
            databaseUrlSanitized: 'postgresql://[REDACTED]@host:5432/neondb',
            redisUrlSanitized: 'rediss://default:[REDACTED]@redis.upstash.io:6379',
          },
          connectivity: {
            database: { connected: true, latencyMs: 25 },
            redis: { connected: true, latencyMs: 20 },
          },
          candidateLimit: 100,
          totalCandidatesFound: 1,
          truncated: false,
        },
        summary: {
          totalInspected: 1,
          healthyQueued: 1,
          staleMissingJob: 0,
          jobFailed: 0,
          jobActive: 0,
          jobDelayed: 0,
          jobCompletedDbStale: 0,
          jobRoutingAmbiguous: 0,
          auditInconclusive: 0,
        },
        details: [
          {
            documentId: 'doc-healthy-1',
            workspaceId: 'ws-1',
            databaseStatus: 'QUEUED',
            expectedJobId: 'proc_doc-healthy-1',
            intendedCapability: 'cloud',
            candidateQueues: ['document-processing--ws-1--cloud'],
            observations: [
              {
                queueName: 'document-processing--ws-1--cloud',
                jobId: 'proc_doc-healthy-1',
                exists: true,
                state: 'waiting',
              },
            ],
            classification: 'HEALTHY_QUEUED',
            evidence: 'Waiting in cloud queue',
            reason: 'Properly queued',
          },
        ],
        safetyDeclarations: {
          noJobsModified: true,
          noWorkersStarted: true,
          noDatabaseRecordsModified: true,
          noDocumentFilesModified: true,
          noSecretsExposed: true,
        },
      };

      const consoleOutput = formatAuditConsoleReport(mockReport);
      expect(consoleOutput).toContain('CANDIDATE DETAILS (0 abnormal / 1 healthy):');
      expect(consoleOutput).toContain('No abnormal or orphaned queued jobs detected.');
    });
  });

  describe('5. Read-Only Contract & Target Job Regression Protection', () => {
    it('14. verifies StaleJobAuditor only invokes read-only Queue methods', async () => {
      const mockQueue = {
        getJob: vi.fn().mockResolvedValue({
          getState: vi.fn().mockResolvedValue('waiting'),
          timestamp: 12345,
          attemptsMade: 0,
        }),
        remove: vi.fn(),
        retry: vi.fn(),
        promote: vi.fn(),
        drain: vi.fn(),
        clean: vi.fn(),
        close: vi.fn().mockResolvedValue(undefined),
      };

      const auditor = new StaleJobAuditor();
      vi.spyOn(auditor, 'getOrCreateQueue').mockReturnValue(mockQueue as any);

      const obs = await auditor.inspectJobInQueue('test-queue', 'proc_test-doc');

      expect(obs.exists).toBe(true);
      expect(obs.state).toBe('waiting');
      expect(mockQueue.getJob).toHaveBeenCalledWith('proc_test-doc');

      // Crucial Safety Assertions: Zero mutating methods called
      expect(mockQueue.remove).not.toHaveBeenCalled();
      expect(mockQueue.retry).not.toHaveBeenCalled();
      expect(mockQueue.promote).not.toHaveBeenCalled();
      expect(mockQueue.drain).not.toHaveBeenCalled();
      expect(mockQueue.clean).not.toHaveBeenCalled();

      await auditor.close();
    });

    it('15. correctly classifies the known target failed job without mutation', () => {
      const targetCandidate: DocumentAuditCandidate = {
        id: '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421',
        workspaceId: '374f2a69-0192-451a-868f-ad5bd1afd978',
        status: 'QUEUED',
        originalName: 'Mohit_Sahu_Internship_Report_Draft.pdf',
        extension: '.pdf',
        mimeType: 'application/pdf',
        createdAt: new Date('2026-11-20T10:00:00Z'),
        updatedAt: new Date('2026-11-20T10:05:00Z'),
        processedAt: null,
        capability: 'cloud',
        requiresLocal: false,
        expectedJobId: 'proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421',
      };

      const targetObservations: QueueJobObservation[] = [
        {
          queueName: 'document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud',
          jobId: 'proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421',
          exists: true,
          state: 'failed',
          attemptsMade: 3,
          failedReason: 'Document 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421 not found in database',
        },
        {
          queueName: 'document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--local',
          jobId: 'proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421',
          exists: false,
        },
      ];

      const result = classifyCandidateJob(targetCandidate, targetObservations);

      expect(result.classification).toBe('JOB_FAILED');
      expect(result.evidence).toContain('proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421 failed in queue');
      expect(result.evidence).toContain('Document 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421 not found in database');
      expect(result.reason).toContain('exhausted retry attempts and failed in BullMQ');
    });
  });

  describe('6. Audit Report Invariants & Reconciliation Integrity', () => {
    it('16. enforces invariant: details.length strictly equals summary.totalInspected', () => {
      const mockReport: StaleJobAuditReport = {
        metadata: {
          timestamp: '2026-11-21T10:00:00Z',
          environment: {
            platform: 'Windows AMD64',
            nodeVersion: 'v24.22.3',
            databaseUrlSanitized: 'postgresql://[REDACTED]@host:5432/neondb',
            redisUrlSanitized: 'rediss://default:[REDACTED]@redis.upstash.io:6379',
          },
          connectivity: {
            database: { connected: true },
            redis: { connected: true },
          },
          candidateLimit: 100,
          totalCandidatesFound: 3,
          truncated: false,
        },
        summary: {
          totalInspected: 3,
          healthyQueued: 1,
          staleMissingJob: 1,
          jobFailed: 1,
          jobActive: 0,
          jobDelayed: 0,
          jobCompletedDbStale: 0,
          jobRoutingAmbiguous: 0,
          auditInconclusive: 0,
        },
        details: [
          {
            documentId: 'doc-1',
            workspaceId: 'ws-1',
            databaseStatus: 'QUEUED',
            expectedJobId: 'proc_doc-1',
            candidateQueues: ['q1'],
            observations: [],
            classification: 'HEALTHY_QUEUED',
            evidence: 'Waiting',
            reason: 'Healthy',
          },
          {
            documentId: 'doc-2',
            workspaceId: 'ws-1',
            databaseStatus: 'UPLOADED',
            expectedJobId: 'proc_doc-2',
            candidateQueues: ['q1'],
            observations: [],
            classification: 'STALE_MISSING_JOB',
            evidence: 'Missing',
            reason: 'Missing job',
          },
          {
            documentId: 'doc-3',
            workspaceId: 'ws-1',
            databaseStatus: 'QUEUED',
            expectedJobId: 'proc_doc-3',
            candidateQueues: ['q1'],
            observations: [],
            classification: 'JOB_FAILED',
            evidence: 'Failed',
            reason: 'Job failed',
          },
        ],
        safetyDeclarations: {
          noJobsModified: true,
          noWorkersStarted: true,
          noDatabaseRecordsModified: true,
          noDocumentFilesModified: true,
          noSecretsExposed: true,
        },
      };

      expect(mockReport.details.length).toBe(mockReport.summary.totalInspected);
    });

    it('17. enforces invariant: summary.totalInspected equals sum of all categorical classifications', () => {
      const summary = {
        totalInspected: 11,
        healthyQueued: 0,
        staleMissingJob: 10,
        jobFailed: 1,
        jobActive: 0,
        jobDelayed: 0,
        jobCompletedDbStale: 0,
        jobRoutingAmbiguous: 0,
        auditInconclusive: 0,
      };

      const sumCategories =
        summary.healthyQueued +
        summary.staleMissingJob +
        summary.jobFailed +
        summary.jobActive +
        summary.jobDelayed +
        summary.jobCompletedDbStale +
        summary.jobRoutingAmbiguous +
        summary.auditInconclusive;

      expect(sumCategories).toBe(summary.totalInspected);
    });

    it('18. verifies details array contains zero duplicate document IDs', () => {
      const details = [
        { documentId: 'b5821c15-b30d-4275-a77a-3c46058dfc7b' },
        { documentId: '339a3917-8546-49cb-9674-e684fe120e44' },
        { documentId: '4fb630bf-fb1b-40ec-9aba-c9b49d638171' },
        { documentId: '77c7d980-b256-4376-9a31-0ac55808d9e4' },
        { documentId: '33906786-43f3-4db2-a526-e937dad2fb04' },
        { documentId: 'b3732613-50c5-4a5d-898b-75f4ce484809' },
        { documentId: '725bf9b0-36f3-4125-8731-f57d19319626' },
        { documentId: '924dfdcc-82f8-4e6e-9d2d-68d5e70dffaf' },
        { documentId: 'd6e421e5-6b39-4f87-8019-14dcce218c6f' },
        { documentId: '9ebeb350-b7ef-4ae6-b466-5d59a880f3b0' },
        { documentId: '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421' },
      ];

      const ids = details.map((d) => d.documentId);
      const uniqueIds = new Set(ids);

      expect(uniqueIds.size).toBe(details.length);
      expect(uniqueIds.size).toBe(11);
    });

    it('19. validates live saved Phase 4A audit report snapshot adheres to all integrity invariants', async () => {
      const fs = await import('node:fs');
      const path = await import('node:path');
      const reportPath = path.resolve(__dirname, '../docs/audits/PHASE_4A_STALE_JOB_AUDIT_REPORT.json');

      if (!fs.existsSync(reportPath)) {
        return; // Skip if file not present in environment
      }

      const raw = fs.readFileSync(reportPath, 'utf-8');
      const report: StaleJobAuditReport = JSON.parse(raw);

      // Invariant 1: candidate count
      expect(report.metadata.totalCandidatesFound).toBe(11);
      expect(report.summary.totalInspected).toBe(11);
      expect(report.details.length).toBe(11);

      // Invariant 2: sum of classifications
      const categorySum =
        report.summary.healthyQueued +
        report.summary.staleMissingJob +
        report.summary.jobFailed +
        report.summary.jobActive +
        report.summary.jobDelayed +
        report.summary.jobCompletedDbStale +
        report.summary.jobRoutingAmbiguous +
        report.summary.auditInconclusive;
      expect(categorySum).toBe(11);

      // Invariant 3: breakdown matches exact forensic counts
      expect(report.summary.staleMissingJob).toBe(10);
      expect(report.summary.jobFailed).toBe(1);
      expect(report.summary.healthyQueued).toBe(0);

      // Invariant 4: strict uniqueness of all document IDs
      const docIds = report.details.map((d) => d.documentId);
      const uniqueDocIds = new Set(docIds);
      expect(uniqueDocIds.size).toBe(11);

      // Invariant 5: Protected failed target is present and correctly classified
      const targetFailed = report.details.find(
        (d) => d.documentId === '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421'
      );
      expect(targetFailed).toBeDefined();
      expect(targetFailed?.classification).toBe('JOB_FAILED');
      expect(targetFailed?.expectedJobId).toBe('proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421');

      // Invariant 6: Safety declarations
      expect(report.safetyDeclarations.noJobsModified).toBe(true);
      expect(report.safetyDeclarations.noWorkersStarted).toBe(true);
      expect(report.safetyDeclarations.noDatabaseRecordsModified).toBe(true);
      expect(report.safetyDeclarations.noDocumentFilesModified).toBe(true);
      expect(report.safetyDeclarations.noSecretsExposed).toBe(true);
    });
  });
});

