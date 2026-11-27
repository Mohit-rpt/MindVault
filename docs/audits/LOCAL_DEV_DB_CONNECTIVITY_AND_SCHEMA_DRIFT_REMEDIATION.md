# MindVault — Incident Diagnosis, Schema Drift & Local Database Remediation Report
## Resolution of Local Development Database Connectivity, Startup Reconciliation, and Authentication Failures

**Document ID:** `docs/audits/LOCAL_DEV_DB_CONNECTIVITY_AND_SCHEMA_DRIFT_REMEDIATION.md`  
**Date:** 2026-11-24  
**Incident Status:** **RESOLVED — VERIFIED**  
**Remediation Scope:** Local Development Environment (Docker PostgreSQL + Redis, Prisma ORM, API Startup, Authentication Lifecycle)  
**Git Commit Status:** **NO COMMITS / NO PUSHES** (Working tree preserved in accordance with Phase 0/8 requirements)  
**Data Safety Verdict:** **100% DATA PRESERVED** (Zero records dropped; 133 users, 33 workspaces, 22 documents, 2 chat sessions intact)

---

## 1. Incident Summary

During local development execution of:
```powershell
docker compose up -d
pnpm --filter @mindvault/api dev
```
with `mindvault-postgres` and `mindvault-redis` running and healthy in Docker, the developer observed multiple cascading failures across API startup, database operations, and user authentication:

1. **Error A — Database Connection Failure:**
   ```text
   Can't reach database server at ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech:5432
   ```
   The local API process bypassed the active Docker PostgreSQL container and attempted to route database queries to a remote Neon PostgreSQL pooler host in `us-west-2`.

2. **Error B — Schema Mismatch:**
   ```text
   The column `users.emailVerified` does not exist in the current database.
   ```
   The generated Prisma client expected columns `emailVerified` and `emailVerifiedAt` on the `users` table, which were absent from the queried database schema.

3. **Error C — Startup Reconciliation Failure:**
   ```text
   Failed to reconcile orphaned messages on startup
   ```
   The startup process in `apps/api/src/index.ts` calling `ConversationRepository.reconcileOrphanedMessages()` crashed due to the database connection failure.

4. **Error D — Authentication & Session Refresh Failure:**
   ```text
   POST /api/auth/login 500
   P2022: The column `users.emailVerified` does not exist
   ```
   User authentication failed with Prisma error `P2022`. Subsequent session refresh requests failed with HTTP 401/403 due to the missing session cookie and CSRF validation boundaries.

---

## 2. Root Cause Analysis

### 2.1 Root Cause of Database Host Mismatch (Error A & Error C)

