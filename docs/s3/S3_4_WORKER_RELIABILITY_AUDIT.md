# MindVault — S3.4 Worker & Ingestion Pipeline Reliability Audit

**Milestone:** S3.4  
**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Milestone Type:** Strict Read-Only Worker Reliability Audit  
**Date:** 2026-11-24  
**Auditor:** Distributed Systems & Queue Reliability Engineer  
**Scope:** BullMQ Worker (`apps/worker`), Redis 7 Integration, Document Processing Pipeline, Dispatch Recovery & Heartbeat  

---

## 1. Executive Summary

MindVault decouples intensive document parsing, chunking, Gemini embedding, and knowledge graph extraction from the web API using an independent **BullMQ** worker service backed by **Redis 7**.

### Key Reliability Highlights:
1. **Decoupled Architecture:** The API remains fast and responsive under heavy upload volume because all document extraction and embedding generation are processed asynchronously in the background.
2. **Crash & Recovery Resilience:** `DispatchRecoveryService` and `GraphReconciliationService` periodically scan PostgreSQL for orphaned or interrupted jobs (e.g., worker container killed by OOM or deployment restart), resetting them for safe idempotent re-execution.
3. **Graceful Shutdown Protocol:** The worker traps `SIGINT` and `SIGTERM`, halts queue polling, waits for active jobs to complete (bounded by drain timeout), closes database connection pools, and updates heartbeat status before exit.
4. **Reliability Verdict:** **APPROVED FOR DEPLOYMENT** with recommended Redis memory governance.

---

## 2. Findings Catalog

### FIND-34-WRK-01: Dynamic Multi-Workspace Queue Subscription Overhead
- **Severity:** MEDIUM
- **Category:** Architecture / Queue Scalability
- **Confidence:** CONFIRMED
- **Evidence Location:** `apps/worker/src/worker.ts` lines 33–37 & `bullWorkersByQueue`.
- **Description:**
  MindVault instantiates individual BullMQ `Worker` instances per active workspace queue (`bullWorkersByQueue.set(queueName, worker)`). While this provides strict per-workspace concurrency isolation and priority tuning, having hundreds of active workspaces in a multi-tenant production environment could create excessive Redis connection handles and event listeners.
- **Potential Impact:**
  Redis connection pool saturation if thousands of workspaces are concurrently provisioned on a single worker node.
- **Remediation Recommendation:**
  In enterprise deployments (>100 active tenants), adopt a unified ingestion queue with tenant metadata tags in job payloads, or shard worker pools by tenant tiers. For early production and portfolio presentation (<50 workspaces), the existing per-workspace model performs reliably.
- **Release Impact:**
  Non-blocking for early release / portfolio showcasing.

---

### FIND-34-WRK-02: Redis Eviction Policy Configuration Mandate
- **Severity:** LOW
- **Category:** Infrastructure / Redis Reliability
- **Confidence:** CONFIRMED
- **Evidence Location:** Redis environment assumptions in `apps/worker/src/config/env.ts`.
- **Description:**
  BullMQ requires Redis keys to be persistent until completed or acknowledged. If a managed Redis instance (e.g. Upstash, AWS ElastiCache, Render Redis) is configured with `volatile-lru` or `allkeys-lru` eviction when memory fills up, Redis may silently evict BullMQ stream or hash keys, causing stalled job panics.
- **Potential Impact:**
  Job queue corruption under extreme Redis memory pressure.
- **Remediation Recommendation:**
  In deployment documentation and hosting setup guides, explicitly require `maxmemory-policy: noeviction` on the Redis cluster.
- **Release Impact:**
  Non-blocking. Documented infrastructure requirement.

---

## 3. Subsystem Audit Details

### 3.1 Redis Configuration & Connectivity (E1)
- **Client Library:** `ioredis` (`^6.0.0`).
- **Connection Retry:** Automatic reconnect with backoff; handles temporary Redis drops without crashing the worker process.
- **Security:**
  - Production requires TLS (`rediss://`).
  - Passwords masked in logs via `sanitizeRedisUrl()`.
  - Credentials stripped before telemetry emission.

### 3.2 BullMQ Queue Architecture (E2)
- **Job Payload:** Strongly typed via `ProcessDocumentJobPayload` (`documentId`, `workspaceId`, `storageKey`, `mimeType`, `checksum`).
- **Concurrency:** Bounded by `WORKER_CONCURRENCY` (default 2 per worker instance).
- **Backoff & Retries:** Bounded retries for transient embedding API rate limits; permanent failures (e.g. corrupted PDF binary) transition the document record to `status = 'FAILED'` with sanitized `errorMessage`.

### 3.3 Worker Lifecycle & Health (E3)
- **Startup:**
  1. Validates database and Redis connectivity.
  2. Runs preflight checks (Gemini provider reachability, storage availability).
  3. Registers workspace queues.
  4. Starts background heartbeat (`WorkerHeartbeatService`).
- **Shutdown:**
  1. Traps `SIGTERM` and `SIGINT`.
  2. Sets `isStopping = true`.
  3. Pauses queue consumers to prevent picking up new jobs.
  4. Waits for active document chunking / embedding requests to finish.
  5. Flushes Prisma connection pool and exits with status 0.

### 3.4 Ingestion Pipeline & Reconciliation (E4, E5)
- **Pipeline Stages:**
  `UPLOADED` -> `QUEUED` -> `PROCESSING` -> Text Extraction (PDF/Markdown/Docx/Text) -> Chunking (token-bounded recursive splitter) -> Batch Embedding (Gemini 768d) -> PostgreSQL Batch Insert -> `COMPLETED` -> Trigger Graph Extraction.
- **Recovery Services:**
  - `DispatchRecoveryService`: Reclaims documents stuck in `QUEUED` for >10 minutes if no active BullMQ job exists.
  - `GraphReconciliationService`: Detects completed documents whose knowledge graph entities were never extracted due to worker restart, queuing reconciliation jobs automatically.

---

## 4. Worker Reliability Verdict

**WORKER VERDICT: APPROVED — HIGH RELIABILITY**  
The background worker architecture features robust job recovery, graceful shutdown, defensive Redis logging, and idempotent pipeline transitions.
