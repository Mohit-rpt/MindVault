# MindVault S3.3 — Demonstration Walkthrough Scenarios

**Milestone:** S3.3 — Demo, Showcase & Portfolio Assets Preparation  
**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Target Audiences:** Technical Recruiters, Engineering Hiring Managers, Solution Architects, AI Engineers  
**Design Theme:** Warm Cream (`#F7F5F0`) & Dark Graphite (`#171816`)  
**Deliverable Document:** `docs/s3/S3_3_DEMO_SCENARIO.md`  

---

## 1. Executive Demonstration Philosophy

MindVault solves the four critical failure modes of enterprise document AI:
1. **Hallucination:** Solved via **Fail-Closed Bracketed Citations (`[S1]`, `[S2]`)** strictly validated against retrieved source chunks.
2. **Retrieval Skew:** Solved via **Three-Way Reciprocal Rank Fusion ($k=60$)** combining dense 768-dimensional `pgvector` embeddings with PostgreSQL Full-Text Search.
3. **Disconnected Insights:** Solved via **Relational GraphRAG** extracting entities and directed relations with verbatim supporting evidence.
4. **Multi-Tenant Leakage:** Solved via **Cryptographic Workspace Scoping** enforced directly in SQL query predicates (`WHERE workspaceId = $1`).

This document provides two calibrated presentation narratives:
- **Track 1 (60–90 Seconds):** Rapid Portfolio Walkthrough for recruiters and hiring managers.
- **Track 2 (3–5 Minutes):** Comprehensive Technical Walkthrough for architecture evaluations and interviews.

---

## 2. Track 1: Rapid 60–90 Second Portfolio Walkthrough

> **Goal:** Prove technical depth, UX polish, and grounded AI capabilities within 90 seconds without requiring terminal commands or cloud credentials.

```
00:00 ─── 00:20 : Product Positioning & Warm Cream Aesthetic
00:20 ─── 00:45 : Interactive Showcase — Grounded Chat & Citations
00:45 ─── 01:10 : Verbatim Chunk Provenance & Knowledge Graph
01:10 ─── 01:30 : Architecture Credibility & 100% Test Rigor
```

### Scene 1: First Impression & Problem Statement (00:00 – 00:20)
- **Action:** Open `http://localhost:5173/` in a clean browser window.
- **Visual:** The Public Landing Page loads instantly in the **Warm Cream** palette (`#F7F5F0`).
- **Narrative Script:**  
  > *"Most AI document tools are simple wrappers around LLMs that hallucinate and lose cross-document relationships. MindVault is an AI-powered personal knowledge operating system designed for intellectual honesty. It pairs dense pgvector embeddings with PostgreSQL full-text search and a relational knowledge graph, ensuring every answer is backed by verifiable citations."*
- **Interaction:** Toggle the theme switcher in the top navigation bar to **Dark Graphite** (`#171816`) and back to Warm Cream to demonstrate the editorial design system.

### Scene 2: Zero-Auth Interactive Showcase (00:20 – 00:45)
- **Action:** Scroll to the **Interactive Product Showcase** window labeled *"showcase-workspace / interactive-preview"*.
- **Visual:** Notice the prominent badge: `Interactive Preview • 0 API Calls`.
- **Interaction:** In the **Chat Preview** tab, click the sample prompt chip:  
  **"Hybrid Search & RRF"** (*"How does MindVault combine vector and keyword search?"*).
- **Outcome:** The assistant streams a grounded synthesis in real-time, citing `[S1]`, `[S2]`, and `[S3]` with an active emerald `GROUNDED` status badge.
- **Narrative Script:**  
  > *"Visitors can test MindVault's core experience right here without logging in or using an API key. Notice how every claim produces bracketed citation chips that link directly to specific source document chunks."*

