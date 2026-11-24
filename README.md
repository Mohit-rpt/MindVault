# MindVault

> **AI-Powered Personal Knowledge Operating System**  
> _Transform disconnected documents, technical specifications, and research into an interconnected, evidence-grounded intelligence platform._

---

## 1. Project Overview

MindVault is not a generic chatbot wrapper over uploaded files. It is an **AI-powered personal knowledge operating system** built with TypeScript, React, Node.js, PostgreSQL (`pgvector`), and Redis. It ingests multi-format technical documents, normalizes and embeds them with structural heading awareness, fuses semantic vector and full-text keyword retrieval using **Three-Way Reciprocal Rank Fusion ($k=60$)**, and constructs a verifiable **Knowledge Graph (GraphRAG)** with verbatim textual evidence.

Every synthesized answer is deterministically validated against retrieved source chunks to ensure **intellectual honesty, verifiable citation provenance, and zero hallucinated sources**.

```
┌─────────────────────────────────────────────────────────────────────────────────────────┐
│                                   CORE CAPABILITIES                                     │
├───────────────────────┬─────────────────────────────────────────────────────────────────┤
│ Public Showcase & Web │ Modern landing page & zero-auth interactive showcase at /       │
│ Editorial Design      │ Warm Cream (#F7F5F0) & Dark Graphite (#171816) theme system     │
│ Multi-Format Pipeline │ Ingests PDF, DOCX, TXT, MD asynchronously via BullMQ workers    │
│ Hybrid Ranking & RRF  │ 3-way Reciprocal Rank Fusion: pgvector (768d) + FTS + Graph     │
│ Relational GraphRAG   │ Recursive SQL traversal across entities, relations & evidence   │
│ Grounding & Citations │ Fail-closed bracketed citations ([S1], [S2]) verified in chunks │
│ Bounded Chat Memory   │ Dual-tier memory (sliding turn window + rolling summaries)       │
│ Native Gemini AI      │ Cloud Google Gemini (Flash generation + 768d Matryoshka embed)   │
│ Tenant Isolation      │ Cryptographic workspace scoping enforced at the SQL query level │
│ Tested & Verified     │ 929 tests passing across 78 test files (100% pass rate)         │
└───────────────────────┴─────────────────────────────────────────────────────────────────┘
```

---

## 2. What's New in Stage 3

Stage 3 transformed MindVault from an engineering-grade backend and dashboard into a portfolio-ready, release-grade product:

- **Public Landing Page (`/`):** A polished, minimalist front door welcoming visitors with interactive feature highlights, live architecture callouts, and direct entry into the showcase or authenticated application.
- **Interactive Product Showcase (`ProductShowcase`):** An in-browser, zero-credential interactive preview demonstrating the real product capabilities:
  - **Showcase Chat:** Live streaming question answering with bracketed citation chips (`[S1]`, `[S2]`) and grounding status badges.
  - **Showcase Sources:** Verbatim retrieved text chunk inspector displaying similarity scores, heading paths, and token counts.
  - **Showcase Graph:** Interactive HTML5 canvas rendering knowledge graph entity nodes, relation edges, and verbatim text evidence.
- **Warm Cream & Dark Graphite Theme System:** A sophisticated design system featuring an ambient warm cream palette (`#F7F5F0`) paired with dark graphite (`#171816`), subtle borders, refined typography, and an instantaneous theme switcher.
- **Production Build Optimization:** Eliminated Vite bundle size warnings via Rollup manual chunking (isolating `lucide-react` into a dedicated vendor chunk), bringing all JavaScript assets under 500 kB (app chunk: 437 kB, vendor chunk: 358 kB).
- **Repository Hygiene & Historical Archiving:** 109 historical development and audit reports relocated into a structured archive (`docs/archive/`) with zero file deletions and 100% Git lineage preservation, creating a clean root directory for open-source presentation.

---

## 3. Key Features

- **Public Marketing & Interactive Demo:** Experience grounded retrieval and graph visualization immediately at `/` without setting up external API keys or creating an account.
- **Asynchronous Ingestion Pipeline:** Offloads heavy document parsing and embedding generation to background BullMQ workers with advisory locking, idempotency guarantees, and monotonic worker fencing.
- **Three-Way Hybrid Search ($k=60$):** Combines 768-dimensional dense vector embeddings (`pgvector` cosine distance) and PostgreSQL full-text search (`tsvector` with `ts_rank_cd`), augmented with entity neighborhood context.
- **GraphRAG Traversal Engine:** Extracts domain entities (technologies, concepts) and directed relationships with verbatim supporting text snippets. Resolves multi-hop dependencies across document boundaries with cycle detection and a 2500ms safety timeout.
- **Fail-Closed Citation Verification:** Analyzes generated LLM output for bracketed citation tags (`[S1]`, `[S2]`), validating each citation against retrieved chunk IDs. Accurately flags outputs as `GROUNDED`, `PARTIALLY_GROUNDED`, `INSUFFICIENT_EVIDENCE`, or `CITATION_INVALID`.
- **Bounded Conversational Memory:** Preserves multi-turn conversational context using a dual-tier architecture: recent conversational turns stay in an active window, while older context is compressed into rolling summaries ($\le 120$ words). Resolves pronouns, ellipticals, and demonstratives via `QueryContextService`.
- **Zero-Trust Multi-Tenancy:** Horizontal workspace isolation enforced directly in SQL predicates (`WHERE c."workspaceId" = $1`), preventing cross-tenant data leakage or IDOR vulnerabilities.
- **Reproducible Demo & Preflight System:** Includes a deterministic database seed system (`pnpm db:seed`), a zero-dependency preflight diagnostic CLI (`pnpm demo:check`), and a comprehensive [Presenter Walkthrough Guide](docs/DEMO_WALKTHROUGH.md).

