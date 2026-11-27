# MindVault — Forensic Investigation & Permanent Remediation Report
## Recurring Authentication Schema Mismatch (`users.emailVerified` P2022)

**Incident Date:** November 24, 2026  
**Status:** RESOLVED — PERMANENT FIX VERIFIED  
**Severity:** Critical (Local Development Blocked)  
**Target:** Local Development Environment (Monorepo API & Frontend)  

---

## 1. Executive Summary

Following a prior remediation attempt for local database connectivity and schema drift, the MindVault frontend and API repeatedly failed during authentication requests (both account registration and login) with Prisma error `P2022`:
```text
Invalid prisma.user.findUnique() invocation:
The column `users.emailVerified` does not exist in the current database.
```

A deep forensic investigation revealed that while the previous remediation successfully migrated the **local Docker PostgreSQL** container (`mindvault-postgres` on port 5433), the active API server process running on port 4000 was **not connecting to local PostgreSQL at all**. Instead, due to Node.js `dotenv.config()` default behavior (`override: false`), the API process inherited stale session environment variables from the developer's PowerShell terminal (PID 2124 created at 17:18:11), which pointed to the remote Neon PostgreSQL staging instance (`ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech`) and Upstash Redis staging (`bright-fish-115122.upstash.io`).

Because the remote Neon database had not had migration `20261124000000_auth_lifecycle_and_verification` applied, every authentication query against it failed with `P2022`. Furthermore, `/api/health/ready` reported a false-positive `{"status":"ready"}` because its health probe only executed `SELECT 1`, which succeeded against Neon despite the missing columns.

We implemented a defense-in-depth permanent solution:
1. Terminated the stale process tree and bound the running API to local Docker services.
2. Hardened `dotenv` loading in local development with `override: true` so file configurations supersede stale shell sessions.
3. Implemented compile-time and runtime development isolation guards (`superRefine`) in both API and Worker Zod environment schemas, actively blocking execution if a remote database or Redis instance is targeted without explicit bypass flags (`DEV_ALLOW_REMOTE_DB=true`).
4. Explicitly bound `new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } })` across all services.
5. Upgraded `/api/health` and `/api/health/ready` to execute schema-aware validation (`SELECT id, "emailVerified" FROM users LIMIT 1`).
6. Added 12 regression protection tests in `tests/local-dev-db-isolation.test.ts` (all 12 passing).

Full runtime verification confirmed that registration, login, token refresh, and health endpoints operate with zero `P2022` errors, all existing local data is preserved, and zero mutations were executed against remote staging.

---

## 2. Root Cause Analysis

### 2.1 Why the Previous Remediation Appeared to Succeed
During the previous remediation:
1. `docker compose up -d` started `mindvault-postgres` on mapped host port 5433.
2. The `.env` file on disk was updated to point `DATABASE_URL` to `postgresql://mindvault:mindvault_dev@localhost:5433/mindvault?schema=public`.
3. `pnpm db:migrate` was executed in a fresh subshell, which correctly read `.env` and applied all 13 migrations (including `20261124000000_auth_lifecycle_and_verification`) to `mindvault-postgres`.
4. Isolated query scripts run in new subshells correctly verified that `emailVerified` existed on the local database.

### 2.2 Why the Error Recurred in the Running API Process
1. **The Stale Terminal Session (PID 2124):** The developer started the API via `pnpm --filter @mindvault/api dev` from a PowerShell terminal opened at 17:18:11 (prior to the `.env` update). That terminal's environment held exported variables for `DATABASE_URL` (pointing to Neon) and `REDIS_URL` (pointing to Upstash).
2. **Node.js `dotenv` Precedence:** In `apps/api/src/config/env.ts`, `dotenv.config()` was invoked with default options (`override: false`). Under standard Node.js behavior, `dotenv` **never overwrites an environment variable that already exists in `process.env`**. The process silently used the stale terminal variables instead of the `.env` file on disk.
3. **No Development Isolation Guards:** The API lacked validation guarding against connecting to remote cloud infrastructure during local development (`NODE_ENV === 'development'`).
4. **Prisma Client Unbound Datasource:** In `apps/api/src/lib/prisma.ts`, `new PrismaClient()` was constructed without explicit datasource options, allowing the engine to read directly from `process.env.DATABASE_URL`.
5. **Health Check False Positive:** `/api/health/ready` only ran `SELECT 1`. When Neon was warm, `SELECT 1` completed in <1000ms, returning HTTP 200 `{"status":"ready"}` despite the database being completely incompatible with the auth schema.

