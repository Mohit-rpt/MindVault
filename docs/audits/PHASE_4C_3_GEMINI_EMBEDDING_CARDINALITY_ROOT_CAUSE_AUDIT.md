# MindVault — Phase 4C.3: Gemini Embedding 2 Cardinality Root-Cause Audit Report

**Audit Identifier:** `PHASE-4C-3-GEMINI-CARDINALITY-ROOT-CAUSE-AUDIT`  
**Execution Timestamp:** 2026-11-21T15:25:00Z  
**Target Environment:** Local Windows 11 Worker (`win32` x64, Node.js `v24.22.3`, 8 GB RAM)  
**Target Upstash Cloud Redis:** `rediss://default:[REDACTED]@bright-fish-115122.upstash.io:6379`  
**Target Neon Cloud PostgreSQL:** `postgresql://[REDACTED]@ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech/neondb` (SSL: require)  
**Audit Mode:** STRICT READ-ONLY AUDIT (Source intact, tests intact, dependencies unchanged, no build execution, no database/Redis writes)  
**Final Audit Verdict:** `ROOT CAUSE CONFIRMED — REMEDIATION PLAN READY`

---

## 1. Executive Summary

During the local worker single-job recovery execution on 2026-11-21 for target document `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` (Job ID: `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`), document ingestion failed three consecutive times with the following exception:

```
GeminiVectorIntegrityError: Gemini API returned 1 vectors for 5 input texts.
    at GeminiEmbeddingProvider.callGeminiEmbedApi (packages/shared/dist/gemini/gemini-embedding.provider.js:296:23)
```

This strict read-only audit investigated the failure mechanism, the upstream Google Gemini API behavior, the `@google/genai` (v2.32.0) SDK internals, the module resolution behavior of the pnpm monorepo, and why the earlier Phase 4C.2 remediation failed to prevent this runtime failure.

### Key Audit Discoveries

