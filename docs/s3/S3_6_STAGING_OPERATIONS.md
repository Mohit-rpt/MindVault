# MindVault — S3.6 Staging Operations, Monitoring & Recovery Runbook

**Milestone:** S3.6 — Controlled Staging Deployment, Infrastructure Setup & Live Verification  
**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Version:** 1.0.0  
**Scope:** Operational Monitoring, Telemetry Probes, Log Access, Incident Response & Disaster Recovery Runbooks  

---

## 1. Operational Telemetry & Monitoring Signals

MindVault provides distinct observability probes and telemetry across each infrastructure tier:

### 1.1 Health Endpoints & Probes

| Health Check | Endpoint / Command | Operational Guarantee | Normal Response |
| :--- | :--- | :--- | :--- |
| **API Overall Health** | `GET /api/health` | Verifies process uptime, memory RSS, DB latency | `{"status":"healthy","service":"mindvault-api",...}` |
| **Readiness Probe** | `GET /api/health/ready` | Probes active database connection pool | `{"status":"ready","database":"connected"}` |
| **Liveness Probe** | `GET /api/health/live` | Confirms HTTP event loop is unblocked | `{"status":"live","uptime":<seconds>}` |
| **Worker Liveness** | Redis key `mindvault:worker:heartbeat` | Reports worker hostname, PID, concurrency (15s interval, 35s TTL) | Key exists with valid TTL |
| **Redis Connectivity** | `pnpm redis:smoke` | Probes TCP/TLS, PING latency, and BullMQ queue mechanics | `RESULT: REDIS INFRASTRUCTURE FULLY VERIFIED` |
| **Worker Preflight** | `pnpm worker:preflight` | Comprehensive preflight across all 6 dependencies | `RESULT: LOCAL WORKER PREFLIGHT PASSED` |

---

### 1.2 Telemetry Metrics & Normal Operating Ranges

| Metric | Target Normal Range | Alert Threshold | Remediation Action |
| :--- | :--- | :--- | :--- |
| **API Memory (RSS)** | 90 MB – 140 MB | > 350 MB | Trigger graceful container restart |
| **DB Query Latency** | 50 ms – 250 ms | > 1000 ms | Inspect connection pooler saturation |
| **Redis PING Latency** | 30 ms – 100 ms | > 500 ms | Check network route or Upstash quota |
| **Queue Backlog** | 0 – 5 jobs | > 25 jobs | Increase worker concurrency or inspect stalls |
| **Gemini API Latency** | 800 ms – 2500 ms | > 8000 ms | Rely on retry backoff; verify quota limits |

---

## 2. Operational Incident Response Runbooks

### Runbook 1: API Unavailable / Crashed
1. **Symptom:** `GET /api/health` returns 502/503 or connection timeout.
2. **Immediate Diagnostics:**
   - In Render Dashboard, inspect **Logs** tab for uncaught exceptions or OOM kill signals.
   - Run local container logs if testing locally: `docker compose -f docker-compose.staging.yml logs api`.
3. **Recovery Procedure:**
   - Verify database endpoint is healthy (`ep-patient-wind-armyo4l4...`).
   - If container ran out of memory, verify payload limit guards.
   - Trigger manual redeploy in Render: Select **Manual Deploy** $\rightarrow$ **Deploy latest commit**.

---

### Runbook 2: Background Worker Unavailable / Stalled
1. **Symptom:** Document uploads remain in `QUEUED` state indefinitely; heartbeat key `mindvault:worker:heartbeat` expires.
2. **Immediate Diagnostics:**
   - Run `pnpm worker:preflight` to identify which upstream dependency is unreachable.
   - Inspect Redis queue length via `pnpm redis:smoke`.
3. **Recovery Procedure:**
   - For host worker: Restart worker using `.\scripts\start-local-worker.ps1 -Mode dev -Concurrency 1`.
   - The worker's startup sequence will automatically acquire the graph advisory lock, run `GraphReconciliationService`, and recover any orphaned or stalled jobs without data loss.

