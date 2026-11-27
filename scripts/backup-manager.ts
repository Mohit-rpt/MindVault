/**
 * MindVault — Automated Database Backup, Restore Verification & Storage Audit Tool
 * Milestone: S3.7.4 (FIND-S37-04 / FIND-S37-08)
 *
 * Capabilities:
 * 1. createDatabaseBackup: Exports all PostgreSQL tables in dependency order with SHA-256 checksums and manifest.
 * 2. verifyBackupIntegrity: Validates table files against manifest checksums and flags any tampering or corruption.
 * 3. restoreDatabaseBackup: Safely restores tables in dependency order into an isolated database, with safety guards against accidental production overwrites.
 * 4. auditStorageConsistency: Cross-references document records in database against object storage files to verify 100% asset availability.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { createDocumentStorage } from '../apps/api/src/modules/document/document.storage.js';

// Table names in strict topological dependency order (parents before children)
export const BACKUP_TABLE_SEQUENCE = [
  'User',
  'Workspace',
  'WorkspaceMember',
  'Session',
  'PasswordResetToken',
  'EmailVerificationToken',
  'Document',
  'DocumentChunk',
  'ChatSession',
  'ChatMessage',
  'GraphEntity',
  'GraphEntityAlias',
  'GraphRelation',
  'ChunkEntityMention',
  'RelationEvidence',
  'CompanionDevice',
] as const;

export type BackupTableName = (typeof BACKUP_TABLE_SEQUENCE)[number];

export interface TableBackupMetadata {
  recordCount: number;
  sha256Checksum: string;
  byteSize: number;
  fileName: string;
}

export interface BackupManifest {
  backupId: string;
  version: string;
  timestamp: string;
  environment: string;
  databaseHost: string;
  totalRecords: number;
  tableCount: number;
  aggregateChecksum: string;
  tables: Record<string, TableBackupMetadata>;
  encryption: {
    status: 'unencrypted' | 'aes-256-gcm-encrypted';
    algorithm?: string;
  };
  retention: {
    tier: 'daily' | 'weekly' | 'monthly';
    retentionDays: number;
  };
}

export interface BackupOptions {
  outputDir?: string;
  environment?: string;
  retentionTier?: 'daily' | 'weekly' | 'monthly';
  prismaClient?: any;
}

export interface RestoreOptions {
  targetDatabaseUrl?: string;
  forceAllowRestore?: boolean;
  prismaClient?: any;
  dryRun?: boolean;
}

export interface StorageConsistencyResult {
  totalDocuments: number;
  verifiedCount: number;
  missingCount: number;
  corruptedCount: number;
  consistencyPercentage: number;
  anomalies: Array<{
    documentId: string;
    workspaceId: string;
    storageKey: string;
    issue: 'MISSING_FILE' | 'CHECKSUM_MISMATCH';
  }>;
}

/**
 * Computes SHA-256 checksum of a buffer or string
 */