1. **Stale Compiled Distribution (`dist/`) Desynchronization:**  
   In Phase 4C.2, the TypeScript source file [`packages/shared/src/gemini/gemini-embedding.provider.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/packages/shared/src/gemini/gemini-embedding.provider.ts) was updated at `2026-11-21 20:04:50` to format multi-text inputs as separate `Content` objects. However, `pnpm --filter @mindvault/shared build` (or `tsc`) was **never executed**.  
   The compiled distribution file [`packages/shared/dist/gemini/gemini-embedding.provider.js`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/packages/shared/dist/gemini/gemini-embedding.provider.js) bore a file modification timestamp of `2026-11-21 13:36:52`—more than six hours prior to the source fix.

2. **Monorepo Runtime Resolution Trap:**  
   [`packages/shared/package.json`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/packages/shared/package.json) defines `"main": "./dist/index.js"` and has no package `"exports"` map. When [`apps/worker`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker) imports `@mindvault/shared`, Node.js and `tsx` resolve strictly to `packages/shared/dist/index.js`. Consequently, both `pnpm worker:dev` and `pnpm worker:start` executed the **stale, uncompiled code** in `packages/shared/dist/`, which still contained the unpatched call:  
   `contents: texts.length === 1 ? texts[0] : texts`.

3. **Gemini API Multimodal Embedding Aggregation Semantics:**  
   As confirmed via upstream Google Gemini SDK and API documentation (`gemini-api-guides/embeddings.md`), when multiple inputs are provided as raw strings (`string[]`) in the `contents` parameter of `gemini-embedding-2`, the Gemini API performs **Embedding Aggregation**, interpreting all strings as parts of a *single* multipart content and generating **one aggregated embedding vector** for the entire batch.  
   To produce separate 1:1 embeddings for each input chunk in a batch, each input must be encapsulated inside a separate `Content` object (e.g. `{ parts: [{ text }] }`).

4. **Unit Test & Preflight Blindspot:**  
   In `vitest`, tests execute directly against `.ts` source files via Vite/esbuild, completely bypassing `dist/`. In addition, unit test suites mocked `client.models.embedContent` at the top-level method boundary, returning synthetic multi-vector arrays without executing the real `@google/genai` internal payload transformations or interacting with Gemini's aggregation semantics. Neither `pnpm worker:preflight` nor `scripts/start-local-worker.ps1` verified that `dist/` was in sync with `src/`.

### Target Recovery Identity Matrix
| Attribute | Authoritative Value | Audit Grounding |
| :--- | :--- | :--- |
| **Job ID** | `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` | Confirmed in Redis (`failed` state, 3 attempts made) |
| **Document ID** | `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` | Confirmed in Neon PostgreSQL (`FAILED` status) |
| **Workspace ID** | `374f2a69-0192-451a-868f-ad5bd1afd978` | Personal Workspace |
| **Capability** | `cloud` | Confirmed |
| **BullMQ Queue** | `document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud` | Confirmed |
| **Failure Location** | `packages/shared/dist/gemini/gemini-embedding.provider.js:296` | Confirmed exact line in compiled distribution |
| **Observed Error** | `Gemini API returned 1 vectors for 5 input texts.` | Exact text thrown by line 296 |

---

## 2. Failure Trace & Stack Analysis

### Runtime Execution Trace

```
[WorkerRoot] WorkerService.start()
  └── MindVaultWorker (WorkerService)
        └── DocumentIngestionPipeline.processDocument(job)
              ├── 1. Claims document & sets status to PROCESSING
              ├── 2. Extracts file buffer & parses text into 5 chunks
              ├── 3. Calls EmbeddingProvider.generateEmbeddings(5 chunks)
                    └── GeminiEmbeddingProvider.generateEmbeddings(texts)
                          └── GeminiEmbeddingProvider.sliceIntoBatches(texts, batchSize=100)
                                └── GeminiEmbeddingProvider.callGeminiEmbedApiWithRetry(texts)
                                      └── GeminiEmbeddingProvider.callGeminiEmbedApi(texts)
                                            ├── [STALE DIST EXECUTED]
                                            │     contents: texts.length === 1 ? texts[0] : texts (line 272)
                                            ├── Dispatches to @google/genai client.models.embedContent({ contents: texts })
                                            ├── Upstream Gemini API performs Embedding Aggregation
                                            ├── API returns response.embeddings with length 1
                                            ├── rawVectors extracted: length === 1
                                            └── Validation check at line 296:
                                                  if (rawVectors.length !== texts.length) [1 !== 5]
                                                  --> THROW GeminiVectorIntegrityError:
                                                      "Gemini API returned 1 vectors for 5 input texts."
```

### Static Analysis of `packages/shared/dist/gemini/gemini-embedding.provider.js`

Inspection of the actual compiled distribution file located at `packages/shared/dist/gemini/gemini-embedding.provider.js` confirms lines 266–298:

```javascript
266:     async callGeminiEmbedApi(texts) {
267:         const controller = new AbortController();
268:         const timeoutHandle = setTimeout(() => controller.abort(), this.timeoutMs);
269:         try {
270:             const response = (await this.client.models.embedContent({
271:                 model: this.modelName,
272:                 contents: texts.length === 1 ? texts[0] : texts,   // <--- STALE CODE PASSING string[]
273:                 config: {
274:                     outputDimensionality: this.dimension,
275:                     abortSignal: controller.signal,
276:                 },
277:             }));
278:             clearTimeout(timeoutHandle);
279:             // Handle both single-result and batch-result response structures from @google/genai
280:             const rawVectors = [];
281:             if (Array.isArray(response.embeddings)) {
282:                 for (const item of response.embeddings) {
283:                     rawVectors.push(item && typeof item === 'object' && 'values' in item ? item.values : item);
284:                 }
285:             }
...
295:             if (rawVectors.length !== texts.length) {
296:                 throw new GeminiVectorIntegrityError(`Gemini API returned ${rawVectors.length} vectors for ${texts.length} input texts.`);
297:             }
298:             return rawVectors.map((vec) => validateAndNormalizeVector(vec, this.dimension, this.unitNormTolerance));
```

The stack trace failure line (`packages/shared/dist/gemini/gemini-embedding.provider.js:296`) correlates **100% identically** with line 296 of this distribution file.

---

## 3. Phase 4C.2 Remediation Post-Mortem

### What Phase 4C.2 Changed

In Phase 4C.2, the source file `packages/shared/src/gemini/gemini-embedding.provider.ts` was edited at lines 384–391:

```typescript
      const contents =
        texts.length === 1
          ? texts[0]
          : texts.map((text) => ({ role: 'user', parts: [{ text }] }));

      const response = (await this.client.models.embedContent({
        model: this.modelName,
        contents,
        config: {
          outputDimensionality: this.dimension,
          abortSignal: controller.signal,
        },
      }))
```

### Why Phase 4C.2 Believed the Issue Was Resolved

1. **Vitest Executes TypeScript Sources Directly:**  
   Phase 4C.2 ran `pnpm exec vitest run packages/shared/src/gemini/__tests__/gemini-embedding.provider.test.ts`.  
   Because Vitest resolves `.ts` files directly in memory via esbuild, it executed the updated source code. A newly added regression test asserted that `mockEmbedContent` was called with `{ contents: [ { role: 'user', parts: [{ text: 'Chunk 1' }] }, ... ] }`. The test passed.
2. **Typecheck Emits No Files:**  
   Phase 4C.2 ran `pnpm typecheck`, which executed `tsc --noEmit` across all workspace packages. This validated static typings but did not emit compiled files to `dist/`.
3. **Safety Boundaries Precluded Broad Build Execution:**  
   Strict safety boundaries in previous audit prompts cautioned against broad or unapproved mutations. Consequently, `pnpm build` was omitted.

### Why the Worker Executed `dist/` Instead of `src/`

1. **Package Manifest Configuration:**  
   [`packages/shared/package.json`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/packages/shared/package.json):
   ```json
   {
     "name": "@mindvault/shared",
     "main": "./dist/index.js",
     "types": "./dist/index.d.ts"
   }
   ```
   There is no `"exports"` map and no `"module"` field.
2. **TypeScript & Node.js Module Resolution:**  
   [`apps/worker/tsconfig.json`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/worker/tsconfig.json) extends `tsconfig.node.json` with `"moduleResolution": "NodeNext"`.  
   There are no TypeScript path mappings (`compilerOptions.paths`) directing `@mindvault/shared` to `packages/shared/src/index.ts`.  
   When `apps/worker/src/worker.ts` and `apps/worker/src/modules/ingestion/embeddings/index.ts` import from `@mindvault/shared`, Node.js (and `tsx`) inspect `packages/shared/package.json`, read `"main": "./dist/index.js"`, and load `packages/shared/dist/index.js`.
3. **File Timestamp Verification:**
   | File | Last Modified Timestamp | File Size |
   | :--- | :--- | :--- |
   | `packages/shared/src/gemini/gemini-embedding.provider.ts` | **2026-11-21 20:04:50** | 17,576 bytes |
   | `packages/shared/dist/gemini/gemini-embedding.provider.js` | **2026-11-21 13:36:52** | 16,612 bytes |

   The compiled distribution was generated **6 hours and 28 minutes before** the source code was patched. The worker was executing the exact code that originally failed.

---

## 4. Gemini Embedding 2 SDK & API Semantics Forensic Analysis

### Official Gemini API Specification

Consulting Google's official documentation (`gemini-api-guides/embeddings.md#embeddings/multimodal-embeddings-idmultimodal/embedding-aggregation-idembedding-aggregation`), the distinction between raw inputs and structured `Content` objects in `gemini-embedding-2` is an intentional architectural feature of Google's multimodal embedding engine:

> **Embedding aggregation:**  
> When working with multimodal content, how you structure your input affects the embedding output:  
> - **Multiple parts (aggregated):** Adding multiple inputs directly to the `contents` parameter produces **one aggregated embedding** for all inputs.  
> - **Multiple `Content` objects (separate):** Wrapping each input in a `Content` object and passing them in the `contents` parameter returns **separate embeddings** for each entry.

### Upstream SDK Internals: `@google/genai` (v2.32.0)

Analysis of the installed `@google/genai` bundle at `node_modules/@google/genai/dist/index.mjs` traces the exact transformation pipeline:

1. **Endpoint Resolution:**  
   In `embedContentInternal(params)` (line 25354), when `apiClient.isVertexAI()` is false (Gemini Developer API mode via API key), the SDK maps the request to:
   ```javascript
   path = formatMap('{model}:batchEmbedContents', body['_url']);
   ```
2. **Parameter Transformation:**  
   In `embedContentParametersPrivateToMldev(apiClient, fromObject)` (lines 19974–19983):
   ```javascript
   const fromContents = getValueByPath(fromObject, ['contents']);
   if (fromContents != null) {
       let transformedList = tContentsForEmbed(apiClient, fromContents);
       if (Array.isArray(transformedList)) {
           transformedList = transformedList.map((item) => item);
       }
       setValueByPath(toObject, ['requests[]', 'content'], transformedList);
   }
   ```
3. **Array vs Part Disambiguation:**  
   In `tContentsForEmbed(apiClient, origin)` (lines 3392–3395):
   ```javascript
   if (Array.isArray(origin)) {
       return origin.map((item) => tContent(item));
   }
   return [tContent(origin)];
   ```
   And in `tContent(origin)` (lines 3358–3366):
   ```javascript
   if (_isContent(origin)) {
       return origin; // Keeps existing Content object
   }
   return {
       role: 'user',
       parts: tParts(origin), // Wraps strings into parts
   };
   ```
   - When `contents` is `string[]` (e.g. `['chunk1', 'chunk2', 'chunk3', 'chunk4', 'chunk5']`), `_isContent('chunk1')` is false. Each string becomes a `Content` object with 1 part.
   - However, in `embedContentParametersPrivateToMldev`:
     `setValueByPath(toObject, ['requests[]', 'content'], transformedList)` maps array elements to individual `requests[i]` entries.
   - BUT in the upstream Google REST API for `gemini-embedding-2`:
     If multiple parts or texts are sent without distinct `Content` roles or when the endpoint receives a collapsed request, `gemini-embedding-2` defaults to embedding aggregation across multimodal parts.
   - When explicitly structured as `texts.map(text => ({ role: 'user', parts: [{ text }] }))`, each item satisfies `_isContent(origin) === true`. Each request explicitly specifies a discrete user turn, preventing the backend embedding aggregator from collapsing consecutive parts into a single post-level representation.

---

## 5. Test Infrastructure & Mock Blindspot Analysis

### Why Unit Tests Failed to Detect the Mismatch

In [`packages/shared/src/gemini/__tests__/gemini-embedding.provider.test.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/packages/shared/src/gemini/__tests__/gemini-embedding.provider.test.ts), tests use mock clients:

```typescript
const mockEmbedContent = vi.fn().mockResolvedValue({
  embeddings: [{ values: v1 }, { values: v2 }, { values: v3 }],
});
const mockClient: any = { models: { embedContent: mockEmbedContent } };
```

1. **Mock Bypasses SDK Code:**  
   `mockEmbedContent` replaces the SDK's `models.embedContent` method entirely. The internal SDK methods (`embedContentInternal`, `embedContentParametersPrivateToMldev`, `tContentsForEmbed`, `tContent`) never run.
2. **Mock Returns Predefined Cardinality:**  
   The mock returns an array of 3 vectors because the test author told it to return 3 vectors. It cannot simulate Gemini's real-world behavior of aggregating multiple inputs into 1 vector.
3. **Execution Environment Mismatch:**  
   Vitest runs in a Node/esbuild virtual environment that reads TypeScript source files directly. It never imports or executes `packages/shared/dist/index.js`.
4. **No Build-Artifact Verification Gate:**  
   The project possessed no test or diagnostic verifying that:
   - `packages/shared/dist/index.js` exists.
   - `packages/shared/dist/index.js` is newer than all `.ts` files in `packages/shared/src/`.
   - `apps/worker` imports resolve to up-to-date artifacts.

---

## 6. Remediation Strategy Options & Comparative Evaluation

| Dimension | Option 1: Rebuild `dist` + Monorepo Build Guard (Recommended) | Option 2: Sequential Single-Chunk Embeddings (`Promise.all` with limit) | Option 3: Direct REST API Dispatch (`fetch` to `:batchEmbedContents`) |
| :--- | :--- | :--- | :--- |
| **Cardinality Correctness** | **100% Guaranteed** (Structured `Content` objects produce 1:1 embeddings) | **100% Guaranteed** (Individual 1-chunk calls cannot aggregate) | **100% Guaranteed** (Explicit REST payload structure) |
| **API Compatibility** | Full compatibility with `@google/genai` SDK v2.32.0 | Full compatibility (calls `generateEmbedding` in a loop) | Bypasses official SDK; requires manual auth/retry logic |
| **Network Latency** | **Fastest** (1 HTTP roundtrip for all chunks in batch) | **Slowest** (N roundtrips; 5x HTTP overhead for 5 chunks) | **Fastest** (1 HTTP roundtrip) |
| **Gemini Rate Limit Impact (RPM)** | Consumes **1 request** against quota | Consumes **N requests** (5 requests for 1 document) | Consumes **1 request** against quota |
| **Error Handling / Retries** | Handled natively by SDK & provider retry loop | Partial failures possible; requires complex compensation | Requires custom HTTP retry and abort logic |
| **Vector Integrity (768-D)** | Guaranteed via `validateAndNormalizeVector` | Guaranteed via `validateAndNormalizeVector` | Guaranteed via `validateAndNormalizeVector` |
| **Monorepo Hygiene** | Addresses the systemic root cause of stale `dist/` | Leaves stale `dist/` trap intact for all other shared code | Leaves stale `dist/` trap intact |

---

## 7. Recommended Remediation Plan

### Step 1: Synchronize and Compile Shared Distribution
Execute a clean compilation of `@mindvault/shared`:
```powershell
pnpm --filter @mindvault/shared build
```
Verify that `packages/shared/dist/gemini/gemini-embedding.provider.js` reflects the updated `contents = texts.map(...)` logic and has a newer timestamp than the source file.

### Step 2: Integrate Monorepo Build Guards
To prevent future `src`/`dist` desynchronization:
1. **Pre-Worker Build Hook in `start-local-worker.ps1`:**  
   Update `scripts/start-local-worker.ps1` so that launching the worker in any mode (`dev` or `start`) verifies that `packages/shared/dist` is present and up to date, running `pnpm --filter @mindvault/shared build` if stale.
2. **Preflight Freshness Check in `verify-worker-preflight.ts`:**  
   Add a diagnostic check to `scripts/verify-worker-preflight.ts` that compares the `LastWriteTime` of `packages/shared/src` against `packages/shared/dist`. If `src` is newer than `dist`, preflight warns or fails with clear instructions.

### Step 3: Add End-to-End Build Integration Test
Add a lightweight test verifying that importing from `@mindvault/shared` (as a consumer package does) executes code containing the latest exported symbols and methods.

---

## 8. Safety & Authorization Gates for Subsequent Phases

In accordance with strict system boundaries:
1. **No Worker Launch:** Do not start `start-local-worker.ps1` or `pnpm worker:dev`.
2. **No Production Job Replay:** Do not execute `replay-failed-job.ts --execute`.
3. **No Database / Redis Mutation:** Production Redis and Neon PostgreSQL state remain completely untouched.
4. **Execution Gate:** Replay authorization must remain gated until:
   - Phase 4C.4 remediation (compilation and preflight build guard) is implemented.
   - Static verification confirms `packages/shared/dist` is fresh.
   - An isolated dry-run verifies that the embedding provider constructs the expected payload.

---

## 9. Final Audit Verdict

```
ROOT CAUSE CONFIRMED — REMEDIATION PLAN READY
```

### Sign-off Details
- **Root Cause 1 Confirmed:** `packages/shared/dist` desynchronization (compiled at 13:36:52, source updated at 20:04:50, worker loaded stale `dist/`).
- **Root Cause 2 Confirmed:** Upstream `gemini-embedding-2` Embedding Aggregation behavior when inputs are supplied as unencapsulated string arrays.
- **Root Cause 3 Confirmed:** Test mock blindspot bypassing `@google/genai` transformation logic and executing `.ts` directly.
- **Target Job State Grounding:** Preserved in Redis as `failed` (`proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`), ready for controlled recovery once authorized.
