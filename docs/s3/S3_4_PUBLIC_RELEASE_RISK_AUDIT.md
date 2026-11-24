# MindVault — S3.4 Public Release & Demo Risk Audit

**Milestone:** S3.4 — Release Verification, Security Audit & Deployment Readiness  
**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Status:** COMPLETE — AUDITED  
**Audit Scope:** Public Attack Surfaces, Privacy Invariants, AI Demo Abuse Vectors & Portfolio Safety  

---

## 1. Executive Summary

As MindVault transitions from local verification into public portfolio presentation and potential staged production deployment, its risk exposure changes from an isolated local test harness to an internet-accessible service.

This audit evaluates:
1. **Public Attack Surfaces:** The boundary between unauthenticated public routes and strictly authenticated workspace operations.
2. **Data Privacy & Invariants:** Document confidentiality, data transmission to external LLM providers (Google Gemini), and absence of third-party telemetry.
3. **Public Demo Abuse Vectors:** Denial of Service (DoS), Gemini API quota exhaustion, and state corruption.
4. **Release Disclaimers & Intended Usage:** Architectural limitations and compliance boundaries.

The overall public risk profile is **LOW TO MODERATE (MANAGEABLE)**: the public landing page and interactive showcase are completely decoupled from live backend LLM and database writes, protecting the core AI infrastructure from anonymous internet abuse.

---

## 2. Public Surface Inventory & Boundary Isolation

MindVault strictly segregates public unauthenticated routes from authenticated workspace resources.

### 2.1 Public Frontend Routes (Vite SPA)

| Route Path | Component | Data Source | External API Calls | Auth Required |
|:---|:---|:---|:---|:---|
| `/` | `LandingPage.tsx` | Static assets & pre-rendered copy | None | No |
| `/demo` (Showcase) | `ShowcaseDemo.tsx` | In-memory showcase dataset (`SHOWCASE_DATA`) | None (Zero network calls) | No |
| `/login` | `LoginPage.tsx` | User form input | POST `/api/auth/login` | No |
| `/register` | `RegisterPage.tsx` | User form input | POST `/api/auth/register` | No |
| `/app/*` | `WorkspaceLayout.tsx` | Express REST API | `/api/workspaces/*` | Yes (JWT Cookie) |

### 2.2 Public Backend API Endpoints (Express)

| Endpoint | Method | Rate Limiter | Auth Required | Description / Risk |
|:---|:---|:---|:---|:---|
| `/api/health` | GET | Global IP (100 req/min) | No | Shallow system status (uptime, timestamp). |
| `/api/health/live` | GET | Global IP (100 req/min) | No | Liveness probe for orchestrators (Kubelet/Render). |
| `/api/health/ready` | GET | Global IP (100 req/min) | No | Deep readiness probe (PostgreSQL & Redis ping). |
| `/api/auth/register` | POST | `authRateLimiter` (5 req/15m) | No | New user account creation. |
| `/api/auth/login` | POST | `authRateLimiter` (5 req/15m) | No | Credential verification & cookie issuance. |
| `/api/auth/refresh` | POST | `authRateLimiter` (5 req/15m) | Yes (`refreshToken` cookie) | Token rotation and family verification. |
| `/api/auth/logout` | POST | None (Lightweight) | No / Optional | Clears auth cookies. |

### 2.3 Isolation Boundary Invariant
- **Zero Anonymous LLM Invocation:** No public or unauthenticated endpoint invokes `@google/genai`, the embedding model, or the BullMQ worker queue.
- **Showcase Demo Isolation:** The interactive showcase on the landing page is entirely simulated on the client side using deterministic sample documents, entities, citations, and pre-computed graph layouts. No anonymous visitor can trigger billable Gemini API tokens or backend database mutations.
- **Protected Core:** All document ingestion (`/api/documents/upload`), vector search (`/api/retrieval/search`), graph exploration (`/api/graph/*`), and RAG generation (`/api/rag/*`, `/api/conversations/*`) require valid, unexpired JWT session tokens with verified workspace membership (`authorizeWorkspace` middleware).

---

## 3. Data Privacy & Compliance Audit

### 3.1 Document Confidentiality & Ingestion Storage
- **Local / Object Storage:** Uploaded files (PDF, Markdown, TXT) are stored either in local root storage (`./storage/uploads`) or S3-compatible object storage. Access to raw files is mediated strictly via authenticated API handlers; files are not served directly from an open web directory.
- **Chunk & Embedding Storage:** Text chunks and their corresponding 768-dimensional embeddings are stored in PostgreSQL with strict multi-tenant `workspace_id` foreign keys.
- **Cascade Deletion (Right to Be Forgotten):** MindVault implements cascading deletions at the database schema level (`ON DELETE CASCADE` across `documents`, `document_chunks`, `entities`, `relationships`, and `conversations`). When a document or workspace is deleted, all associated text fragments, vector embeddings, and knowledge graph subgraphs are purged atomically.

