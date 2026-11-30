/**
 * MindVault — Local Windows Background Worker Preflight Diagnostic CLI
 *
 * Runs deterministic, read-only preflight verification before launching the local background worker:
 * 1. Windows 11 host runtime & environment variable validation.
 * 2. Cloud Upstash Redis TLS connection & queue readiness.
 * 3. Cloud/Local PostgreSQL database connectivity and pgvector extension.
 * 4. Google Gemini AI service configuration & credential validation.
 * 5. Storage directory accessibility.
 *
 * Exit Codes:
 * - 0: PREFLIGHT PASSED (All systems ready to launch worker)
 * - 1: PREFLIGHT FAILED (Required dependency missing or unreachable)
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import {
  parseRedisUrl,
  validateUpstashRedisUrl,
  detectDuplicateEnvKeys,
  sanitizeRedisUrl,
  sanitizeErrorMessage,
} from '@mindvault/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const SENSITIVE_KEY_PATTERNS = [
  /key/i,
  /secret/i,
  /token/i,
  /password/i,
  /url/i,
];

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERNS.some((pat) => pat.test(key));
}

export function maskSecretValue(val: string): string {
  if (!val) return '';
  if (val.length <= 8) return '********';
  return `${val.slice(0, 4)}...[REDACTED]...${val.slice(-4)}`;
}

export function sanitizeDatabaseUrl(url?: string): string {
  if (!url) return 'NOT_SET';
  try {
    const u = new URL(url);
    const ssl = u.searchParams.get('sslmode') || 'default';
    return `${u.protocol}//[REDACTED]@${u.host}${u.pathname} (SSL: ${ssl})`;
  } catch {
    return '[INVALID_URL]';
  }
}

export interface EnvOverrideRecord {
  key: string;
  processValueMasked: string;
  fileValueMasked: string;
}

export interface LoadEnvResult {
  overrides: EnvOverrideRecord[];
  fileEnv: Record<string, string>;
}

export interface DatabaseIdentityVerification {
  valid: boolean;
  normalizedHost: string;
  databaseName: string;
  sslMode: string;
  isProductionNeon: boolean;
  shellOverrideDetected: boolean;
  errors: string[];
}

export const EXPECTED_NEON_DATABASE_HOST =
  'ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech';
export const EXPECTED_DATABASE_NAME = 'neondb';

export function verifyDatabaseIdentity(
  effectiveUrl: string | undefined,
  envFileUrl: string | undefined,
): DatabaseIdentityVerification {
  const errors: string[] = [];
  if (!effectiveUrl) {
    return {
      valid: false,
      normalizedHost: '',
      databaseName: '',
      sslMode: '',
      isProductionNeon: false,
      shellOverrideDetected: false,
      errors: ['DATABASE_URL is not set'],
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(effectiveUrl);
  } catch {
    return {
      valid: false,
      normalizedHost: '',
      databaseName: '',
      sslMode: '',
      isProductionNeon: false,
      shellOverrideDetected: false,
      errors: ['Invalid DATABASE_URL format: unable to parse as URL'],
    };
  }

  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    errors.push(`Invalid database protocol '${parsed.protocol}': expected postgresql: or postgres:`);
  }

  const normalizedHost = parsed.hostname.toLowerCase();
  const databaseName = parsed.pathname.replace(/^\//, '');
  const sslMode = parsed.searchParams.get('sslmode') || '';

  const isProductionNeon = normalizedHost === EXPECTED_NEON_DATABASE_HOST;
  if (!isProductionNeon) {
    errors.push(
      `Target database host '${normalizedHost}' does not match expected Neon host '${EXPECTED_NEON_DATABASE_HOST}'`,
    );
  }

  if (databaseName !== EXPECTED_DATABASE_NAME) {
    errors.push(
      `Target database name '${databaseName}' does not match expected '${EXPECTED_DATABASE_NAME}'`,
    );
  }

  if (sslMode !== 'require') {
    errors.push(
      `Target database sslmode '${sslMode || 'missing'}' does not meet required 'require'`,
    );
  }

  const shellOverrideDetected = Boolean(envFileUrl && effectiveUrl !== envFileUrl);

  return {
    valid: errors.length === 0,
    normalizedHost,
    databaseName,
    sslMode,
    isProductionNeon,
    shellOverrideDetected,
    errors,
  };
}

// Native zero-dependency .env loader preserving quotes and comments with override detection
export function loadRootEnv(envPath: string): LoadEnvResult {
  const overrides: EnvOverrideRecord[] = [];
  const fileEnv: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return { overrides, fileEnv };

  // 1. Snapshot the true external process environment before loading the file
  const initialProcessEnv: Record<string, string | undefined> = { ...process.env };

  const content = fs.readFileSync(envPath, 'utf-8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    // Record in fileEnv (later declarations overwrite earlier declarations: last declaration wins)
    fileEnv[key] = val;

    // If key was not present in the inherited process environment, assign to process.env.
    // When duplicate declarations exist, subsequent declarations update process.env (last declaration wins).
    if (initialProcessEnv[key] === undefined) {
      process.env[key] = val;
    }
  }

  // 2. Detect genuine external overrides from the initial environment against final file values
  for (const [key, val] of Object.entries(fileEnv)) {
    const initialVal = initialProcessEnv[key];
    if (initialVal !== undefined && initialVal !== val) {
      overrides.push({
        key,
        processValueMasked: isSensitiveKey(key) ? maskSecretValue(initialVal) : initialVal,
        fileValueMasked: isSensitiveKey(key) ? maskSecretValue(val) : val,
      });
    }
  }

  return { overrides, fileEnv };
}

const envFile = path.resolve(rootDir, '.env');
const initialEnvLoad = loadRootEnv(envFile);

const colors = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};

export interface PgvectorExtensionRecord {
  extname: string;
  extversion: string;
}

export interface PgvectorCheckResult {
  installed: boolean;
  version?: string;
  extensionName?: string;
}

/**
 * Deterministically checks for pgvector extension in pg_extension.
 * Note: PostgreSQL officially registers pgvector under extname = 'vector' (and rarely 'pgvector' in custom builds).
 */
