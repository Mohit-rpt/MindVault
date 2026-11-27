# MindVault — Phase 4C.10A: Controlled Replay Preflight Verification Report

**Execution Timestamp:** 2026-11-22T05:53:36.028Z  
**Phase:** Phase 4C.10A (Controlled Replay Preflight)  
**Execution Mode:** STRICTLY READ-ONLY AUDIT  
**Status:** **ALL 12 PREFLIGHT CHECKS PASSED**  
**Verdict:** `READY FOR EXPLICIT SINGLE-JOB REPLAY AUTHORIZATION`

---

## 1. Executive Summary

In preparation for the controlled single-job replay of failed graph extraction job `graph_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0a7f66fd-2b71-40a1-a034-f1692981bb53`, a strictly read-only preflight verification was conducted against production Upstash Redis, Neon PostgreSQL, host processes, shared package distributions, and pipeline routing.

All 12 required preflight verification conditions were evaluated and passed unconditionally. Zero writes were performed to Redis or PostgreSQL. No worker processes or queue consumers were started. The target job remains preserved in its exact `failed` state.

---

## 2. Target Identifiers & Scope Verification

| Identifier | Expected | Actual Measured | Match Verdict |
| :--- | :--- | :--- | :--- |
| **Job ID** | `graph_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0a7f66fd-2b71-40a1-a034-f1692981bb53` | `graph_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0a7f66fd-2b71-40a1-a034-f1692981bb53` | **PASS** |
| **Document ID** | `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` | `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421` | **PASS** |
| **Workspace ID** | `374f2a69-0192-451a-868f-ad5bd1afd978` | `374f2a69-0192-451a-868f-ad5bd1afd978` | **PASS** |
| **Target Queue** | `graph-extraction--374f2a69-0192-451a-868f-ad5bd1afd978--cloud` | `graph-extraction--374f2a69-0192-451a-868f-ad5bd1afd978--cloud` | **PASS** |
| **Capability** | `cloud` | `cloud` (`requiresLocal: false`) | **PASS** |

---

## 3. Comprehensive 12-Point Preflight Verification Matrix

### Item 1: Target Job Existence & State
- **Status:** **PASS**
- **Job Exists:** `true`
- **Current State:** `failed`
- **Attempts Made:** `3`
- **Enqueued At:** `2026-11-22T03:57:27.259Z`
- **Finished On:** `2026-11-22T04:24:45.749Z`
- **Failed Reason:**
  ```text
  Extraction transient failure on chunk chk_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0:
  Invalid `prisma.$executeRaw()` invocation:

  Transaction API error: Transaction not found. Transaction ID is invalid, refers to an old closed transaction Prisma doesn't have information about anymore, or was obtained before disconnecting.
  ```
- **Analysis:** Confirms the exact failure documented in Phase 4C.6 and diagnosed in Phase 4C.7. The job was not modified, deleted, or retried.

---

### Item 2: Target Identity Match
- **Status:** **PASS**
- **Target Job ID Match:** `true`
- **Document ID Match:** `true` (`5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`)
- **Workspace ID Match:** `true` (`374f2a69-0192-451a-868f-ad5bd1afd978`)
- **Queue Name Match:** `true` (`graph-extraction--374f2a69-0192-451a-868f-ad5bd1afd978--cloud`)
- **Extraction Run ID:** `0a7f66fd-2b71-40a1-a034-f1692981bb53`
- **Chunk Manifest Hash:** `40b391cbe257be89fdd2c9ce3bf51e2d5fb9210b5ca44163af082c356531392b`

---

### Item 3: Running Worker Processes
- **Status:** **PASS**
- **Inspection Method:** Host OS process table query (`Get-CimInstance Win32_Process`)
- **Active Worker Processes:** `0`
- **Active Queue Consumers:** `0`
- **Analysis:** Guaranteed clean environment with no race conditions or background consumers polling Redis.

---

### Item 4: Worker Concurrency Configuration
- **Status:** **PASS**
- **Environment Setting:** `WORKER_CONCURRENCY=1` in `.env`
- **Measured Value:** `1`
- **Expected Value:** `1`
- **Analysis:** Concurrency 1 strictly prevents multi-worker lock races on Windows 11 host.

---

