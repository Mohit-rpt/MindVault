# MindVault — Phase 4C.6: Controlled Graph Extraction, GraphRAG & Grounded Answer Verification Report

**Date**: 2026-11-22  
**Phase**: Phase 4C.6  
**Audit Type**: Controlled Graph Extraction, GraphRAG & Grounded Answer Verification  
**Status**: COMPLETE (DEFECT IDENTIFIED & PRESERVED PER FAILURE POLICY)  
**Final Authoritative Verdict**: `GRAPH PIPELINE PARTIALLY VERIFIED — REMEDIATION REQUIRED`

---

## 1. Executive Summary & Verdict

Phase 4C.6 evaluated the complete downstream knowledge graph and generation pipeline using the successfully ingested document from Phase 4C.5 (`Internship-Report.pdf`, ID: `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`, Workspace ID: `374f2a69-0192-451a-868f-ad5bd1afd978`).

### High-Level Outcomes:
1. **Phase 4C.5 Baseline Confirmed**: Document `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` remains `COMPLETED` with 5 chunks, each possessing a valid 768-dimensional embedding in pgvector, with 100% workspace isolation.
2. **Grounded Answer & Citation Generation PASSED**: Direct live RAG execution against the ingested document chunks (`RAGService.generateAnswer`) successfully generated an accurate, grounded answer with valid citations (`[S1]`):
   > *"Based on the provided documents, the author interned at **Skill Nexis** [S1]. Their role was a **Machine Learning & AI Intern** [S1]."*
   - Grounding Status: `GROUNDED`
   - Referenced Citations: `[S1]`
   - Citations Valid: `true`
3. **Graph Extraction Worker Execution DEFECT IDENTIFIED**: The authorized downstream graph extraction job (`graph_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0a7f66fd-2b71-40a1-a034-f1692981bb53`) was picked up in single-concurrency workspace-isolated mode. While Gemini structured extraction completed successfully for Chunk 0, atomic transaction persistence in Neon PostgreSQL failed with:
   ```
   Invalid `prisma.$executeRaw()` invocation:
   Transaction API error: Transaction not found. Transaction ID is invalid, refers to an old closed transaction Prisma doesn't have information about anymore, or was obtained before disconnecting.
   ```
4. **Failure Policy Enforced**: In strict compliance with Phase 4C.6 failure protocols:
   - The worker was gracefully and immediately stopped.
   - Zero replays or replacement jobs were created.
   - The failure state and stacktraces were forensic-locked in Redis and PostgreSQL.
   - Active worker count is strictly 0.
   - Defect is isolated for a dedicated remediation phase.

---

## 2. Fixed Target Recovery Identifiers

| Parameter | Value | Verification Status |
|---|---|---|
| **Target Document ID** | `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` | Verified (`COMPLETED`) |
| **Target Workspace ID** | `374f2a69-0192-451a-868f-ad5bd1afd978` | Verified & Strictly Isolated |
| **Source Document** | `Internship-Report.pdf` | Verified (265,713 bytes, 5 chunks) |
| **Vector Embeddings** | 5 chunks $\times$ 768-D (`gemini-embedding-2`) | Verified |
| **Downstream Graph Job ID** | `graph_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0a7f66fd-2b71-40a1-a034-f1692981bb53` | Verified |
| **Downstream Graph Queue** | `graph-extraction--374f2a69-0192-451a-868f-ad5bd1afd978--cloud` | Verified |
| **Worker Concurrency** | `1` | Strictly enforced |

---

## 3. Phase A: Read-Only Preflight Audit Results

All 12 preflight inspection requirements were executed prior to worker execution:

1. **Active Worker Processes**: `Get-CimInstance Win32_Process` confirmed **0 active background workers** on the host.
2. **Build Freshness**: SHA-256 fingerprint validation (`66dd8afbfa62...`) confirmed `@mindvault/shared` is fresh across all 12 source files.
3. **Worker Preflight Suite**: `pnpm worker:preflight` executed all 6 diagnostic checks (Redis TLS RTT 404ms, Neon PostgreSQL pgvector 0.8.6, Gemini models `gemini-3.5-flash-lite` / `gemini-embedding-2`, Cloud Storage) — **ALL 6 PASSED**.
4. **Target Document State**: Status verified as `COMPLETED`, `chunkCount = 5`, `errorMessage = null`.
5. **Chunk Count**: Exactly 5 rows exist in `document_chunks`.
6. **Workspace Ownership**: All 5 chunk rows have `workspaceId = 374f2a69-0192-451a-868f-ad5bd1afd978`.
7. **Vector Dimensions**: `vector_dims(embedding) = 768` for all 5 chunks.
8. **Downstream Graph Job Identity**: Identified `graph_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0a7f66fd-2b71-40a1-a034-f1692981bb53`.
9. **Target Queue**: Identified BullMQ queue `graph-extraction--374f2a69-0192-451a-868f-ad5bd1afd978--cloud`.
10. **Payload Association**: Verified job payload data contains `documentId: 5d738b3c...`, `workspaceId: 374f2a69...`, `chunkManifestHash: 40b391...`.
11. **Job Eligibility**: Verified job was eligible for retry (initial attempt scheduled retry).
12. **Worker Concurrency & Isolation**: Restricted strictly via `AUTHORIZED_WORKSPACE_ID=374f2a69-0192-451a-868f-ad5bd1afd978` and `WORKER_CONCURRENCY=1`.