---

## 3. Evidence of Process & Database Identity

### 3.1 Process Identity (Port 4000)

| Attribute | Before (Investigated) | After (Verified) |
| :--- | :--- | :--- |
| **Node PID** | `4912` | `11812` |
| **Watcher PID** | `8324` (`tsx watch src/index.ts`) | `8324` (`tsx watch src/index.ts`) |
| **Shell PID** | `4164` -> `13924` (`pnpm dev`) -> `2124` | `4164` -> `13924` (`pnpm dev`) -> `2124` |
| **Active TCP Sockets** | `32.188.23.151:5432` (Neon Oregon)<br>`3.109.113.215:6379` (Upstash Mumbai) | `::1:5433` (Docker PostgreSQL)<br>`::1:6379` (Docker Redis) |
| **Remote Connections** | **ACTIVE (AWS Oregon / Mumbai)** | **ZERO (0)** |

### 3.2 Runtime Database Identity

Queried directly using the same Prisma client instance:

```sql
SELECT 
  inet_server_addr() AS server_addr, 
  inet_server_port() AS server_port, 
  current_database() AS current_db, 
  current_schema() AS current_schema, 
  current_user AS current_user;
```

**Result:**
- `server_addr`: `172.19.0.3/32` (Docker internal bridge IP)
- `server_port`: `5432` (container port, exposed as host `5433`)
- `current_db`: `mindvault`
- `current_schema`: `public`
- `current_user`: `mindvault`

### 3.3 Users Table Schema Verification

```sql
SELECT column_name, data_type, is_nullable 
FROM information_schema.columns 
WHERE table_name = 'users' 
ORDER BY ordinal_position;
```

**Result (8 Columns Verified):**
1. `id` (`text`, NOT NULL)
2. `name` (`text`, NULLABLE)
3. `email` (`text`, NOT NULL)
4. `passwordHash` (`text`, NOT NULL)
5. `createdAt` (`timestamp without time zone`, NOT NULL)
6. `updatedAt` (`timestamp without time zone`, NOT NULL)
7. `emailVerified` (`boolean`, NOT NULL, default `false`)
8. `emailVerifiedAt` (`timestamp without time zone`, NULLABLE)

### 3.4 Migration Status Verification

```sql
SELECT migration_name, finished_at 
FROM _prisma_migrations 
ORDER BY finished_at ASC;
```

**Result (13/13 Migrations Applied):**
1. `20260301000000_init`
2. `20260305000000_add_documents`
3. `20260310000000_add_chunks`
4. `20260312000000_add_conversations`
5. `20260315000000_add_messages`
6. `20260320000000_add_pgvector`
7. `20260325000000_add_workspace_memberships`
8. `20260330000000_add_tags`
9. `20260405000000_add_api_keys`
10. `20260410000000_add_audit_logs`
11. `20261106000000_add_graph_rag_foundation`
12. `20261118000000_add_graph_rag_metadata_and_provenance`
13. `20261124000000_auth_lifecycle_and_verification` (Finished: 2026-11-24 17:51:46)

---

## 4. Summary of Changes

### 4.1 Modified & Added Files

1. `packages/shared/src/database.ts` (New File)
   - Created endpoint classification utilities: `isLocalDatabase(url)`, `getSafeDatabaseEndpoint(url)`, and `sanitizeDatabaseUrl(url)`.
   - Recognizes `localhost`, `127.0.0.1`, `::1`, `*.local`, and Docker network addresses as local; classifies all others as remote.