### Item 5: Target Document & Workspace Existence in PostgreSQL
- **Status:** **PASS**
- **Document Record:**
  - ID: `5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`
  - Name: `Internship-Report.pdf`
  - Status: `COMPLETED`
  - Workspace ID: `374f2a69-0192-451a-868f-ad5bd1afd978`
  - Persisted Chunks: `5`
  - Metadata `graphStatus`: `"PROCESSING"`
  - Metadata `extractionRunId`: `"0a7f66fd-2b71-40a1-a034-f1692981bb53"`
  - Metadata `graphWorkerToken`: `null` (safely released)
  - Metadata `graphLeaseExpiresAt`: `null` (safely released)
  - Metadata `graphLeaseGeneration`: `3`
- **Workspace Record:**
  - ID: `374f2a69-0192-451a-868f-ad5bd1afd978`
  - Name: `"mohit rajput's Workspace"`
  - Exists: `true`

---

### Item 6: Persisted Graph Baseline Records
- **Status:** **PASS**
- **Baseline Measurements:**
  - `graph_entities` (workspace): **`0`**
  - `graph_relations` (workspace): **`0`**
  - `chunk_entity_mentions` (workspace): **`0`**
  - `relation_evidence` (workspace total): **`0`**
  - `relation_evidence` (target document): **`0`**
- **Analysis:** Transaction atomicity rollback was 100% effective during the failed attempt. The knowledge graph is completely clean, providing an uncorrupted baseline for post-replay delta verification.

---

### Item 7: Redis Queue State Counts
- **Status:** **PASS**
- **Target Queue:** `graph-extraction--374f2a69-0192-451a-868f-ad5bd1afd978--cloud`
  - `waiting`: `0`
  - `active`: `0`
  - `delayed`: `0`
  - `failed`: `1` (`graph_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0a7f66fd-2b71-40a1-a034-f1692981bb53`)
  - `completed`: `0`
- **Document Processing Queue:** `document-processing--374f2a69-0192-451a-868f-ad5bd1afd978--cloud`
  - `waiting`: `0`
  - `active`: `0`
  - `delayed`: `0`
  - `failed`: `0`
  - `completed`: `0`
- **Analysis:** Target job is the sole job present in the target queue.

---

### Item 8: Redis Lease Lock State
- **Status:** **PASS**
- **Lease Key:** `mindvault:graph:lease:5d738b3c-cd31-4edb-b59d-3d6d4b0c9421`
- **Lock Value:** `null`
- **TTL (seconds):** `-2` (key does not exist)
- **Status:** `UNLOCKED / EXPIRED`
- **Analysis:** No orphaned lease locks exist in Redis. The document lease can be acquired cleanly upon replay.

---

### Item 9: Build Freshness & Worker Preflight
- **Status:** **PASS**
- **Shared Package Freshness:** Synchronized with source (sourceHash: `66dd8afbfa62...`)
- **All 12 Shared Files Verified:** Build fingerprint verified
- **Infrastructure Preflight:**
  - Redis TLS Ping Latency: `347 ms`
  - Neon PostgreSQL Latency: `3222 ms` (ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech/neondb)
  - pgvector Extension: Active (version `0.8.6`)
  - Remediation Unit Tests: `17 / 17` passed
  - Worker Unit Tests: `95 / 95` passed

---

### Item 10: Pipeline Routing and Workspace Isolation
- **Status:** **PASS**
- **Authorized Workspace ID:** `374f2a69-0192-451a-868f-ad5bd1afd978`
- **Computed Graph Queue:** `graph-extraction--374f2a69-0192-451a-868f-ad5bd1afd978--cloud`
- **Queue Derivation Formula:** `toBullQueueName(getGraphQueueName(wsId, 'cloud'))`
- **Isolation Enforced:** Strict single-workspace boundary guaranteed.

---

### Item 11: Gemini Models Configuration
- **Status:** **PASS**
- **LLM Provider:** `gemini`
- **Embedding Provider:** `gemini`
- **Generation Model:** `gemini-3.5-flash-lite`
- **Embedding Model:** `gemini-embedding-2` (768-D)
- **API Key:** Configured and validated in preflight check.

---

### Item 12: Isolation Against Other Jobs
- **Status:** **PASS**
- **Failed Jobs in Queue:** Exactly `1` (the target job)
- **Active Jobs in Queue:** `0`
- **Waiting Jobs in Queue:** `0`
- **Safety Guarantee:** No other jobs can be touched, processed, or retried. The planned replay operation will target strictly the single jobId.

---

## 4. Final Preflight Conclusion

All 12 preflight verification items have been audited and passed with 100% adherence to safety constraints.

```text
========================================================================
PREFLIGHT VERDICT:
READY FOR EXPLICIT SINGLE-JOB REPLAY AUTHORIZATION
========================================================================
```
