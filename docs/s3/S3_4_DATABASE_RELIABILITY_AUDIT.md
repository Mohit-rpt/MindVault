# MindVault — S3.4 Database & Data Reliability Audit

**Milestone:** S3.4  
**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Milestone Type:** Strict Read-Only Database & Data Reliability Audit  
**Date:** 2026-11-24  
**Auditor:** Database Reliability Engineer & Systems Architect  
**Scope:** PostgreSQL Engine, pgvector v0.8.7 Extension, Schema Constraints, Migrations, and Deletion Semantics  

---

## 1. Executive Summary

MindVault utilizes a modern, production-grade relational database architecture combining **PostgreSQL 16** with the **pgvector extension** for vector similarity search.

### Key Audit Conclusions:
1. **Schema Integrity:** 12 sequential Prisma migrations execute clean transactional DDL with strict referential foreign key constraints and `onDelete: Cascade` rules.
2. **Vector Engine:** Vectors are defined as `vector(768)` indexed via Hierarchical Navigable Small World graphs (`USING hnsw ("embedding" vector_cosine_ops)`), enabling sub-millisecond approximate nearest neighbor searches.
3. **Multi-Tenant Scoping:** Composite indexing on `(workspaceId, id)` and `(workspaceId, checksum)` enforces hard tenant boundaries and prevents cross-tenant duplicate uploads.
4. **Reliability Verdict:** **APPROVED FOR DEPLOYMENT** subject to cloud hosting compatibility (Postgres instance must provide `pgvector >= 0.5.0`).

---

## 2. Findings Catalog

### FIND-34-DB-01: Vector Dimensionality Tight Coupling with 768-Dim Embedding Models
- **Severity:** MEDIUM
- **Category:** Schema Architecture / Model Evolution Risk
- **Confidence:** CONFIRMED
- **Evidence Location:** `prisma/schema.prisma` line 143:
  ```prisma
  embedding Unsupported("vector(768)")?
  ```
  and `prisma/migrations/20261105000001_add_documents_and_chunks/migration.sql` line 43.
- **Description:**
  The `document_chunks` table hardcodes column dimension to `vector(768)`. This matches Google Gemini's `text-embedding-004` (768 dimensions) and legacy `nomic-embed-text` (768 dimensions). However, if an operator attempts to switch to OpenAI `text-embedding-3-small` (1536 dims) or Gemini `text-embedding-gecko` (768 dims is fine, but newer models may vary), the database will reject inserts with vector dimension mismatch errors.
- **Potential Impact:**
  Changing the embedding provider to a model with a different vector dimensionality requires an explicit database migration, dropping the HNSW index, altering column type, and re-embedding the entire document corpus.
- **Remediation Recommendation:**
  Maintain `text-embedding-004` (768d) as the standard production model. If future models require different dimensions, introduce a model version migration script (`scripts/migrate-embeddings.ts`) to re-embed chunks in background batches.
- **Release Impact:**
  Non-blocking. Documented operational constraint.

---

### FIND-34-DB-02: Absence of In-Repo Automated Backup / PITR Orchestration
- **Severity:** LOW
- **Category:** Disaster Recovery / Operations
- **Confidence:** CONFIRMED
- **Evidence Location:** Repository root / scripts directory.
- **Description:**
  MindVault relies on infrastructure-level database backups (e.g. Supabase, Neon, AWS RDS automated daily backups and WAL point-in-time recovery) rather than application-layer cron dump scripts.
- **Potential Impact:**
  In self-hosted Docker deployments without managed cloud database services, failure to configure external volume backups (`pg_dump` cron) could result in data loss upon host failure.
- **Remediation Recommendation:**
  In the deployment documentation (S3.4/S4.0), mandate managed database services with automated PITR (e.g., Supabase / Neon / AWS RDS) for production workloads, or provide a standard `backup-db.sh` volume snapshot script for Docker Compose self-hosters.
- **Release Impact:**
  Non-blocking. Standard cloud deployment responsibility.

---

## 3. Subsystem Audit Details

### 3.1 PostgreSQL Engine & Connection Configuration (C1)
- **Supported Versions:** PostgreSQL 15, 16, 17. Tested and verified on PostgreSQL 16.6 via Docker container on port 5433.
- **Connection Strategy:**
  - `DATABASE_URL`: Primary pooled connection string for runtime queries via Prisma Client.
  - `DIRECT_URL`: Supported in `prisma/schema.prisma` (line 12: `directUrl = env("DIRECT_URL")`) to bypass PgBouncer transaction pooling during schema migrations on platforms like Supabase and Neon.
- **Connection Pool:** Configured via Prisma query engine with connection pooling defaults. Preflight checks in `verify-demo-environment.ts` confirm sub-second connection latency.

### 3.2 pgvector Extension & Indexing Strategy (C2)
- **Extension Status:** Enabled via migration `CREATE EXTENSION IF NOT EXISTS vector;`. Live preflight confirms `pgvector v0.8.7 active`.
- **Index Type:** `HNSW` (Hierarchical Navigable Small World).
  - Operator: `vector_cosine_ops`.
  - Invariant: $1 - (\text{embedding} \Leftrightarrow \text{queryVector})$ calculates cosine similarity ($[0, 1]$).
  - Performance: Enables rapid ANN search without the pre-clustering partition overhead of IVFFlat.
- **Null Safety:** Unprocessed chunks have `embedding: NULL`. Query builder includes `WHERE c."embedding" IS NOT NULL` to avoid null vector arithmetic errors.

### 3.3 Migration Safety & History (C3)
The migration history in `prisma/migrations/` was audited for ordering, locks, and data preservation:
1. `20261105000000_init_auth_workspaces` — Core User, Workspace, Session models.
2. `20261105000001_add_documents_and_chunks` — Documents, DocumentChunks, pgvector HNSW index.
3. `20261106000000_add_full_text_search` — Postgres `tsvector` columns, English text search dictionaries.
4. `20261106000100`–`20261107000500` — Knowledge graph entities, propositions, advisory lock triggers for entity resolution concurrency, and orphan relation pruning.
5. `20261114000000_add_companion_devices` — Companion integration.

- **Migration Locking:** `migration_lock.toml` locks provider to `postgresql`.
- **Zero Data Loss:** All schema evolution steps are additive or non-destructive.

### 3.4 Data Retention & Deletion Semantics (C5)
All relational models implement strict referential cascades:
- **Workspace Deletion:**
  - Cascades to `documents`, `document_chunks`, `chat_sessions`, `chat_messages`, `graph_entities`, `graph_relations`, `workspace_members`.
  - S3/R2/Local file storage deletion is orchestrated asynchronously via `document.deletion-queue`.
- **Document Deletion:**
  - When a document is deleted (`DELETE /api/documents/:id`), the API sets status to `DELETING`, removes all `document_chunks`, `chunk_entity_mentions`, and `relation_evidence` via database foreign key cascade (`onDelete: Cascade`), and dispatches file storage unlinking.
- **Session Revocation:**
  - Sessions are revoked by setting `revokedAt = NOW()`. Hard cleanup occurs during periodic session pruning.

---

## 4. Database Reliability Verdict

**DATABASE VERDICT: APPROVED — HIGH RELIABILITY**  
The database schema, constraints, pgvector HNSW indexing, and migration history meet all technical criteria for reliable production hosting.