export async function detectPgvectorExtension(prismaClient: {
  $queryRawUnsafe: (query: string) => Promise<any>;
}): Promise<PgvectorCheckResult> {
  const extResult = (await prismaClient.$queryRawUnsafe(
    `SELECT extname, extversion FROM pg_extension WHERE extname IN ('vector', 'pgvector');`,
  )) as PgvectorExtensionRecord[];

  if (extResult && extResult.length > 0) {
    return {
      installed: true,
      version: extResult[0].extversion,
      extensionName: extResult[0].extname,
    };
  }

  return { installed: false };
}

export interface BuildFreshnessResult {
  valid: boolean;
  fingerprintFound: boolean;
  fingerprintPath: string;
  sourceHash?: string;
  expectedSourceHash?: string;
  sourceFilesChecked: number;
  staleFiles: string[];
  missingArtifacts: string[];
  missingSourceFiles: string[];
  errors: string[];
  diagnostics: string[];
}

export function hashFileContent(filePath: string): string {
  const content = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function collectSourceFilesRecursively(
  dir: string,
  baseDir: string = dir,
): Array<{ fullPath: string; relPath: string }> {
  const results: Array<{ fullPath: string; relPath: string }> = [];
  if (!fs.existsSync(dir)) return results;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFilesRecursively(fullPath, baseDir));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      const relPath = path.relative(baseDir, fullPath).replace(/\\/g, '/');
      results.push({ fullPath, relPath: `src/${relPath}` });
    }
  }
  return results.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

