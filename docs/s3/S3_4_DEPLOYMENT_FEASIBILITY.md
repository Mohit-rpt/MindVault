# MindVault — S3.4 Deployment Architecture Feasibility Audit

**Milestone:** S3.4  
**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Milestone Type:** Strict Read-Only Deployment Architecture Audit  
**Date:** 2026-11-24  
**Auditor:** DevOps & Cloud Solutions Architect  
**Scope:** Hosting Constraints, Decoupled Service Topology, Cloud Platform Compatibility, and Production Architectures  

---

## 1. Executive Summary

MindVault is architected as a modern decoupled multi-tier web application. It requires:
1. **Frontend:** Static Single Page Application (SPA) hosting with client-side route rewrites to `index.html`.
2. **Core API:** Long-running Node.js/Express server with HTTP/1.1 or HTTP/2 support for Server-Sent Events (SSE) streaming.
3. **Background Worker:** Long-running persistent Node.js process (cannot run on serverless functions due to BullMQ Redis event loops).
4. **Data Tier:** PostgreSQL 15+ with the `pgvector` extension enabled (`vector(768)`).
5. **Cache/Queue:** Redis 7 with BullMQ stream support and `noeviction` memory policy.
6. **Object Storage:** S3-compatible bucket (AWS S3, Cloudflare R2, or local disk volume).
7. **External AI:** Google Gemini API endpoint.

### Feasibility Verdict:
**TECHNICALLY DEPLOYABLE.** MindVault can be deployed on modern managed cloud platforms (e.g. Render, Railway, Supabase) or as a self-hosted Docker Compose stack without requiring architectural redesign.

---

## 2. Component Hosting Compatibility Matrix

| Component | Architecture Type | Suitable Managed Hosts | Unsuitable Hosts | Critical Constraints |
| :--- | :--- | :--- | :--- | :--- |
| **Frontend (`@mindvault/web`)** | Static SPA (Vite / React) | Vercel, Cloudflare Pages, Netlify, Render Static | Serverless backend environments | Needs SPA rewrite rule (`/* -> /index.html`), `VITE_API_BASE_URL` env variable. |
| **API (`@mindvault/api`)** | Long-Running Node/Express | Render Web Service, Railway, Fly.io, AWS ECS | AWS Lambda / Cloudflare Workers (without adapters) | Needs persistent HTTP connection for Server-Sent Events (SSE) streaming; `trust proxy: 1` behind load balancer. |
| **Worker (`@mindvault/worker`)** | Persistent Queue Consumer | Render Background Worker, Railway Service, Fly.io Machine, AWS ECS | Serverless Functions, Static Hosts | Must NOT be serverless; requires persistent Redis connection to poll BullMQ queues. |
| **Database** | Relational + Vectors | Supabase (Native pgvector), Neon (Native pgvector), AWS RDS for PostgreSQL | Standard Postgres without `vector` extension | Must support `vector >= 0.5.0` with 768-dim HNSW indexing. |
| **Cache & Queue** | In-Memory Data Store | Render Redis, Upstash Redis, Aiven, AWS ElastiCache | Ephemeral memory caches | Must support Redis 7 protocol and persistent streams for BullMQ; memory policy `noeviction`. |
| **Object Storage** | Blob Storage | Cloudflare R2 (zero egress fees), AWS S3, MinIO | Ephemeral container filesystems | Needs presigned URL or direct SDK access for document persistence. |

---

## 3. Recommended Deployment Architectures

### Architecture Option 1: Managed Cloud PaaS (Recommended for Production & Portfolio)
Designed for high reliability, minimal maintenance overhead, and zero DevOps infrastructure management:

```
[ Visitor Browser ]
        |
        +---> [ Cloudflare Pages / Vercel ] (React Static SPA @mindvault/web)
        |          | (API calls / SSE streaming)
        +----------v
              [ Render Web Service ] (Express API @mindvault/api)
                   |                    |
        Prisma SQL |                    | BullMQ Job Dispatch
                   v                    v
      [ Supabase / Neon ]          [ Upstash / Render Redis ]
     (PostgreSQL + pgvector)             ^
                   ^                    | BullMQ Queue Polling
                   |                    v
                   +----------- [ Render Background Worker ]
                                  (@mindvault/worker)
                                        |
                                        v (External API)
                             [ Google Gemini API ]
```

- **Pros:**
  - Zero server maintenance, automated OS patches, and built-in TLS certificates.
  - Supabase provides managed PostgreSQL with built-in pgvector and automated point-in-time recovery (PITR).
  - Cloudflare Pages provides global CDN edge caching for the frontend with zero bandwidth cost.
- **Complexity:** Low to Medium.
- **Estimated Operational Tier:** Available within standard low-cost or starter tiers.

---

### Architecture Option 2: Self-Hosted Unified Docker Stack (Recommended for Private VPS / On-Premise)
Designed for complete data sovereignty, single-node hosting, and low operational subscription cost:

```
[ Visitor Browser ]
        |
        v (Port 80 / 443 HTTPS via Traefik / Caddy)
+---------------------------------------------------------------+
| Single Linux VPS (e.g. 4 vCPU / 8 GB RAM on Hetzner / DigitalOcean) |
|                                                               |
|  [ Reverse Proxy / SSL ]                                      |
|          |                                                    |
|          +---> [ Web Container ] (Nginx serving React static) |
|          +---> [ API Container ] (Express API port 4000)      |
|                     |                    |                    |
|          Prisma SQL |                    | BullMQ             |
|                     v                    v                    |
|          [ PostgreSQL Container ]   [ Redis Container ]       |
|          (pgvector/pgvector:pg16)         ^                   |
|                     ^                     |                   |
|                     +--- [ Worker Container ]                 |
|                                |                              |
+--------------------------------|------------------------------+
                                 v (Outbound HTTPS)
                       [ Google Gemini API ]
```

- **Pros:**
  - 100% self-contained in a single `docker-compose.yml` file.
  - Complete data privacy; internal network isolates database and Redis from external ports.
- **Complexity:** Medium (requires manual backup scripts and server OS maintenance).
- **Estimated Operational Tier:** Single VPS (~$15–$25/month).

---

## 4. Pre-Deployment Configuration Checklist

Before deploying MindVault to any live production host, the following operational requirements must be satisfied:

1. **SPA Rewrites:** Frontend hosting must route all unknown paths to `/index.html` (e.g. `_redirects` file for Cloudflare Pages/Netlify: `/* /index.html 200`).
2. **Reverse Proxy Configuration:** If the API is behind Nginx, Traefik, or Cloudflare, ensure:
   - Proxy buffering is disabled for `/api/rag/generate` and `/api/conversations/:id/messages` (`X-Accel-Buffering: no`) to prevent SSE streaming lag.
   - `trust proxy: 1` is configured in Express when behind a load balancer to ensure accurate IP rate limiting.
3. **Storage Provider:** Set `STORAGE_PROVIDER=s3` or `STORAGE_PROVIDER=r2` in production with valid bucket credentials to prevent document loss when containers restart.
4. **Database Connection Pooling:** When connecting to Supabase or Neon, configure `DIRECT_URL` for migrations and `DATABASE_URL` (with connection pooling) for runtime API traffic.

---

## 5. Feasibility Audit Verdict

**DEPLOYMENT FEASIBILITY: CONFIRMED — FULLY DEPLOYABLE**  
MindVault has clean process separation, standards-compliant HTTP/SSE interfaces, and containerizable microservices. It is ready for deployment packaging in Milestone S4.0.
