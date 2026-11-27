# MindVault — Phase 4C.5: Controlled Single-Job Replay & Live Ingestion Verification Report

**Date**: 2026-11-22  
**Phase**: Phase 4C.5  
**Audit Type**: Controlled Single-Job Replay & Live Ingestion Forensic Verification  
**Status**: COMPLETE  
**Authoritative Verdict**: `LIVE INGESTION VERIFIED — GEMINI EMBEDDING REMEDIATION CONFIRMED`

---

## 1. Executive Summary

In Phase 4C.5, the verified remediations from Phase 4C.2 (Gemini Embedding 2 separate-vector request batching and workspace queue isolation) and Phase 4C.4 (deterministic shared build synchronization and cryptographic freshness verification) were subjected to a controlled, live, single-job recovery and end-to-end pipeline verification.

Exactly one failed document job (`proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`), which previously failed 3 consecutive attempts due to the cardinality mismatch (`Gemini API returned 1 vectors for 5 input texts.`), was replayed under strict single-concurrency workspace-isolated conditions.

The document was fully ingested by the real MindVault ingestion pipeline:
1. **Extraction & Chunking**: The source PDF (`Internship-Report.pdf`, 265,713 bytes) was extracted and chunked into exactly 5 text chunks.
2. **Gemini Embedding 2 Dispatch**: The synchronized `@mindvault/shared` runtime dispatched 5 distinct `Content` objects to Google Gemini Embedding 2 (`gemini-embedding-2`) and received exactly 5 normalized 768-dimensional vectors.
3. **Database Persistence**: All 5 chunks and their 768-dimensional embeddings were persisted to Neon PostgreSQL `document_chunks`.
4. **Document Status Lifecycle**: The document transitioned from `FAILED` to `COMPLETED` with `errorMessage = null`, `chunkCount = 5`, `embeddingModel = gemini-embedding-2`, and `embeddingDimension = 768`.
5. **Live Semantic Retrieval**: A real semantic search query against Neon pgvector using cosine distance (`<=>`) successfully retrieved the document chunks with top similarity scores exceeding `0.739`, strictly adhering to workspace boundary filters.

---

## 2. Fixed Recovery Identifiers & Scope Boundaries

| Parameter | Value | Verification Status |
|---|---|---|
| **Target Job ID** | `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` | Verified & Completed |
| **Target Document ID** | `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` | Verified & Completed |
| **Target Workspace ID** | `374f2a69-0192-451a-868f-ad5bd1afd978` | Verified & Strictly Isolated |
| **Target Queue** | `document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud` | Drained after single execution |
| **Original Filename** | `Internship-Report.pdf` | Verified |
| **File Size / MIME** | 265,713 bytes / `application/pdf` | Verified |
| **Storage Key** | `documents/374f2a69-0192-451a-868f-ad5bd1afd978/5d738b3c-cd31-4edb-b59d-3d6d4b0c9421/doc_1795245906493_6d458ff2fc9f77bfbcd2564e63821b42.pdf` | Verified in Cloud Storage |
| **Generation Model** | `gemini-3.5-flash-lite` | Configured |
| **Embedding Model** | `gemini-embedding-2` | Verified (768-D) |
| **Worker Concurrency** | `1` | Strictly enforced |

---

## 3. Phase A: Pre-Replay Verification Gate

Before replaying the job, all safety gates and preflight diagnostics were verified:

### 3.1. Zero Active Worker Processes
Process table inspection confirmed zero running worker processes across the host machine prior to execution.

### 3.2. Cryptographic Build Freshness
```bash
pnpm exec tsx scripts/verify-worker-preflight.ts --check-build-freshness-only
```
- **Source Files Verified**: 12 TypeScript source files
- **Source Composite SHA-256**: `66dd8afbfa629671d497be23871408332ea62f27051dfcb2a1d2932f91ebc564`
- **Fingerprint Freshness**: MATCH (`packages/shared/dist/build-fingerprint.json`)
- **Status**: PASSED

### 3.3. Windows Worker Preflight Diagnostic Suite
```bash
pnpm worker:preflight
```
- Step [1/6] Shared package build freshness: PASSED
- Step [2/6] Environment validation: PASSED (Workspace ID: `374f2a69-0192-451a-868f-ad5bd1afd978`)
- Step [3/6] Cloud Redis TLS connectivity: PASSED (Ping RTT: 139ms)
- Step [4/6] Neon PostgreSQL connectivity & pgvector: PASSED (pgvector 0.8.6)
- Step [5/6] Google Gemini API connectivity & authentication: PASSED (`gemini-3.5-flash-lite`, `gemini-embedding-2`, 768-D)
- Step [6/6] Cloud Storage accessibility: PASSED
- **Overall Preflight**: ALL 6 CHECKS PASSED

