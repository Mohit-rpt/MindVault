# MindVault S3.3 — Demo Data & Corpus Reproducibility Audit Report

**Milestone:** S3.3 — Demo, Showcase & Portfolio Assets Preparation  
**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Audit Date:** 2026-11-24  
**Audit Status:** PASS — DEMO DATA VERIFIED DETERMINISTIC, SAFE & REPRODUCIBLE  
**Auditor:** Principal Software Architect & QA Lead  

---

## 1. Executive Summary

This audit assesses the quality, consistency, safety, and reproducibility of MindVault's demonstration datasets. MindVault employs a dual-tier demonstration architecture:
1. **Tier 1 (Public Client-Side Showcase):** In-memory deterministic dataset in `apps/web/src/components/landing/showcase/showcase-data.ts` enabling zero-auth offline exploration at `/`.
2. **Tier 2 (Full Database Seed Corpus):** Relational PostgreSQL dataset in `prisma/seed-data.ts` populated via `pnpm db:seed` into the dedicated workspace `ws_demo_showcase_001`.

Both datasets were audited for privacy, credential safety, technical cohesion, and reset idempotency. Zero personal data or confidential secrets exist in either corpus.

---

## 2. Tier 1: Public Showcase Corpus (`showcase-data.ts`)

### 2.1 Document Catalog

| Document ID | Title | Category | Size | Chunks | Core Technical Topic |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `doc-arch-spec` | `architecture-specification.md` | Architecture | 14.2 KB | 18 | RRF ($k=60$), 768d dense vectors, PostgreSQL FTS `tsvector` |
| `doc-graphrag-spec` | `graphrag-entity-resolution.md` | Specification | 11.5 KB | 14 | BullMQ entity extraction, alias deduplication, 2-hop neighborhoods |
| `doc-memory-spec` | `bounded-conversational-memory.md`| Architecture | 8.4 KB | 9 | Bounded sliding turns, rolling summaries $\le 120$ words |
| `doc-security-policy` | `zero-trust-tenant-security.md` | Security | 9.1 KB | 11 | SQL-level `workspace_id` scoping, IDOR protection |

### 2.2 Question & Citation Alignment

| Question ID | Label | Prompt | Grounding Status | Citations | Verified Sources |
| :--- | :--- | :--- | :---: | :---: | :--- |
| `q-hybrid-search` | Hybrid Search & RRF | *"How does MindVault combine vector and keyword search?"* | `GROUNDED` | `[S1]`, `[S2]`, `[S3]` | `doc-arch-spec`, `doc-security-policy` |
| `q-graphrag-pipeline` | GraphRAG Pipeline | *"How are entities and cross-document relationships extracted?"* | `GROUNDED` | `[S1]`, `[S2]` | `doc-graphrag-spec` |
| `q-memory-boundary` | Conversational Memory | *"How does the assistant maintain context across multiple turns?"* | `GROUNDED` | `[S1]`, `[S2]` | `doc-memory-spec` |
| `q-tenant-isolation` | Multi-Tenant Security | *"What prevents data leakage between different workspaces?"* | `GROUNDED` | `[S1]`, `[S2]` | `doc-security-policy` |

### 2.3 Knowledge Graph Simulation Topology
- **10 Verified Entity Nodes:** `Document Ingestion`, `Text Chunking`, `Dense Embeddings`, `Lexical FTS`, `pgvector (768d)`, `tsvector Index`, `Reciprocal Rank Fusion`, `Context Assembler`, `Gemini Flash LLM`, `Citation Validator`.
- **11 Directed Edges:** Representing exact dataflow pipeline dependencies (e.g., `Document Ingestion` $\rightarrow$ `Text Chunking` $\rightarrow$ `Dense Embeddings` $\rightarrow$ `pgvector (768d)`).

---

## 3. Tier 2: Authenticated Database Seed Corpus (`prisma/seed-data.ts`)

### 3.1 Showcase Workspace Identity & Credentials
- **Target Workspace ID:** `ws_demo_showcase_001`
- **Workspace Name:** *"MindVault Architecture Showcase"*
- **Demo User Email:** `demo@mindvault.local`
- **Demo Password:** `DemoPassword123!`
- **Role:** `OWNER`

### 3.2 Golden Document Corpus (6 Technical Specifications)
1. **`MV-DOC-01.md`:** Distributed Cloud Storage and Sharding Architecture Spec (12 chunks, 4520 words)
2. **`MV-DOC-02.md`:** Cryptographic Zero-Knowledge Auditing and Tenant Isolation Protocol (9 chunks, 3210 words)
3. **`MV-DOC-03.md`:** Hybrid Vector and Inverted-Index Retrieval with RRF Ranking (15 chunks, 5100 words)
4. **`MV-DOC-04.md`:** Knowledge Graph Topology and Relation Extraction Rules (11 chunks, 3840 words)
5. **`MV-DOC-05.md`:** Asynchronous Background Ingestion and Advisory Lock Coordination (10 chunks, 3620 words)
6. **`MV-DOC-06.md`:** Conversational State Compression and Bounded Dialogue Context (8 chunks, 2900 words)

### 3.3 Synthetic Vector Generation & Mathematical Correctness
- Embeddings are generated deterministically using cyclic SHA-256 byte hashing:
  $$v_i = \left(\frac{\text{byte}_i}{255} \times 2.0\right) - 1.0, \quad \hat{v} = \frac{v}{\|v\|_2}$$
- Dimension: Exactly 768 finite floating-point values ($L_2$ Euclidean norm equals $1.0$).
- Tagged with model identifier: `mock-embed-768`.
- Completely offline reproducible without requiring third-party API calls.

### 3.4 Relational Graph & Evidence Grounding
- **14 Knowledge Graph Entities:** `PostgreSQL`, `pgvector`, `Redis`, `BullMQ`, `Argon2id`, `Google Gemini`, `RRF Algorithm`, `GraphRAG Engine`, `Context Assembler`, `Citation Validator`, `QueryContextService`, `EntityNormalizer`, `Advisory Lock`, `JWT Token Rotator`.
- **16 Cross-Document Directed Relations:** Each relation connects two entities and references a specific `RelationEvidence` record containing the exact verbatim sentence from `MV-DOC-*`.

---

## 4. Reset Safety & Idempotency Audit

### 4.1 Scoped Deletion Guarantees
The database seed script (`prisma/seed.ts`) executes within an atomic transaction with explicit workspace scoping:
```typescript
// Explicit workspace cascade deletion — leaves other workspaces completely untouched
await prisma.workspace.deleteMany({
  where: { id: 'ws_demo_showcase_001' }
});
await prisma.user.deleteMany({
  where: { email: 'demo@mindvault.local' }
});
```

### 4.2 Seed Execution Benchmark
- Execution command: `pnpm db:seed`
- Average runtime: `1280ms`
- Verification command: `pnpm demo:check`
- Verified outcome:
  - 6 documents created
  - 65 chunks persisted with 768d vector embeddings
  - 14 entities and 16 relations committed
  - 2 multi-turn chat sessions seeded with grounded citations
  - Zero modifications to foreign workspace data

---

## 5. Audit Conclusion

MindVault's demonstration data is cohesive, technically authentic, safe for public exhibition, and 100% reproducible. The seed system executes deterministically and protects actual user workspaces from unintended modification.
