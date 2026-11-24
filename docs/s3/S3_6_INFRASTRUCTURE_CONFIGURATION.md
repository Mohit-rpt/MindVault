# MindVault — S3.6 Infrastructure Configuration & Environment Inventory

**Milestone:** S3.6 — Controlled Staging Deployment, Infrastructure Setup & Live Verification  
**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Audit Date:** 2026-11-24  
**Scope:** Complete Component Configuration Specifications, Manifests, Runtime Settings & Secret Sanitization  

---

## 1. Component Configuration Inventory

### 1.1 Web Frontend Specification

| Configuration Key | Staging Value / Setting | Rationale & Security Posture |
| :--- | :--- | :--- |
| **Build Command** | `pnpm --filter @mindvault/web build` | Vite 6 production compilation |
| **Build Output Directory** | `apps/web/dist` | Contains hashed static assets (`.js`, `.css`, `index.html`) |
| **SPA Fallback Routing** | Single-page application rewrites to `/index.html` | Client-side routing handled by React Router DOM |
| **API Base URL** | `""` (Empty string for relative `/api/*`) | Enables single-origin reverse proxying without CORS friction |
| **Edge Proxy** | `functions/api/[[path]].ts` (Cloudflare) / `nginx.staging.conf` | Proxies `/api/*` to Render API (`https://mindvault-api-7xqh.onrender.com`) |
| **Cookie Handling** | `credentials: 'include'` on all fetch calls | Transmits `mindvault_refresh_token` as a same-site first-party cookie |
| **Interactive Showcase** | Routes `/showcase` and `/` with zero-auth demo data | Instant evaluation without requiring registration |
| **Cache-Control Headers** | `public, max-age=31536000, immutable` for `/assets/*` | Aggressive caching for hashed bundles; `no-cache` for `index.html` |

---

### 1.2 Express API Backend Specification

| Configuration Key | Staging Value / Setting | Rationale & Security Posture |
| :--- | :--- | :--- |
| **Build Command** | `pnpm --filter @mindvault/api build` | Generates compiled JavaScript in `apps/api/dist` |
| **Start Command** | `node apps/api/dist/index.js` | Direct execution via Node.js 22 runtime |
| **Port & Host Binding** | `PORT=4000` (or injected `$PORT`), `0.0.0.0` | Binds to all interfaces inside container/cloud environment |
| **CORS Policy** | Whitelists staging frontend origins (`env.CORS_ORIGIN`) | Credentials allowed (`access-control-allow-credentials: true`) |
| **Payload Limits** | JSON: 10 MB; Multipart uploads: 50 MB | Protects memory against buffer exhaustion attacks |
| **Rate Limiting** | Redis-backed distributed token bucket limiters | Strict rate limiting on `/api/rag/answer`, `/stream`, `/search` |
| **SSE Streaming** | `Content-Type: text/event-stream`, `Cache-Control: no-cache` | Unbuffered real-time token delivery to clients |
| **Graceful Shutdown** | Intercepts `SIGTERM` / `SIGINT` with 30s deadline | Closes active HTTP connections, flushes logs, closes DB pool |
| **Health Endpoints** | `GET /api/health`, `/api/health/ready`, `/api/health/live` | Probes DB ping, Redis status, uptime, and memory usage |

---

### 1.3 Decoupled Background Worker Specification

| Configuration Key | Staging Value / Setting | Rationale & Security Posture |
| :--- | :--- | :--- |
| **Build Command** | `pnpm --filter @mindvault/worker build` | Compiles worker pipeline and graph extraction logic |
| **Start Command** | `node apps/worker/dist/index.js` | Executes headless background consumer |
| **Worker Classification** | `WORKER_TYPE=cloud` | Consumes BullMQ cloud queues (`*-cloud`) exclusively |
| **Concurrency** | `WORKER_CONCURRENCY=1` (or 2) | Bounded task execution; prevents Gemini API rate spikes |
| **Queue Subscriptions** | `document-processing--<wsId>--cloud`, `graph-extraction--*` | Dynamically registers listeners for discovered workspaces |
| **Heartbeat Reporting** | Key `mindvault:worker:heartbeat` in Redis (15s interval, 35s TTL) | Real-time worker liveness visibility without HTTP ports |
| **Job Failure Policy** | `removeOnFail: false`, updates document to `FAILED` | Preserves failure context for auditing; zero silent drops |
| **Shutdown Sequence** | Pauses workers, drains active jobs, 60s timeout | Zero data corruption or orphaned locks during restarts |

---

### 1.4 PostgreSQL & pgvector Database Specification

| Configuration Key | Staging Value / Setting | Rationale & Security Posture |
| :--- | :--- | :--- |
| **Engine & Version** | PostgreSQL 16.6 (Neon Serverless) | ACID compliance, JSONB support, relational integrity |
| **Vector Extension** | `pgvector` v0.8.6 Active | Supports 768-dimensional dense vectors (`vector(768)`) |
| **Distance Metric** | Cosine Distance (`<=>`) / Inner Product | Optimal for Gemini embedding vector similarity |
| **Connection Pooling** | PgBouncer on port 5432 (`-pooler` endpoint) | Prevents connection starvation during traffic bursts |
| **Direct Migration URL** | Direct unpooled URL on port 5432 | Required for transactional schema migrations via Prisma |
| **Transport Encryption** | SSL Mode `require` (`sslmode=require`) | All traffic between API/Worker and DB is encrypted in transit |
| **Backup & Recovery** | Neon point-in-time recovery (PITR) & branching | Instant staging branch creation from production snapshots |