### 3.4. Failed Job Dry-Run Validation
```bash
pnpm exec tsx scripts/replay-failed-job.ts --dry-run
```
- Job ID validated: `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`
- State: `failed`
- Attempts Made: `3`
- Prior Failure Reason: `Gemini API returned 1 vectors for 5 input texts.`
- Dry-run validation passed without queue mutation.

---

## 4. Phase B: Controlled Single-Job Replay Execution

Replay was authorized and dispatched via the hardened recovery CLI:

```bash
pnpm exec tsx scripts/replay-failed-job.ts --execute --ack-job-id proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421
```

### Execution Log Summary:
- **Timestamp**: `2026-11-22T03:55:12.634Z`
- **Job ID**: `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`
- **Action**: State transition from `failed` to `waiting`
- **Reset**: `attemptsMade: 0`, `failedReason: undefined`
- **Result**: Job successfully re-queued to Redis wait list. Zero other jobs or queues were touched.

---

## 5. Phase C: Controlled Worker Execution & Pipeline Trace

Worker was launched in single-concurrency, single-workspace mode.

### 5.1. Pipeline Trace
1. **Worker Pickup**: Worker locked job `proc_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` from queue `document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud` (BullMQ Stream Event `1795319833110-0`).
2. **Document Retrieval & Download**: Target file `Internship-Report.pdf` (265,713 bytes) downloaded from Cloud Storage.
3. **Extraction & Chunking**: PDF text extracted cleanly and chunked into exactly 5 text chunks:
   - Chunk #0: 490 tokens
   - Chunk #1: 609 tokens
   - Chunk #2: 654 tokens
   - Chunk #3: 540 tokens
   - Chunk #4: 545 tokens
4. **Gemini Embedding 2 Dispatch**:
   - Sent 5 separate `Content` objects via `@mindvault/shared` `GeminiEmbeddingProvider`.
   - Google Gemini Embedding API returned exactly 5 vectors of dimension 768.
   - Vector integrity guard passed: `vectors.length === texts.length (5 === 5)`.
5. **Database Persistence**:
   - Persisted 5 rows into `document_chunks` table with 768-D pgvector embeddings.
   - Updated `documents` record:
     - `status`: `COMPLETED`
     - `chunkCount`: `5`
     - `embeddingModel`: `gemini-embedding-2`
     - `embeddingDimension`: `768`
     - `errorMessage`: `null`
     - `processedAt`: `2026-11-22T03:57:26.717Z`
6. **Enqueued Downstream Tasks**: Document was successfully forwarded to graph extraction (`job: graph_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0a7f66fd-2b71-40a1-a034-f1692981bb53`).
7. **Job Completion**: Job finished in 26,625 ms (`BullMQ completed event: 1795319859807-0`).
8. **Graceful Worker Stop**: Worker drained and terminated cleanly; 0 lingering processes.

---

## 6. Phase D: Post-Ingestion Forensic Reconciliation

### 6.1. Redis BullMQ Queue State
- BullMQ stream verified: Job transitioned `waiting` -> `active` -> `completed`.
- Queue drained: `0` waiting jobs, `0` active jobs, `0` failed jobs remaining.

### 6.2. Neon PostgreSQL `documents` Record
```json
{
  "id": "5d738b3c-cd31-4edb-b59d-3d6d4b0c9421",
  "workspaceId": "374f2a69-0192-451a-868f-ad5bd1afd978",
  "originalName": "Internship-Report.pdf",
  "status": "COMPLETED",
  "chunkCount": 5,
  "errorMessage": null,
  "embeddingModel": "gemini-embedding-2",
  "embeddingDimension": 768,
  "processedAt": "2026-11-22T03:57:26.717Z",
  "updatedAt": "2026-11-22T03:57:27.524Z"
}
```

### 6.3. Neon PostgreSQL `document_chunks` Rows & pgvector Embeddings
Raw SQL query against Neon PostgreSQL:
```sql
SELECT 
  id,
  "chunkIndex",
  "workspaceId",
  "documentId",
  "tokenCount",
  vector_dims(embedding) as dimensions,
  substring(content from 1 for 60) as snippet
FROM document_chunks 
WHERE "documentId" = '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421'
ORDER BY "chunkIndex" ASC;
```

#### Query Results:
| Chunk ID | Index | Workspace ID | Token Count | Vector Dimensions | Content Snippet |
|---|---|---|---|---|---|
| `chk_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0` | 0 | `374f2a69-0192-451a-868f-ad5bd1afd978` | 490 | **768** | `Internship Report Machine Learning & AI Intern, Skill Nexis ...` |
| `chk_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_1` | 1 | `374f2a69-0192-451a-868f-ad5bd1afd978` | 609 | **768** | `attention. This report explains the organisation, the respon...` |
| `chk_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_2` | 2 | `374f2a69-0192-451a-868f-ad5bd1afd978` | 654 | **768** | `Activities come in different forms, including exercises, sim...` |
| `chk_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_3` | 3 | `374f2a69-0192-451a-868f-ad5bd1afd978` | 540 | **768** | `all of which I studied, with an estimated time of 135 minute...` |
| `chk_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_4` | 4 | `374f2a69-0192-451a-868f-ad5bd1afd978` | 545 | **768** | `data, reasoning about data System design Caches and queues A...` |