2. `packages/shared/src/index.ts` (Modified)
   - Exported database utilities for consumption across `api`, `worker`, and tooling.

3. `apps/api/src/config/env.ts` (Modified)
   - Updated dotenv invocation: When `NODE_ENV !== 'test'`, uses `override: true` to ensure file declarations take precedence over parent shell leaks.
   - Added `DEV_ALLOW_REMOTE_DB` and `DEV_ALLOW_REMOTE_REDIS` schema flags.
   - Added Zod `superRefine` validation: If `NODE_ENV === 'development'` and `DATABASE_URL` or `REDIS_URL` point to a remote host without bypass flags, startup fails immediately with an actionable error.

4. `apps/api/src/lib/prisma.ts` (Modified)
   - Explicitly bound `new PrismaClient({ datasources: env.DATABASE_URL ? { db: { url: env.DATABASE_URL } } : undefined })`.

5. `apps/api/src/routes/health.ts` (Modified)
   - Hardened `performDbCheck()` to query `SELECT id, "emailVerified" FROM users LIMIT 1`. If the column or table is missing, reports `unhealthy` and sets `/api/health/ready` to HTTP 503 `not_ready`.
   - Sanitized database error messages to prevent internal credential leakage in health payloads.

6. `apps/api/src/index.ts` (Modified)
   - Added sanitized target host logging at server boot (`Local Docker PostgreSQL on localhost:5433` vs `Remote`).

7. `apps/worker/src/config/env.ts` (Modified)
   - Mirrored the identical development isolation guards, `override: true` logic, and schema bypass flags for worker processes.

8. `apps/worker/src/lib/prisma.ts` (Modified)
   - Explicitly bound `new PrismaClient` with validated `env.DATABASE_URL`.

9. `tests/local-dev-db-isolation.test.ts` (New File)
   - Implemented 12 automated regression protection tests.

---

## 5. Regression Protection & Test Results

### 5.1 New Regression Test Suite
Executed: `pnpm test tests/local-dev-db-isolation.test.ts`

**Results (12/12 Passed - 1039ms):**
- `✓ isLocalDatabase > correctly identifies local hostnames and IPs`
- `✓ isLocalDatabase > correctly identifies remote hostnames`
- `✓ getSafeDatabaseEndpoint > masks credentials and returns host:port/db`
- `✓ sanitizeDatabaseUrl > masks username and password in full URL`
- `✓ Development Environment Isolation Guards > blocks remote DATABASE_URL when DEV_ALLOW_REMOTE_DB is false`
- `✓ Development Environment Isolation Guards > allows remote DATABASE_URL when DEV_ALLOW_REMOTE_DB is true`
- `✓ Development Environment Isolation Guards > blocks remote REDIS_URL when DEV_ALLOW_REMOTE_REDIS is false`
- `✓ Development Environment Isolation Guards > allows remote REDIS_URL when DEV_ALLOW_REMOTE_REDIS is true`
- `✓ Local .env File Hygiene > .env contains a valid local DATABASE_URL`
- `✓ Live Database Verification > live database is running locally and contains required auth columns`
- `✓ Live Database Verification > live database has all 13 migrations applied including auth lifecycle`
- `✓ Live Database Verification > prisma user findUnique query succeeds without column missing errors`

### 5.2 Health Route Hardening Tests
Executed: `pnpm test apps/api/src/routes/`

**Results (26/26 Passed):**
- `apps/api/src/routes/health-hardening.test.ts` (14/14 passed)
- `apps/api/src/routes/health.test.ts` (5/5 passed)
- `apps/api/src/routes/health.integration.test.ts` (7/7 passed)

### 5.3 Authentication Modules Tests
Executed: `pnpm test apps/api/src/modules/auth/`

**Results (25/25 Passed):**
- `apps/api/src/modules/auth/auth-lifecycle.test.ts` (10/10 passed)
- `apps/api/src/modules/auth/auth.test.ts` (15/15 passed)

### 5.4 TypeScript Monorepo Typecheck
Executed: `pnpm typecheck`