### 3.2 External AI Provider Data Transmission (Google Gemini)
- **Data in Flight:** Chunk text and query prompts are sent over HTTPS/TLS to Google Gemini endpoints (`generativelanguage.googleapis.com`).
- **Google Cloud Terms of Service:**
  - **Paid Tier (Pay-As-You-Go / Enterprise GCP):** Google explicitly guarantees that customer data (prompts and generated embeddings/completions) is **not** used to train Google foundational models.
  - **Free Tier:** In accordance with Google's public terms, free-tier prompts and outputs may be logged and reviewed by human reviewers for product improvement.
  - **Operational Recommendation:** Production deployments must enforce a standard paid Gemini API key (`GEMINI_API_KEY`) to guarantee enterprise data confidentiality.
- **Zero Third-Party Telemetry:** Code inspection of `apps/api` and `apps/web` confirms zero analytics trackers, third-party advertising SDKs, tracking pixels, or unapproved telemetry libraries (e.g., Google Analytics, Segment, Sentry, Mixpanel are absent).

---

## 4. Public Demo Abuse & Denial of Service Risks

### 4.1 Threat Vectors & Mitigations

| Threat Vector | Severity | Impact | Mitigation in Codebase | Residual Risk |
|:---|:---|:---|:---|:---|
| **Anonymous LLM Depletion** | High | Exhaust Gemini API quota / billings | Showcase is 100% client-side; no public endpoint reaches Gemini. | **ZERO** |
| **Auth Endpoint Brute Force** | High | Credential stuffing on `/login` | `authRateLimiter` enforces strict limit (5 attempts per 15 minutes per IP). | **LOW** |
| **Account Creation Flood** | Medium | Database user table bloat | `authRateLimiter` applies to `/register`. | **LOW** (Mitigate further with Captcha or invite code for public demo) |
| **Authenticated RAG Flooding** | Medium | Gemini API rate limit exhaustion by authorized user | Redis-backed `distributedChatRateLimiter` implemented in codebase. | **MEDIUM** (Must mount middleware on `/api/rag` routes before open multi-user demo) |
| **Large File Upload Exhaustion** | Medium | Disk space / worker buffer exhaustion | `distributedUploadRateLimiter` (10 uploads/10m) + Multer 10MB limit + MIME type filtering. | **LOW** |
| **Deep Readiness Probe Scraping** | Low | Database connection pool pressure via `/api/health/ready` | Global Express rate limiter (100 req/min) active across all routes. | **LOW** |

### 4.2 Account Enumeration (FIND-34-SEC-02)
- Registering with an existing email returns HTTP 409 `EMAIL_ALREADY_EXISTS`.
- In an open public SaaS scenario, this allows an attacker to check whether specific email addresses are registered.
- **Acceptable for Portfolio / Self-Hosted Use:** Standard behavior for enterprise/self-hosted tools; for public multi-tenant SaaS, response can be normalized to generic confirmation messaging.

---

## 5. Release Limitations & Intended Usage Disclaimers

To protect against legal and operational liability during public presentation, MindVault documentation and deployment configurations must include clear disclaimers:

1. **Intended Application:** MindVault is designed as a personal, team, or enterprise knowledge management and intelligent research assistant.
2. **Non-Regulated Data Notice:** MindVault is **not** certified for HIPAA (Protected Health Information), PCI-DSS (Cardholder Data), or high-confidentiality government secrets without dedicated private cloud VPC peering and Business Associate Agreements (BAAs).
3. **AI Hallucination Disclaimer:** Although MindVault employs programmatic citation verification, strict RAG prompts, and hybrid graph grounding, generative AI responses may occasionally synthesize incorrect factual inferences. Users must verify claims against the cited source fragments provided in the UI.
4. **License & Open Source Integrity:** MindVault is distributed under standard permissive repository licensing without proprietary binary blobs.

---

## 6. Public Release Verdict

| Dimension | Risk Rating | Status | Notes |
|:---|:---|:---|:---|
| Public Attack Surface | Minimal | **PASS** | Strict separation of public landing/showcase and auth boundary. |
| User Data Privacy | Low | **PASS** | No third-party trackers; cascading deletion compliant. |
| AI Quota Security | Minimal | **PASS** | Zero anonymous access to Google Gemini models. |
| Demo Abuse Resistance | Low to Moderate | **PASS (WITH CONDITIONS)** | Showcase safe; mount rate limiters on live RAG prior to public user distribution. |

**Verdict:** **APPROVED FOR PUBLIC PORTFOLIO PRESENTATION & CONTROLLED DEMO RELEASE.**