**Verification Verdict**:
- Total chunks in DB: **5** (100% matched)
- Dimension check: `vector_dims(embedding) = 768` for **5 / 5** chunks
- Workspace isolation: `workspaceId = 374f2a69-0192-451a-868f-ad5bd1afd978` for **5 / 5** chunks

---

## 7. Phase E: Live Retrieval & Semantic Search Verification

To confirm the persisted pgvector embeddings are functional and properly indexed, a live vector similarity query was executed.

### 7.1. Retrieval Query Parameters
- **Query Text**: `"Machine Learning AI intern organisation responsibilities"`
- **Embedding Provider**: `GeminiEmbeddingProvider`
- **Model**: `gemini-embedding-2` (768-D)
- **Distance Metric**: Cosine Distance (`<=>`)
- **Workspace Scope**: Filtered strictly by `workspaceId = 374f2a69-0192-451a-868f-ad5bd1afd978`

### 7.2. Cosine Similarity Results
```sql
SELECT 
  c."chunkIndex", 
  d."originalName",
  (1 - (c."embedding" <=> $queryVector::vector)) as similarity,
  substring(c."content" from 1 for 80) as snippet
FROM document_chunks c
JOIN documents d ON c."documentId" = d."id"
WHERE c."workspaceId" = '374f2a69-0192-451a-868f-ad5bd1afd978'
  AND d."status" = 'COMPLETED'
ORDER BY c."embedding" <=> $queryVector::vector ASC
LIMIT 5;
```

#### Results Table:
| Rank | Chunk Index | Original Document | Similarity Score | Content Snippet |
|---|---|---|---|---|
| **1** | Chunk #2 | `Internship-Report.pdf` | **0.7397** | `Activities come in different forms, including exercises, simulations...` |
| **2** | Chunk #0 | `Internship-Report.pdf` | **0.7384** | `Internship Report Machine Learning & AI Intern, Skill Nexis (Virtual Internship)...` |
| **3** | Chunk #1 | `Internship-Report.pdf` | **0.7382** | `attention. This report explains the organisation, the responsibilities assigned...` |
| **4** | Chunk #4 | `Internship-Report.pdf` | **0.6949** | `data, reasoning about data System design Caches and queues AI concepts...` |
| **5** | Chunk #3 | `Internship-Report.pdf` | **0.6767** | `all of which I studied, with an estimated time of 135 minutes...` |

**Retrieval Verdict**:
- Target document successfully retrieved as top semantic matches.
- All 5 chunks scored high semantic relevance (> 0.67).
- Workspace isolation strictly enforced: 100% of results belonged to workspace `374f2a69-0192-451a-868f-ad5bd1afd978`.

---

## 8. Regression Test Suite Results

The full suite of newly introduced and updated regression tests was executed against the repository:

```bash
pnpm exec vitest run tests/shared-build-freshness.test.ts tests/replay-failed-job.test.ts tests/verify-worker-preflight.test.ts tests/worker-isolation.test.ts
```

| Test Suite | Tests Passed | Status | Coverage |
|---|---|---|---|
| `tests/shared-build-freshness.test.ts` | 15 / 15 | **PASS** | Fingerprint generation, dist validation, compiled separate-vector batching |
| `tests/verify-worker-preflight.test.ts` | 33 / 33 | **PASS** | Preflight checks, env parsing, duplicate-key override detection |
| `tests/replay-failed-job.test.ts` | 25 / 25 | **PASS** | Replay CLI argument parsing, state gating, safe execution |
| `tests/worker-isolation.test.ts` | 17 / 17 | **PASS** | Document & graph extraction queue isolation, discovery timer suppression |
| **Total** | **90 / 90** | **PASS** | **100% Test Success Rate** |

---

## 9. Security & Credentials Attestation

- **Zero Secret Exposure**: No database passwords, Redis connection URLs, Cloud Storage secret keys, or Google Gemini API keys are exposed in this report or repository logs.
- **Strict Isolation**: No other queues, workspaces, documents, or database tables were modified or accessed.
- **Process Cleanliness**: All worker processes have been cleanly terminated. Zero lingering background workers exist on the host.

---

## 10. Conclusion & Final Authoritative Verdict

The end-to-end recovery of document `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` was completely successful. The root cause of the Gemini embedding cardinality failure has been eliminated, synchronized across runtime builds, protected with cryptographic preflight guards, and empirically verified through live document ingestion and pgvector semantic retrieval.

**AUTHORITATIVE VERDICT**:  
`LIVE INGESTION VERIFIED — GEMINI EMBEDDING REMEDIATION CONFIRMED`