export function computeSha256(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

/**
 * Redacts database URL to safe host and database name (zero credentials leaked)
 */
export function redactDatabaseUrl(rawUrl?: string): string {
  if (!rawUrl) return 'unknown-host/database';
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.hostname}:${parsed.port || 5432}${parsed.pathname}`;
  } catch {
    return 'redacted-database-host';
  }
}

/**
 * Exports all database tables into an integrity-verified backup archive
 */
export async function createDatabaseBackup(
  options: BackupOptions = {},
): Promise<{ manifest: BackupManifest; backupDir: string }> {
  const prisma = options.prismaClient || new PrismaClient();
  const timestamp = new Date().toISOString();
  const dateStr = timestamp.replace(/[:.]/g, '-');
  const randomSuffix = crypto.randomBytes(4).toString('hex');
  const backupId = `bkp_${dateStr}_${randomSuffix}`;

  const baseDir = options.outputDir || path.resolve(process.cwd(), 'backups');
  const backupDir = path.join(baseDir, backupId);
  await fs.promises.mkdir(backupDir, { recursive: true });

  const envName = options.environment || process.env.NODE_ENV || 'production';
  const retentionTier = options.retentionTier || 'daily';
  const retentionDays = retentionTier === 'monthly' ? 365 : retentionTier === 'weekly' ? 28 : 7;

  const tablesMetadata: Record<string, TableBackupMetadata> = {};
  let totalRecords = 0;
  const tableHashes: string[] = [];

  for (const tableName of BACKUP_TABLE_SEQUENCE) {
    const delegate = (prisma as any)[tableName.charAt(0).toLowerCase() + tableName.slice(1)];
    let records: any[] = [];
    if (delegate && typeof delegate.findMany === 'function') {
      records = await delegate.findMany();
    }

    totalRecords += records.length;
    const fileName = `${tableName}.json`;
    const filePath = path.join(backupDir, fileName);

    // Serialize BigInt and unsupported types safely
    const serialized = JSON.stringify(
      records,
      (_key, value) => (typeof value === 'bigint' ? value.toString() : value),
      2,
    );

    const checksum = computeSha256(serialized);
    const byteSize = Buffer.byteLength(serialized, 'utf8');

    await fs.promises.writeFile(filePath, serialized, 'utf8');

    tablesMetadata[tableName] = {
      recordCount: records.length,
      sha256Checksum: checksum,
      byteSize,
      fileName,
    };

    tableHashes.push(`${tableName}:${checksum}`);
  }

  // Aggregate checksum covers all table names and hashes
  const aggregateChecksum = computeSha256(tableHashes.sort().join(';'));

  const manifest: BackupManifest = {
    backupId,
    version: '1.0.0',
    timestamp,
    environment: envName,
    databaseHost: redactDatabaseUrl(process.env.DATABASE_URL),
    totalRecords,
    tableCount: BACKUP_TABLE_SEQUENCE.length,
    aggregateChecksum,
    tables: tablesMetadata,
    encryption: {
      status: 'unencrypted',
    },
    retention: {
      tier: retentionTier,
      retentionDays,
    },
  };

  const manifestPath = path.join(backupDir, 'backup-manifest.json');
  await fs.promises.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  return { manifest, backupDir };
}

/**
 * Validates integrity of a backup archive against its manifest
 */
export async function verifyBackupIntegrity(
  backupDir: string,
): Promise<{ valid: boolean; errors: string[]; manifest?: BackupManifest }> {
  const errors: string[] = [];
  const manifestPath = path.join(backupDir, 'backup-manifest.json');

  if (!fs.existsSync(manifestPath)) {
    return { valid: false, errors: [`Manifest file not found: ${manifestPath}`] };
  }

  let manifest: BackupManifest;
  try {
    const raw = await fs.promises.readFile(manifestPath, 'utf8');
    manifest = JSON.parse(raw);
  } catch (err: any) {
    return { valid: false, errors: [`Failed to parse manifest: ${err.message}`] };
  }

  const tableHashes: string[] = [];

  for (const tableName of BACKUP_TABLE_SEQUENCE) {
    const meta = manifest.tables[tableName];
    if (!meta) {
      errors.push(`Table ${tableName} is missing from manifest`);
      continue;
    }

    const filePath = path.join(backupDir, meta.fileName);
    if (!fs.existsSync(filePath)) {
      errors.push(`Table file missing on disk: ${meta.fileName}`);
      continue;
    }

    const content = await fs.promises.readFile(filePath, 'utf8');
    const computedChecksum = computeSha256(content);

    if (computedChecksum !== meta.sha256Checksum) {
      errors.push(
        `Checksum mismatch for ${tableName}: expected ${meta.sha256Checksum}, got ${computedChecksum}`,
      );
    }

    tableHashes.push(`${tableName}:${computedChecksum}`);
  }

  const computedAggregate = computeSha256(tableHashes.sort().join(';'));
  if (computedAggregate !== manifest.aggregateChecksum) {
    errors.push(
      `Aggregate archive checksum mismatch: expected ${manifest.aggregateChecksum}, got ${computedAggregate}`,
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    manifest,
  };
}

/**
 * Restores tables from a validated backup archive into an isolated target database
 */
export async function restoreDatabaseBackup(
  backupDir: string,
  options: RestoreOptions = {},
): Promise<{
  success: boolean;
  restoredRecords: number;
  errors: string[];
  durationMs: number;
}> {
  const start = performance.now();
  const errors: string[] = [];
  const targetUrl = options.targetDatabaseUrl || process.env.DATABASE_URL || '';

  // CRITICAL PRODUCTION SAFETY GUARD (§FIND-S37-04):
  // Never restore into a database URL that suggests production without explicit force flag
  const targetLower = targetUrl.toLowerCase();
  const isLikelyProduction =
    targetLower.includes('prod-neon') ||
    targetLower.includes('production') ||
    targetLower.includes('prod_') ||
    (process.env.NODE_ENV === 'production' && !targetLower.includes('test'));

  if (isLikelyProduction && !options.forceAllowRestore) {
    throw new Error(
      `CRITICAL SAFETY GUARD REJECTION: Target database (${redactDatabaseUrl(targetUrl)}) appears to be production. Direct restoration into production databases is blocked. To execute an authorized restore drill, target an isolated test database.`,
    );
  }

  // 1. Verify backup integrity before attempting restoration
  const verification = await verifyBackupIntegrity(backupDir);
  if (!verification.valid || !verification.manifest) {
    throw new Error(`Backup integrity validation failed: ${verification.errors.join('; ')}`);
  }

  if (options.dryRun) {
    return {
      success: true,
      restoredRecords: verification.manifest.totalRecords,
      errors: [],
      durationMs: Math.round(performance.now() - start),
    };
  }

  const prisma = options.prismaClient || new PrismaClient({ datasources: { db: { url: targetUrl } } });
  let restoredRecords = 0;

  // 2. Clear tables in reverse dependency order (children before parents)
  for (let i = BACKUP_TABLE_SEQUENCE.length - 1; i >= 0; i--) {
    const tableName = BACKUP_TABLE_SEQUENCE[i];
    const delegate = (prisma as any)[tableName.charAt(0).toLowerCase() + tableName.slice(1)];
    if (delegate && typeof delegate.deleteMany === 'function') {
      try {
        await delegate.deleteMany();
      } catch (err: any) {
        // Safe skip if table or delegate not present
      }
    }
  }

  // 3. Restore tables in dependency order (parents before children)
  for (const tableName of BACKUP_TABLE_SEQUENCE) {
    const meta = verification.manifest.tables[tableName];
    if (!meta || meta.recordCount === 0) continue;

    const filePath = path.join(backupDir, meta.fileName);
    const content = await fs.promises.readFile(filePath, 'utf8');
    const records: any[] = JSON.parse(content);

    const delegate = (prisma as any)[tableName.charAt(0).toLowerCase() + tableName.slice(1)];
    if (delegate && typeof delegate.create === 'function') {
      for (const record of records) {
        try {
          await delegate.create({ data: record });
          restoredRecords++;
        } catch (err: any) {
          errors.push(`Failed to insert record into ${tableName} (ID: ${record.id}): ${err.message}`);
        }
      }
    }
  }

  const durationMs = Math.round(performance.now() - start);
  return {
    success: errors.length === 0,
    restoredRecords,
    errors,
    durationMs,
  };
}

/**
 * Audits referential integrity and document storage consistency
 */
export async function auditStorageConsistency(
  prismaClient?: any,
  storageProvider?: any,
): Promise<StorageConsistencyResult> {
  const prisma = prismaClient || new PrismaClient();
  const storage = storageProvider || createDocumentStorage();

  const documents = await prisma.document.findMany({
    where: { status: 'COMPLETED' },
    select: { id: true, workspaceId: true, storageKey: true, checksum: true },
  });

  const anomalies: StorageConsistencyResult['anomalies'] = [];
  let verifiedCount = 0;
  let missingCount = 0;
  let corruptedCount = 0;

  for (const doc of documents) {
    let exists = false;
    try {
      exists = await storage.exists(doc.storageKey);
    } catch {
      exists = false;
    }

    if (!exists) {
      missingCount++;
      anomalies.push({
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        storageKey: doc.storageKey,
        issue: 'MISSING_FILE',
      });
      continue;
    }

    // Verify checksum if file exists
    try {
      const buffer = await storage.read(doc.storageKey);
      const computed = computeSha256(buffer);
      if (doc.checksum && computed !== doc.checksum) {
        corruptedCount++;
        anomalies.push({
          documentId: doc.id,
          workspaceId: doc.workspaceId,
          storageKey: doc.storageKey,
          issue: 'CHECKSUM_MISMATCH',
        });
        continue;
      }
      verifiedCount++;
    } catch {
      missingCount++;
      anomalies.push({
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        storageKey: doc.storageKey,
        issue: 'MISSING_FILE',
      });
    }
  }

  const total = documents.length;
  const consistencyPercentage = total === 0 ? 100 : Math.round((verifiedCount / total) * 100);

  return {
    totalDocuments: total,
    verifiedCount,
    missingCount,
    corruptedCount,
    consistencyPercentage,
    anomalies,
  };
}