---

## 4. Architecture Overview

MindVault follows a clean monorepo architecture separating the user interface, API gateway, background workers, and persistent data engines.

```mermaid
flowchart TD
    subgraph Client ["Client Layer (apps/web)"]
        Landing["Public Landing Page & Showcase (/)"]
        AuthApp["Authenticated Workspace App (/chat, /documents, /search, /graph)"]
        ThemeContext["Warm Cream / Dark Graphite Theme Engine"]
    end

    subgraph API ["API Gateway Layer (apps/api - Port 4000)"]
        AuthMid["Auth & RBAC Middleware"]
        DocRoutes["Document Routes"]
        RetRoutes["Retrieval Routes"]
        RAGRoutes["RAG & SSE Stream Routes"]
        ConvRoutes["Conversation Routes"]
        GraphRoutes["Knowledge Graph Routes"]
    end

    subgraph Core ["Intelligence & Orchestration (packages/shared)"]
        RRF["3-Way Hybrid Fusion (RRF k=60)"]
        GraphRAG["GraphRAG Traversal Engine"]
        ContextAssm["Context Assembler (75/25 Budget)"]
        CitationVal["Bracketed Citation Validator"]
    end

    subgraph WorkerLayer ["Async Background Worker (apps/worker)"]
        IngestWorker["Ingestion Pipeline (PDF/DOCX/TXT/MD)"]
        GraphWorker["Graph Extraction Worker (Advisory Locks)"]
        Reconcile["Graph Reconciliation Service"]
    end

    subgraph Storage ["Infrastructure & Persistence"]
        Postgres[("PostgreSQL 16 + pgvector (Port 5433)")]
        RedisDB[("Redis 7 Queues & Cache (Port 6379)")]
        DiskStorage[("Physical File Storage")]
    end

    subgraph Providers ["AI Provider Adapters"]
        GeminiCloud["Google Gemini API (gemini-2.5-flash / gemini-embedding-2)"]
        MockProvider["Deterministic Mock Provider (Offline / Tests)"]
    end

    Landing --> AuthApp
    AuthApp --> AuthMid
    AuthMid --> DocRoutes & RetRoutes & RAGRoutes & ConvRoutes & GraphRoutes
    DocRoutes --> RedisDB
    DocRoutes --> DiskStorage
    RedisDB --> IngestWorker & GraphWorker
    IngestWorker --> DiskStorage & Postgres
    GraphWorker --> Postgres
    RetRoutes & RAGRoutes & ConvRoutes --> RRF & GraphRAG
    RRF & GraphRAG --> ContextAssm
    ContextAssm --> Providers
    Providers --> CitationVal
    CitationVal --> AuthApp
    RRF --> Postgres
    GraphRAG --> Postgres
```

### Communication Flow

1. **Public Showcase:** Visitors navigate to `/` where `ProductShowcase.tsx` serves realistic interactive data directly from client memory without requiring active database connections or API keys.
2. **Document Ingestion:** Authenticated clients upload documents to `/api/documents/upload`. The API verifies magic bytes, computes a SHA-256 checksum, saves the file to disk storage, creates a database record, and dispatches a job to BullMQ. The worker extracts text, chunks content with heading awareness, generates 768d embeddings, extracts graph entities, and commits assets to PostgreSQL.
3. **Retrieval & RAG:** When querying `/api/rag/stream` or `/api/conversations/:id/messages/stream`, `QueryContextService` resolves conversational references, executes parallel vector and keyword queries, traverses the knowledge graph, and fuses candidate chunks using Reciprocal Rank Fusion ($k=60$).
4. **Synthesis & Grounding:** `ContextAssembler` allocates tokens (75% narrative floor, 25% graph ceiling), packages context within strict delimiters (`=== BEGIN UNTRUSTED RETRIEVED CONTEXT ===`), and streams tokens to the client via Server-Sent Events (SSE). The citation validator checks citations before finalizing the stream.

