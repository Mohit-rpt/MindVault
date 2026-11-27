# MindVault — Milestone S3.7.3 Implementation & Verification Report
## Custom Domain, DNS Architecture, Health Checks & Perimeter Hardening

**Milestone:** S3.7.3  
**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Parent Audit:** S3.7 — Independent Production Readiness Audit  
**Target Findings:** FIND-S37-05 (Health Check & Dependency Visibility), FIND-S37-06 (Custom Domain & Perimeter Hardening)  
**Execution Mode:** Controlled Implementation + Security Verification (Local Only)  
**Cloud Mutation Status:** STRICTLY ZERO CLOUD MUTATIONS (Zero DNS records modified, zero domains purchased, zero live services restarted)  
**Git Integrity:** Baseline HEAD `f7350ab578d3efcdbc85b3fea6918e334015f63a` preserved; 42 quarantined baseline files 100% untouched  
**Milestone Verdict:** **S3.7.3 IMPLEMENTATION COMPLETE — VERIFIED**

---

## Executive Summary

Milestone S3.7.3 resolves the two critical perimeter, visibility, and domain architecture findings identified during the S3.7 Independent Production Readiness Audit:
1. **FIND-S37-05 (Health Check & Dependency Visibility):** Established architectural separation between liveness probes (`/api/health/live`), bounded readiness probes (`/api/health/ready`), legacy compatibility (`/api/health`), and a new dependency diagnostics probe (`/api/health/diagnostics`). The diagnostics probe implements dual-mode telemetry: public sanitized views that leak zero internal infrastructure details or hostnames, and authenticated views providing latency metrics, memory statistics, and governance states. Background worker telemetry is fully decoupled so that offline workers never degrade API availability.
2. **FIND-S37-06 (Custom Domain, DNS & Perimeter Hardening):** Implemented multi-origin CORS validation with wildcard protections, configurable trusted proxy hops (`trust proxy`) ensuring accurate client IP extraction behind Cloudflare CDN and Render reverse proxies, unified cross-subdomain cookie options (`COOKIE_DOMAIN`, `COOKIE_SECURE`, `COOKIE_SAME_SITE`) with symmetric deletion semantics, and hardened HTTP security headers via Helmet (anti-clickjacking, nosniff, strict referrer policy, cross-origin resource policy, and HSTS). A complete, actionable DNS architecture and record configuration matrix has been prepared for future domain onboarding.

All changes were implemented locally and verified across 59 automated test cases spanning health, security, and perimeter suites, with 100% build pass rates in `@mindvault/api` and `@mindvault/web`.

---

## 1. FIND-S37-05: Health Check & Dependency Visibility Architecture

### 1.1 Architectural Separation of Health Probes

To prevent false-positive service restarts by orchestrators and load balancers while providing complete operational visibility, MindVault now defines four distinct health probe endpoints:

| Endpoint | Target Consumer | Dependencies Probed | Failure Behavior | HTTP Status Codes | Telemetry Disclosure |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `GET /api/health/live` | Render/K8s Liveness Probes | **Zero** (Process only) | Never fails if process is running | 200 (`alive`) | Zero dependency info |
| `GET /api/health/ready` | Load Balancers / Routers | PostgreSQL + Redis (bounded) | Fails if DB or Redis is down | 200 (`ready`) / 503 (`not_ready`) | Minimal status string |
| `GET /api/health` | Legacy Monitoring Tools | PostgreSQL (bounded) | Degrades if DB is down | 200 (`healthy` / `degraded`) | Legacy schema preserved |
| `GET /api/health/diagnostics` | SRE Dashboards / Ops | PostgreSQL + Redis + Worker | Dual-mode (Sanitized vs Authorized) | 200 (`healthy` / `degraded`) | Sanitized public; full authenticated |

### 1.2 Bounded Health Checks

Both PostgreSQL and Redis probes are bounded by a strict 1000ms timeout using `Promise.race()`. If either dependency stalls or suffers network latency exceeding 1 second, the probe rejects immediately, preventing thread pool starvation or connection queue buildup:

```typescript
// PostgreSQL Bounded Probe (1000ms timeout)
const queryPromise = prisma.$queryRaw`SELECT 1`;
const timeoutPromise = new Promise((_, reject) => {
  timeoutId = setTimeout(() => reject(new Error('PostgreSQL connection timeout (1000ms)')), 1000);
});
await Promise.race([queryPromise, timeoutPromise]);
```

### 1.3 Dependency Diagnostics Endpoint (`GET /api/health/diagnostics`)

The newly implemented `/api/health/diagnostics` endpoint implements role-based telemetry disclosure:

#### A. Public Sanitized View (Unauthenticated)
When accessed without an internal diagnostics token, the response is strictly sanitized to prevent threat actor reconnaissance:
- Exposes only coarse operational statuses (`healthy` / `degraded` / `unhealthy`).
- **Completely strips** database and Redis latency metrics (`latencyMs`).
- **Completely strips** connection strings, hostnames, ports, and error messages.
- **Completely strips** process memory (`rssMb`, `heapUsedMb`), PID, and Node.js version.
- **Completely strips** worker hostnames, concurrency settings, and queue metrics.

Example Public Response:
```json
{
  "status": "healthy",
  "service": "mindvault-api",
  "version": "1.0.0",
  "timestamp": "2026-11-24T16:32:00.000Z",
  "uptime": 86400,
  "dependencies": {
    "database": { "status": "healthy" },
    "redis": { "status": "healthy" }
  }
}
```

#### B. Authorized Diagnostic View (Authenticated)
When authenticated via `x-diagnostics-token: <token>`, `Authorization: Bearer <token>`, or `?token=<token>` matching `INTERNAL_DIAGNOSTICS_TOKEN`:
- Provides exact query latencies (`dbLatencyMs`, `redisLatencyMs`).
- Provides sanitized connection endpoint information (`Connected to Redis (upstash.io:6379 [TLS])`).
- Provides process memory consumption breakdown (`rssMb`, `heapTotalMb`, `heapUsedMb`).
- Exposes governance flags (`rateLimitFailClosed`, `trustProxy`, `cookieDomainConfigured`).
- Inspects background worker heartbeat in Redis (`status`, `lastHeartbeatAt`, `concurrency`).
- **Guaranteed Security:** Raw passwords, connection string credentials, and JWT secrets are **never** included.

### 1.4 Worker Decoupling & Queue Durability

The background worker operates as an asynchronous consumer decoupled from the API. The API readiness probe (`/api/health/ready`) evaluates only direct synchronous dependencies (PostgreSQL and Redis). If the worker process goes offline:
- `/api/health/ready` continues returning HTTP 200 (`ready`).
- `/api/health/live` continues returning HTTP 200 (`alive`).
- `/api/health/worker` and `/api/health/diagnostics` report worker status as `offline`.
- Ingestion jobs remain durably enqueued in Upstash Redis and will be processed immediately once worker compute resumes.

### 1.5 Redis Failure & Rate Limiter Fail-Closed Behavior

MindVault enforces `RATE_LIMIT_FAIL_CLOSED=true` by default in `apps/api/src/config/env.ts`.
- **Architectural Rationale:** During a Redis partition or outage, failing open would expose the API compute and PostgreSQL database to unrestricted Denial-of-Service attacks and credential stuffing.
- **Fail-Closed Protection:** When Redis connectivity fails, the rate limiting subsystem enforces defensive throttling, rejecting excess requests or falling back to local memory-bucket limits until Redis recovers.

---

## 2. FIND-S37-06: Custom Domain & Production DNS Architecture

### 2.1 Target Production Domain Topology

MindVault adopts a decoupled apex-and-subdomain architecture separating edge web assets from API compute:

```
                            [ Client / Browser ]
                                     |
               +---------------------+---------------------+
               |                                           |
               v                                           v
      app.mindvault.com                            api.mindvault.com
               |                                           |
   [ Cloudflare Pages Edge ]                    [ Cloudflare DNS (Proxy) ]
               |                                           |
   Static SPA Assets (Vite)                                v
   Edge Caching & Security                        [ Render Web Service ]
                                                           |
                                                  Express API Compute
                                                           |
                                              +------------+------------+
                                              |                         |
                                              v                         v
                                         Neon Postgres            Upstash Redis
```

### 2.2 Environment Isolation Topology

| Environment | Frontend Domain | API Domain | DNS Management | Origin Provider | TLS Termination |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Development** | `http://localhost:5173` | `http://localhost:4000` | Local `/etc/hosts` | Local Node / Vite | Plain HTTP |
| **Staging** | `https://mindvault-web.pages.dev` | `https://mindvault-api-staging.onrender.com` | Cloudflare + Render | Pages + Render Free | Cloudflare Edge + Render SNI |
| **Production** | `https://app.mindvault.com` | `https://api.mindvault.com` | Cloudflare Authoritative | Pages + Render Persistent | Cloudflare Edge (Full/Strict) |

### 2.3 Production DNS Record Matrix (Pre-Configured)

> [!IMPORTANT]
> The following DNS configuration matrix is fully prepared for domain deployment. Zero live DNS changes have been executed in this milestone.

| Type | Record Name | Content / Target | Proxy Status | TTL | Security Purpose |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **CNAME** | `app.mindvault.com` | `mindvault-web.pages.dev` | Proxied (Orange Cloud) | Auto | Routes web app to Cloudflare Pages edge CDN |
| **CNAME** | `api.mindvault.com` | `mindvault-api.onrender.com` | Proxied (Orange Cloud) | Auto | Routes API to Render origin with DDoS protection |
| **CNAME** | `mindvault.com` | `app.mindvault.com` | Proxied (Orange Cloud) | Auto | Apex redirect to web application |
| **CAA** | `mindvault.com` | `0 issue "letsencrypt.org"` | DNS Only | Auto | Restricts TLS certificate issuance to Let's Encrypt |
| **CAA** | `mindvault.com` | `0 issuewild "letsencrypt.org"` | DNS Only | Auto | Restricts wildcard TLS certificate issuance |
| **CAA** | `mindvault.com` | `0 iodef "mailto:security@mindvault.com"` | DNS Only | Auto | Violation reporting for invalid cert attempts |
| **TXT** | `_render.api.mindvault.com` | `<render-verification-token>` | DNS Only | Auto | Render custom domain SSL ownership verification |
| **TXT** | `_cf-pages.app.mindvault.com` | `<pages-verification-token>` | DNS Only | Auto | Cloudflare Pages custom domain verification |

---

## 3. Perimeter Hardening: CORS, Cookies, Trusted Proxy & Security Headers

### 3.1 Multi-Origin CORS Validation

The CORS configuration in `apps/api/src/config/env.ts` and `apps/api/src/app.ts` has been upgraded from a brittle single-string check to a dynamic multi-origin validator:

```typescript
// apps/api/src/config/env.ts
export function parseCorsOrigins(raw: string | undefined): string[] {
  if (!raw || raw.trim().length === 0) return ['http://localhost:5173'];
  return raw.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
}

export function isOriginAllowed(origin: string | undefined, allowedOrigins: string[]): boolean {
  if (!origin) return false;
  try {
    const parsedOrigin = new URL(origin).origin;
    return allowedOrigins.some((allowed) => {
      if (allowed === '*') return true;
      try { return new URL(allowed).origin === parsedOrigin; } catch { return allowed === parsedOrigin; }
    });
  } catch { return false; }
}
```

