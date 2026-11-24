# MindVault — S3.4 Environment & Configuration Audit

**Milestone:** S3.4  
**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Milestone Type:** Strict Read-Only Environment & Configuration Audit  
**Date:** 2026-11-24  
**Auditor:** DevOps & Site Reliability Engineer  
**Scope:** Environment Variable Schemas, Zod Startup Validations, Secret Redaction, and Configuration Defaults  

---

## 1. Executive Summary

MindVault uses strongly typed, schema-validated configuration management across all monorepo packages via **Zod** (`envSchema`).

### Key Audit Highlights:
1. **Startup Fail-Fast:** Both the API (`apps/api/src/config/env.ts`) and Worker (`apps/worker/src/config/env.ts`) validate environment variables on boot. Invalid types or missing production requirements immediately abort process startup with descriptive errors before any network listeners open.
2. **Production Secret Hardening:** In production and staging (`NODE_ENV === 'production' || NODE_ENV === 'staging'`), the schema explicitly rejects known development default secrets (`KNOWN_INSECURE_SECRETS`), requires a minimum length of 32 characters for `JWT_ACCESS_SECRET` and `COOKIE_SECRET`, and mandates TLS Redis URLs (`rediss://`).
3. **Secret Hygiene:** Zero real production credentials are hardcoded in the codebase. All `.env` files are correctly excluded via `.gitignore`.
4. **Configuration Verdict:** **APPROVED FOR DEPLOYMENT**.

---

## 2. Complete Environment Variable Inventory

| Variable Name | Component | Required in Prod? | Default Value (Dev) | Contains Secret? | Validation & Type Rule |
| :--- | :--- | :---: | :--- | :---: | :--- |
| `NODE_ENV` | All | Optional | `development` | No | `enum(['development', 'production', 'test', 'staging'])` |
| `PORT` | API | Optional | `4000` | No | Integer `1–65535` |
| `CORS_ORIGIN` | API | **Yes** | `http://localhost:5173` | No | String URL; cannot be wildcard or localhost in prod |
| `DATABASE_URL` | API / Worker | **Yes** | `postgresql://...` | **Yes** | Valid PostgreSQL connection URI (`postgresql://` or `postgres://`) |
| `DIRECT_URL` | API / Prisma | Optional | None | **Yes** | Direct unpooled connection URI for migrations (Supabase/Neon) |
| `REDIS_URL` | API / Worker | **Yes** | `redis://localhost:6379` | **Yes** | Valid Redis URI; **must start with `rediss://` in production** |
| `JWT_ACCESS_SECRET` | API | **Yes** | Insecure dev fallback | **Yes** | String; >= 32 chars, cannot match `KNOWN_INSECURE_SECRETS` |
| `JWT_ACCESS_EXPIRY` | API | Optional | `15m` | No | Duration string (e.g. `15m`, `1h`) |
| `COOKIE_SECRET` | API | **Yes** | Insecure dev fallback | **Yes** | String; >= 32 chars, cannot match `KNOWN_INSECURE_SECRETS` |
| `REFRESH_TOKEN_EXPIRY_DAYS`| API | Optional | `7` | No | Positive integer |
| `GEMINI_API_KEY` | API / Worker | **Yes** | None (Dev prompt) | **Yes** | String; required if `LLM_PROVIDER=gemini` in prod |
| `GEMINI_MODEL` | API / Worker | Optional | `gemini-3.5-flash` | No | Valid Google Gemini model identifier string |
| `GEMINI_EMBEDDING_MODEL` | API / Worker | Optional | `gemini-embedding-2` | No | Valid Google Gemini embedding model identifier |
| `LLM_REQUEST_TIMEOUT` | API / Worker | Optional | `60000` | No | Positive integer (ms) |
| `LLM_MAX_OUTPUT_TOKENS` | API / Worker | Optional | `1024` | No | Positive integer |
| `LLM_TEMPERATURE` | API / Worker | Optional | `0.2` | No | Float between `0.0` and `2.0` |
| `STORAGE_PROVIDER` | API / Worker | Optional | `local` | No | `enum(['local', 's3', 'r2'])` |
| `STORAGE_DIR` | API / Worker | Optional | `./uploads` | No | Valid filesystem path string if `STORAGE_PROVIDER=local` |
| `STORAGE_BUCKET` | API / Worker | Optional | None | No | S3/R2 bucket name string |
| `STORAGE_ACCESS_KEY_ID` | API / Worker | Optional | None | **Yes** | S3/R2 access key ID |
| `STORAGE_SECRET_ACCESS_KEY`| API / Worker | Optional | None | **Yes** | S3/R2 secret access key |
| `STORAGE_REGION` | API / Worker | Optional | `auto` | No | S3 region string |
| `WORKER_CONCURRENCY` | Worker | Optional | `1` (Dev) / `2` (Prod)| No | Positive integer |
| `VITE_API_BASE_URL` | Frontend | Optional | `""` (Vite Proxy) | No | Absolute URL (e.g. `https://api.mindvault.app`) in prod |

---

## 3. Findings Catalog

### FIND-34-ENV-01: Frontend `VITE_API_BASE_URL` Environment Template Documentation
- **Severity:** LOW
- **Category:** Configuration Documentation / Deployment Readiness
- **Confidence:** CONFIRMED
- **Evidence Location:** Root `.env.example` vs `apps/web/vite.config.ts`.
- **Description:**
  In local development, the React frontend relies on Vite's local dev server reverse proxy (`vite.config.ts: server.proxy['/api'] -> 'http://localhost:4000'`). In a production decoupled deployment (e.g. Cloudflare Pages frontend communicating with Render backend), the frontend needs `VITE_API_BASE_URL` declared at build time so browser fetch calls target the production API domain.
- **Potential Impact:**
  If an operator deploys the frontend without specifying `VITE_API_BASE_URL`, browser requests to `/api` would target the static host domain, resulting in 404 Not Found errors.
- **Remediation Recommendation:**
  Ensure `.env.example` and deployment documentation explicitly highlight `VITE_API_BASE_URL=https://your-api-domain.onrender.com` as a mandatory frontend build variable for decoupled PaaS setups.
- **Release Impact:**
  Non-blocking. Documented configuration guideline.

---

## 4. Configuration Audit Verdict

**ENVIRONMENT VERDICT: APPROVED — PRODUCTION HARDENED**  
The Zod environment schema provides fail-fast validation, prevents insecure development secrets in production, mandates TLS Redis connections, and safeguards credentials.
