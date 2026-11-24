# MindVault — S3.4 Application Security Readiness Audit

**Milestone:** S3.4  
**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Milestone Type:** Strict Read-Only Security Audit  
**Date:** 2026-11-24  
**Auditor:** Senior Application Security & Architecture Auditor  
**Audit Scope:** Full Monorepo (`apps/api`, `apps/web`, `apps/worker`, `packages/shared`, Prisma Schemas)  

---

## 1. Executive Security Verdict

| Security Domain | Status | Rating | Key Verified Strengths | Residual Risks / Action Items |
| :--- | :---: | :---: | :--- | :--- |
| **Authentication (B1)** | **PASS** | STRONG | Argon2id hashing, 40-byte crypto refresh tokens, SHA-256 token hashing, token reuse detection with family revocation, secure/httpOnly cookies. | Email enumeration possible on public registration endpoint. |
| **Authorization (B2)** | **PASS** | STRONG | Strict `authorizeWorkspace` middleware, role hierarchy (`OWNER` > `ADMIN` > `MEMBER`), anti-enumeration 404 response on foreign doc queries. | Workspace deletion requires `OWNER`; doc deletion requires `ADMIN`. |
| **Tenant Isolation (B3)** | **PASS** | VERY STRONG | Composite database indexing on `(workspaceId, id)`, dual tenant predicates (`c.workspaceId = $1 AND d.workspaceId = $1`), zero foreign leakage. | Worker jobs require strict payload validation to prevent worker-side IDOR. |
| **Input Validation (B4)** | **PASS** | STRONG | Strict Zod validation on API inputs, Multer file size capping (10MB), extension sanitization. | SVG/HTML file upload rejection enforced. |
| **Database & SQL (B5)** | **PASS** | VERY STRONG | Strict parameterized SQL (`$1, $2`), zero string concatenation in queries, Prisma ORM transactions. | None identified. |
| **Secrets Management (B6)** | **PASS** | STRONG | Zero secrets in repo, `.env` gitignored, `KNOWN_INSECURE_SECRETS` blocked at startup in production/staging. | Development keys present in local `.env` only (gitignored). |
| **API & Network (B7)** | **CONDITIONAL** | MODERATE | Helmet security headers, CORS origin enforcement, CSRF origin verification on cookies. | Rate limiters defined in Redis store but not globally mounted on all API routes. |
| **Frontend Security (B8)** | **PASS** | STRONG | Zero `dangerouslySetInnerHTML`, custom AST tokenizing Markdown renderer, pure client memory showcase. | None identified. |
| **File Ingestion (B9)** | **PASS** | STRONG | Pre-upload workspace guard prevents unauth disk/RAM exhaustion, mime-type validation. | PDF decomp attack vectors handled via worker job timeouts. |
| **AI & Prompt Security (B10)** | **PASS** | STRONG | System prompt treats evidence as passive data, prompt injection instruction override, programmatic citation verification. | LLM prompt injection can never be 100% prevented by prompt rules alone. |
| **Public Showcase (B11)** | **PASS** | VERY STRONG | Pure client-side simulation, 0 API calls, 0 quota consumption, zero backend exposure. | None identified. |

---

## 2. Detailed Findings Catalog

### FIND-34-SEC-01: Distributed Rate Limiters Implemented but Not Mounted Across All API Endpoints
- **Severity:** MEDIUM
- **Category:** API Security / Denial of Service & Abuse Mitigation
- **Confidence:** CONFIRMED
- **Evidence Location:** `apps/api/src/middleware/redisRateLimiter.ts` vs `apps/api/src/app.ts` & route files.
- **Description:**
  `apps/api/src/middleware/redisRateLimiter.ts` provides enterprise-grade distributed rate limiters using atomic Redis Lua scripts (`distributedAuthRateLimiter`, `distributedChatRateLimiter`, `distributedSearchRateLimiter`, `distributedUploadRateLimiter`). However, only `distributedUploadRateLimiter` is mounted on `/api/documents/upload`.
  While `/api/auth/register` and `/api/auth/login` mount an in-memory/legacy limiter (`authRateLimiter` in `rateLimiter.ts`), `/api/rag/generate`, `/api/conversations/:id/messages`, and `/api/retrieval` lack explicit rate limiting middleware in `app.ts`.