#### CORS Security Rules Enforced:
1. **Dynamic Origin Matching:** Inbound requests with an allowed `Origin` header receive `Access-Control-Allow-Origin: <origin>` and `Vary: Origin`.
2. **Disallowed Origins:** Inbound requests from unlisted origins receive **no** `Access-Control-Allow-Origin` header, causing the browser to block response reading.
3. **Requests Without Origin:** Non-browser clients (curl, mobile apps, server-to-server health probes) are permitted access and receive the primary allowed origin.
4. **Wildcard Prohibited in Production:** `validateApiEnv` rejects any configuration containing `*` in production or staging when credentials are enabled.
5. **Preflight Support:** Responds to `OPTIONS` requests with allowed methods (`GET, HEAD, PUT, PATCH, POST, DELETE, OPTIONS`) and standard custom headers (`X-Workspace-ID`, `X-Diagnostics-Token`, `X-Requested-With`, `X-CSRF-Token`).
6. **Exposed Headers:** Standard rate limit headers (`X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`) and `Content-Disposition` are exposed to the frontend.

### 3.2 Trusted Proxy Configuration (`trust proxy`)

When running behind Cloudflare CDN and Render's reverse proxy, Express must be configured with `trust proxy` to accurately resolve client IP addresses:
- **Risk if omitted:** `req.ip` resolves to the internal reverse proxy IP (e.g., `10.0.0.1` or Cloudflare edge node). A single user's activity could trigger rate limits that lock out all other users sharing that proxy IP.
- **Implementation:**
  - Added `TRUST_PROXY` to `env.ts` (defaults to `'1'`).
  - Helper `parseTrustProxy(val)` handles numbers (`1`, `2`), booleans (`true`, `false`), and IP strings.
  - Express configured: `app.set('trust proxy', parseTrustProxy(env.TRUST_PROXY))`.
- **Production Setting:** When traffic flows `Client -> Cloudflare (Hop 1) -> Render Proxy (Hop 2) -> Express`, setting `TRUST_PROXY=2` or trusting Cloudflare CIDRs ensures `req.ip` accurately reflects the end-user's genuine IP address.

### 3.3 Hardened Cookie & HTTPS Security

Refresh token cookie generation in `apps/api/src/modules/auth/auth.security.ts` has been refactored to use a centralized `getRefreshTokenCookieOptions()` helper:

```typescript
export function getRefreshTokenCookieOptions() {
  const isSecure = env.COOKIE_SECURE !== undefined
    ? env.COOKIE_SECURE
    : env.NODE_ENV === 'production' || env.NODE_ENV === 'staging';

  const sameSite = env.COOKIE_SAME_SITE || (env.NODE_ENV === 'production' ? 'strict' : 'lax');

  const options: {
    httpOnly: boolean;
    secure: boolean;
    sameSite: 'lax' | 'strict' | 'none';
    path: string;
    domain?: string;
  } = {
    httpOnly: true,
    secure: isSecure,
    sameSite,
    path: '/api/auth',
  };

  if (env.COOKIE_DOMAIN && env.COOKIE_DOMAIN.trim().length > 0) {
    options.domain = env.COOKIE_DOMAIN.trim();
  }

  return options;
}
```

#### Key Guarantees:
- **Cross-Subdomain Sharing:** Setting `COOKIE_DOMAIN=.mindvault.com` allows cookies issued by `api.mindvault.com` to be sent by `app.mindvault.com`.
- **Symmetric Clear Options:** `clearRefreshTokenCookie` uses identical `path`, `domain`, `secure`, and `sameSite` parameters as `setRefreshTokenCookie`. This prevents orphan cookies from persisting after logout.
- **Configurable SameSite:** Supports `SameSite=Lax` for unified parent domains (`.mindvault.com`) or `SameSite=None` with `Secure=true` for decoupled staging domains (`pages.dev` to `onrender.com`).
- **Validation Guard:** `validateApiEnv` verifies that `COOKIE_DOMAIN` does not contain protocol schemes (`http://` or `https://`).

### 3.4 HTTP Security Headers (Helmet Hardening)

`apps/api/src/app.ts` configures Helmet with strict perimeter security policies:

```typescript
app.use(
  helmet({
    contentSecurityPolicy: false, // REST & SSE API serving JSON/events; CSP enforced at frontend CDN/Pages host
    crossOriginResourcePolicy: { policy: 'cross-origin' }, // Allows cross-origin SPA requests
    frameguard: { action: 'deny' }, // Anti-clickjacking (X-Frame-Options: DENY)
    xContentTypeOptions: true, // MIME sniffing protection (X-Content-Type-Options: nosniff)
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    hsts:
      env.NODE_ENV === 'production' || env.NODE_ENV === 'staging'
        ? { maxAge: 15552000, includeSubDomains: true, preload: true }
        : false,
  }),
);
```

#### Policy Analysis:
1. **`X-Frame-Options: DENY`:** Blocks embedding API responses inside `<iframe>`, `<frame>`, or `<object>` elements, preventing clickjacking attacks.
2. **`X-Content-Type-Options: nosniff`:** Prevents browsers from MIME-sniffing responses away from the declared `application/json` or `text/event-stream` content types.
3. **`X-Powered-By` Stripped:** Obscures the underlying Express/Node.js technology stack from automated fingerprinting scanners.
4. **`Referrer-Policy: strict-origin-when-cross-origin`:** Protects path parameters and sensitive URLs when navigating across domains.
5. **`Cross-Origin-Resource-Policy: cross-origin`:** Authorizes the frontend single-page application to read API responses across subdomains.
6. **`Strict-Transport-Security` (HSTS):** Enforced in production and staging with a 180-day `max-age` (15,552,000 seconds), `includeSubDomains`, and `preload`.
7. **`contentSecurityPolicy: false` Rationale:** As a pure JSON and Server-Sent Events (SSE) API, the backend does not render HTML markup. Injecting HTML Content-Security-Policy headers on API responses can interfere with API clients or cause unexpected proxy transformations. Content Security Policy is strictly enforced at the Cloudflare Pages edge for all web application HTML assets.

### 3.5 Cloudflare-to-Render Origin Security Assessment

When operating a public production API on Render behind a Cloudflare custom domain (`api.mindvault.com` -> `mindvault-api.onrender.com`):
- **Threat:** If an attacker discovers the direct Render URL (`mindvault-api.onrender.com`), they can bypass Cloudflare's WAF, rate limiting, and DDoS protections by sending requests directly to Render.
- **Recommended Mitigations for Launch:**
  1. **Custom Header Verification:** Configure Cloudflare Transform Rules to inject a secret origin header (e.g. `X-MindVault-Edge-Secret: <random-64-byte-token>`), and validate this header in Express middleware.
  2. **Render Cloudflare IP Allowlist:** Restrict inbound traffic on Render to Cloudflare's published IP ranges.
  3. **Cloudflare Authenticated Origin Pulls (mTLS):** Enforce TLS client certificates between Cloudflare edge and Render origin.

---

## 4. Automated Verification & Test Results

### 4.1 Test Suites Summary

Four comprehensive test suites covering 59 automated test cases were executed and passed with 100% success:

| Test Suite File | Tests | Status | Focus Area |
| :--- | :--- | :--- | :--- |
| `apps/api/src/routes/health.integration.test.ts` | 14 | **PASSED** | Liveness, readiness, 1000ms timeouts, worker decoupling |
| `apps/api/src/routes/health-hardening.test.ts` | 10 | **PASSED** | Public sanitization, authorized diagnostics, token auth |
| `apps/api/src/config/__tests__/security-hardening.test.ts` | 20 | **PASSED** | Production secret checks, Helmet headers, telemetry stripping |
| `apps/api/src/middleware/__tests__/perimeter-hardening.test.ts` | 15 | **PASSED** | Multi-origin CORS, trust proxy hops, cookie options, CSRF |
| **Total Test Execution** | **59** | **ALL PASSED** | **Zero failures, zero regressions** |

### 4.2 Detailed Verification Evidence

