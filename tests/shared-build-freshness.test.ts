/**
 * MindVault — Phase 4C.4: Shared Build Synchronization & Runtime Guard Tests
 *
 * Exhaustive tests verifying:
 * 1. Build Freshness Engine (@mindvault/shared build-fingerprint validation).
 * 2. Stale/Missing artifact detection and fail-closed diagnostics.
 * 3. Package entrypoint resolution to compiled distribution.
 * 4. Compiled runtime Gemini Embedding 2 request construction (Content[] separate-vector semantics).
 * 5. Strict 768-D vector validation, ordering preservation, and cardinality guards.
 * 6. Reproduction and rejection of the 1-vector aggregated failure mode.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  verifySharedBuildFreshness,
  hashFileContent,
  collectSourceFilesRecursively,
} from '../scripts/verify-worker-preflight.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

/**
 * Creates a synthetic unit-normalized 768-dimensional vector
 */
function createSyntheticUnitVector(seed: number, dimension = 768): number[] {
  const vec = new Array<number>(dimension);
  let sumSq = 0;
  for (let i = 0; i < dimension; i++) {
    const val = Math.sin(seed * 1000 + i);
    vec[i] = val;
    sumSq += val * val;
  }
  const norm = Math.sqrt(sumSq);
  return vec.map((v) => v / norm);
}

