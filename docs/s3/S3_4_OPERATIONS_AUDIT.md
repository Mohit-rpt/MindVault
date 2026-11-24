# MindVault — S3.4 Operations & Observability Audit

**Milestone:** S3.4  
**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Milestone Type:** Strict Read-Only Operations & Observability Audit  
**Date:** 2026-11-24  
**Auditor:** Site Reliability Engineer & Operations Architect  
**Scope:** Logging Architecture, Health Probes, Metrics, Worker Heartbeats, and Incident Recovery Runbooks  

---

## 1. Executive Summary

MindVault implements a cloud-native operational pattern featuring dedicated liveness and readiness health probes, bounded connection timeouts, credential-sanitized logs, worker heartbeat persistence in Redis, and automated orphaned job recovery.

### Observability Verdict:
**APPROVED FOR DEPLOYMENT.** Standard cloud orchestrators (Kubernetes, Render, AWS ECS, Docker Swarm) can monitor, restart, and load-balance MindVault instances using existing built-in endpoints.

---

## 2. Health & Presence Probes Subsystem (H2)

MindVault exposes three tiers of health endpoints in `apps/api/src/routes/health.ts`:

| Endpoint | Purpose | Target Orchestrator | Success Criteria | Failure Code |
| :--- | :--- | :--- | :--- | :--- |
| **`GET /api/health/live`** | Liveness Probe | Kubernetes / Docker healthcheck | Process is running and event loop is responsive | 500 |
| **`GET /api/health/ready`** | Readiness Probe | Load Balancer / Ingress router | PostgreSQL responds to `SELECT 1` (within 1000ms) & Redis responds to `PING` (within 1000ms) | 503 |
| **`GET /api/health`** | Deep Diagnostic Probe | Monitoring dashboards / Admin CLI | Returns JSON report with latency metrics for DB, Redis, Gemini AI status, and active worker heartbeats | 200 (Degraded/Down = 503) |

### Worker Presence Heartbeat
The worker process emits periodic heartbeats to Redis via `WorkerHeartbeatService`:
- Key: `mindvault:worker:heartbeat:<workerId>`
- TTL: 60 seconds
- Payload: `{ workerId, concurrency, activeJobs, uptime, timestamp }`
- The API's `/api/health` endpoint reads active heartbeat keys to verify that at least one background worker is online.

---

## 3. Logging & Secret Sanitization (H1)

- **Request Logging:** Middleware `requestLogger.ts` logs HTTP method, path, status code, latency, and request ID.
- **Redaction:**
  - Redis connection URLs are stripped of passwords via `sanitizeRedisUrl()`.
  - Gemini API keys are masked via `maskGeminiApiKey()` (`AIzaSy...XXXX`).
  - Error envelopes in production suppress database connection strings and raw stack traces.

---

## 4. Recommended Alerting Thresholds (H4)

For production monitoring (e.g. Datadog, Prometheus/Grafana, or Better Uptime):

| Severity | Alert Rule | Threshold | Trigger Action |
| :---: | :--- | :--- | :--- |
| **P1 — CRITICAL** | API Readiness Failure | `/api/health/ready` returns 503 for > 1 min | Page on-call; restart database/Redis containers |
| **P1 — CRITICAL** | Worker Presence Lost | Zero active worker heartbeats in Redis for > 3 mins | Page on-call; inspect worker container crash loop |
| **P2 — HIGH** | Gemini Quota / Auth Failure | API error rate on `/api/rag` > 5% with code `QUOTA_EXHAUSTED` | Alert team; verify Google Cloud billing & API quota |
| **P2 — HIGH** | Redis Memory Threshold | Redis memory usage > 85% of max allocated | Alert SRE; inspect queue backlog or key eviction |
| **P3 — MEDIUM** | Ingestion Queue Backlog | BullMQ waiting job count > 50 documents | Scale worker concurrency or spawn secondary worker |

---

## 5. Incident Recovery Standard Operating Procedures (H5)

### SOP 1: PostgreSQL Outage or Crash Recovery
1. **Symptom:** `/api/health/ready` returns 503 (`Connected to PostgreSQL: failed`).
2. **Impact:** API returns 500 on authenticated requests; worker halts job processing.
3. **Procedure:**
   - Verify PostgreSQL container / managed service status: `docker ps` or cloud dashboard.
   - Inspect database disk storage space (`df -h`).
   - If restarted, Prisma connection pools automatically reconnect.
   - Run `pnpm demo:check` to verify database recovery and pgvector extension status.

### SOP 2: Redis Outage / Queue Stall Recovery
1. **Symptom:** Worker heartbeat drops; document uploads remain in `QUEUED` state.
2. **Procedure:**
   - Restart Redis service: `docker restart mindvault-redis` or restart managed instance.
   - When Redis returns online, worker reconnects automatically via `ioredis` retry strategy.
   - Run `DispatchRecoveryService`: Worker automatically sweeps documents in `QUEUED` state > 10 minutes and re-dispatches them to BullMQ.

### SOP 3: Google Gemini API Outage or Quota Exhaustion
1. **Symptom:** Generation answers fail with `QUOTA_EXHAUSTED` or `SERVICE_UNAVAILABLE`.
2. **Procedure:**
   - Verify Google Cloud Status Dashboard (Gemini API operational status).
   - Verify `GEMINI_API_KEY` validity in Google AI Studio / GCP Console.
   - In private demo contexts, if external Gemini is unavailable, temporarily set `LLM_PROVIDER=mock` and `EMBEDDING_PROVIDER=mock` in `.env` to restore zero-auth demo capability.

### SOP 4: Application Version Rollback
1. **Procedure:**
   - Because all database migrations in `prisma/migrations` are strictly additive and backwards-compatible, rolling back frontend or API containers to a previous Git commit tag does not require schema rollbacks.
   - Re-deploy previous stable container image or checkout previous commit and rebuild: `pnpm build`.

---

## 6. Operations Audit Verdict

**OPERATIONS VERDICT: APPROVED — HIGH OPERATIONAL READINESS**  
MindVault has comprehensive health endpoints, automated crash recovery, worker heartbeat telemetry, and clear incident recovery runbooks.