---

### 1.5 Redis & BullMQ Queue Specification

| Configuration Key | Staging Value / Setting | Rationale & Security Posture |
| :--- | :--- | :--- |
| **Engine & Provider** | Upstash Serverless Redis 7 (or Docker Redis 7) | High-performance in-memory cache and queue broker |
| **Transport Security** | Native TLS (`rediss://`) on port 6379 with SNI | Enforces encrypted socket communication |
| **BullMQ Configuration** | `maxRetriesPerRequest: null`, `enableOfflineQueue: false` | Required by BullMQ worker blocking commands (`BRPOPLPUSH`) |
| **Eviction Hardening** | `maxmemory-policy noeviction` | Protects queue states, job payloads, and retry counters |
| **Graph Advisory Locks** | Atomic Lua scripts (`LUA_ACQUIRE_LEASE_SCRIPT`, etc.) | Prevents concurrent race conditions during graph ingestion |
| **Reconnection Backoff** | Exponential backoff capped at 5000ms | Handles transient network drops without cascading failures |

---

## 2. Environment Variable Configuration Matrix

All staging environment variables are managed securely through platform environment controls (Render Environment Settings, local `.env` with strict `.gitignore` protection).

```ini
# ==============================================================================
# 1. Runtime & Environment Mode
# ==============================================================================
NODE_ENV=production
PORT=4000
CORS_ORIGIN=https://mindvault-web.pages.dev,http://localhost:8080,http://localhost:5173

# ==============================================================================
# 2. Authentication & Session Secrets (Min 32 Characters)
# ==============================================================================
JWT_ACCESS_SECRET=[REDACTED_STAGING_JWT_SECRET_32_CHARS]
JWT_ACCESS_EXPIRY=15m
COOKIE_SECRET=[REDACTED_STAGING_COOKIE_SECRET_32_CHARS]
REFRESH_TOKEN_EXPIRY_DAYS=7

# ==============================================================================
# 3. Database Connectivity (Neon PostgreSQL + pgvector)
# ==============================================================================
DATABASE_URL=postgresql://[REDACTED]@ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech/neondb?sslmode=require
DIRECT_URL=postgresql://[REDACTED]@ep-patient-wind-armyo4l4.c-4.us-west-2.aws.neon.tech/neondb?sslmode=require

# ==============================================================================
# 4. Queue & Cache Connectivity (Upstash Redis TLS)
# ==============================================================================
REDIS_URL=rediss://default:[REDACTED]@bright-fish-115122.upstash.io:6379
DEV_ALLOW_REMOTE_REDIS=true

# ==============================================================================
# 5. Worker Configuration
# ==============================================================================
WORKER_TYPE=cloud
WORKER_CONCURRENCY=1

# ==============================================================================
# 6. Object Storage (Tigris S3 Compatible)
# ==============================================================================
STORAGE_PROVIDER=s3
STORAGE_ENDPOINT=https://t3.storage.dev
STORAGE_BUCKET=mindvault-staging-documents
STORAGE_REGION=auto
STORAGE_ACCESS_KEY_ID=[REDACTED_ACCESS_KEY]
STORAGE_SECRET_ACCESS_KEY=[REDACTED_SECRET_KEY]
STORAGE_FORCE_PATH_STYLE=false

# ==============================================================================
# 7. AI Provider (Google Gemini API)
# ==============================================================================
LLM_PROVIDER=gemini
EMBEDDING_PROVIDER=gemini
GEMINI_API_KEY=[REDACTED_GEMINI_API_KEY]
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_EMBEDDING_MODEL=gemini-embedding-2
LLM_REQUEST_TIMEOUT=30000
LLM_MAX_OUTPUT_TOKENS=2048
LLM_TEMPERATURE=0.2
```

---

## 3. Secret Sanitization & Exposure Safeguards

MindVault implements five non-negotiable security rules across all infrastructure layers:

1. **Zero Secret Leakage in Logs:**
   - Database URLs are sanitized via `sanitizeDatabaseUrl()` (`postgresql://[REDACTED]@host...`).
   - Redis URLs are sanitized via `sanitizeRedisUrl()` (`rediss://default:[REDACTED]@host...`).
   - Tokens and API keys are masked using `maskSecretValue()` (`AQ.A...[REDACTED]...jaMA`).
2. **Zero Backend Secrets in Frontend Bundles:**
   - No `DATABASE_URL`, `JWT_ACCESS_SECRET`, `COOKIE_SECRET`, or `GEMINI_API_KEY` is ever prefixed with `VITE_`.
   - Verified in bundle audit: Vite build contains zero backend tokens or database connection strings.
3. **No Unencrypted Channels:**
   - Staging database enforces `sslmode=require`.
   - Staging Redis uses native TLS over port 6379 (`rediss://`).
   - Staging API is served over Cloudflare edge HTTPS with HTTP Strict Transport Security (`max-age=15552000; includeSubDomains; preload`).
4. **Isolated Queue Namespaces:**
   - Queue keys are strictly partitioned by workspace ID and capability (`document-processing--<wsId>--cloud`).
   - Staging workers never touch or dequeue jobs belonging to other environments.
5. **No Production Access in Staging:**
   - Staging secrets and database endpoints are completely distinct from any future production environments.