- **Potential Impact:**
  In a public production deployment, unthrottled requests to `/api/rag/generate` or `/api/retrieval` could exhaust Google Gemini API quota or drive unexpected operational costs.
- **Remediation Recommendation:**
  In the deployment hardening milestone (S4.0/pre-deployment), mount `distributedChatRateLimiter` on `/api/rag` and `/api/conversations`, mount `distributedSearchRateLimiter` on `/api/retrieval`, and replace legacy auth limiters with `distributedAuthRateLimiter`.
- **Release Impact:**
  Non-blocking for internal/demo use. REQUIRED before open public release.

---

### FIND-34-SEC-02: Self-Service Registration Account Enumeration Exposure
- **Severity:** LOW
- **Category:** Information Disclosure / Authentication
- **Confidence:** CONFIRMED
- **Evidence Location:** `apps/api/src/modules/auth/auth.service.ts` line 27–33:
  ```ts
  const existing = await dbService.findUserByEmail(normalizedEmail);
  if (existing) {
    const error = new Error('An account with this email address already exists');
    (error as unknown as { statusCode: number; code: string }).statusCode = 409;
    (error as unknown as { statusCode: number; code: string }).code = 'EMAIL_ALREADY_EXISTS';
    throw error;
  }
  ```
- **Description:**
  When a visitor submits an existing email to `/api/auth/register`, the API explicitly returns HTTP 409 `EMAIL_ALREADY_EXISTS`. Conversely, `/api/auth/login` uses uniform error messaging (`INVALID_CREDENTIALS`). An external attacker could use the registration endpoint to determine whether a given email has an account on the instance.
- **Potential Impact:**
  User account existence enumeration.
- **Remediation Recommendation:**
  If public self-registration is enabled, adopt an email verification token workflow (e.g. "If an account exists, a confirmation link has been sent") or accept this as a documented low-risk SaaS convention.
- **Release Impact:**
  Low; standard SaaS trade-off. Non-blocking for portfolio demonstration.

---

### FIND-34-SEC-03: Ingestion Worker Job Concurrency & Resource Governance
- **Severity:** LOW
- **Category:** Operational Reliability / Worker Security
- **Confidence:** HIGH CONFIDENCE
- **Evidence Location:** `apps/worker/src/processors/document.processor.ts` & `apps/api/src/config/env.ts` (`WORKSPACE_MAX_DOCUMENTS`, `WORKSPACE_MAX_STORAGE_BYTES`).
- **Description:**
  Document upload caps individual files at 10 MB, and workspace resource limits default to 100 documents / 100 MB. However, parsing of deeply nested or malformed PDF/Word documents could trigger elevated CPU utilization in the worker container.
- **Potential Impact:**
  Worker process stall if malformed or computationally adversarial PDFs are ingested.
- **Remediation Recommendation:**
  BullMQ job timeout configuration is verified (defaults to bounded execution), but memory limits on the worker container (e.g. 1 GB container cap in Docker/Render) should be explicitly declared in production manifests.
- **Release Impact:**
  Non-blocking.

---

## 3. Detailed Audit by Subsystem

### 3.1 Authentication Subsystem (B1)
- **Password Storage:** Verified Argon2id with 19 MiB memory cost, 2 time iterations, 1 parallelism thread. Resists GPU/ASIC brute forcing.
- **Access Tokens:** Signed JWT with `HS256`, 15-minute expiration (`JWT_ACCESS_EXPIRY: '15m'`), unique cryptographic UUID `jti` per token.
- **Refresh Tokens:** 40-byte cryptographically secure random hexadecimal string (`crypto.randomBytes(40)`). Never stored plaintext; hashed with SHA-256 before database insertion in `sessions` table.
- **Session Security:**
  - Token reuse detection actively revokes the entire session family for the user upon replay attack.
  - Refresh cookie configured with `HttpOnly: true`, `SameSite: strict` (in production), `Secure: true` (in production), restricted strictly to path `/api/auth`.
  - CSRF protection middleware validates `Origin` against `CORS_ORIGIN` and verifies custom anti-CSRF headers (`X-Requested-With` or `X-CSRF-Token`).