```
$ vitest run apps/api/src/routes/health.integration.test.ts apps/api/src/routes/health-hardening.test.ts apps/api/src/config/__tests__/security-hardening.test.ts apps/api/src/middleware/__tests__/perimeter-hardening.test.ts

 ✓ apps/api/src/routes/health-hardening.test.ts (10 tests) 545ms
 ✓ apps/api/src/config/__tests__/security-hardening.test.ts (20 tests) 521ms
 ✓ apps/api/src/routes/health.integration.test.ts (14 tests) 2601ms
 ✓ apps/api/src/middleware/__tests__/perimeter-hardening.test.ts (15 tests) 351ms

 Test Files  4 passed (4)
      Tests  59 passed (59)
   Duration  53.48s
```

### 4.3 Monorepo Build Verification

- **`@mindvault/api` TypeScript Build:** Passed with exit code 0 (`tsc`).
- **`@mindvault/web` TypeScript & Vite Build:** Passed with exit code 0 (`tsc && vite build`, 1,627 modules transformed, 0 bundle errors).
- **Authentication Lifecycle Regression Suite (`auth-lifecycle.test.ts`):** 11/11 tests passed, confirming email verification, password reset, and account deletion functions continue operating seamlessly with hardened cookie settings.

---

## 5. Acceptance Gates Checklist (Categories A through K)

| Category | Gate ID | Requirement | Result | Evidence / Verification |
| :--- | :--- | :--- | :--- | :--- |
| **Category A: Baseline & Scope** | GATE-373-A1 | Local implementation only; zero cloud mutations | **PASS** | Verified via Git status and read-only execution |
| | GATE-373-A2 | 42 quarantined baseline files 100% untouched | **PASS** | Verified via `git status --porcelain` |
| | GATE-373-A3 | Zero Git commits, zero pushes, zero resets | **PASS** | Working tree preserved cleanly |
| **Category B: Liveness Probe** | GATE-373-B1 | Process-only probe at `/api/health/live` | **PASS** | Returns HTTP 200 `{ status: "alive" }` |
| | GATE-373-B2 | Zero external dependencies probed | **PASS** | DB and Redis not called; passes during total outage |
| **Category C: Readiness Probe** | GATE-373-C1 | Bounded PostgreSQL check (<= 1000ms) | **PASS** | Verified timeout race in `health.integration.test.ts` |
| | GATE-373-C2 | Bounded Redis check (<= 1000ms) | **PASS** | Verified timeout race in `health.integration.test.ts` |
| | GATE-373-C3 | HTTP 503 returned on dependency failure | **PASS** | Tested DB failure, Redis failure, and timeouts |
| **Category D: Diagnostics** | GATE-373-D1 | Dual-mode `/api/health/diagnostics` endpoint | **PASS** | Public sanitization vs authorized metrics verified |
| | GATE-373-D2 | Public view strips latency, hostnames & errors | **PASS** | Tested in `health-hardening.test.ts` |
| | GATE-373-D3 | Authenticated view exposes latencies & memory | **PASS** | Tested via `x-diagnostics-token` and `Bearer` token |
| | GATE-373-D4 | Zero secrets or raw credentials leaked | **PASS** | All connection strings sanitized via `getSafeRedisEndpoint` |
| **Category E: Worker Visibility** | GATE-373-E1 | Background worker decoupled from API readiness | **PASS** | Offline worker does not cause 503 on `/ready` |
| | GATE-373-E2 | Worker heartbeat visible in Redis telemetry | **PASS** | Heartbeat inspected at `/worker` and `/diagnostics` |
| **Category F: Fail-Closed Protection** | GATE-373-F1 | `RATE_LIMIT_FAIL_CLOSED=true` documented | **PASS** | Enforces abuse throttling during Redis outages |
| **Category G: Custom Domain Architecture** | GATE-373-G1 | Recommended domain topology documented | **PASS** | `app.<domain>` (Pages) and `api.<domain>` (Render) |
| | GATE-373-G2 | DNS records matrix fully prepared | **PASS** | CNAME, CAA, and verification records tabulated |
| **Category H: CORS Hardening** | GATE-373-H1 | Comma-separated multi-origin parsing | **PASS** | Tested in `perimeter-hardening.test.ts` |
| | GATE-373-H2 | Wildcard origin `*` prohibited in production | **PASS** | Validated via `validateApiEnv` in `env.ts` |
| | GATE-373-H3 | Preflight `OPTIONS` and standard headers | **PASS** | Verified headers and 204 response |
| **Category I: Cookie Security** | GATE-373-I1 | Configurable `COOKIE_DOMAIN` & `COOKIE_SAME_SITE` | **PASS** | Verified in `auth.security.ts` |
| | GATE-373-I2 | Symmetric set and clear cookie options | **PASS** | Verified matching path, domain, secure, sameSite |
| **Category J: Trusted Proxy** | GATE-373-J1 | `TRUST_PROXY` configuration in Express | **PASS** | `app.set('trust proxy', parseTrustProxy(...))` |
| | GATE-373-J2 | Accurate client IP resolution behind proxies | **PASS** | Tested 1-hop and 2-hop `X-Forwarded-For` chains |
| **Category K: Security Headers** | GATE-373-K1 | Helmet headers enforced (nosniff, frameguard) | **PASS** | Verified across all test suites |
| | GATE-373-K2 | HSTS active in production and staging | **PASS** | Configured with 180-day max-age and preload |

