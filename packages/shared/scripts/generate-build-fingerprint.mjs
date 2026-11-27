/**
 * MindVault — Deterministic Build Fingerprint Generator for @mindvault/shared
 *
 * Runs automatically post-compilation in @mindvault/shared to generate
 * dist/build-fingerprint.json containing deterministic cryptographic hashes
 * of all source files and verifying compiled output existence.
 *
 * Zero external dependencies (uses native node:crypto, node:fs, node:path).
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const packageRoot = path.resolve(__dirname, '..');
const srcDir = path.resolve(packageRoot, 'src');
const distDir = path.resolve(packageRoot, 'dist');

export function hashFileContent(filePath) {
  const content = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function collectSourceFiles(dir, baseDir = dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(fullPath, baseDir));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      const relPath = path.relative(baseDir, fullPath).replace(/\\/g, '/');
      results.push({ fullPath, relPath: `src/${relPath}` });
    }
  }
  return results.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

export function generateFingerprint() {
  if (!fs.existsSync(distDir)) {
    throw new Error(`[BuildFingerprint] dist directory does not exist at ${distDir}. Run 'tsc' first.`);
  }

  const sourceFiles = collectSourceFiles(srcDir);
  if (sourceFiles.length === 0) {
    throw new Error(`[BuildFingerprint] No .ts source files found in ${srcDir}`);
  }

  const fileHashes = {};
  const hashAggregator = crypto.createHash('sha256');

  for (const { fullPath, relPath } of sourceFiles) {
    const hash = hashFileContent(fullPath);
    fileHashes[relPath] = hash;
    hashAggregator.update(`${relPath}:${hash}\n`);

    // Verify corresponding compiled .js exists in dist
    const jsRelPath = relPath.replace(/^src\//, 'dist/').replace(/\.ts$/, '.js');
    const compiledJsPath = path.resolve(packageRoot, jsRelPath);
    if (!fs.existsSync(compiledJsPath)) {
      throw new Error(`[BuildFingerprint] Expected compiled artifact missing: ${jsRelPath}`);
    }
  }

  const aggregateSourceHash = hashAggregator.digest('hex');

  // Verify critical root entrypoints
  const requiredEntrypoints = [
    'dist/index.js',
    'dist/index.d.ts',
    'dist/gemini/gemini-embedding.provider.js',
    'dist/gemini/gemini-embedding.provider.d.ts',
  ];

  for (const entry of requiredEntrypoints) {
    const fullEntryPath = path.resolve(packageRoot, entry);
    if (!fs.existsSync(fullEntryPath)) {
      throw new Error(`[BuildFingerprint] Required package entrypoint missing: ${entry}`);
    }
  }

  const fingerprint = {
    schemaVersion: 1,
    packageName: '@mindvault/shared',
    generatedAt: new Date().toISOString(),
    sourceHash: aggregateSourceHash,
    sourceFileCount: sourceFiles.length,
    sourceFiles: fileHashes,
    requiredEntrypoints,
  };

  const fingerprintPath = path.resolve(distDir, 'build-fingerprint.json');
  fs.writeFileSync(fingerprintPath, JSON.stringify(fingerprint, null, 2) + '\n', 'utf8');

  console.log(`[BuildFingerprint] Successfully generated ${fingerprintPath} (${sourceFiles.length} files, hash: ${aggregateSourceHash.slice(0, 12)}...)`);
  return fingerprint;
}

// Execute if run directly
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  try {
    generateFingerprint();
  } catch (err) {
    console.error(`[BuildFingerprint] Error generating build fingerprint:`, err);
    process.exit(1);
  }
}
