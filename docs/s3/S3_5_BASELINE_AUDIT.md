# MindVault — S3.5 Baseline Audit & Findings Reconciliation

**Milestone:** S3.5 — Release Condition Remediation, Production Hardening & Regression Verification  
**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Execution Mode:** Controlled Implementation, Security Remediation & Verification  
**Date:** 2026-11-24  
**Target Branch:** `main`  
**Git HEAD:** `b95daa131316d2253a7d5cf69a1094d973640a01`  

---

## 1. Executive Summary

Milestone S3.5 is chartered to remediate the four release conditions identified during Milestone S3.4:
1. **FIND-34-SEC-01 (Medium):** Mount the existing `distributedChatRateLimiter` middleware on `/api/rag` routes.
2. **FIND-34-WRK-02 (Low):** Harden Redis deployment configuration to enforce `maxmemory-policy noeviction` for BullMQ queue safety.
3. **FIND-34-ENV-01 (Low):** Resolve and document `VITE_API_BASE_URL` build-time configuration for decoupled frontend PaaS deployment.
4. **FIND-34-AI-01 (Medium):** Document production Google Gemini API billing, quota readiness, and pre-deployment verification procedures.

This baseline audit captures the exact repository state prior to any modifications, reconciles each of the four findings against actual code and configuration, and establishes a strict, minimal implementation plan.

---

## 2. Git Baseline Capture

### 2.1 Branch & Commit Identification
- **Active Branch:** `main` (Verified)
- **HEAD Commit SHA:** `b95daa131316d2253a7d5cf69a1094d973640a01` (Verified)
- **Baseline Invariant:** Zero git commits, zero branch switches, zero reset/clean operations will occur during S3.5.

### 2.2 Working Tree Status
- **Staged Changes (109 files):** Historical markdown report renames from root to `docs/archive/milestones/` staged during Milestone S3.2. These remain untouched.
- **Tracked Unstaged Modifications (39 files):** Baseline application modifications from earlier milestones (S3.1, S3.1-L, S3.2, S3.3) are preserved in their exact pre-existing state.
- **Untracked Files:** Pre-existing test files, scripts, and documentation reports from earlier milestones alongside newly added S3.4 audit reports in `docs/s3/`.

All pre-existing working tree state is strictly preserved.

---

## 3. Findings Reconciliation & Codebase Reality Check

### 3.1 FIND-34-SEC-01 — Distributed Rate Limiter Mounting on `/api/rag`
- **Original Severity:** MEDIUM
- **Location:** `apps/api/src/modules/generation/generation.routes.ts` & `apps/api/src/middleware/redisRateLimiter.ts`
- **Current State:**
  - `distributedChatRateLimiter` is implemented in `apps/api/src/middleware/redisRateLimiter.ts` using an atomic Redis Lua script (`mindvault:rl:chat:` prefix, 20 req/min per user, `failClosed: true`).
  - In `apps/api/src/modules/conversations/conversation.routes.ts`, `distributedChatRateLimiter` is mounted on line 85 (`POST /:sessionId/messages/stream`).
  - In `apps/api/src/modules/generation/generation.routes.ts`, the endpoints `POST /answer` and `POST /stream` (which mount under `/api/rag` in `apps/api/src/app.ts`) **DO NOT** mount `distributedChatRateLimiter`.
  - In `apps/api/src/modules/retrieval/retrieval.routes.ts`, `POST /search` does not mount `distributedSearchRateLimiter`.
- **Status:** **CONFIRMED GAP.** Finding still exists on `/api/rag` endpoints.
- **Required Remediation:**
  - Mount `distributedChatRateLimiter` on `POST /answer` and `POST /stream` in `generation.routes.ts`.
  - Maintain the existing security sequence: `authenticate` $\rightarrow$ `authorizeWorkspace('MEMBER')` $\rightarrow$ `distributedChatRateLimiter` $\rightarrow$ `GenerationController.handler`.
  - Ensure client-side interactive showcase requests remain 100% simulated and unaffected.
  - Implement comprehensive integration tests proving rate-limit enforcement and rejection behavior.

### 3.2 FIND-34-WRK-02 — Redis `maxmemory-policy noeviction`
- **Original Severity:** LOW
- **Location:** `docker-compose.staging.yml` & `docker-compose.yml`
- **Current State:**
  - `docker-compose.staging.yml` line 39 **already enforces**:
    `command: ["redis-server", "--save", "60", "1", "--maxmemory", "256mb", "--maxmemory-policy", "noeviction"]`
  - `docker-compose.yml` (local dev) line 34 currently has:
    `command: ["redis-server", "--save", "60", "1", "--loglevel", "warning"]`
  - BullMQ documentation strictly mandates `noeviction` because key eviction silently destroys stream and queue job metadata, leading to stalled jobs and queue desynchronization.
- **Status:** **CONFIRMED PARTIAL GAP.** Staging is already protected; local compose and deployment operational runbooks require explicit policy alignment.
- **Required Remediation:**
  - Add `--maxmemory 256mb --maxmemory-policy noeviction` to `docker-compose.yml`.
  - Document the operational failure mode (Redis `OOM command not allowed` rather than silent loss) and monitoring guidelines in S3.5 deployment documentation.