describe('Phase 4C.4: Shared Build Synchronization & Runtime Guard', () => {
  describe('Part 1: Build Freshness Verification Engine', () => {
    it('1. Fresh source and compiled dist artifacts pass validation on live repo', () => {
      const result = verifySharedBuildFreshness(repoRoot);

      expect(result.valid).toBe(true);
      expect(result.fingerprintFound).toBe(true);
      expect(result.errors).toHaveLength(0);
      expect(result.staleFiles).toHaveLength(0);
      expect(result.missingArtifacts).toHaveLength(0);
      expect(result.sourceFilesChecked).toBeGreaterThan(0);
      expect(result.sourceHash).toBeDefined();
      expect(result.sourceHash).toBe(result.expectedSourceHash);
    });

    it('2. Missing dist directory fails closed with diagnostic error', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-test-no-dist-'));
      try {
        const sharedDir = path.join(tempDir, 'packages', 'shared');
        const srcDir = path.join(sharedDir, 'src');
        fs.mkdirSync(srcDir, { recursive: true });
        fs.writeFileSync(path.join(srcDir, 'index.ts'), 'export const hello = "world";', 'utf8');

        const result = verifySharedBuildFreshness(tempDir);
        expect(result.valid).toBe(false);
        expect(result.missingArtifacts).toContain('dist/');
        expect(result.errors.some((e) => e.includes('Shared dist directory not found'))).toBe(true);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('3. Missing dist/index.js entrypoint fails closed', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-test-no-index-'));
      try {
        const sharedDir = path.join(tempDir, 'packages', 'shared');
        const srcDir = path.join(sharedDir, 'src');
        const distDir = path.join(sharedDir, 'dist');
        fs.mkdirSync(srcDir, { recursive: true });
        fs.mkdirSync(distDir, { recursive: true });
        fs.writeFileSync(path.join(srcDir, 'index.ts'), 'export const a = 1;', 'utf8');

        const result = verifySharedBuildFreshness(tempDir);
        expect(result.valid).toBe(false);
        expect(result.missingArtifacts).toContain('dist/index.js');
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('4. Missing build-fingerprint.json fails closed', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-test-no-fp-'));
      try {
        const sharedDir = path.join(tempDir, 'packages', 'shared');
        const srcDir = path.join(sharedDir, 'src');
        const distDir = path.join(sharedDir, 'dist');
        fs.mkdirSync(srcDir, { recursive: true });
        fs.mkdirSync(distDir, { recursive: true });
        fs.writeFileSync(path.join(srcDir, 'index.ts'), 'export const a = 1;', 'utf8');
        fs.writeFileSync(path.join(distDir, 'index.js'), 'exports.a = 1;', 'utf8');

        const result = verifySharedBuildFreshness(tempDir);
        expect(result.valid).toBe(false);
        expect(result.fingerprintFound).toBe(false);
        expect(result.errors.some((e) => e.includes('Build fingerprint missing'))).toBe(true);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('5. Stale source file (hash mismatch vs fingerprint) fails closed and identifies affected file', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-test-stale-'));
      try {
        const sharedDir = path.join(tempDir, 'packages', 'shared');
        const srcDir = path.join(sharedDir, 'src');
        const distDir = path.join(sharedDir, 'dist');
        fs.mkdirSync(srcDir, { recursive: true });
        fs.mkdirSync(distDir, { recursive: true });

        // Original file
        const originalContent = 'export const original = true;\n';
        fs.writeFileSync(path.join(srcDir, 'index.ts'), originalContent, 'utf8');
        fs.writeFileSync(path.join(distDir, 'index.js'), 'exports.original = true;\n', 'utf8');

        const originalHash = hashFileContent(path.join(srcDir, 'index.ts'));
        const aggregateHash = crypto.createHash('sha256').update(`src/index.ts:${originalHash}\n`).digest('hex');

        // Write fingerprint matching original
        const fingerprint = {
          schemaVersion: 1,
          packageName: '@mindvault/shared',
          generatedAt: new Date().toISOString(),
          sourceHash: aggregateHash,
          sourceFiles: { 'src/index.ts': originalHash },
          requiredEntrypoints: ['dist/index.js'],
        };
        fs.writeFileSync(path.join(distDir, 'build-fingerprint.json'), JSON.stringify(fingerprint), 'utf8');

        // First verify it passes when untouched
        expect(verifySharedBuildFreshness(tempDir).valid).toBe(true);

        // Now modify source without recompiling (simulating the Phase 4C.2 trap)
        fs.writeFileSync(path.join(srcDir, 'index.ts'), 'export const modified = true;\n', 'utf8');

        const staleResult = verifySharedBuildFreshness(tempDir);
        expect(staleResult.valid).toBe(false);
        expect(staleResult.staleFiles.some((f) => f.includes('src/index.ts') && f.includes('modified'))).toBe(true);
        expect(staleResult.errors.some((e) => e.includes('Aggregate source hash mismatch'))).toBe(true);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('6. Newly added uncompiled source file fails closed', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-test-newfile-'));
      try {
        const sharedDir = path.join(tempDir, 'packages', 'shared');
        const srcDir = path.join(sharedDir, 'src');
        const distDir = path.join(sharedDir, 'dist');
        fs.mkdirSync(srcDir, { recursive: true });
        fs.mkdirSync(distDir, { recursive: true });

        fs.writeFileSync(path.join(srcDir, 'index.ts'), 'export const a = 1;\n', 'utf8');
        fs.writeFileSync(path.join(distDir, 'index.js'), 'exports.a = 1;\n', 'utf8');

        const hash = hashFileContent(path.join(srcDir, 'index.ts'));
        const aggregateHash = crypto.createHash('sha256').update(`src/index.ts:${hash}\n`).digest('hex');
        const fingerprint = {
          schemaVersion: 1,
          packageName: '@mindvault/shared',
          generatedAt: new Date().toISOString(),
          sourceHash: aggregateHash,
          sourceFiles: { 'src/index.ts': hash },
          requiredEntrypoints: ['dist/index.js'],
        };
        fs.writeFileSync(path.join(distDir, 'build-fingerprint.json'), JSON.stringify(fingerprint), 'utf8');

        // Add an untracked new source file
        fs.writeFileSync(path.join(srcDir, 'new-module.ts'), 'export const b = 2;\n', 'utf8');

        const result = verifySharedBuildFreshness(tempDir);
        expect(result.valid).toBe(false);
        expect(result.staleFiles.some((f) => f.includes('src/new-module.ts') && f.includes('new file'))).toBe(true);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });

  describe('Part 2: Package Entrypoint & Compiled Distribution Integrity', () => {
    it('1. packages/shared/package.json main resolves to ./dist/index.js', () => {
      const pkgJsonPath = path.resolve(repoRoot, 'packages/shared/package.json');
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));

      expect(pkg.main).toBe('./dist/index.js');
      expect(pkg.types).toBe('./dist/index.d.ts');
    });

    it('2. packages/shared/dist/index.js exports GeminiEmbeddingProvider and core types', async () => {
      const distIndexPath = path.resolve(repoRoot, 'packages/shared/dist/index.js');
      expect(fs.existsSync(distIndexPath)).toBe(true);

      // Import directly from the compiled distribution bundle
      const compiledShared = await import(distIndexPath);
      expect(compiledShared.GeminiEmbeddingProvider).toBeDefined();
      expect(typeof compiledShared.GeminiEmbeddingProvider).toBe('function');
      expect(compiledShared.GeminiVectorIntegrityError).toBeDefined();
      expect(compiledShared.parseRedisUrl).toBeDefined();
    });

    it('3. Compiled gemini-embedding.provider.js contains the separate Content[] mapping logic', () => {
      const compiledProviderPath = path.resolve(
        repoRoot,
        'packages/shared/dist/gemini/gemini-embedding.provider.js',
      );
      expect(fs.existsSync(compiledProviderPath)).toBe(true);

      const content = fs.readFileSync(compiledProviderPath, 'utf8');

      // Must contain separate Content objects mapping:
      expect(content).toContain('texts.map');
      expect(content).toContain("role: 'user'");
      expect(content).toContain('parts: [{ text }]');

      // Must NOT contain the stale raw string array pass:
      expect(content).not.toMatch(/contents:\s*texts\.length\s*===\s*1\s*\?\s*texts\[0\]\s*:\s*texts\b/);
    });
  });

  describe('Part 3: Compiled Runtime Gemini Embedding 2 Request Semantics (Part 5 Requirements)', () => {
    let CompiledGeminiEmbeddingProvider: any;
    let CompiledGeminiVectorIntegrityError: any;

    beforeEach(async () => {
      vi.restoreAllMocks();
      const compiledModule = await import(
        path.resolve(repoRoot, 'packages/shared/dist/gemini/gemini-embedding.provider.js')
      );
      CompiledGeminiEmbeddingProvider = compiledModule.GeminiEmbeddingProvider;
      CompiledGeminiVectorIntegrityError = compiledModule.GeminiVectorIntegrityError;
    });

    it('1. Five distinct text inputs are formatted as five independent Content objects with user role', async () => {
      const fiveTexts = [
        'Quantum mechanics foundation',
        'Relativistic thermodynamics',
        'Information entropy bounds',
        'Bayesian inference models',
        'Topological manifold theory',
      ];

      const syntheticVectors = fiveTexts.map((_, idx) => createSyntheticUnitVector(idx + 10));

      const mockEmbedContent = vi.fn().mockResolvedValue({
        embeddings: syntheticVectors.map((v) => ({ values: v })),
      });

      const mockClient = {
        models: {
          embedContent: mockEmbedContent,
        },
      };

      const provider = new CompiledGeminiEmbeddingProvider({
        apiKey: 'AIzaSyD-mock-test-key-for-semantics-12345',
        client: mockClient,
      });

      const results = await provider.generateEmbeddings(fiveTexts);

      // Verify request payload construction
      expect(mockEmbedContent).toHaveBeenCalledTimes(1);
      const callArgs = mockEmbedContent.mock.calls[0][0];

      expect(callArgs.model).toBe('gemini-embedding-2');
      expect(callArgs.config.outputDimensionality).toBe(768);

      // Contents must be an array of exactly 5 separate Content objects
      expect(Array.isArray(callArgs.contents)).toBe(true);
      expect(callArgs.contents).toHaveLength(5);

      for (let i = 0; i < 5; i++) {
        expect(callArgs.contents[i]).toEqual({
          role: 'user',
          parts: [{ text: fiveTexts[i] }],
        });
      }

      // Verify returned vectors
      expect(results).toHaveLength(5);
      for (let i = 0; i < 5; i++) {
        expect(results[i]).toHaveLength(768);
        expect(results[i]).toEqual(syntheticVectors[i]);
      }
    });

    it('2. Strict input-to-output positional ordering is preserved across all 5 embeddings', async () => {
      const inputs = ['Doc-A', 'Doc-B', 'Doc-C', 'Doc-D', 'Doc-E'];
      const vA = createSyntheticUnitVector(101);
      const vB = createSyntheticUnitVector(102);
      const vC = createSyntheticUnitVector(103);
      const vD = createSyntheticUnitVector(104);
      const vE = createSyntheticUnitVector(105);

      const mockClient = {
        models: {
          embedContent: vi.fn().mockResolvedValue({
            embeddings: [{ values: vA }, { values: vB }, { values: vC }, { values: vD }, { values: vE }],
          }),
        },
      };

      const provider = new CompiledGeminiEmbeddingProvider({
        apiKey: 'AIzaSyD-mock-test-key-for-semantics-12345',
        client: mockClient,
      });

      const results = await provider.generateEmbeddings(inputs);

      expect(results[0]).toEqual(vA);
      expect(results[1]).toEqual(vB);
      expect(results[2]).toEqual(vC);
      expect(results[3]).toEqual(vD);
      expect(results[4]).toEqual(vE);
    });

    it('3. Rejects one aggregated embedding for five inputs (Phase 4C.3 reproduction test)', async () => {
      const fiveInputs = ['Chunk 1', 'Chunk 2', 'Chunk 3', 'Chunk 4', 'Chunk 5'];
      const singleAggregatedVector = createSyntheticUnitVector(999);

      // Simulates upstream Gemini aggregation when strings were collapsed
      const mockClient = {
        models: {
          embedContent: vi.fn().mockResolvedValue({
            embeddings: [{ values: singleAggregatedVector }],
          }),
        },
      };

      const provider = new CompiledGeminiEmbeddingProvider({
        apiKey: 'AIzaSyD-mock-test-key-for-semantics-12345',
        client: mockClient,
      });

      await expect(provider.generateEmbeddings(fiveInputs)).rejects.toThrow(
        CompiledGeminiVectorIntegrityError,
      );

      await expect(provider.generateEmbeddings(fiveInputs)).rejects.toThrow(
        'Gemini API returned 1 vectors for 5 input texts.',
      );
    });

    it('4. Rejects partial response count (e.g. 4 vectors for 5 inputs)', async () => {
      const fiveInputs = ['C1', 'C2', 'C3', 'C4', 'C5'];
      const mockClient = {
        models: {
          embedContent: vi.fn().mockResolvedValue({
            embeddings: [
              { values: createSyntheticUnitVector(1) },
              { values: createSyntheticUnitVector(2) },
              { values: createSyntheticUnitVector(3) },
              { values: createSyntheticUnitVector(4) },
            ],
          }),
        },
      };

      const provider = new CompiledGeminiEmbeddingProvider({
        apiKey: 'AIzaSyD-mock-test-key-for-semantics-12345',
        client: mockClient,
      });

      await expect(provider.generateEmbeddings(fiveInputs)).rejects.toThrow(
        'Gemini API returned 4 vectors for 5 input texts.',
      );
    });

    it('5. Rejects excess response count (e.g. 6 vectors for 5 inputs)', async () => {
      const fiveInputs = ['C1', 'C2', 'C3', 'C4', 'C5'];
      const mockClient = {
        models: {
          embedContent: vi.fn().mockResolvedValue({
            embeddings: [
              { values: createSyntheticUnitVector(1) },
              { values: createSyntheticUnitVector(2) },
              { values: createSyntheticUnitVector(3) },
              { values: createSyntheticUnitVector(4) },
              { values: createSyntheticUnitVector(5) },
              { values: createSyntheticUnitVector(6) },
            ],
          }),
        },
      };

      const provider = new CompiledGeminiEmbeddingProvider({
        apiKey: 'AIzaSyD-mock-test-key-for-semantics-12345',
        client: mockClient,
      });

      await expect(provider.generateEmbeddings(fiveInputs)).rejects.toThrow(
        'Gemini API returned 6 vectors for 5 input texts.',
      );
    });

    it('6. Correctly handles single-text input without array wrapping', async () => {
      const soloVector = createSyntheticUnitVector(42);
      const mockEmbedContent = vi.fn().mockResolvedValue({
        embeddings: [{ values: soloVector }],
      });

      const mockClient = {
        models: { embedContent: mockEmbedContent },
      };

      const provider = new CompiledGeminiEmbeddingProvider({
        apiKey: 'AIzaSyD-mock-test-key-for-semantics-12345',
        client: mockClient,
      });

      const result = await provider.generateEmbedding('Single query text');

      expect(mockEmbedContent).toHaveBeenCalledWith(
        expect.objectContaining({
          contents: 'Single query text',
        }),
      );
      expect(result).toHaveLength(768);
      expect(result).toEqual(soloVector);
    });
  });
});
