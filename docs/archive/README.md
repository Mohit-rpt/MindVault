# MindVault Historical Archive (`docs/archive/`)

> [!NOTE]
> **Historical Archive Notice**
> The documents contained within this directory (`docs/archive/`) represent historical development records, architectural challenges, milestone verification reports, security audits, and engineering plans produced during the development of MindVault (Stage 1, Stage 2, and early Stage 3).
> 
> These files are retained to preserve full architectural transparency and git commit provenance. They reflect the project state at the time of their creation. For current production architecture, active API contracts, deployment instructions, and current specifications, refer to the root [`README.md`](../../README.md) and active documentation in [`docs/`](../).

---

## 1. Archive Purpose & Organization

During MindVault's iterative development, extensive independent audits and milestone verification gates were conducted after each architectural transition. To maintain a clean, professional root repository while preserving 100% of the historical audit trail and Git commit lineage, 109 historical Markdown reports were relocated from the repository root into this structured archive during Milestone S3.2 using `git mv`.

The archive is categorized into three core directories:

```
docs/archive/
├── audits/         # 39 independent architectural, security, SQL correctness, and readiness audits
├── milestones/     # 55 milestone execution, implementation, verification, and closure reports
└── legacy-plans/   # 15 historical blueprints, roadmaps, migration plans, and decision records
```

---

## 2. Directory Taxonomy

### 2.1 Independent Audits (`docs/archive/audits/`)
Contains 39 detailed audit reports evaluating architecture, security, SQL correctness, tenant isolation, and release readiness across various development stages:
- **Phase 1B Audits:** Rigorous audits assessing the migration from local Ollama to Google Gemini API (Phases 1B.1 through 1B.5).
- **Phase 2 Security Audits:** Comprehensive security architecture assessments and tenant isolation reviews.
- **Phase 6 Architecture & Verification Audits:** Detailed SQL correctness, GraphRAG entity resolution, and worker reliability audits.
- **Phase 7 & Post-Phase Audits:** Release readiness, privacy evaluations, and provider readiness audits.
- **Stage 2 & Stage 3 Gate Audits:** Pre-commit classifications and change verifications.

### 2.2 Milestone Execution Reports (`docs/archive/milestones/`)
Contains 55 formal milestone execution and closure reports capturing exact command outputs, test runs, and verification evidence:
- **Stage 1 Milestones:** Initial core pipeline, schema generation, and privacy readiness reports.
- **Stage 2 Milestones:** Hardened worker orchestration, BullMQ job processing, and pgvector HNSW indexing reports.
- **Phase 1B Implementation:** End-to-end implementation and transition records for Gemini integration.
- **Phase 6 & 7 Milestone Reports:** Graph extraction, alias reconciliation, transactional locking, and worker resilience verifications.
- **Stage 3 Archival & Git Reports:** Historical commit readiness and archival execution records.

### 2.3 Legacy Engineering Plans (`docs/archive/legacy-plans/`)
Contains 15 historical engineering blueprints, architectural decision records (ADRs), and planning documents:
- **Architecture Blueprints:** Early structural plans for GraphRAG integration, hybrid retrieval, and re-embedding coordinators.
- **Architecture Decision Records:** Historical ADRs including the transition to Google Gemini.
- **Migration & Safety Designs:** Query safety blueprints and embedding cardinality designs.

---

## 3. Key Historical Milestone Index

Below is an index of pivotal historical milestone reports across MindVault's evolution:

| Milestone / Focus | Archived Document | Historical Significance |
| :--- | :--- | :--- |
| **Gemini Migration Plan** | [`PHASE_1B_CONSOLIDATED_GEMINI_MIGRATION_PLAN.md`](./legacy-plans/PHASE_1B_CONSOLIDATED_GEMINI_MIGRATION_PLAN.md) | Blueprint for deprecating local Ollama in favor of Google Gemini API |
| **Gemini Transition Report** | [`GEMINI_ONLY_TRANSITION_IMPLEMENTATION_REPORT.md`](./milestones/GEMINI_ONLY_TRANSITION_IMPLEMENTATION_REPORT.md) | Formal completion report verifying Gemini embedding & generation cutover |
| **Security Architecture Assessment** | [`PHASE_2_0_SECURITY_ARCHITECTURE_ASSESSMENT.md`](./audits/PHASE_2_0_SECURITY_ARCHITECTURE_ASSESSMENT.md) | Zero-trust workspace isolation and multi-tenant boundary audit |
| **Final Security Validation** | [`PHASE_2_4_FINAL_SECURITY_VALIDATION_REPORT.md`](./milestones/PHASE_2_4_FINAL_SECURITY_VALIDATION_REPORT.md) | Cryptographic verification of tenant data isolation and access controls |
| **SQL Correctness Audit** | [`PHASE_6_6_1_INDEPENDENT_SQL_CORRECTNESS_AUDIT.md`](./audits/PHASE_6_6_1_INDEPENDENT_SQL_CORRECTNESS_AUDIT.md) | Exhaustive audit of raw SQL, pgvector operators, and transactional queries |
| **GraphRAG Architecture Audit** | [`PHASE_6_6_ARCHITECTURE_AUDIT.md`](./audits/PHASE_6_6_ARCHITECTURE_AUDIT.md) | Independent audit of knowledge graph schema, entity extraction, and cross-document linking |
| **Graph Hardening Report** | [`PHASE_6_9_FINAL_HARDENING_REPORT.md`](./milestones/PHASE_6_9_FINAL_HARDENING_REPORT.md) | Adversarial testing and stress testing of knowledge graph persistence |
| **Product Readiness Assessment** | [`PHASE_3_0_PRODUCT_READINESS_ASSESSMENT.md`](./audits/PHASE_3_0_PRODUCT_READINESS_ASSESSMENT.md) | Pre-Stage 3 product readiness and frontend audit |

---

## 4. Superseded Architectures & Historical Context

Please note the following evolutions when reviewing archived reports:
1. **AI Provider:** Earlier documents (prior to Phase 1B) discuss Ollama and local LLMs. MindVault was permanently migrated to official Google Gemini (`@google/genai`) for production embeddings (`gemini-embedding-2`, 768 dimensions) and generation (`gemini-2.5-flash`).
2. **Worker & Queuing:** Early prototypes evaluated direct execution or external cloud queues. Current production MindVault uses a dedicated BullMQ queue on Redis with deterministic preflight diagnostics and transactional PostgreSQL isolation.
3. **Frontend & Showcase:** Early reports reflect raw dashboard mockups. Stage 3 introduced the complete public landing page (`/`), Warm Cream + Dark Graphite design system, and the interactive offline product showcase (`ProductShowcase.tsx`).

---
*Created as part of Milestone S3.2: Documentation, Repository Hygiene & Release Polish.*