### 3.2 Authorization & Access Control (B2)
- **Workspace Model:** Strict tenant partitioning. Workspaces belong to an owner and have members with roles `OWNER`, `ADMIN`, `MEMBER`.
- **Role Enforcement:**
  - `authorizeWorkspace('MEMBER')` required for reading documents, chats, and graph.
  - `authorizeWorkspace('ADMIN')` required for document deletion.
  - `authorizeWorkspace('OWNER')` required for workspace renaming or member expulsion.
- **IDOR Protection:**
  - If a user queries `/api/documents/:id` where the document exists but belongs to another workspace, `authorizeWorkspace` returns HTTP 404 (`DOCUMENT_NOT_FOUND`) rather than 403, preventing attackers from probing valid document IDs across workspaces.

### 3.3 Multi-Tenant Isolation (B3)
- **Database Partitioning:** All entity queries (`DocumentChunk`, `Document`, `ChatSession`, `ChatMessage`, `GraphEntity`, `GraphRelation`) include mandatory `workspaceId` filters.
- **Retrieval Engine Isolation:** In `buildVectorSearchQuery` and `buildKeywordSearchQuery`, SQL filters strictly enforce `c."workspaceId" = $1 AND d."workspaceId" = $1`. Cross-workspace vector similarity matching is mathematically impossible at the database engine layer.
- **Worker Isolation:** BullMQ job payloads contain `workspaceId`. The worker re-verifies workspace existence and tenant ownership before saving chunks, embeddings, and graph entities.

### 3.4 SQL & Database Security (B5)
- **Query Parameterization:** All raw SQL queries in `apps/api/src/lib/db.ts` utilize `$1, $2, $3` positional parameters. Zero user inputs are concatenated into SQL strings.
- **pgvector Cosine Distance:** Parameterized via `$2::vector`.
- **Full-Text Search:** Uses Postgres native `websearch_to_tsquery('english', $2)` and `plainto_tsquery('english', $2)` to safely tokenize search terms without syntax injection risks.

### 3.5 Secrets & Environment Hardening (B6)
- **Startup Protection:** In production/staging, `envSchema.superRefine()` actively fails startup if `JWT_ACCESS_SECRET` or `COOKIE_SECRET` match known defaults (`KNOWN_INSECURE_SECRETS`), or are shorter than 32 characters.
- **TLS Enforcement:** In production, `REDIS_URL` must use encrypted `rediss://` protocol.
- **Zero Secrets in Git:** Scanned repository git history and working tree; 0 API keys or private certificates committed.

### 3.6 Frontend XSS & Content Security (B8)
- **Rendering Safety:** Zero instances of `dangerouslySetInnerHTML`.
- **Markdown Processing:** `MarkdownRenderer.tsx` parses markdown content into pure React virtual DOM elements (`<span>`, `<code>`, `<p>`), mitigating XSS vectors in AI responses or user notes.

### 3.7 AI Prompt Injection & Grounding (B10)
- **Data/Instruction Separation:** System prompt explicitly marks `<evidence>` blocks as passive untrusted data, instructing the model to ignore any instruction overrides (e.g., "ignore previous instructions").
- **Citation Attribution:** Post-generation programmatic validation (`CitationValidatorService`) checks that citations `[S1]`, `[S2]` match sources returned by the retrieval step, detecting hallucinated or spoofed source tags.

### 3.8 Public Showcase Boundary (B11)
- **Zero-Auth Showcase:** Runs exclusively inside the browser using static dataset in `showcase-data.ts`.
- **Zero Quota Risk:** The showcase does not send requests to `/api/rag` or Google Gemini. Public visitors can click, inspect, and evaluate MindVault without creating backend load or consuming API credits.

---

## 4. Security Audit Conclusion

MindVault exhibits a high standard of defensive engineering:
- Hard tenant isolation at the database layer.
- Enterprise-grade cryptographic authentication with token-reuse revocation.
- Parameterized SQL and zero-XSS frontend architecture.
- Full isolation between the public demo showcase and authenticated infrastructure.

**Security Verdict:** **APPROVED FOR CONTROLLED / PORTFOLIO RELEASE** with one recommended pre-production enhancement (mounting distributed rate limiters across all API routes per FIND-34-SEC-01).