---

### Runbook 3: Upstash Redis Connectivity Interruption
1. **Symptom:** API logs `ECONNREFUSED` or `ETIMEDOUT` to Upstash; BullMQ throws `MaxRetriesPerRequestError`.
2. **Immediate Diagnostics:**
   - Run `pnpm redis:smoke` to check TLS handshake and PING latency.
   - Check Upstash Console for bandwidth or daily command quota exhaustion (10,000 commands/day on Free tier).
3. **Recovery Procedure:**
   - If commands quota is exhausted, allow daily quota reset (midnight UTC) or switch staging to local Redis simulation (`6380:6379`) via `REDIS_URL=redis://localhost:6380`.
   - BullMQ will automatically reconnect once Redis becomes available; in-flight job states are preserved.

---

### Runbook 4: Database Connectivity Interruption
1. **Symptom:** `GET /api/health/ready` returns 503; API logs `Can't reach database server`.
2. **Immediate Diagnostics:**
   - Verify Neon serverless endpoint status. Neon automatically pauses compute endpoints after inactivity; the first connection can take ~3–5 seconds to resume.
   - Verify direct connection via `pnpm demo:check`.
3. **Recovery Procedure:**
   - Neon endpoints auto-resume immediately upon inbound TCP traffic.
   - If credentials expired or changed, update `DATABASE_URL` in Render Environment Settings.

---

### Runbook 5: Google Gemini API Rate Limit / Quota Exhaustion
1. **Symptom:** Worker logs `GoogleGenAIError: [429 Resource Exhausted]`.
2. **Immediate Diagnostics:**
   - Check Google AI Studio console for project request quota.
   - Inspect worker concurrency: Verify `WORKER_CONCURRENCY=1`.
3. **Recovery Procedure:**
   - MindVault's Gemini provider automatically executes exponential backoff with jitter across 5 retry attempts.
   - If quota is fully exhausted, in-flight jobs remain safely in BullMQ wait list (`removeOnFail: false`).
   - The worker pauses polling, allowing quota replenishment before reprocessing.

---

### Runbook 6: Queue Backlog Accumulation
1. **Symptom:** Large number of documents waiting in `QUEUED` status; queue size > 20.
2. **Recovery Procedure:**
   - Temporarily increase worker concurrency from 1 to 2 in configuration (`WORKER_CONCURRENCY=2`).
   - Verify that Gemini API quota accommodates the increased throughput.
   - Monitor worker CPU and memory usage to ensure stability.

---

### Runbook 7: Failed Database Migration
1. **Symptom:** `pnpm db:migrate` fails with schema conflict error.
2. **Recovery Procedure:**
   - Check migration log: `pnpm prisma migrate status --schema=prisma/schema.prisma`.
   - Never edit applied migration files.
   - Because all MindVault migrations are purely additive, identify the failing constraint or table and resolve using a forward-only fix migration.
   - Neon point-in-time recovery (PITR) allows rolling back staging database branches instantly if required.

---

### Runbook 8: Frontend Reverse Proxy Configuration Issue
1. **Symptom:** Frontend displays network error `Failed to fetch /api/...` or session loss on reload.
2. **Recovery Procedure:**
   - Verify `functions/api/[[path]].ts` is deployed on Cloudflare Pages.
   - Check that `BACKEND_API_URL` environment variable on Cloudflare Pages matches `https://mindvault-api-7xqh.onrender.com`.
   - Verify CORS origin on Render includes the Cloudflare Pages domain (`https://mindvault-web.pages.dev`).

---

## 3. Operations Verification Verdict

**Verdict:** **STAGING OPERATIONS & MONITORING RUNBOOKS COMPLETE**

All operational telemetry endpoints, health probes, alerting thresholds, and failure-recovery runbooks are documented and ready for staging maintenance.