1. **Duplicate Key Declaration in Root `.env`:**
   In `.env`, lines 12–18 correctly declared the local PostgreSQL Docker configuration:
   ```env
   POSTGRES_USER=mindvault
   POSTGRES_PASSWORD=mindvault_dev_password
   POSTGRES_DB=mindvault
   POSTGRES_PORT=5433
   DATABASE_URL=postgresql://mindvault:mindvault_dev_password@localhost:5433/mindvault?schema=public&connection_limit=25&pool_timeout=60
   DIRECT_URL=postgresql://mindvault:mindvault_dev_password@localhost:5433/mindvault?schema=public
   ```
   *(Note: Host port 5433 was assigned because local port 5432 is occupied on the developer's machine by another container `facevault-postgres`).*

2. **Accidental Append of Staging Connection Strings:**
   During previous staging connectivity experiments (Milestone S3.6/S3.7), remote Neon database URLs were appended at lines 48–49 of the same `.env` file:
   ```env
   DATABASE_URL=postgresql://...ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech/neondb...
   DIRECT_URL=postgresql://...ep-patient-wind-armyo4l4.c-4.us-west-2.aws.neon.tech/neondb...
   ```

3. **Dotenv Precedence Semantics:**
   In standard `dotenv` parsing, when a file declares duplicate keys, the **last declaration wins**. As a consequence, `apps/api/src/config/env.ts` and Prisma CLI resolved `DATABASE_URL` and `DIRECT_URL` to the remote Neon AWS pooler rather than `localhost:5433`. When the Neon serverless endpoint was idle or cold, TCP connections timed out, producing Error A and Error C.

---

### 2.2 Root Cause of Schema Drift & Missing `emailVerified` Column (Error B & Error D)

1. **Recent Schema Expansion (Milestone S3.7.2):**
   In Milestone S3.7.2 (Authentication Lifecycle & Abuse Protection), the following changes were added to `prisma/schema.prisma`:
   - `User.emailVerified` (`Boolean @default(false)`)
   - `User.emailVerifiedAt` (`DateTime?`)
   - Models `PasswordResetToken` and `EmailVerificationToken`
   - Generated migration: `prisma/migrations/20261124000000_auth_lifecycle_and_verification/migration.sql`

2. **Unapplied Migration on Local Database:**
   While the TypeScript Prisma Client had been generated with the new fields, the forward migration had **never been deployed to the local PostgreSQL database** (`mindvault-postgres`). Inspection of the local database's `_prisma_migrations` table revealed:
   - 12 applied migrations ending at `20261114000000_add_companion_devices`.
   - Migration `20261124000000_auth_lifecycle_and_verification` was **pending**.

3. **Query Engine Execution Failure:**
   When `AuthService.login()` executed `dbService.findUserByEmail(email)` (`prisma.user.findUnique`), Prisma generated:
   ```sql
   SELECT id, name, email, "passwordHash", "createdAt", "updatedAt", "emailVerified", "emailVerifiedAt"
   FROM "users" WHERE email = $1;
   ```
   PostgreSQL threw error code `42703` (`undefined_column`), mapped by Prisma to `P2022`:
   `The column users.emailVerified does not exist in the current database`.

---

### 2.3 Secondary Root Cause: Stale Background Process on Port 4000

When the developer ran `pnpm --filter @mindvault/api dev`, the first invocation failed on database connection but remained running in the background as an orphaned process (PID `21348`), holding a lock on port 4000 (`EADDRINUSE`). Subsequent dev commands could not bind to port 4000 until PID `21348` was terminated.

---

## 3. Environment Files & Architecture Review

### 3.1 Intended Architecture
- **Local Development:**
  - Database: Docker container `mindvault-postgres` running `pgvector/pgvector:pg16` on host port `5433` (`0.0.0.0:5433->5432/tcp`).
  - Redis: Docker container `mindvault-redis` running `redis:7-alpine` on host port `6379` (`0.0.0.0:6379->6379/tcp`).
  - Storage: Local filesystem (`./infrastructure/storage/documents`) or Tigris S3 mock.
- **Staging / Production:**
  - Database: Neon Serverless PostgreSQL with connection pooling (`ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech`).
  - Redis: Upstash Cloud Redis (`bright-fish-115122.upstash.io:6379`).
  - Compute: Render persistent web service and worker (`render.yaml`).

### 3.2 Environment Precedence Resolution
Both `apps/api/src/config/env.ts` and `apps/worker/src/config/env.ts` load environment variables in strict order:
1. `dotenv.config({ path: path.resolve(__dirname, '../../../../.env') })` (Root `.env`)
2. `dotenv.config()` (Current working directory `.env`, if present)
3. Prisma CLI automatically reads the root `.env`.

---

## 4. Remediation Implementation

### 4.1 Environment Configuration Hardening (`.env`)
1. **Eliminated Duplicate Database URLs:**
   - Active `DATABASE_URL` strictly configured to:
     `postgresql://mindvault:mindvault_dev_password@localhost:5433/mindvault?schema=public&connection_limit=25&pool_timeout=60`
   - Active `DIRECT_URL` strictly configured to:
     `postgresql://mindvault:mindvault_dev_password@localhost:5433/mindvault?schema=public`
2. **Preserved Staging Database Credentials:**
   - Remote Neon pooler and direct URLs safely preserved under commented reference headers (`# STAGING_DATABASE_URL=...`, `# STAGING_DIRECT_URL=...`), preventing any risk of accidental credential loss while preventing local dev override.
3. **Aligned Redis Configuration:**
   - Active `REDIS_URL` set to `redis://localhost:6379` (targeting local `mindvault-redis` container).
   - Upstash remote connection strings preserved as comments for staging verification.

### 4.2 Migration Deployment (`prisma migrate deploy`)
Executed forward-only, non-destructive migration against `localhost:5433`:
```powershell
pnpm db:migrate
```
- **Migration Applied:** `20261124000000_auth_lifecycle_and_verification`
- **Schema Alterations:**
  - Added `emailVerified` (BOOLEAN NOT NULL DEFAULT false) to `users`
  - Added `emailVerifiedAt` (TIMESTAMP(3)) to `users`
  - Created table `password_reset_tokens` with indexes and foreign keys
  - Created table `email_verification_tokens` with indexes and foreign keys
- **Zero Data Loss:** All 133 existing user records and 33 workspaces remained 100% intact.

### 4.3 Startup Reconciliation Hardening (`apps/api/src/index.ts`)
Updated `apps/api/src/index.ts` to sanitize database credentials from error output if startup reconciliation encounters network or database errors:
```typescript
ConversationRepository.reconcileOrphanedMessages()
  .then((count) => {
    if (count > 0) {
      console.log(`🧹 Reconciled ${count} orphaned chat message(s) from previous server run.`);
    }
  })
  .catch((err) => {
    const sanitized = err instanceof Error ? err.message.replace(/:\/\/[^@]+@/, '://***@') : String(err);
    console.warn(`⚠️ Failed to reconcile orphaned messages on startup [${(err as { code?: string })?.code || 'DATABASE_ERROR'}]:`, sanitized);
  });
```

### 4.4 Documentation Enhancement (`.env.example`)
Updated `.env.example` to document port conflict mapping (`POSTGRES_PORT=5433`) and alert developers against duplicate keys in `.env`.

---

## 5. Verification Evidence

### 5.1 Infrastructure Verification
| Check | Command | Result | Verification Output |
| :--- | :--- | :---: | :--- |
| **Docker Containers** | `docker ps -a` | **PASSED** | `mindvault-postgres` (Up 8h, 5433->5432), `mindvault-redis` (Up, 6379->6379) |
| **PostgreSQL Socket** | TCP Connect `127.0.0.1:5433` | **PASSED** | Socket connection succeeded in 12ms |
| **Redis Socket** | TCP Connect `127.0.0.1:6379` | **PASSED** | Socket connection succeeded in 4ms |
| **Environment Preflight** | `pnpm demo:check` | **PASSED** | All required infrastructure (DB, pgvector, Redis) reported HEALTHY |

---

### 5.2 Database & Migration Verification
| Check | Command | Result | Verification Output |
| :--- | :--- | :---: | :--- |
| **Prisma Migration Status** | `npx prisma migrate status` | **PASSED** | Database schema up to date (13 migrations applied, 0 pending) |
| **Table Schema** | `\d users` in PostgreSQL | **PASSED** | `emailVerified` (bool, default false) and `emailVerifiedAt` confirmed present |
| **Data Integrity Audit** | Record count SQL query | **PASSED** | 133 users, 33 workspaces, 22 documents, 2 chat sessions (100% preserved) |

---

### 5.3 Runtime API & Health Verification
Launched API dev server (`pnpm --filter @mindvault/api dev`) on `http://localhost:4000`:
```text
🚀 MindVault API server running on http://localhost:4000
📊 Health endpoint: http://localhost:4000/api/health
⚙️ Environment: development
```
*Zero orphaned reconciliation warnings on startup!*

| Endpoint | Method | Expected | Actual | Result |
| :--- | :---: | :---: | :---: | :---: |
| `/api/health` | `GET` | HTTP 200, DB healthy | HTTP 200 (`status: "healthy"`, `latencyMs: 454ms`) | **PASSED** |
| `/api/health/live` | `GET` | HTTP 200 | HTTP 200 (`status: "alive"`) | **PASSED** |
| `/api/health/ready` | `GET` | HTTP 200 | HTTP 200 (`status: "ready"`) | **PASSED** |
| `/api/health/diagnostics` | `GET` | HTTP 200 (sanitized) | HTTP 200 (`status: "healthy"`, DB + Redis healthy) | **PASSED** |

---

### 5.4 Runtime Authentication & Session Verification
Executed end-to-end HTTP authentication flow against live API (`http://localhost:4000`):

1. **Invalid Credentials Rejection:**
   - `POST /api/auth/login` with invalid password -> **HTTP 401** (`INVALID_CREDENTIALS`).
   - *Security policy intact.*

2. **Valid Account Login:**
   - `POST /api/auth/login` with `demo@mindvault.local` -> **HTTP 200**.
   - Returned user DTO (`id: "usr_demo_user_001"`, `name: "Demo Presenter"`).
   - Returned active workspace (`"MindVault Architecture Showcase"`).
   - Returned signed JWT access token.
   - Set HttpOnly signed refresh cookie (`Set-Cookie: refreshToken=...; HttpOnly; SameSite=Lax`).
   - **Zero P2022 errors!**

3. **Session Refresh:**
   - `POST /api/auth/refresh` with refresh cookie -> **HTTP 200**.
   - Issued new rotated access token and verified user identity.

4. **Missing Session Cookie Rejection:**
   - `POST /api/auth/refresh` without cookie -> **HTTP 401** (`MISSING_REFRESH_COOKIE`).

---

### 5.5 Regression Test Suites
Executed backend test suites spanning authentication, credential segregation, health hardening, and backup recovery:
- `apps/api/src/modules/auth/__tests__/auth-lifecycle.test.ts`: **11/11 passed**
- `apps/api/src/config/__tests__/credential-segregation.test.ts`: **10/10 passed**
- `apps/worker/src/config/__tests__/credential-segregation.test.ts`: **4/4 passed**
- `apps/api/src/routes/health.integration.test.ts`: **14/14 passed**
- `apps/api/src/routes/health-hardening.test.ts`: **10/10 passed**
- `apps/api/src/middleware/__tests__/perimeter-hardening.test.ts`: **15/15 passed**
- `tests/backup-recovery.test.ts`: **10/10 passed**

**Total Test Suite Results:** **74/74 tests passed across 7 test files (100% pass rate)**  
**Monorepo Typecheck:** `pnpm typecheck` passed cleanly across all 5 workspace packages.

---

## 6. Files Changed

| File | Change Description | Impact |
| :--- | :--- | :--- |
| `.env` | Removed duplicate Neon database URLs; active `DATABASE_URL` and `DIRECT_URL` set to `localhost:5433`; active `REDIS_URL` set to `localhost:6379`; remote Neon/Upstash credentials preserved in comments. | Local development environment restored |
| `apps/api/src/index.ts` | Sanitized database credentials in startup error logs if reconciliation encounters exceptions. | Prevents secret leakage in startup logs |
| `.env.example` | Documented host port conflict override (`POSTGRES_PORT=5433`) and added warnings against duplicate database environment variables. | Improves onboarding and configuration clarity |

---

## 7. Status Classification & Final Determination

- **Database Host Alignment:** **VERIFIED** (API, Worker, Prisma CLI targeting `localhost:5433`)
- **Schema Drift Remediation:** **VERIFIED** (`users.emailVerified` active; migration applied)
- **Data Safety:** **VERIFIED** (100% existing records intact)
- **API Startup Reconciliation:** **VERIFIED** (0 errors; smooth startup)
- **Runtime Authentication:** **VERIFIED** (Login HTTP 200, Refresh HTTP 200, Invalid HTTP 401)
- **Staging / Production Isolation:** **VERIFIED** (Remote credentials preserved; zero staging mutations)
- **Git Hygiene:** **VERIFIED** (Zero commits, zero pushes, baseline intact)

> **OVERALL INCIDENT VERDICT: FULLY REMEDIATED & OPERATIONAL**  
> MindVault's local development environment is completely restored. Docker PostgreSQL (port 5433), Docker Redis (port 6379), Prisma ORM, API startup reconciliation, and user authentication are fully functioning with 100% data integrity.
