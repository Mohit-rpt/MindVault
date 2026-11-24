# MindVault — S3.3 Demo, Showcase & Portfolio Assets Preparation Plan

- **Milestone:** S3.3
- **Status:** **PLANNING SPECIFICATION**
- **Prerequisite:** S3.2 Completion
- **Date:** November 23, 2026

---

## 1. Objectives

1. Produce `docs/PORTFOLIO_SUMMARY.md`: A concise, high-impact architectural brief designed for engineering leaders, hiring managers, and technical evaluators.
2. Define the visual asset collection specification for high-resolution screenshots highlighting MindVault's unique technical differentiators.
3. Validate offline and live demonstration determinism against the showcase workspace (`ws_demo_showcase_001`).

---

## 2. Portfolio Summary Specification (`docs/PORTFOLIO_SUMMARY.md`)

The portfolio summary will distill MindVault's 920+ tests and 6 engineering phases into a compelling 2-page document covering:
1. **The Core Thesis:** Why naive RAG fails in technical domains (hallucination, keyword blindness, lost graph relationships, IDOR risks) and how MindVault solves each.
2. **Key Architectural Innovations:**
   - Three-Way Reciprocal Rank Fusion ($k=60$) combining `pgvector` HNSW dense vectors and PostgreSQL full-text search.
   - Relational GraphRAG with recursive CTE traversals, cycle detection, and verbatim text evidence.
   - Fail-closed bracketed citation validation (`[S1]`, `[S2]`) with chunk provenance verification.
   - Dual-tier bounded conversational memory with pronoun/elliptical resolution.
   - Zero-trust SQL tenant isolation preventing cross-workspace leakage.
3. **Engineering Metrics & Benchmarks:** 921 passing tests, 100% citation precision, 100% prompt injection containment, 15.4s live verification window.
4. **Technology Stack:** TypeScript, React 18, Vite, Express, BullMQ, PostgreSQL 16 + pgvector, Redis, Google Gemini SDK (`@google/genai`).

---

## 3. Visual Demonstration Assets Specification

Assets to capture and store in `docs/assets/screenshots/`:

| Asset Name | Target View | Key Visual Highlights |
| :--- | :--- | :--- |
| `01_chat_assistant_warm_cream.png` | AI Chat Assistant | Warm Cream theme, natural typography, streaming tokens, model badge, inline citations `[S1]`. |
| `02_verified_evidence_drawer.png` | Source Panel Drawer | Expanded ground-truth chunks, percentage relevance scores, chunk index badges. |
| `03_knowledge_graph_explorer.png` | Graph Explorer | Canvas nodes with degree sizing, directed relationship edges, entity detail drawer. |
| `04_deep_vault_search.png` | Knowledge Search | Hybrid RRF ($k=60$) score breakdown, vector vs keyword match badges, metadata filters. |
| `05_dark_graphite_theme.png` | Settings / Dark Mode | Dark Graphite theme switch, elegant contrast, accessible focus rings. |

---

## 4. Showcase Workspace Determinism Check

Verify that the showcase workspace (`ws_demo_showcase_001`) remains deterministic:
- 6 technical documents (Architecture, Security, Ingestion, Retrieval, GraphRAG, Memory).
- 6 chunks with pre-computed unit vectors.
- 14 graph entities and 16 directed relations with verified verbatim evidence.
- 2 pre-seeded conversation threads for instant presenter demonstration.
- Zero external API consumption required for full offline exploration.

---

## 5. Verification Gates

- [ ] `docs/PORTFOLIO_SUMMARY.md` authored and verified for factual and technical precision.
- [ ] Asset directory `docs/assets/screenshots/` created with screenshot documentation and placeholders.
- [ ] `pnpm demo:check` confirms showcase workspace is 100% intact and ready.