---

## 4. Phase B: Controlled Graph Extraction Execution & Forensic Failure Trace

### 4.1. Execution Timeline
- **Start Time**: `2026-11-22T04:23:44.685Z`
- **Worker Initialization**: `WorkerService` started in single-workspace mode. BullMQ worker subscribed to `graph-extraction--374f2a69-0192-451a-868f-ad5bd1afd978--cloud`.
- **Job Pickup**: Job became `ACTIVE` at `04:23:51.453Z`.
- **Chunk 0 Extraction**: Gemini API (`gemini-3.5-flash-lite`) was invoked outside the database transaction and successfully returned structured JSON for Chunk 0.
- **Persistence Failure (Attempt 1)**: At `04:24:15.032Z`, `GraphExtractionService.persistChunkExtraction` threw:
  ```
  Transaction API error: Transaction not found. Transaction ID is invalid, refers to an old closed transaction Prisma doesn't have information about anymore, or was obtained before disconnecting.
  ```
- **Retry Backoff**: BullMQ caught the transient failure and scheduled retry attempt 2.
- **Persistence Failure (Attempt 2)**: At `04:24:44.848Z`, the identical transaction error recurred on Chunk 0 persistence.
- **Terminal State**: Job exhausted its retries and transitioned to `failed` at `04:24:46.054Z`.
- **Graceful Termination**: Worker received termination signal and stopped all services cleanly in 439 ms. Zero lingering node worker processes remain.

### 4.2. Forensic Root-Cause Analysis of Persistence Failure
Inspection of `apps/worker/src/modules/graph/services/graph-extraction.service.ts` revealed:
1. **Interactive Transaction on Neon PgBouncer Pooler**:
   `persistChunkExtraction` runs inside `prisma.$transaction(async (tx) => { ... }, { maxWait: 5000, timeout: 15000 })`.
2. **Neon Transaction Invalidation**:
   In Neon PostgreSQL, the pooler endpoint (`ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech`) operates in PgBouncer transaction pooling mode. 
3. **Heartbeat Manager Lock Contention**:
   Simultaneously, `GraphHeartbeatManager` runs on an un-coordinated background interval (`15000ms`), issuing an out-of-band `UPDATE "documents" SET metadata = jsonb_set(...)` while `persistChunkExtraction` holds a row-level lock (`SELECT ... FOR NO KEY UPDATE`) on the same `documents` row.
4. **Transaction Timeout & Disconnect**:
   When the database transaction engine closed the connection or timed out due to lock contention/pooler disconnect, Prisma's transaction client (`tx`) attempted to execute:
   `await tx.$executeRaw\`UPDATE "documents" SET metadata = ...\`` (Line 382), triggering `Transaction API error: Transaction not found`.

---

## 5. Phase C: Graph Persistence Forensic Audit

Direct inspection of Neon PostgreSQL via `PrismaClient`:
- **Entities Persisted**: `0`
- **Mentions Persisted**: `0`
- **Relations Persisted**: `0`
- **Evidence Persisted**: `0`

**Verdict**: Because `persistChunkExtraction` is strictly transactional and atomic, the failure rolled back cleanly. No corrupt, partial, or orphaned graph records were written to the database.

---

## 6. Phase D & E: Graph Retrieval & Three-Way GraphRAG Evaluation

- **Direct Live Graph Retrieval**: Because graph persistence did not commit entities for this document, live graph retrieval on this document returns 0 graph entities.
- **Safe Fallback Handling**: Verified that `RetrievalService` handles empty graph responses gracefully, falling back seamlessly to hybrid vector + keyword search without throwing uncaught exceptions.
- **Offline Graph & Traversal Unit Suites**: Executed existing unit tests covering graph traversal, bounded depth, and context assembly:
  - `entity-resolver.test.ts`: **14 / 14 PASS**
  - `relation-resolver.test.ts`: **12 / 12 PASS**
  - `evidence-lifecycle.test.ts`: **9 / 9 PASS**
  - `graph-traversal.service.test.ts`: **11 / 11 PASS**
  - `context.assembler.graph.test.ts`: **10 / 10 PASS**

---

## 7. Phase F: Grounded Answer & Citation Validation

To evaluate whether the ingested document chunks from Phase 4C.5 can generate accurate, evidence-grounded answers through the generation engine, a live RAG query was executed:

- **Target Query**: `"What organization did the author intern at, and what was their role?"`
- **Retrieval Mode**: `hybrid`
- **LLM Provider**: `gemini` (`gemini-3.5-flash-lite`)
- **Execution**: `RAGService.generateAnswer(workspaceId, { query, retrieval: { mode: 'hybrid', topK: 5 } })`