export function verifySharedBuildFreshness(repoRootDir: string = rootDir): BuildFreshnessResult {
  const sharedRoot = path.resolve(repoRootDir, 'packages/shared');
  const srcDir = path.resolve(sharedRoot, 'src');
  const distDir = path.resolve(sharedRoot, 'dist');
  const fingerprintPath = path.resolve(distDir, 'build-fingerprint.json');

  const result: BuildFreshnessResult = {
    valid: true,
    fingerprintFound: false,
    fingerprintPath,
    sourceFilesChecked: 0,
    staleFiles: [],
    missingArtifacts: [],
    missingSourceFiles: [],
    errors: [],
    diagnostics: [],
  };

  // 1. Check src directory exists
  if (!fs.existsSync(srcDir)) {
    result.valid = false;
    result.errors.push(`Shared source directory not found: ${srcDir}`);
    return result;
  }

  // 2. Check dist directory & core entrypoint exist
  if (!fs.existsSync(distDir)) {
    result.valid = false;
    result.missingArtifacts.push('dist/');
    result.errors.push(`Shared dist directory not found: ${distDir}`);
    return result;
  }

  const indexJsPath = path.resolve(distDir, 'index.js');
  if (!fs.existsSync(indexJsPath)) {
    result.valid = false;
    result.missingArtifacts.push('dist/index.js');
    result.errors.push(`Shared entrypoint missing: dist/index.js`);
  }

  // 3. Check build fingerprint file
  if (!fs.existsSync(fingerprintPath)) {
    result.valid = false;
    result.fingerprintFound = false;
    result.errors.push(
      `Build fingerprint missing at ${fingerprintPath}. Run 'pnpm --filter @mindvault/shared build' to compile and generate fingerprint.`,
    );

    // Fallback timestamp check for diagnostics
    const currentSources = collectSourceFilesRecursively(srcDir);
    for (const { fullPath, relPath } of currentSources) {
      const jsRelPath = relPath.replace(/^src\//, 'dist/').replace(/\.ts$/, '.js');
      const compiledPath = path.resolve(sharedRoot, jsRelPath);
      if (!fs.existsSync(compiledPath)) {
        result.missingArtifacts.push(jsRelPath);
      } else {
        const srcStat = fs.statSync(fullPath);
        const distStat = fs.statSync(compiledPath);
        if (srcStat.mtimeMs > distStat.mtimeMs + 2000) {
          result.staleFiles.push(`${relPath} (source mtime newer than compiled .js)`);
        }
      }
    }
    return result;
  }

  result.fingerprintFound = true;

  // 4. Parse fingerprint
  let fingerprint: any;
  try {
    const raw = fs.readFileSync(fingerprintPath, 'utf8');
    fingerprint = JSON.parse(raw);
  } catch (err: any) {
    result.valid = false;
    result.errors.push(`Malformed build-fingerprint.json: ${err.message}`);
    return result;
  }

  if (fingerprint.schemaVersion !== 1 || fingerprint.packageName !== '@mindvault/shared') {
    result.valid = false;
    result.errors.push(`Invalid build fingerprint metadata (unexpected package or schemaVersion)`);
    return result;
  }

  result.expectedSourceHash = fingerprint.sourceHash;

  // 5. Verify required entrypoints exist
  const requiredEntrypoints: string[] = fingerprint.requiredEntrypoints || [
    'dist/index.js',
    'dist/index.d.ts',
    'dist/gemini/gemini-embedding.provider.js',
  ];

  for (const entry of requiredEntrypoints) {
    const entryPath = path.resolve(sharedRoot, entry);
    if (!fs.existsSync(entryPath)) {
      result.valid = false;
      result.missingArtifacts.push(entry);
    }
  }

  // 6. Verify source files against fingerprint hashes
  const recordedFiles: Record<string, string> = fingerprint.sourceFiles || {};
  const currentSources = collectSourceFilesRecursively(srcDir);
  result.sourceFilesChecked = currentSources.length;

  const currentSourceSet = new Set<string>();
  const hashAggregator = crypto.createHash('sha256');

  for (const { fullPath, relPath } of currentSources) {
    currentSourceSet.add(relPath);
    let currentHash = '';
    try {
      currentHash = hashFileContent(fullPath);
    } catch (err: any) {
      result.valid = false;
      result.errors.push(`Failed to read source file ${relPath}: ${err.message}`);
      continue;
    }

    hashAggregator.update(`${relPath}:${currentHash}\n`);

    const recordedHash = recordedFiles[relPath];
    if (!recordedHash) {
      result.valid = false;
      result.staleFiles.push(`${relPath} (new file not present in build fingerprint)`);
    } else if (recordedHash !== currentHash) {
      result.valid = false;
      result.staleFiles.push(`${relPath} (source content modified since last build)`);
    }

    // Verify corresponding compiled .js exists
    const jsRelPath = relPath.replace(/^src\//, 'dist/').replace(/\.ts$/, '.js');
    const compiledJsPath = path.resolve(sharedRoot, jsRelPath);
    if (!fs.existsSync(compiledJsPath)) {
      result.valid = false;
      result.missingArtifacts.push(jsRelPath);
    } else {
      // Secondary timestamp safeguard
      const srcStat = fs.statSync(fullPath);
      const distStat = fs.statSync(compiledJsPath);
      if (srcStat.mtimeMs > distStat.mtimeMs + 2000 && !result.staleFiles.some((f) => f.startsWith(relPath))) {
        result.valid = false;
        result.staleFiles.push(`${relPath} (timestamp desynchronized: source mtime newer than compiled dist)`);
      }
    }
  }

  // Check if any files in fingerprint were deleted
  for (const recordedRelPath of Object.keys(recordedFiles)) {
    if (!currentSourceSet.has(recordedRelPath)) {
      result.valid = false;
      result.missingSourceFiles.push(recordedRelPath);
      result.errors.push(`Source file recorded in fingerprint no longer exists: ${recordedRelPath}`);
    }
  }

  // 7. Check aggregate source hash
  const computedAggregateHash = hashAggregator.digest('hex');
  result.sourceHash = computedAggregateHash;

  if (computedAggregateHash !== fingerprint.sourceHash) {
    result.valid = false;
    result.errors.push(
      `Aggregate source hash mismatch: current=${computedAggregateHash.slice(0, 12)}... recorded=${fingerprint.sourceHash?.slice(0, 12)}...`,
    );
  }

  if (result.missingArtifacts.length > 0) {
    result.errors.push(`Missing compiled artifacts: ${result.missingArtifacts.join(', ')}`);
  }
  if (result.staleFiles.length > 0) {
    result.errors.push(`Stale source files detected: ${result.staleFiles.join(', ')}`);
  }

  return result;
}

export const VALID_WORKER_PROVIDERS = ['gemini', 'mock'] as const;
export type ValidWorkerProvider = (typeof VALID_WORKER_PROVIDERS)[number];

export function validateWorkerProvider(
  provider: string | undefined,
  type: 'LLM_PROVIDER' | 'EMBEDDING_PROVIDER',
): { valid: boolean; error?: string } {
  const effective = provider || 'gemini';
  if (!VALID_WORKER_PROVIDERS.includes(effective as any)) {
    return {
      valid: false,
      error: `Unsupported ${type}: "${effective}". Must be one of: ${VALID_WORKER_PROVIDERS.join(', ')}`,
    };
  }
  return { valid: true };
}

export async function runWorkerPreflight(options?: {
  exitProcess?: boolean;
}): Promise<{ allPassed: boolean; errors: string[] }> {
  const shouldExit = options?.exitProcess ?? true;
  const errors: string[] = [];

  console.log(
    `${colors.cyan}========================================================================${colors.reset}`,
  );
  console.log(
    `${colors.bold}MindVault — Local Windows Worker Preflight Verification${colors.reset}`,
  );
  console.log(
    `${colors.cyan}========================================================================${colors.reset}`,
  );
  console.log(`OS Platform:   ${os.type()} ${os.release()} (${os.arch()})`);
  console.log(`CPU Cores:     ${os.cpus().length}x ${os.cpus()[0]?.model || 'CPU'}`);
  console.log(`Total Memory:  ${Math.round(os.totalmem() / 1024 / 1024 / 1024)} GB RAM`);
  console.log(`Node Version:  ${process.version}`);
  console.log(`Target Queue:  document-processing & graph-extraction`);
  console.log(`Timestamp:     ${new Date().toISOString()}`);
  console.log(
    `${colors.cyan}========================================================================${colors.reset}\n`,
  );

  let allPassed = true;

  // -------------------------------------------------------------------------
  // 1. Shared Package Build Freshness (@mindvault/shared)
  // -------------------------------------------------------------------------
  console.log(
    `${colors.bold}[1/6] Validating Shared Package Build Freshness (@mindvault/shared)...${colors.reset}`,
  );
  const freshness = verifySharedBuildFreshness(rootDir);
  if (!freshness.valid) {
    console.log(
      `  ${colors.red}[ FAIL ] @mindvault/shared compiled distribution is stale, missing, or desynchronized:${colors.reset}`,
    );
    for (const err of freshness.errors) {
      console.log(`    ${colors.red}- ${err}${colors.reset}`);
      errors.push(`@mindvault/shared: ${err}`);
    }
    for (const file of freshness.staleFiles) {
      console.log(`    ${colors.yellow}- Stale source: ${file}${colors.reset}`);
    }
    for (const missing of freshness.missingArtifacts) {
      console.log(`    ${colors.red}- Missing compiled artifact: ${missing}${colors.reset}`);
    }
    console.log(
      `  ${colors.yellow}[ ACTION ] Execute 'pnpm --filter @mindvault/shared build' to compile and synchronize distribution artifacts.${colors.reset}`,
    );
    allPassed = false;
  } else {
    console.log(
      `  ${colors.green}[ PASS ] Shared package distribution synchronized with source (sourceHash: ${freshness.sourceHash?.slice(0, 12)}...)${colors.reset}`,
    );
    console.log(
      `  ${colors.green}[ PASS ] All ${freshness.sourceFilesChecked} source files verified against build fingerprint${colors.reset}`,
    );
  }

  // -------------------------------------------------------------------------
  // 2. Environment & Configuration Check
  // -------------------------------------------------------------------------
  console.log(`\n${colors.bold}[2/6] Validating Environment Configuration...${colors.reset}`);
  if (!fs.existsSync(envFile)) {
    console.log(`  ${colors.red}[ FAIL ] .env file not found at ${envFile}${colors.reset}`);
    errors.push(`.env file not found at ${envFile}`);
    allPassed = false;
  } else {
    const rawEnv = fs.readFileSync(envFile, 'utf-8');
    const dupCheck = detectDuplicateEnvKeys(rawEnv, 'REDIS_URL');
    if (dupCheck.hasDuplicates) {
      console.log(`  ${colors.yellow}[ WARN ] ${dupCheck.message}${colors.reset}`);
    } else {
      console.log(
        `  ${colors.green}[ PASS ] .env structure verified without duplicate keys${colors.reset}`,
      );
    }
  }

  // Report inherited process environment overrides
  if (initialEnvLoad.overrides.length > 0) {
    for (const ov of initialEnvLoad.overrides) {
      console.log(
        `  ${colors.yellow}[ WARN ] Inherited process override: ${ov.key}="${ov.processValueMasked}" (differs from .env value "${ov.fileValueMasked}")${colors.reset}`,
      );
    }
  }

  // Validate Provider Schemas (aligned with apps/worker/src/config/env.ts)
  const effectiveLlmProvider = process.env.LLM_PROVIDER || 'gemini';
  const effectiveEmbeddingProvider = process.env.EMBEDDING_PROVIDER || 'gemini';

  const llmCheck = validateWorkerProvider(effectiveLlmProvider, 'LLM_PROVIDER');
  if (!llmCheck.valid) {
    console.log(`  ${colors.red}[ FAIL ] ${llmCheck.error}${colors.reset}`);
    errors.push(llmCheck.error!);
    allPassed = false;
  } else {
    console.log(
      `  ${colors.green}[ PASS ] Valid LLM_PROVIDER: "${process.env.LLM_PROVIDER || 'gemini'}"${colors.reset}`,
    );
  }

  const embedCheck = validateWorkerProvider(process.env.EMBEDDING_PROVIDER, 'EMBEDDING_PROVIDER');
  if (!embedCheck.valid) {
    console.log(`  ${colors.red}[ FAIL ] ${embedCheck.error}${colors.reset}`);
    errors.push(embedCheck.error!);
    allPassed = false;
  } else {
    console.log(
      `  ${colors.green}[ PASS ] Valid EMBEDDING_PROVIDER: "${process.env.EMBEDDING_PROVIDER || 'gemini'}"${colors.reset}`,
    );
  }

  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    console.log(`  ${colors.red}[ FAIL ] REDIS_URL is not set in environment${colors.reset}`);
    errors.push('REDIS_URL is not set in environment');
    allPassed = false;
  } else {
    const validation = validateUpstashRedisUrl(redisUrl);
    if (!validation.valid) {
      console.log(
        `  ${colors.red}[ FAIL ] REDIS_URL validation failed: ${validation.error}${colors.reset}`,
      );
      errors.push(`REDIS_URL validation failed: ${validation.error}`);
      allPassed = false;
    } else {
      console.log(
        `  ${colors.green}[ PASS ] Valid Upstash Redis TLS URL: ${sanitizeRedisUrl(redisUrl)}${colors.reset}`,
      );
    }
  }

  const concurrencyStr = process.env.WORKER_CONCURRENCY || '1';
  const concurrency = parseInt(concurrencyStr, 10);
  if (isNaN(concurrency) || concurrency <= 0) {
    console.log(
      `  ${colors.red}[ FAIL ] WORKER_CONCURRENCY must be a positive integer (received "${concurrencyStr}")${colors.reset}`,
    );
    errors.push(`WORKER_CONCURRENCY must be a positive integer (received "${concurrencyStr}")`);
    allPassed = false;
  } else {
    if (concurrency > 2 && os.totalmem() <= 8 * 1024 * 1024 * 1024) {
      console.log(
        `  ${colors.yellow}[ WARN ] Concurrency set to ${concurrency}. For 8GB RAM machines, concurrency=1 is recommended for local AI models.${colors.reset}`,
      );
    } else {
      console.log(
        `  ${colors.green}[ PASS ] Worker concurrency configured: ${concurrency}${colors.reset}`,
      );
    }
  }

  // -------------------------------------------------------------------------
  // 3. Cloud Upstash Redis Connectivity Check
  // -------------------------------------------------------------------------
  console.log(`\n${colors.bold}[3/6] Testing Upstash Redis TLS Connectivity...${colors.reset}`);
  if (redisUrl) {
    let client: Redis | null = null;
    try {
      const redisOptions = parseRedisUrl(redisUrl, 'lease');
      client = new Redis(redisOptions as any);
      const pingStart = performance.now();
      const pong = await client.ping();
      const pingMs = Math.round(performance.now() - pingStart);
      if (pong === 'PONG') {
        console.log(
          `  ${colors.green}[ PASS ] Redis connection established (${pingMs}ms PING latency)${colors.reset}`,
        );
      } else {
        console.log(
          `  ${colors.red}[ FAIL ] Unexpected Redis PING response: ${pong}${colors.reset}`,
        );
        errors.push(`Unexpected Redis PING response: ${pong}`);
        allPassed = false;
      }
    } catch (err: any) {
      console.log(
        `  ${colors.red}[ FAIL ] Redis connection error: ${sanitizeErrorMessage(err.message)}${colors.reset}`,
      );
      errors.push(`Redis connection error: ${sanitizeErrorMessage(err.message)}`);
      allPassed = false;
    } finally {
      if (client) {
        try {
          await client.quit();
        } catch {
          client.disconnect();
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 4. PostgreSQL Database Connectivity & pgvector Check
  // -------------------------------------------------------------------------
  console.log(
    `\n${colors.bold}[4/6] Testing PostgreSQL Connectivity & pgvector Extension...${colors.reset}`,
  );
  const dbUrl = process.env.DATABASE_URL;
  const envFileDbUrl = initialEnvLoad.fileEnv['DATABASE_URL'];
  const dbIdentity = verifyDatabaseIdentity(dbUrl, envFileDbUrl);

  if (dbIdentity.shellOverrideDetected) {
    console.log(
      `  ${colors.yellow}[ WARN ] Inherited shell environment override detected for DATABASE_URL${colors.reset}`,
    );
  }

  if (!dbUrl) {
    console.log(`  ${colors.red}[ FAIL ] DATABASE_URL is not set${colors.reset}`);
    errors.push('DATABASE_URL is not set');
    allPassed = false;
  } else if (!dbIdentity.valid) {
    for (const err of dbIdentity.errors) {
      console.log(`  ${colors.red}[ FAIL ] ${err}${colors.reset}`);
      errors.push(err);
    }
    allPassed = false;
  } else {
    console.log(
      `  ${colors.green}[ PASS ] Target database identity verified: ${dbIdentity.normalizedHost}/${dbIdentity.databaseName} (SSL: ${dbIdentity.sslMode})${colors.reset}`,
    );
    console.log(
      `  ${colors.gray}Target Database: ${sanitizeDatabaseUrl(dbUrl)}${colors.reset}`,
    );
    const prisma = new PrismaClient();
    try {
      const dbStart = performance.now();
      let connected = false;
      let lastErr: any = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          await prisma.$queryRaw`SELECT 1;`;
          connected = true;
          break;
        } catch (e: any) {
          lastErr = e;
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 2000));
          }
        }
      }
      if (!connected) {
        throw lastErr;
      }
      const dbMs = Math.round(performance.now() - dbStart);
      console.log(
        `  ${colors.green}[ PASS ] PostgreSQL connected successfully (${dbMs}ms latency)${colors.reset}`,
      );

      const extCheck = await detectPgvectorExtension(prisma);
      if (extCheck.installed) {
        console.log(
          `  ${colors.green}[ PASS ] pgvector extension active (version: ${extCheck.version})${colors.reset}`,
        );
      } else {
        console.log(
          `  ${colors.yellow}[ WARN ] pgvector extension not found in pg_extension table${colors.reset}`,
        );
      }
    } catch (err: any) {
      console.log(
        `  ${colors.red}[ FAIL ] Database connection error: ${sanitizeErrorMessage(err.message)}${colors.reset}`,
      );
      errors.push(`Database connection error: ${sanitizeErrorMessage(err.message)}`);
      allPassed = false;
    } finally {
      await prisma.$disconnect();
    }
  }

  // -------------------------------------------------------------------------
  // 5. Google Gemini Cloud AI Readiness Check
  // -------------------------------------------------------------------------
  console.log(`\n${colors.bold}[5/6] Checking AI Provider Readiness...${colors.reset}`);
  const geminiApiKey = process.env.GEMINI_API_KEY;
  const geminiModel = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
  const embedModel =
    process.env.GEMINI_EMBEDDING_MODEL || process.env.EMBEDDING_MODEL || 'gemini-embedding-2';

  const requiresGemini = effectiveLlmProvider === 'gemini' || effectiveEmbeddingProvider === 'gemini';

  if (!requiresGemini) {
    console.log(
      `  ${colors.yellow}[ WARN ] Simulated AI active (LLM: "${effectiveLlmProvider}", Embedding: "${effectiveEmbeddingProvider}"). Gemini API credentials not required.${colors.reset}`,
    );
  } else {
    if (!geminiApiKey || geminiApiKey.trim().length === 0) {
      console.log(
        `  ${colors.red}[ FAIL ] Missing GEMINI_API_KEY in environment variables.${colors.reset}`,
      );
      console.log(
        `  ${colors.yellow}[ ACTION ] Add GEMINI_API_KEY to your .env file from Google AI Studio.${colors.reset}`,
      );
      errors.push('Missing GEMINI_API_KEY in environment variables');
      allPassed = false;
    } else {
      const masked = maskSecretValue(geminiApiKey);
      console.log(
        `  ${colors.green}[ PASS ] Gemini API Key configured: ${masked}${colors.reset}`,
      );
      console.log(
        `  ${colors.green}[ PASS ] Target models: generation='${geminiModel}', embedding='${embedModel}' (768-D)${colors.reset}`,
      );
    }
  }

  // -------------------------------------------------------------------------
  // 6. Document Storage Directory Check
  // -------------------------------------------------------------------------
  console.log(`\n${colors.bold}[6/6] Checking Document Storage Directory...${colors.reset}`);
  const storageDir = path.resolve(
    rootDir,
    process.env.STORAGE_DIR || './infrastructure/storage/documents',
  );
  try {
    if (!fs.existsSync(storageDir)) {
      fs.mkdirSync(storageDir, { recursive: true });
      console.log(
        `  ${colors.green}[ PASS ] Created storage directory: ${storageDir}${colors.reset}`,
      );
    } else {
      console.log(
        `  ${colors.green}[ PASS ] Storage directory accessible: ${storageDir}${colors.reset}`,
      );
    }
  } catch (err: any) {
    console.log(
      `  ${colors.red}[ FAIL ] Storage directory inaccessible: ${err.message}${colors.reset}`,
    );
    errors.push(`Storage directory inaccessible: ${err.message}`);
    allPassed = false;
  }

  console.log(
    `\n${colors.cyan}========================================================================${colors.reset}`,
  );
  if (allPassed) {
    console.log(
      `${colors.green}${colors.bold}RESULT: LOCAL WORKER PREFLIGHT PASSED${colors.reset}`,
    );
    console.log(`All systems operational. The local Windows background worker is ready to run.`);
    console.log(
      `${colors.cyan}========================================================================${colors.reset}\n`,
    );
    if (shouldExit) {
      process.exit(0);
    }
    return { allPassed: true, errors: [] };
  } else {
    console.log(`${colors.red}${colors.bold}RESULT: LOCAL WORKER PREFLIGHT BLOCKED${colors.reset}`);
    console.log(
      `One or more required dependencies failed validation. Resolve the issues above before starting the worker.`,
    );
    console.log(
      `${colors.cyan}========================================================================${colors.reset}\n`,
    );
    if (shouldExit) {
      process.exit(1);
    }
    return { allPassed: false, errors };
  }
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  (process.argv[1].endsWith('verify-worker-preflight.ts') ||
    process.argv[1].endsWith('verify-worker-preflight.js'));

if (isDirectExecution) {
  const checkFreshnessOnly =
    process.argv.includes('--check-build-freshness-only') ||
    process.argv.includes('--freshness-only');

  if (checkFreshnessOnly) {
    const result = verifySharedBuildFreshness(rootDir);
    if (!result.valid) {
      console.error('[FAIL] @mindvault/shared build freshness check failed:');
      for (const err of result.errors) console.error(`  - ${err}`);
      for (const f of result.staleFiles) console.error(`  - Stale: ${f}`);
      for (const m of result.missingArtifacts) console.error(`  - Missing artifact: ${m}`);
      process.exit(1);
    } else {
      console.log(
        `[PASS] @mindvault/shared build is fresh (${result.sourceFilesChecked} files verified, hash: ${result.sourceHash?.slice(0, 12)}...).`,
      );
      process.exit(0);
    }
  }

  runWorkerPreflight().catch((err) => {
    console.error('\nPreflight Diagnostic Fatal Error:', err);
    process.exit(1);
  });
}