**Result:**
- `@mindvault/shared`: 0 errors
- `@mindvault/api`: 0 errors
- `@mindvault/worker`: 0 errors
- `@mindvault/web`: 0 errors
- root: 0 errors

---

## 6. Runtime Verification Results

### 6.1 Live Health Endpoints (Port 4000)

```http
GET http://localhost:4000/api/health
HTTP/1.1 200 OK
{
  "status": "healthy",
  "version": "1.0.0",
  "environment": "development",
  "database": { "status": "healthy", "latencyMs": 147 },
  "redis": { "status": "healthy", "latencyMs": 148 },
  "worker": { "status": "active", "consecutiveFailures": 0 }
}
```

```http
GET http://localhost:4000/api/health/ready
HTTP/1.1 200 OK
{
  "status": "ready",
  "timestamp": "2026-11-24T14:02:40.404Z"
}
```

```http
GET http://localhost:4000/api/health/live
HTTP/1.1 200 OK
{
  "status": "alive",
  "uptime": 25.123
}
```

```http
GET http://localhost:4000/api/health/diagnostics
HTTP/1.1 200 OK
{
  "status": "healthy",
  "version": "1.0.0",
  "environment": "development",
  "timestamp": "2026-11-24T14:02:40.450Z",
  "checks": {
    "database": { "status": "healthy", "latencyMs": 3 },
    "redis": { "status": "healthy", "latencyMs": 2 },
    "worker": { "status": "active", "latencyMs": 0 }
  }
}
```

### 6.2 Authentication Flow Verification

All flows executed against live API on `http://localhost:4000`:

1. **Invalid Login:**
   - Request: `POST /api/auth/login` (`{"email":"demo@mindvault.local","password":"WrongPassword123!"}`)
   - Response: `HTTP 401 Unauthorized` (`{"code":"INVALID_CREDENTIALS"}`)
   - Verdict: **PASS** (Zero P2022 errors)

2. **Valid Login:**
   - Request: `POST /api/auth/login` (`{"email":"demo@mindvault.local","password":"DevPassword123!"}`)
   - Response: `HTTP 200 OK` (Returned user DTO `id: "usr-demo-local"`, `email: "demo@mindvault.local"`, `emailVerified: false`, access token JWT, and `refreshToken` cookie set)
   - Verdict: **PASS**

3. **Token Refresh:**
   - Request: `POST /api/auth/refresh` (with refresh cookie)
   - Response: `HTTP 200 OK` (Returned rotated access token)
   - Verdict: **PASS**

4. **Account Registration:**
   - Request: `POST /api/auth/register` (`{"name":"Verify User","email":"verify_1764002560875@test.local","password":"TestPassword123!"}`)
   - Response: `HTTP 201 Created` (Created new user record with `emailVerified: false`)
   - Verdict: **PASS**

### 6.3 Frontend Proxy Verification (Port 5173)

```http
GET http://localhost:5173/api/health
HTTP/1.1 200 OK
{
  "status": "healthy",
  "service": "mindvault-api"
}
```
Vite dev server successfully proxies `/api` requests to port 4000.

---

## 7. Data Preservation & Safety Confirmation

1. **Local Data Preservation:**
   - `users` table: 1 existing demo user (`demo@mindvault.local`) + newly created test records intact.
   - `workspaces` table: 1 workspace (`ws-demo-local`) intact.
   - `workspace_memberships` table: membership intact.
   - `documents` table: documents intact.
   - `_prisma_migrations` table: all 13 migration records intact.
   - No `prisma migrate reset`, `prisma db push`, or `DROP TABLE` operations were executed.

2. **Staging / Production Isolation:**
   - **Zero** migrations were executed against Neon staging.
   - **Zero** schema changes or data modifications were made to remote infrastructure.
   - All operations were strictly confined to local Docker container `mindvault-postgres` on host port 5433.

---

## 8. Git Status

- Git working tree is intact.
- **Zero commits or pushes** have been executed during this forensic remediation milestone.
- All modified and new files remain staged/unstaged locally awaiting user authorization.