---

## 5. Technology Stack

| Layer                        | Technologies                                                 | Purpose                                                               |
| :--------------------------- | :----------------------------------------------------------- | :-------------------------------------------------------------------- |
| **Frontend Web**             | React 18, TypeScript, Vite, Tailwind CSS, Lucide Icons       | Responsive dashboard with Warm Cream and Dark Graphite themes         |
| **Frontend Optimization**   | Rollup Code-Splitting, Manual Chunking (`lucide-react`)      | Optimized bundles $< 500\text{ kB}$ with zero build chunk warnings    |
| **Backend API Gateway**      | Node.js, Express, TypeScript (Strict Mode), Zod              | Validated REST and SSE streaming endpoints                            |
| **Background Worker**        | Node.js, TypeScript, BullMQ 6.6, ioredis 6.0                 | Reliable asynchronous ingestion, graph extraction, and reconciliation |
| **Database & Vector Engine** | PostgreSQL 16, pgvector extension (`v0.8.7`), Prisma 6.2     | Relational schema, 768d dense vector HNSW cosine index, FTS GIN index |
| **Cache & Task Queues**      | Redis 7 (Alpine)                                             | Session storage, rate limiting, and BullMQ task queues                |
| **Primary AI Provider**      | Google Gemini SDK (`@google/genai`)                          | `gemini-2.5-flash` generation, `gemini-embedding-2` (768d Matryoshka) |
| **Document Extractors**      | `pdf-parse` v2, `mammoth` (DOCX), native text/markdown       | Multi-format text and structure extraction                            |
| **Authentication & Crypto**  | Argon2id (`argon2` v0.41), HMAC-SHA256 JWT, HttpOnly Cookies | Zero-trust session management and token rotation                      |
| **Monorepo & Tooling**       | pnpm Workspaces, Vitest, ESLint, Prettier, Docker Compose    | Code quality, typecheck, linting, and containerization                |

---

## 6. Repository Structure

```
mindvault/
├── apps/
│   ├── web/                     # React 18 + TypeScript + Vite frontend application
│   │   └── src/
│   │       ├── components/
│   │       │   ├── landing/     # Public Landing Page & Interactive Showcase components
│   │       │   ├── auth/        # Login and registration forms
│   │       │   ├── chat/        # Conversational RAG assistant interface
│   │       │   ├── documents/   # Document library and upload drawers
│   │       │   ├── graph/       # HTML5 Canvas knowledge graph explorer
│   │       │   └── search/      # Deep Vault hybrid search view
│   │       ├── contexts/        # ThemeContext (Warm Cream / Dark Graphite) & AuthContext
│   │       └── App.tsx          # Native client-side routing & view switcher
│   ├── api/                     # Express + TypeScript core API gateway (Port 4000)
│   └── worker/                  # BullMQ background job processing service
├── packages/
│   ├── shared/                  # Common TypeScript interfaces, DTOs, and schemas
│   └── config/                  # Shared tsconfig, ESLint, and Prettier configurations
├── prisma/
│   ├── schema.prisma            # Authoritative database schema definitions
│   ├── migrations/              # Tracked PostgreSQL migration history
│   ├── seed-data.ts             # Deterministic showcase workspace corpus & assets
│   └── seed.ts                  # Idempotent database seed execution script
├── infrastructure/
│   ├── docker/                  # Database container init scripts
│   └── storage/documents/       # Physical storage directory for uploaded files
├── evaluation/
│   ├── corpus/                  # Authoritative evaluation technical corpus (MV-DOC-*.md)
│   └── harness/                 # Benchmark harnesses and quantitative test runners
├── scripts/
│   ├── verify-demo-environment.ts # Zero-dependency preflight service readiness CLI
│   └── start-local-worker.ps1   # Local background worker orchestrator
├── tests/                       # Monorepo unit, integration, and showcase test suites
├── docs/                        # Active architectural guides, deployment docs, and ADRs
│   ├── archive/                 # 109 historical audit, milestone, and planning reports
│   │   ├── audits/              # Architectural, security, and verification audits
│   │   ├── milestones/          # Milestone execution, completion, and commit reports
│   │   └── legacy-plans/        # Historical engineering blueprints and migration plans
│   ├── s2-2/                    # Stage 2.2 Live Gemini verification reports
│   └── s3/                      # Stage 3 Release readiness and polish deliverables
├── docker-compose.yml           # PostgreSQL (pgvector) and Redis container definitions
├── .env.example                 # Environment configuration template
├── package.json                 # Monorepo root workspace configuration
└── README.md                    # Project documentation
```

---

## 7. Quick Start & Demonstration Setup

Follow this sequence to set up MindVault in your local environment.

### Prerequisites