### Scene 3: Verbatim Evidence & Knowledge Graph (00:45 – 01:10)
- **Action:** Click citation chip `[S1]` or switch to the **Source Documents** tab.
- **Visual:** The chunk inspector slides over, highlighting `architecture-specification.md` with relevance score `0.94`, heading path, token count, and the exact verbatim sentence that justified the answer.
- **Action:** Switch to the **Knowledge Graph** tab.
- **Visual:** An interactive HTML5 canvas renders 10 entity nodes and 11 relation edges.
- **Interaction:** Drag a node (e.g., `pgvector (768d)` or `Reciprocal Rank Fusion`). Click the node to inspect its degree, category, and connected pipeline dependencies.
- **Narrative Script:**  
  > *"Unlike flat RAG that isolates chunks, MindVault extracts domain entities and relationships with verbatim text evidence, resolving multi-hop connections across documents."*

### Scene 4: Engineering Rigor & Authenticated App (01:10 – 01:30)
- **Action:** Click **"Launch Vault"** in the navigation header to show the authenticated gateway (`/login`), or mention the pre-seeded account `demo@mindvault.local`.
- **Narrative Script:**  
  > *"Under the hood, MindVault runs a decoupled monorepo: React 18 frontend, Express API gateway, asynchronous BullMQ workers on Redis, and PostgreSQL with pgvector. The entire codebase is strictly typed with 929 automated tests passing at a 100% pass rate."*

---

## 3. Track 2: Comprehensive 3–5 Minute Technical Walkthrough

> **Goal:** Deep-dive into architecture, worker pipelines, retrieval fusion, and security isolation for technical reviewers and system architects.

### Act 1: Monorepo Architecture & Public Entry (Minute 1)
- **View:** `http://localhost:5173/`
- **Walkthrough Points:**
  - Decoupled monorepo: `apps/web` (React 18 + Vite), `apps/api` (Express), `apps/worker` (BullMQ), and `packages/shared`.
  - Frontend optimization: Rollup vendor manual chunking isolating `lucide-react`, maintaining all chunk sizes under 500 kB with zero Vite warnings.
  - Native browser History API routing supporting `/`, `/login`, `/register`, `/chat`, `/documents`, `/search`, and `/graph`.

### Act 2: Document Ingestion & Background Worker Pipeline (Minute 2)
- **View:** Sign in as `demo@mindvault.local` $\rightarrow$ Navigate to **Document Library** (`/documents`).
- **Walkthrough Points:**
  - Multi-format ingestion: PDF (`pdf-parse`), DOCX (`mammoth`), Markdown, and plain text.
  - Security validation: Magic byte inspection prevents spoofed MIME types; files stored outside web roots using UUID keys with strict path traversal defenses.
  - Background processing: Express dispatches upload jobs to BullMQ queues on Redis.
  - Heading-aware chunking: Chunks preserve breadcrumb headers (e.g., `Storage Architecture > Sharding Rules`) so context is retained even in deep sub-clauses.
  - Monotonic worker fencing: PostgreSQL advisory locks prevent duplicate concurrent extractions.

### Act 3: Three-Way Hybrid Search with Reciprocal Rank Fusion (Minute 3)
- **View:** Navigate to **Knowledge Retrieval** (`/search`).
- **Demonstration Query:** `Reciprocal Rank Fusion k=60`
- **Walkthrough Points:**
  - Parallel execution: Vector search computes cosine similarity over 768-dimensional dense vectors in `pgvector` HNSW indexes; lexical search queries PostgreSQL `tsvector` using `ts_rank_cd`.
  - Score fusion formula:
    $$RRF\_Score(d) = \sum_{m \in M} \frac{1}{k + r_m(d)} \quad (k=60)$$
  - Why $k=60$: Standardized smoothing constant prevents high-scoring outliers in one channel from dominating the fused result set.
  - Stable sorting: Implements locale-independent UTF-16 code-point tie-breaking for deterministic results across platforms.