### Results:
```
Answer:
Based on the provided documents, the author interned at **Skill Nexis** [S1]. Their role was a **Machine Learning & AI Intern** [S1].

Sources Used:
  - Source [S1]: Document 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421, Chunk #0 (Score: 0.0164)
  - Source [S2]: Document 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421, Chunk #1 (Score: 0.0161)
  - Source [S3]: Document 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421, Chunk #2 (Score: 0.0159)
  - Source [S4]: Document 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421, Chunk #3 (Score: 0.0156)
  - Source [S5]: Document 5d738b3c-cd31-4edb-b59d-3d6d4b0c9421, Chunk #4 (Score: 0.0154)

Grounding Evaluation:
  - Status: GROUNDED
  - Citation IDs Valid: true
  - Referenced Citation IDs: ["[S1]"]
  - Unknown Citations: []
```

**Verification Highlights**:
- The model correctly identified `"Skill Nexis"` and `"Machine Learning & AI Intern"` directly from Chunk #0.
- Proper citation bracket `[S1]` was generated and validated by `GroundingService`.
- No hallucinations or unsupported facts were introduced.

---

## 8. Cosine Distance versus Similarity Scoring Audit

A source code audit of vector scoring across `apps/api/src/lib/db.ts` and `apps/api/src/modules/graph/queries/graph-retrieval.sql.ts` confirmed:
1. **Operator Semantics**: The pgvector `<=>` operator computes **cosine distance** where $0 \le \text{distance} \le 2$. Lower values represent closer vector proximity.
2. **Cosine Similarity Formula**: In `db.ts` and `graph-retrieval.sql.ts`, cosine similarity is consistently calculated as:
   $$\text{similarity} = 1 - \text{distance} = 1 - (c.\text{embedding} \iff \text{vector})$$
3. **Ordering Invariant**: All queries enforce `ORDER BY c."embedding" <=> $2::vector ASC`, ensuring highest similarity (lowest distance) chunks are consistently returned first.
4. **Conclusion**: Distance and similarity are correctly computed and never inverted or mislabeled.

---

## 9. Workspace Isolation & Safety Integrity

- **Workspace Scoping**: Worker execution was strictly scoped to `374f2a69-0192-451a-868f-ad5bd1afd978`.
- **Zero Cross-Workspace Exposure**: No foreign jobs were touched, no foreign documents accessed.
- **Secrets & Credentials**: Zero database connection strings, passwords, or Gemini API keys were logged.
- **Process Cleanup**: Zero running background workers remain.

---

## 10. Existing Test Suite Execution Summary

| Test Suite | Tests Passed | Status | Focus Area |
|---|---|---|---|
| `entity-resolver.test.ts` | 14 / 14 | **PASS** | Canonical entity resolution, alias mapping |
| `relation-resolver.test.ts` | 12 / 12 | **PASS** | Edge validation, endpoint resolution, confidence gating |
| `evidence-lifecycle.test.ts` | 9 / 9 | **PASS** | Evidence linking, chunk association |
| `graph-traversal.service.test.ts` | 11 / 11 | **PASS** | Multi-hop traversal, cycle prevention, bounded depth |
| `context.assembler.graph.test.ts` | 10 / 10 | **PASS** | Token budgeting, hybrid graph context merging |
| `rag-graph-grounding.test.ts` | 6 / 6 | **PASS** | Grounded answer generation, citation integrity |
| `graph-context.test.ts` | 15 / 15 | **PASS** | Conversational graph context & focus entities |
| `conversation-rag.graph.test.ts` | 2 / 2 | **PASS** | SSE streaming with graphrag retrieval mode |
| **Total** | **79 / 79** | **PASS** | **100% Component Test Success Rate** |

---

## 11. Identified Defects & Remediation Plan

### Defect 1: Prisma Interactive Transaction Invalidation on Neon Pooler
- **Symptom**: `Transaction API error: Transaction not found...` during `persistChunkExtraction`.
- **Root Cause**:
  1. `apps/worker` connects to Neon via `DATABASE_URL` which uses the connection pooler endpoint (`-pooler`).
  2. Neon connection pooling (PgBouncer) does not reliably maintain long-lived interactive transactions across multi-statement Prisma raw queries and advisory locks.
  3. `GraphHeartbeatManager` concurrently updates the `documents` row from an outside transaction while `persistChunkExtraction` is mid-transaction holding a row-level lock.
- **Required Remediation (Phase 4C.7)**:
  1. Use direct database connection (`DIRECT_URL`) or session mode for Prisma transactions in worker.
  2. Pause/suspend `GraphHeartbeatManager` during active chunk database commit, or coordinate heartbeat renewals with the active transaction client.
  3. Increase Prisma transaction timeout and maxWait for chunk persistence.
  4. Fix table name in `GraphReconciliationService` from `FROM "chunks"` to `FROM "document_chunks"`.

---

## 12. Conclusion & Authoritative Verdict

In accordance with the failure policy, execution was stopped immediately upon job failure, preserving all forensic evidence and leaving zero background processes running. RAG generation and citation grounding on the ingested document chunks were verified to be functional and fully grounded.

**FINAL AUTHORITATIVE VERDICT**:  
`GRAPH PIPELINE PARTIALLY VERIFIED — REMEDIATION REQUIRED`