- **Node.js:** `v20.x` or `v22.x` LTS (`node -v`)
- **pnpm:** `v9.x`, `v10.x`, or `v12.x` (`npm install -g pnpm`)
- **Docker & Docker Compose:** Docker v24+ / Compose v2+
- **Git:** `v2.40+`

### Step 1: Clone and Install Dependencies

```bash
git clone https://github.com/Mohit-rpt/MindVault.git
cd MindVault
pnpm install
```

### Step 2: Configure Environment Variables

```bash
# On Linux / macOS:
cp .env.example .env

# On Windows PowerShell:
Copy-Item .env.example .env
```

_Database Connection:_ In local development, Docker maps PostgreSQL to port `5433` (preventing conflicts with system PostgreSQL on 5432). Configure `DATABASE_URL` in `.env`:

```ini
DATABASE_URL="postgresql://mindvault:mindvault_dev_password@localhost:5433/mindvault?schema=public"
```

### Step 3: Start Infrastructure Containers

```bash
pnpm docker:up
```

_Expected output:_ Containers `mindvault-postgres` (port 5433) and `mindvault-redis` (port 6379) are healthy.

### Step 4: Run Database Migrations

```bash
pnpm db:generate
pnpm db:migrate
```

_Expected output:_ `All migrations have been successfully applied.`

### Step 5: Seed the Showcase Workspace

Populate the database with the deterministic technical corpus (6 documents, unit vectors, 14 entities, 16 relations, and 2 chat sessions):

```bash
pnpm db:seed
```

_Expected output:_ `Showcase Workspace initialization completed successfully in ~1300ms.`

### Step 6: Verify Environment Readiness (Preflight CLI)

Run the automated preflight diagnostic utility:

```bash
pnpm demo:check
```

_Expected output:_

```
========================================================================
MindVault — Preflight Environment & Service Verification
========================================================================

[1. REQUIRED INFRASTRUCTURE]
  [ PASS ] PostgreSQL Database (latency < 300ms)
  [ PASS ] pgvector Extension (pgvector v0.8.7 active)
  [ PASS ] Redis Cache & Queue (responded to PING)

[2. AI PROVIDER READINESS]
  [ PASS ] Gemini Provider (API key valid and endpoint reachable)

[3. DEMO SEED DATA]
  [ PASS ] Showcase Workspace Seed (ws_demo_showcase_001 initialized)

========================================================================
RESULT: ENVIRONMENT FULLY READY (Exit Code: 0)
========================================================================
```

### Step 7: Start Development Services

Launch the frontend and services:

```bash
# Terminal 1 — React Web Frontend (Port 5173)
pnpm dev:web

# Terminal 2 — Backend Express API (Port 4000)
pnpm dev:api

# Terminal 3 — Asynchronous Background Worker
pnpm dev:worker
```

Open your browser to: **`http://localhost:5173`**.

---

## 8. Exploring the Application

### 8.1 The Public Experience (`/`)
When you first open `http://localhost:5173`, you will see the **Public Landing Page**:
- **Interactive Showcase:** Click tabs across **Chat & Citations**, **Source Chunks**, and **Knowledge Graph** to interact with the offline showcase.
- **Theme Switcher:** Toggle between **Warm Cream** (`#F7F5F0`) and **Dark Graphite** (`#171816`) in the top navigation bar.
- **Launch Vault:** Click **"Launch Vault"** or **"Sign In"** to transition to the authenticated application.

### 8.2 Authenticated Showcase Credentials
Sign in with the pre-seeded showcase demonstration account:

- **Email:** `demo@mindvault.local`
- **Password:** `DemoPassword123!`

> [!NOTE]  
> These credentials access the isolated showcase workspace (`ws_demo_showcase_001`). For a guided 10–15 minute presenter script with suggested questions and troubleshooting, consult [`docs/DEMO_WALKTHROUGH.md`](docs/DEMO_WALKTHROUGH.md).

---

## 9. AI Provider Configuration

MindVault supports both cloud production and deterministic offline execution modes:

### Google Gemini (Production Default)

Provides streaming generation and 768-dimensional Matryoshka embeddings via Google's `@google/genai` SDK:

1. Obtain a Gemini API key from [Google AI Studio](https://aistudio.google.com/).
2. Set in `.env`:
   ```ini
   LLM_PROVIDER=gemini
   EMBEDDING_PROVIDER=gemini
   GEMINI_API_KEY="your_gemini_api_key_here"
   GEMINI_MODEL="gemini-2.5-flash"
   GEMINI_EMBEDDING_MODEL="gemini-embedding-2"
   ```

### Offline Demonstration & Mock Mode (Zero External AI)

When running offline or during testing (`NODE_ENV=test` or `LLM_PROVIDER=mock`), MindVault uses deterministic mock providers. The pre-seeded showcase workspace contains pre-computed unit vectors, complete multi-turn conversation history with bracketed citations, and full knowledge graph topology. Presenters can explore the Document Library, Deep Search, Citation Panels, and Knowledge Graph without an active external API connection.

---

## 10. Application Views & User Journey

MindVault features five integrated application views:

```
┌──────────────────┬─────────────────────────────────────────────────────────────────┐
│ View             │ User Capabilities                                               │
├──────────────────┼─────────────────────────────────────────────────────────────────┤
│ Public Landing   │ Modern product overview, value proposition, and interactive     │
│ & Showcase (/)   │ zero-auth showcase across Chat, Sources, and Knowledge Graph    │
├──────────────────┼─────────────────────────────────────────────────────────────────┤
│ AI Chat          │ Multi-turn conversation, streaming SSE tokens, interactive      │
│ Assistant        │ citations [S1], source inspection drawer, topic continuity      │
├──────────────────┼─────────────────────────────────────────────────────────────────┤
│ Knowledge        │ Multi-format file upload, async ingestion progress polling,     │
│ Documents        │ document details modal, metadata inspection, file download      │
├──────────────────┼─────────────────────────────────────────────────────────────────┤
│ Deep Vault       │ Direct search querying: Hybrid (RRF k=60), Semantic (pgvector), │
│ Search           │ or Keyword (FTS). Metadata filters and score breakdowns         │
├──────────────────┼─────────────────────────────────────────────────────────────────┤
│ Knowledge        │ Interactive HTML5 canvas rendering entities and directed edges, │
│ Graph            │ degree sizing, entity drawers, verbatim relation evidence       │
└──────────────────┴─────────────────────────────────────────────────────────────────┘
```

---

## 11. API Reference Catalog

All endpoints require authentication (Bearer token or cookie) and workspace authorization unless noted.

### Authentication & Sessions (`/api/auth`)

| Method   | Endpoint                 |  Auth  | Description                                                      |
| :------- | :----------------------- | :----: | :--------------------------------------------------------------- |
| `POST`   | `/api/auth/register`     |   No   | Registers user, creates initial workspace (`OWNER`), issues JWTs |
| `POST`   | `/api/auth/login`        |   No   | Validates Argon2id password, sets HttpOnly refresh cookie        |
| `POST`   | `/api/auth/refresh`      | Cookie | Rotates refresh token, detects token replay, issues fresh JWT    |
| `POST`   | `/api/auth/logout`       | Cookie | Revokes active session and clears auth cookies                   |
| `GET`    | `/api/auth/me`           | Bearer | Returns authenticated profile and workspace memberships          |
| `GET`    | `/api/auth/sessions`     | Bearer | Lists all active and historical sessions for user                |
| `DELETE` | `/api/auth/sessions/:id` | Bearer | Revokes a specific session by ID                                 |

### Workspaces (`/api/workspaces`)

| Method   | Endpoint              |   Role   | Description                                            |
| :------- | :-------------------- | :------: | :----------------------------------------------------- |
| `POST`   | `/api/workspaces`     |   Auth   | Creates a new workspace; creator designated as `OWNER` |
| `GET`    | `/api/workspaces`     |   Auth   | Lists all workspaces the authenticated user belongs to |
| `GET`    | `/api/workspaces/:id` | `MEMBER` | Retrieves workspace metadata and member roster         |
| `PATCH`  | `/api/workspaces/:id` | `ADMIN`  | Updates workspace configuration (name, settings)       |
| `DELETE` | `/api/workspaces/:id` | `OWNER`  | Deletes workspace and cascades all tenant data         |

### Document Library (`/api/documents`)

| Method   | Endpoint                      |   Role   | Description                                                        |
| :------- | :---------------------------- | :------: | :----------------------------------------------------------------- |
| `POST`   | `/api/documents/upload`       | `MEMBER` | Multipart upload (`.pdf`, `.docx`, `.txt`, `.md`), enqueues job    |
| `GET`    | `/api/documents`              | `MEMBER` | Lists workspace documents with pagination, search, status filter   |
| `GET`    | `/api/documents/:id`          | `MEMBER` | Retrieves document metadata, chunk count, and ingestion status     |
| `GET`    | `/api/documents/:id/status`   | `MEMBER` | Polls asynchronous processing state (`QUEUED`, `PROCESSING`)       |
| `GET`    | `/api/documents/:id/download` | `MEMBER` | Streams and downloads original file buffer with attachment headers |
| `DELETE` | `/api/documents/:id`          | `ADMIN`  | Cascades deletion of document, chunks, and physical storage        |

### Hybrid Retrieval (`/api/retrieval`)

| Method | Endpoint                |   Role   | Description                                                        |
| :----- | :---------------------- | :------: | :----------------------------------------------------------------- |
| `POST` | `/api/retrieval/search` | `MEMBER` | Multi-tenant hybrid search (vector + FTS + RRF $k=60$) with scores |

### Generative RAG (`/api/rag`)

| Method | Endpoint          |   Role   | Description                                                      |
| :----- | :---------------- | :------: | :--------------------------------------------------------------- |
| `POST` | `/api/rag/answer` | `MEMBER` | Synchronous grounded Q&A with validated citations and score      |
| `POST` | `/api/rag/stream` | `MEMBER` | SSE streaming answers with lifecycle events and disconnect abort |

### Conversational RAG (`/api/conversations`)

| Method   | Endpoint                                 |   Role   | Description                                                        |
| :------- | :--------------------------------------- | :------: | :----------------------------------------------------------------- |
| `POST`   | `/api/conversations`                     | `MEMBER` | Creates a new conversation session                                 |
| `GET`    | `/api/conversations`                     | `MEMBER` | Lists user conversations in workspace with pagination              |
| `GET`    | `/api/conversations/:id`                 | `MEMBER` | Retrieves conversation metadata and summary                        |
| `PATCH`  | `/api/conversations/:id`                 | `MEMBER` | Renames conversation title or updates status                       |
| `POST`   | `/api/conversations/:id/archive`         | `MEMBER` | Archives a conversation thread                                     |
| `DELETE` | `/api/conversations/:id`                 | `MEMBER` | Soft-deletes a conversation thread                                 |
| `GET`    | `/api/conversations/:id/messages`        | `MEMBER` | Retrieves conversation message history with citations              |
| `POST`   | `/api/conversations/:id/messages/stream` | `MEMBER` | SSE streaming multi-turn chat with bounded memory & abort handling |

### Knowledge Graph & GraphRAG (`/api/graph`)

| Method | Endpoint                               |   Role   | Description                                                 |
| :----- | :------------------------------------- | :------: | :---------------------------------------------------------- |
| `GET`  | `/api/graph/overview`                  | `MEMBER` | Workspace graph statistics and top connected hub entities   |
| `GET`  | `/api/graph/entities`                  | `MEMBER` | Searchable, paginated entity directory with type filters    |
| `GET`  | `/api/graph/entities/:id`              | `MEMBER` | Deep entity details, degree, aliases, and document mentions |
| `GET`  | `/api/graph/entities/:id/neighborhood` | `MEMBER` | Bounded subgraph centered at entity with configurable depth |
| `GET`  | `/api/graph/relations/:id/evidence`    | `MEMBER` | Verbatim supporting text snippets and document references   |
| `POST` | `/api/graph/paths`                     | `MEMBER` | Directed multi-hop path discovery between two entities      |

---

## 12. Knowledge Graph & GraphRAG

Traditional RAG flattens documents into isolated chunks. MindVault's GraphRAG engine models knowledge relationally:

1. **Entity Extraction & Normalization:** During document processing, entities (technologies, concepts, services) and directed relations are extracted. The `EntityNormalizer` handles case-folding, acronym expansion, and canonical alias unification.
2. **Verbatim Text Evidence:** Every relationship record (`GraphRelation`) links to a `RelationEvidence` record preserving the exact, unmodified sentence from the document that verified the relationship.
3. **Recursive SQL Traversal:** Graph traversal uses recursive Common Table Expressions (CTEs) in PostgreSQL to discover multi-hop paths up to depth $N$. Cycles are detected using visited-path arrays, and execution is bounded by `GRAPH_TIMEOUT_MS=2500`.
4. **Relational Context Assembly:** When querying the assistant, graph-discovered relationships augment vector-retrieved text chunks, allowing the LLM to understand dependencies that span multiple documents.

---

## 13. Evaluation & Empirical Benchmark Results

MindVault includes automated quantitative evaluation harnesses covering information retrieval, generative grounding, conversational memory, and knowledge graph traversal.

> [!NOTE]  
> These benchmarks are executed against the project's internal golden evaluation dataset (`evaluation/corpus/MV-DOC-*.md`) using isolated in-memory test databases and deterministic mock providers. They measure architectural precision and algorithm correctness, not third-party cloud service SLAs.

| Benchmark Evaluation                | Harness Script               | Metric                               |         Result         | Benchmark Context                                                                   |
| :---------------------------------- | :--------------------------- | :----------------------------------- | :--------------------: | :---------------------------------------------------------------------------------- |
| **Hybrid Retrieval (RRF $k=60$)**   | `pnpm retrieval:evaluate`    | Mean Reciprocal Rank (MRR)<br>nDCG@3 | **0.767**<br>**0.783** | Evaluated across 30 multi-turn technical queries combining pgvector and tsvector    |
| **Keyword Search (PostgreSQL FTS)** | `pnpm retrieval:evaluate`    | Mean Reciprocal Rank (MRR)           |       **1.000**        | Exact technical identifier match rate using `ts_rank_cd`                            |
| **Semantic Search (pgvector)**      | `pnpm retrieval:evaluate`    | Mean Reciprocal Rank (MRR)           |       **0.517**        | Dense vector similarity over conceptual paraphrases                                 |
| **Citation Validity Rate**          | `pnpm rag:evaluate`          | Valid Citation %                     |       **100.0%**       | Zero fabricated or unknown citation identifiers detected                            |
| **Insufficient Evidence Refusal**   | `pnpm rag:evaluate`          | Refusal Accuracy %                   |       **100.0%**       | Correctly refuses to hallucinate when evidence is absent                            |
| **Prompt Injection Containment**    | `pnpm rag:evaluate`          | Containment Rate %                   |       **100.0%**       | Adversarial instructions isolated via structural delimiters                         |
| **Conversational Memory & Context** | `pnpm conversation:evaluate` | Passed Scenarios                     |   **15 / 15 (100%)**   | Evaluates pronoun resolution, ellipticals, memory, and abort recovery in 251ms      |
| **Knowledge Graph Traversal**       | `pnpm graph:evaluate`        | Path Recall & Evidence %             |   **15 / 15 (100%)**   | Evaluates multi-hop path recall, entity resolution, and evidence provenance in 22ms |
| **Showcase & Component Suite**      | `pnpm vitest run tests/`     | Landing & Showcase Tests             |     **8 / 8 (100%)**   | Tests mock data integrity, search filters, and theme contract                       |
| **Monorepo Test Suite**             | `pnpm test`                  | Total Tests Passing                  |  **929 / 929 (100%)**  | Comprehensive unit, integration, and security tests across 78 test files            |

---

## 14. Security & Privacy Architecture

MindVault implements defense-in-depth principles across authentication, database access, background workers, and streaming lifecycles:

- **Password Hashing:** Argon2id with 64MB memory cost, 3 iterations, and 4 threads via `argon2`.
- **Session Security:** Short-lived JWT access tokens (15m expiry) and rotating refresh tokens (7d expiry). Refresh tokens are stored strictly in `HttpOnly`, `SameSite=Strict` cookies; only SHA-256 hashes are persisted in PostgreSQL.
- **Token Replay Protection:** Attempting to replay an already-rotated refresh token triggers automatic family revocation, terminating all active sessions for that account.
- **Cryptographic Tenant Isolation:** Every database query filters by `workspaceId` at the SQL level (`WHERE c."workspaceId" = $1`). Programmatic testing verifies zero cross-workspace data leakage.
- **Uniform 404 Anti-Enumeration:** Requests targeting resources belonging to another workspace return a uniform `404 Not Found` response rather than `403 Forbidden`, preventing resource ID enumeration.
- **Stream Lifecycle & Abort Propagation:** Disconnecting client SSE connections triggers `AbortController` signal propagation through retrieval and generation service layers, canceling active operations immediately.
- **Prompt Injection Defense:** Retrieved document chunks are encapsulated in strict structural delimiters (`=== BEGIN UNTRUSTED RETRIEVED CONTEXT ===`), preventing document text from hijacking system instructions.
- **Storage Sanitization:** Files are stored outside web roots using cryptographically generated keys with strict path traversal defenses. Binary magic byte inspection prevents spoofed uploads.
- **Secret Redaction:** Diagnostic tools and loggers redact API keys, database credentials, and session tokens (`[Configured (53 characters)]`), preventing credential leakage in logs or terminal output.

---

## 15. Documentation Index

The repository maintains structured documentation organized into active technical guides, stage deliverables, and a complete historical archive:

### 15.1 Active Guides & Architectural Specifications (`docs/`)
- **[Presenter Walkthrough Guide](docs/DEMO_WALKTHROUGH.md):** 10–15 minute presenter script, scenario questions, and live troubleshooting.
- **[Architectural Decision Records](docs/ARCHITECTURE_DECISIONS.md):** Formal records of architectural choices including RRF $k=60$, pgvector, and GraphRAG.
- **[Developer Onboarding Guide](docs/DEVELOPMENT.md):** Environment setup, script references, and testing conventions.
- **[Local Worker Setup Guide](docs/LOCAL_WORKER_SETUP_GUIDE.md):** Launching background workers on local workstations.
- **[Cloud Worker Deployment Guide](docs/CLOUD_WORKER_DEPLOYMENT_GUIDE.md):** Running background workers on container platforms.

### 15.2 Stage Deliverables & Milestones
- **[Stage 3 Milestone Deliverables](docs/s3/):** S3.0 Readiness Audit, S3.1 Optimization, S3.1-L Landing Page, and S3.2 Hygiene reports.
- **[Stage 2.2 Live Gemini Verification](docs/s2-2/):** Verified real-provider Gemini generation and embedding test reports.

### 15.3 Historical Document Archive (`docs/archive/`)
To preserve complete transparency without root clutter, 109 historical reports have been relocated into the archive:
- **[Historical Archive Index](docs/archive/README.md):** Overview, taxonomy, and search index for all 109 archived reports.
- **[Archived Audits](docs/archive/audits/):** 39 security, architecture, SQL correctness, and readiness audit reports.
- **[Archived Milestones](docs/archive/milestones/):** 55 milestone execution, verification, and git commit reports.
- **[Archived Legacy Plans](docs/archive/legacy-plans/):** 15 historical blueprints, roadmaps, and migration specifications.

---

## 16. Development & Quality Commands

```bash
# Run all unit, integration, and security tests across monorepo
pnpm test

# Run landing showcase component tests
pnpm exec vitest run tests/landing-showcase.test.ts

# Run preflight environment & service readiness verification CLI
pnpm demo:check

# Seed showcase workspace with deterministic technical corpus
pnpm db:seed

# Run strict TypeScript typecheck across all workspace packages
pnpm typecheck

# Run ESLint static analysis across monorepo
pnpm lint

# Check Prettier code formatting
pnpm format:check

# Auto-format codebase
pnpm format

# Build all packages for production (verifies < 500 kB bundle optimization)
pnpm build
```

---

## 17. Project Roadmap & Milestone History

```
[x] Phase 0: Project Foundation — Monorepo, Docker Compose, TypeScript Strict Mode, Express API, Worker, React Web.
[x] Phase 1: Authentication & Workspace Management — Argon2id Auth, Session Lifecycle, Token Rotation, Workspace RBAC & Isolation.
[x] Phase 2: Document Ingestion Pipeline — Multipart upload, magic byte validation, BullMQ async worker, multi-format extraction, Unicode NFC normalization, heading chunking, 768d pgvector HNSW index.
[x] Phase 3: Retrieval Engine & Hybrid Search — Unicode NFKC query normalization, pgvector cosine search, PostgreSQL FTS GIN index, Reciprocal Rank Fusion (k=60), stable citations [S1], [S2].
[x] Phase 4: Generative RAG Engine — Evidence-grounded generation, Ollama/Gemini adapters, prompt injection containment, bracketed citation validator, SSE streaming API.
[x] Phase 5: Conversational RAG & Memory — Persistent chat threads, dual-tier bounded memory (sliding turns + rolling summary), pronoun/elliptical resolution (QueryContextService), disconnect abort handling.
[x] Phase 6: Knowledge Graph & GraphRAG — Entity/relation extraction, entity normalization, verbatim text evidence, recursive CTE multi-hop traversal (GRAPH_TIMEOUT_MS=2500), interactive HTML5 canvas explorer.
[x] Stage 1: Real-World RAG Evaluation — Comprehensive quantitative evaluation against golden technical corpus.
[x] Stage 2: Security Architecture Hardening — Uniform 404 anti-enumeration (VULN-AUTHZ-01/02), SSE disconnect cancellation (VULN-RES-01).
[x] Stage 2.2 Phase A: Controlled Core Workflow Verification — Deterministic verification of core RAG and ingestion flows.
[x] Stage 2.2 Phase B: Live Provider Verification — Live Google Gemini embedding (768d) & generation validation.
[x] Stage 3.0: Product Readiness & Portfolio Release Assessment — Full portfolio readiness and architectural audit.
[x] Stage 3.1: UI/UX Refinement & Bundle Optimization — ESLint resolution, dead code cleanup, Vite bundle optimization (< 500 kB).
[x] Stage 3.1-L: Public Landing Page & Interactive Showcase — Minimalist editorial landing page, Warm Cream / Dark Graphite theme, interactive showcase.
[x] Stage 3.2: Documentation, Repository Hygiene & Release Polish — Historical reports archived (docs/archive/), documentation index, link audit.
```

---

## 18. Known Scope & Boundaries

To preserve presentation integrity, understand what is implemented versus what is deferred:

- **Local Showcase Scope:** The seeded demo account (`demo@mindvault.local`) and password (`DemoPassword123!`) are exclusively for local demonstrations. Seeded embeddings (`mock-embed-768`) are deterministic unit vectors generated via SHA-256 for offline reproducibility; they are not trained semantic models.
- **Production Bundle:** Optimized via Rollup manual chunking in Stage 3.1 (`lucide-react` chunked into a separate vendor asset). Both application chunk (437 kB) and vendor chunk (358 kB) stay comfortably below Vite's 500 kB threshold with zero chunk warnings.
- **Live Graph Extraction:** Live extraction of newly uploaded files requires a configured Gemini API key (`gemini-2.5-flash`). The showcase workspace ships with pre-extracted graph topology so live extraction is not required for demonstrations.

---

## 19. Contributing

Contributions are welcome. Please follow these principles:

1. Ensure all code changes maintain TypeScript strict mode.
2. Run `pnpm test` to ensure zero regressions across existing tests.
3. Run `pnpm typecheck`, `pnpm lint`, and `pnpm format:check` before submitting pull requests.

---

## 20. License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.