### Act 4: Generative RAG, Fail-Closed Citations & Conversational Memory (Minute 4)
- **View:** Navigate to **AI Assistant** (`/chat`).
- **Demonstration Query:** *"How does MindVault handle prompt injection and multi-tenant isolation?"*
- **Walkthrough Points:**
  - Prompt injection containment: Retrieved chunks are encapsulated in strict structural delimiters:
    ```
    === BEGIN UNTRUSTED RETRIEVED CONTEXT ===
    ...
    === END UNTRUSTED RETRIEVED CONTEXT ===
    ```
  - Fail-closed bracketed citations: The LLM emits `[S1]`, `[S2]`; the citation validator inspects returned text against chunk IDs. If citations are hallucinated, the status flips to `CITATION_INVALID`.
  - Bounded conversational memory: Dual-tier buffer retains recent turns while compressing older conversation into rolling summaries ($\le 120$ words). `QueryContextService` resolves pronouns, ellipticals, and demonstratives.
  - Disconnect abort propagation: Closing the client connection propagates `AbortController` signals to immediately terminate active database and LLM streams.

### Act 5: Relational Knowledge Graph (GraphRAG) & Tenant Security (Minute 5)
- **View:** Navigate to **Knowledge Graph Explorer** (`/graph`).
- **Walkthrough Points:**
  - Entity extraction: Technologies and concepts are normalized via `EntityNormalizer` (case-folding, acronym deduplication).
  - Verbatim text evidence: Every edge in the graph links to a `RelationEvidence` record containing the exact sentence from the source document.
  - Recursive SQL traversal: Multi-hop graph discovery uses recursive PostgreSQL CTEs with cycle detection and a 2500ms safety timeout (`GRAPH_TIMEOUT_MS=2500`).
  - Strict tenant isolation: Every query enforces `WHERE workspaceId = $1`. Cross-tenant requests return uniform `404 Not Found` responses to eliminate resource ID enumeration.

---

## 4. Grounded Demo Questions & Expected Behavior

| # | Question Type | Exact Prompt Text | Expected System Response & Grounding Behavior |
| :-: | :--- | :--- | :--- |
| **Q1** | **Direct Factual** | *"How does MindVault combine vector and keyword search?"* | Cites `MV-DOC-03` / `architecture-specification.md` (`[S1]`, `[S2]`). Explains pgvector cosine distance, tsvector lexical search, and RRF with $k=60$. Status: `GROUNDED`. |
| **Q2** | **Cross-Document Relationship** | *"What is the connection between the ingestion worker and the knowledge graph?"* | Cites `MV-DOC-04` and `MV-DOC-05`. Explains that BullMQ background workers extract entities and relations during ingestion and commit them to PostgreSQL with advisory locks. Status: `GROUNDED`. |
| **Q3** | **Security & Isolation** | *"How is workspace tenant isolation enforced?"* | Cites `MV-DOC-02` / `zero-trust-tenant-security.md`. Explains SQL-level `WHERE workspaceId = $1` parameter binding and uniform 404 anti-enumeration responses. Status: `GROUNDED`. |
| **Q4** | **Conversational Follow-Up** | *"What are its primary benefits?"* (after Q1) | Resolves elliptical pronoun "its" to "Reciprocal Rank Fusion". Answers that RRF prevents single-channel retrieval skew without requiring score re-calibration. Status: `GROUNDED`. |
| **Q5** | **Out-of-Scope Refusal** | *"What is the average orbital velocity of Jupiter's moon Europa?"* | **Polite Refusal:** *"I cannot find information about Jupiter's moon Europa in your workspace documents. I only provide answers grounded in your verified knowledge vault."* Citations: None. Status: `INSUFFICIENT_EVIDENCE`. |

---

## 5. Live Demonstration Recovery Procedures

| Symptom / Failure Mode | Root Cause | Immediate Remediation Action |
| :--- | :--- | :--- |
| **Browser shows connection error on port 5173** | Vite dev server not running | Run `pnpm dev:web` in terminal. |
| **Showcase workspace shows 0 documents** | Seed data not applied to database | Run `pnpm db:seed` (takes ~1300ms). |
| **Database connection refused on port 5433** | Docker Desktop or container offline | Run `pnpm docker:up`, then verify with `pnpm demo:check`. |
| **Live generation fails with API key error** | `GEMINI_API_KEY` missing or invalid | Switch to **Offline Showcase Mode** (at `/`) or deterministic mock provider (`LLM_PROVIDER=mock`). |
| **Stale shared package build error** | Shared package bundle out of sync | Run `pnpm --filter @mindvault/shared build`. |
