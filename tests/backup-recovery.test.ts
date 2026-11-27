import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  createDatabaseBackup,
  verifyBackupIntegrity,
  restoreDatabaseBackup,
  auditStorageConsistency,
  computeSha256,
  redactDatabaseUrl,
  BACKUP_TABLE_SEQUENCE,
} from '../scripts/backup-manager.js';
import { InMemoryStorageProvider } from '../apps/api/src/modules/document/document.storage.js';

describe('S3.7.4 Automated Backup, Restore Drill & Recovery Verification (§FIND-S37-04)', () => {
  let tempBackupDir: string;

  beforeEach(async () => {
    tempBackupDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mindvault-backup-test-'));
  });

  afterEach(async () => {
    try {
      await fs.promises.rm(tempBackupDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  });

  describe('1. Backup Generation & Artifact Integrity', () => {
    it('creates an integrity-verified backup archive with manifest and SHA-256 checksums', async () => {
      // Mock synthetic database records
      const mockPrisma = {
        user: {
          findMany: vi.fn().mockResolvedValue([
            { id: 'usr_1', email: 'owner@mindvault.com', name: 'Vault Owner' },
            { id: 'usr_2', email: 'member@mindvault.com', name: 'Vault Member' },
          ]),
        },
        workspace: {
          findMany: vi.fn().mockResolvedValue([
            { id: 'ws_1', name: 'Primary Workspace', slug: 'primary' },
          ]),
        },
        workspaceMember: {
          findMany: vi.fn().mockResolvedValue([
            { id: 'mem_1', userId: 'usr_1', workspaceId: 'ws_1', role: 'OWNER' },
            { id: 'mem_2', userId: 'usr_2', workspaceId: 'ws_1', role: 'MEMBER' },
          ]),
        },
        document: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: 'doc_1',
              workspaceId: 'ws_1',
              uploadedById: 'usr_1',
              originalName: 'whitepaper.pdf',
              storageKey: 'documents/ws_1/doc_1/doc_test.pdf',
              checksum: 'abc123sha256',
              sizeBytes: BigInt(1048576), // BigInt serialization test
              status: 'COMPLETED',
            },
          ]),
        },
        documentChunk: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: 'chk_1',
              documentId: 'doc_1',
              workspaceId: 'ws_1',
              chunkIndex: 0,
              content: 'MindVault architecture chunk',
              tokenCount: 45,
            },
          ]),
        },
        graphEntity: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: 'ent_1',
              workspaceId: 'ws_1',
              canonicalName: 'Antigravity',
              normalizedName: 'antigravity',
              entityType: 'TECHNOLOGY',
            },
          ]),
        },
        graphRelation: {
          findMany: vi.fn().mockResolvedValue([]),
        },
      };

      const { manifest, backupDir } = await createDatabaseBackup({
        outputDir: tempBackupDir,
        environment: 'staging',
        retentionTier: 'daily',
        prismaClient: mockPrisma,
      });

      expect(manifest.backupId).toMatch(/^bkp_\d{4}-\d{2}-\d{2}/);
      expect(manifest.environment).toBe('staging');
      expect(manifest.tableCount).toBe(BACKUP_TABLE_SEQUENCE.length);
      expect(manifest.totalRecords).toBe(8); // 2 users + 1 ws + 2 members + 1 doc + 1 chunk + 1 entity = 8
      expect(manifest.aggregateChecksum).toBeDefined();
      expect(manifest.retention.retentionDays).toBe(7);

      // Verify files written to disk
      const manifestPath = path.join(backupDir, 'backup-manifest.json');
      expect(fs.existsSync(manifestPath)).toBe(true);

      const userTablePath = path.join(backupDir, 'User.json');
      expect(fs.existsSync(userTablePath)).toBe(true);
      const userContent = await fs.promises.readFile(userTablePath, 'utf8');
      expect(JSON.parse(userContent)).toHaveLength(2);

      const docTablePath = path.join(backupDir, 'Document.json');
      expect(fs.existsSync(docTablePath)).toBe(true);
      const docContent = await fs.promises.readFile(docTablePath, 'utf8');
      expect(JSON.parse(docContent)[0].sizeBytes).toBe('1048576'); // BigInt serialized to string
    });
  });

  describe('2. Backup Integrity Validation', () => {
    it('passes integrity check when files match manifest checksums', async () => {
      const mockPrisma = {
        user: { findMany: vi.fn().mockResolvedValue([{ id: 'u1', name: 'Alice' }]) },
      };

      const { backupDir } = await createDatabaseBackup({
        outputDir: tempBackupDir,
        prismaClient: mockPrisma,
      });

      const result = await verifyBackupIntegrity(backupDir);
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
      expect(result.manifest).toBeDefined();
    });

    it('detects tampering or corruption when a table file is modified', async () => {
      const mockPrisma = {
        user: { findMany: vi.fn().mockResolvedValue([{ id: 'u1', name: 'Alice' }]) },
      };

      const { backupDir } = await createDatabaseBackup({
        outputDir: tempBackupDir,
        prismaClient: mockPrisma,
      });

      // Tamper with User.json
      const userFile = path.join(backupDir, 'User.json');
      await fs.promises.writeFile(userFile, JSON.stringify([{ id: 'tampered', name: 'Attacker' }]));

      const result = await verifyBackupIntegrity(backupDir);
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.includes('Checksum mismatch for User'))).toBe(true);
    });

    it('fails validation when manifest file is missing or corrupted', async () => {
      const emptyDir = path.join(tempBackupDir, 'empty');
      await fs.promises.mkdir(emptyDir);

      const result = await verifyBackupIntegrity(emptyDir);
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain('Manifest file not found');
    });
  });

  describe('3. Restore Drill & Safety Guards', () => {
    it('blocks restoration when target URL appears to be production without force flag', async () => {
      const { backupDir } = await createDatabaseBackup({
        outputDir: tempBackupDir,
        prismaClient: {},
      });

      const prodUrl = 'postgresql://admin:secret@prod-neon.tech/mindvault?sslmode=require';

      await expect(
        restoreDatabaseBackup(backupDir, {
          targetDatabaseUrl: prodUrl,
          forceAllowRestore: false,
        }),
      ).rejects.toThrow(/CRITICAL SAFETY GUARD REJECTION.*appears to be production/);
    });

    it('dry-run restore validates backup and returns record counts without mutating database', async () => {
      const mockPrisma = {
        user: { findMany: vi.fn().mockResolvedValue([{ id: 'u1', name: 'Alice' }]) },
        workspace: { findMany: vi.fn().mockResolvedValue([{ id: 'ws1', name: 'Workspace 1' }]) },
      };

      const { backupDir } = await createDatabaseBackup({
        outputDir: tempBackupDir,
        prismaClient: mockPrisma,
      });

      const result = await restoreDatabaseBackup(backupDir, {
        targetDatabaseUrl: 'postgresql://test_user:pass@localhost:5432/mindvault_test',
        dryRun: true,
      });

      expect(result.success).toBe(true);
      expect(result.restoredRecords).toBe(2);
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });

    it('executes controlled restore into target mock database in dependency order', async () => {
      const mockPrismaSource = {
        user: {
          findMany: vi.fn().mockResolvedValue([{ id: 'u1', name: 'Alice', email: 'alice@vault.com' }]),
        },
        workspace: {
          findMany: vi.fn().mockResolvedValue([{ id: 'ws1', name: 'Ws 1', slug: 'ws-1' }]),
        },
        workspaceMember: {
          findMany: vi.fn().mockResolvedValue([{ id: 'm1', userId: 'u1', workspaceId: 'ws1' }]),
        },
      };

      const { backupDir } = await createDatabaseBackup({
        outputDir: tempBackupDir,
        prismaClient: mockPrismaSource,
      });

      const targetCreatedRecords: Record<string, any[]> = {
        user: [],
        workspace: [],
        workspaceMember: [],
      };

      const mockTargetPrisma = {
        user: {
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
          create: vi.fn().mockImplementation(({ data }) => {
            targetCreatedRecords.user.push(data);
            return Promise.resolve(data);
          }),
        },
        workspace: {
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
          create: vi.fn().mockImplementation(({ data }) => {
            targetCreatedRecords.workspace.push(data);
            return Promise.resolve(data);
          }),
        },
        workspaceMember: {
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
          create: vi.fn().mockImplementation(({ data }) => {
            targetCreatedRecords.workspaceMember.push(data);
            return Promise.resolve(data);
          }),
        },
      };

      const result = await restoreDatabaseBackup(backupDir, {
        targetDatabaseUrl: 'postgresql://test_user:pass@localhost:5432/mindvault_isolated_drill',
        prismaClient: mockTargetPrisma,
      });

      expect(result.success).toBe(true);
      expect(result.restoredRecords).toBe(3);
      expect(targetCreatedRecords.user).toHaveLength(1);
      expect(targetCreatedRecords.workspace).toHaveLength(1);
      expect(targetCreatedRecords.workspaceMember).toHaveLength(1);
      expect(targetCreatedRecords.user[0].email).toBe('alice@vault.com');
    });
  });

  describe('4. Storage Consistency Audit', () => {
    it('reports 100% consistency when all completed documents exist with matching checksums', async () => {
      const storage = new InMemoryStorageProvider();
      const content = Buffer.from('Quarterly Research Report 2026');
      const checksum = computeSha256(content);
      const storageKey = 'documents/ws1/doc1/report.pdf';

      await storage.save(storageKey, content);

      const mockPrisma = {
        document: {
          findMany: vi.fn().mockResolvedValue([
            { id: 'doc1', workspaceId: 'ws1', storageKey, checksum },
          ]),
        },
      };

      const audit = await auditStorageConsistency(mockPrisma, storage);
      expect(audit.totalDocuments).toBe(1);
      expect(audit.verifiedCount).toBe(1);
      expect(audit.missingCount).toBe(0);
      expect(audit.corruptedCount).toBe(0);
      expect(audit.consistencyPercentage).toBe(100);
      expect(audit.anomalies).toHaveLength(0);
    });

    it('detects and flags missing object storage files as anomalies', async () => {
      const storage = new InMemoryStorageProvider(); // empty storage

      const mockPrisma = {
        document: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: 'doc_lost',
              workspaceId: 'ws1',
              storageKey: 'documents/ws1/doc_lost/missing.pdf',
              checksum: 'expected_hash_123',
            },
          ]),
        },
      };

      const audit = await auditStorageConsistency(mockPrisma, storage);
      expect(audit.totalDocuments).toBe(1);
      expect(audit.verifiedCount).toBe(0);
      expect(audit.missingCount).toBe(1);
      expect(audit.consistencyPercentage).toBe(0);
      expect(audit.anomalies).toHaveLength(1);
      expect(audit.anomalies[0].issue).toBe('MISSING_FILE');
      expect(audit.anomalies[0].documentId).toBe('doc_lost');
    });
  });

  describe('5. Utility & Redaction Functions', () => {
    it('redacts sensitive credentials from database URLs', () => {
      const raw = 'postgresql://admin:super_secret_password_123@neon-cluster.us-east-2.aws.neon.tech:5432/mindvault_prod?sslmode=require';
      const redacted = redactDatabaseUrl(raw);
      expect(redacted).toBe('neon-cluster.us-east-2.aws.neon.tech:5432/mindvault_prod');
      expect(redacted).not.toContain('super_secret_password_123');
      expect(redacted).not.toContain('admin');
    });
  });
});
