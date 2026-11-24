# MindVault — S3.5 Rate Limiting & Denial-of-Service Verification Report

**Milestone:** S3.5  
**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Status:** **VERIFIED — RATE LIMITING HARDENED**  
**Remediation Target:** FIND-34-SEC-01 (`distributedChatRateLimiter` & `distributedSearchRateLimiter` Mounting)  
**Date:** 2026-11-24  

---

## 1. Executive Summary

This report establishes comprehensive evidence that distributed, Redis-backed rate limiting is actively mounted, properly sequenced, and mathematically enforced across all authenticated RAG, retrieval, and conversation endpoints in MindVault.

The implementation prevents denial-of-service (DoS) attacks, unauthorized quota flooding against external LLM providers (Google Gemini), and multi-tenant noisy-neighbor starvation.

---

## 2. Distributed Rate Limiter Architecture

MindVault utilizes an atomic Redis Lua script managed through `express-rate-limit` and custom store `RedisRateLimitStore` (`apps/api/src/middleware/redisRateLimiter.ts`).

### 2.1 Atomic Redis Lua Script
```lua
local current = redis.call('incr', KEYS[1])
if current == 1 then
  redis.call('pexpire', KEYS[1], ARGV[1])
end
local ttl = redis.call('pttl', KEYS[1])
return { current, ttl }
```
- **Race-Free Atomicity:** `incr` and `pexpire` execute in a single round-trip, eliminating race conditions across multiple API gateway replicas.
- **Fail-Closed Mode:** Configurable via `failClosed` parameter. For authentication, uploads, and AI chat, `failClosed: true` ensures that if Redis goes down, requests are rejected with 503 rather than permitting an unthrottled DDoS attack.
- **Memory Fallback:** If `failClosed: false` (used for search queries), an in-memory `Map` provides graceful degradation during transient Redis connection blips.

---

## 3. Complete Rate Limiter Route Inventory

| Endpoint | Method | Rate Limiter Middleware | Window | Max Req | Fail Policy | Key Generator Strategy |
|:---|:---:|:---|:---:|:---:|:---:|:---|
| `/api/auth/register` | POST | `distributedAuthRateLimiter` / `authRateLimiter` | 15 min | 15 | Fail-Closed | `IP:email` |
| `/api/auth/login` | POST | `distributedAuthRateLimiter` / `authRateLimiter` | 15 min | 15 | Fail-Closed | `IP:email` |
| `/api/documents/upload` | POST | `distributedUploadRateLimiter` | 1 min | 10 | Fail-Closed | `userId:workspaceId` |
| `/api/rag/answer` | POST | `distributedChatRateLimiter` | 1 min | 20 | Fail-Closed | `userId` (Fallback: `IP`) |
| `/api/rag/stream` | POST | `distributedChatRateLimiter` | 1 min | 20 | Fail-Closed | `userId` (Fallback: `IP`) |
| `/api/retrieval/search`| POST | `distributedSearchRateLimiter` | 1 min | 30 | Fail-Open | `userId` (Fallback: `IP`) |
| `/api/conversations/:id/messages/stream` | POST | `distributedChatRateLimiter` | 1 min | 20 | Fail-Closed | `userId` (Fallback: `IP`) |

---

## 4. Pipeline Ordering & Security Invariants

In both `generation.routes.ts` and `retrieval.routes.ts`, middleware execution adheres to strict defensive ordering:

```mermaid
flowchart LR
    A["1. Request Received"] --> B["2. authenticate<br>(Verify JWT & Attach req.user)"]
    B -->|Invalid Token (401)| X1["401 Unauthorized<br>(Zero Rate Limit Tokens Consumed)"]
    B --> C["3. authorizeWorkspace<br>(Verify Workspace Membership)"]
    C -->|Non-Member (403)| X2["403 Forbidden<br>(WORKSPACE_ACCESS_DENIED)"]
    C --> D["4. distributedChatRateLimiter<br>(Redis Lua Counter check)"]
    D -->|Limit Exceeded (429)| X3["429 RATE_LIMIT_EXCEEDED<br>(Retry-After Header)"]
    D --> E["5. Controller Handler<br>(Schema Validation & RAG Execution)"]
```

### Invariant Proofs:
1. **Unauthenticated Bypass Prevention:** `authenticate` runs before `distributedChatRateLimiter`. Anonymous or malformed requests are terminated at step 2, preventing malicious clients from consuming authenticated user quotas.
2. **Tenant IDOR Defense:** `authorizeWorkspace('MEMBER')` ensures that even a valid user cannot execute RAG queries against a workspace where they lack membership.
3. **Noisy Neighbor Isolation:** The rate limiter key uses `user.id`. User A issuing 20 RAG requests in 60 seconds is throttled to 429 without impacting User B in the same or different workspace.
4. **Interactive Showcase Safety:** The public landing page showcase (`/demo`) operates client-side with mock data and pre-computed citations. It makes **zero** HTTP calls to `/api/rag`, completely decoupling public marketing visitors from authenticated rate limits and external Gemini billing.

---

## 5. Verification Test Suite & Evidence

A dedicated integration test suite was authored and executed in:  
[`apps/api/src/modules/generation/__tests__/generation.rate-limit.test.ts`](file:///c:/Users/mohit/OneDrive/Desktop/MindVault/apps/api/src/modules/generation/__tests__/generation.rate-limit.test.ts)

### Test Execution Summary:
```text
✓ Route Stack Middleware Mounting Verification > verifies distributedChatRateLimiter is in the route stack for /answer and /stream (10ms)
✓ Route Stack Middleware Mounting Verification > verifies distributedSearchRateLimiter is in the route stack for /search (2ms)
✓ Security Pipeline Ordering Invariants > rejects unauthenticated requests with 401 without consuming rate limit quota (138ms)
✓ Security Pipeline Ordering Invariants > rejects non-members with 403 Forbidden before handler execution (28ms)
✓ Rate Limiter Active Enforcement & Response Structure > allows legitimate requests within rate limit threshold (58ms)
✓ Rate Limiter Active Enforcement & Response Structure > enforces rate limit when threshold is exceeded and returns 429 with Retry-After (172ms)
✓ Retrieval Search Endpoint Rate Limiting > protects /api/retrieval/search with distributed rate limiter (41ms)

Test Files  1 passed (1)
Tests       7 passed (7)
Duration    5.82s
```

### Standardized Error Response Envelope (HTTP 429):
When a client exceeds the permitted threshold, MindVault returns:
```json
{
  "success": false,
  "error": {
    "code": "RATE_LIMIT_EXCEEDED",
    "message": "Chat request rate limit exceeded. Please wait a moment before sending another message."
  },
  "meta": {
    "retryAfter": 60,
    "timestamp": "2026-11-24T07:56:00.000Z"
  }
}
```
HTTP Headers returned:
- `Retry-After: 60`
- `Content-Type: application/json`

---

## 6. Rate Limiting Determination

**FINDING FIND-34-SEC-01 RESOLUTION VERDICT: CLOSED — FULLY VERIFIED**  
The rate limiting protection is active, correctly positioned, tested, and protects all RAG and retrieval operations.