### 3.3 FIND-34-ENV-01 — Frontend `VITE_API_BASE_URL` Build Configuration
- **Original Severity:** LOW
- **Location:** `apps/web/vite.config.ts`, `.env.example`, `apps/web/src`
- **Current State:**
  - `apps/web/vite.config.ts` parses `VITE_API_BASE_URL` to route the local development reverse proxy (`server.proxy['/api']`).
  - In `apps/web/src`, all API requests use relative paths (`/api/...`).
  - Single-origin architectures (e.g. Docker staging via `nginx.staging.conf`) proxy `/api` natively to the API gateway.
  - In decoupled PaaS deployments (Cloudflare Pages frontend + Render API), cross-origin calls with `SameSite=Strict` cookies fail on page reload unless an edge reverse proxy (such as Cloudflare Pages Functions `functions/api/[[path]].ts`) is utilized.
  - `.env.example` documents `VITE_API_BASE_URL=http://localhost:4000/api` under `# 6. Web Frontend (Vite)`.
- **Status:** **CONFIRMED ARCHITECTURAL PATTERN.**
- **Required Remediation:**
  - Clarify frontend build configuration in `.env.example` and deployment documentation.
  - Provide edge reverse proxy configuration (`functions/api/[[path]].ts`) so Cloudflare Pages deployments route `/api/*` seamlessly to Render without violating `SameSite=Strict` cookie invariants.
  - Verify that local development and production builds remain 100% operational without exposing secrets.

### 3.4 FIND-34-AI-01 — Google Gemini Production Billing & Quota Readiness
- **Original Severity:** MEDIUM
- **Location:** `packages/shared/src/gemini/`, `docs/s3/`
- **Current State:**
  - Code implementation in `packages/shared/src/gemini/` is fully hardened:
    - Official `@google/genai` SDK v2.32.0.
    - `GeminiQuotaExhaustedError` maps HTTP 429 to retryable errors.
    - Pre-stream exponential backoff with full jitter.
    - Safe stream cancellation via `AbortSignal`.
    - Token generation safety (never retries after stream output has begun).
  - Free-tier Google AI Studio keys enforce strict rate limits (15 RPM for flash, 2 RPM for thinking models) which will quickly result in HTTP 429 quota exhaustion under multi-user production traffic.
  - Paid Pay-As-You-Go tier raises quotas to 1,000+ RPM and guarantees that user data is not used for model training.
- **Status:** **CONFIRMED OPERATIONAL REQUIREMENT.** (No code defect; deployment documentation and verification checklist required).
- **Required Remediation:**
  - Establish a comprehensive Gemini Production Billing & Quota Readiness Specification in `docs/s3/`.
  - Detail exact quota thresholds (RPM/TPM), retry amplification mitigations, and pre-deployment operational checklist.
  - Strictly observe zero paid API requests and zero billing modifications during S3.5.

---

## 4. Scope & Execution Plan

| Finding ID | Actual Current State | Planned Minimal Change | Target Files |
|:---|:---|:---|:---|
| **FIND-34-SEC-01** | Unmounted on `/api/rag` | Mount `distributedChatRateLimiter` on `/answer` and `/stream` in `generation.routes.ts`; mount `distributedSearchRateLimiter` on `/api/retrieval/search` in `retrieval.routes.ts`. | `apps/api/src/modules/generation/generation.routes.ts`<br>`apps/api/src/modules/retrieval/retrieval.routes.ts`<br>`apps/api/src/modules/generation/__tests__/generation.rate-limit.test.ts` |
| **FIND-34-WRK-02** | Staging has `noeviction`; local docker compose lacks it | Add `--maxmemory 256mb --maxmemory-policy noeviction` to `docker-compose.yml`. Document operational runbook. | `docker-compose.yml`<br>`docs/s3/S3_5_DEPLOYMENT_CONFIGURATION.md` |
| **FIND-34-ENV-01** | Relative `/api` paths with Vite proxy; PaaS requires documented routing | Document edge proxy routing for Cloudflare Pages; add optional edge function template `functions/api/[[path]].ts`; verify Vite production build. | `functions/api/[[path]].ts`<br>`.env.example`<br>`docs/s3/S3_5_DEPLOYMENT_CONFIGURATION.md` |
| **FIND-34-AI-01** | Providers resilient; production quota checklist needed | Author comprehensive Gemini Quota & Billing Readiness Guide with pre-flight checklist. | `docs/s3/S3_5_DEPLOYMENT_CONFIGURATION.md`<br>`docs/s3/S3_5_REMEDIATION_REPORT.md` |

---

## 5. Baseline Audit Verdict

**BASELINE STATUS: VERIFIED — READY FOR CONTROLLED REMEDIATION**  
The working tree is stable, the four findings are precisely located in the codebase, and the remediation scope is tightly bounded. No unauthorized changes will be made.