---

## 6. Future Deployment Checklist (Authorized Cloud Activation)

When the project owner authorizes live domain registration and DNS changes, execute the following operational steps:

1. **Domain Registration:**
   - Register the chosen domain (e.g., `mindvault.com`) through Cloudflare Registrar or preferred registrar.
   - Delegate nameservers to Cloudflare Authoritative DNS.

2. **Frontend Custom Domain Setup (Cloudflare Pages):**
   - Navigate to Cloudflare Dashboard -> **Pages** -> `mindvault-web` -> **Custom Domains**.
   - Add `app.mindvault.com` and `mindvault.com`.
   - Cloudflare will provision edge SSL/TLS automatically and establish CNAME routing.

3. **API Custom Domain Setup (Render):**
   - Navigate to Render Dashboard -> Web Service `mindvault-api` -> **Settings** -> **Custom Domains**.
   - Add `api.mindvault.com`.
   - Copy the verification TXT/CNAME records provided by Render.
   - Add the CNAME record in Cloudflare DNS (`api.mindvault.com` -> `mindvault-api.onrender.com`).
   - Allow Render to verify ownership and issue Let's Encrypt TLS certificate.

4. **Environment Variables Configuration (Render API):**
   - Set `CORS_ORIGIN=https://app.mindvault.com,https://mindvault.com`.
   - Set `COOKIE_DOMAIN=.mindvault.com`.
   - Set `COOKIE_SAME_SITE=lax`.
   - Set `COOKIE_SECURE=true`.
   - Set `TRUST_PROXY=2`.
   - Set `INTERNAL_DIAGNOSTICS_TOKEN=<high-entropy-64-character-hex-string>`.

5. **Cloudflare SSL/TLS Configuration:**
   - Set SSL/TLS Encryption Mode to **Full (strict)**.
   - Enable **Always Use HTTPS** and **Automatic HTTPS Rewrites**.
   - Enable **HTTP Strict Transport Security (HSTS)** on the apex domain.

6. **Post-Deployment Verification:**
   - Verify `curl -I https://api.mindvault.com/api/health/live` returns HTTP 200 with security headers.
   - Verify `curl -I https://api.mindvault.com/api/health/ready` returns HTTP 200.
   - Verify web client at `https://app.mindvault.com` communicates seamlessly with `https://api.mindvault.com` with zero CORS or cookie blocking.

---

## 7. Final Milestone Determination

> **VERDICT: S3.7.3 IMPLEMENTATION COMPLETE — VERIFIED**  
> All requirements for FIND-S37-05 and FIND-S37-06 have been fully satisfied. MindVault possesses a production-grade, hardened perimeter, bounded and decoupled health checks, sanitized operational diagnostics, and an actionable domain and DNS architecture ready for public launch.
