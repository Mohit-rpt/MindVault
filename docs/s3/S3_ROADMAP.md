# MindVault — Stage 3 Execution Roadmap (S3.1 – S3.4)
**Product Readiness, Release Polish & Portfolio Launch**

- **Milestone:** Stage 3 (S3.0 to S3.4)
- **Status:** **ACTIVE ROADMAP**
- **Prerequisite:** S3.0 Readiness Audit Completed — **READY FOR S3.1 WITH CONDITIONS**
- **Date:** November 23, 2026

---

## 1. Overview & Phased Milestones

```mermaid
flowchart LR
    S30["S3.0 Audit<br/>(Complete)"] --> S31["S3.1 UI/UX & Clean<br/>(Dead Code, Chunking)"]
    S31 --> S32["S3.2 Docs Polish<br/>(Root Declutter, Scripts)"]
    S32 --> S33["S3.3 Portfolio Assets<br/>(Screenshots, Summary)"]
    S33 --> S34["S3.4 Release Gate<br/>(Verification, Tag)"]
```

The Stage 3 roadmap transitions MindVault from an empirically verified prototype to an enterprise-grade portfolio release. Each milestone is focused, bounded, and verified with deterministic criteria.

---

## 2. Milestone Breakdown

### S3.1: UI/UX Refinement & Dead Code Elimination
- **Objective:** Eliminate dead/orphaned components, optimize Vite bundle chunking, and polish responsive layout behavior without altering theme aesthetics or API contracts.
- **Scope:**
  - Remove orphaned components: `apps/web/src/components/Layout.tsx`, `Header.tsx`, `Navbar.tsx`, `MetricCard.tsx`, and `dashboard/WorkspaceDashboard.tsx`.
  - Configure Rollup manual chunking in `apps/web/vite.config.ts` to separate vendor libraries (`vendor-react`, `vendor-cytoscape`, `vendor-icons`), eliminating Vite's >500 kB chunk warning.
  - Fix test-file ESLint errors in monorepo to bring `pnpm lint` to a clean pass.
  - Verify Warm Cream and Dark Graphite theme switching and keyboard shortcut parity.
- **Verification Gate:** `pnpm build` exits with code 0 without chunk size warnings; `pnpm typecheck` exits with 0 errors; `pnpm lint` passes cleanly.

### S3.2: Documentation & Repository Release Polish
- **Objective:** Eliminate root directory clutter, organize historical reports into archive directories, and align script documentation.
- **Scope:**
  - Safely relocate the 110 historical audit and phase report files (`STAGE_1_...`, `PHASE_3_...`, `PHASE_6_...`, etc.) from the repository root into `docs/archive/` or `docs/audits/`.
  - Preserve root documentation: `README.md`, `LICENSE`, `package.json`, `docker-compose.yml`, `.env.example`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`.
  - Update `scripts/start-local-worker.ps1` header comment to reflect official Gemini + local Redis architecture.
  - Verify that all cross-references in `README.md` and documentation remain valid.
- **Verification Gate:** Repository root contains only standard project files; all internal document links resolve; zero git tracking errors.

### S3.3: Demo, Showcase & Portfolio Assets Preparation
- **Objective:** Prepare high-fidelity portfolio assets, presentation screenshots, and recruiter-facing documentation.
- **Scope:**
  - Create `docs/PORTFOLIO_SUMMARY.md`: A 2-page executive architectural summary tailored for engineering leadership and technical recruiters.
  - Capture and curate high-resolution UI walkthrough screenshots of:
    1. Conversational AI Assistant with active Warm Cream theme, cited sources, and grounding badge.
    2. Slide-over Verified Evidence Drawer displaying ground-truth excerpts.
    3. Multi-turn Knowledge Graph Explorer with center-node neighborhood and entity details.
    4. Deep Vault Search with Hybrid RRF ($k=60$) score breakdown.
  - Store assets in `docs/assets/screenshots/` and embed them into `README.md` and `PORTFOLIO_SUMMARY.md`.
- **Verification Gate:** Visual assets verified; `PORTFOLIO_SUMMARY.md` reviewed for technical accuracy; showcase workspace verification passing.

### S3.4: Release Verification & Milestone Closure
- **Objective:** Execute the final end-to-end verification suite, create the formal release tag, and archive Stage 3.
- **Scope:**
  - Execute full test suite: `pnpm test` (921 tests passing).
  - Execute monorepo static analysis: `pnpm typecheck` (0 errors), `pnpm lint` (0 errors), `pnpm format:check` (100% compliant).
  - Execute production build: `pnpm build` (all 5 packages passing).
  - Execute preflight demo verification: `pnpm demo:check` (exit code 0).
  - Verify database baseline integrity: zero unintended records created.
  - Compile `docs/s3/S3_4_RELEASE_REPORT.md` and formal release tag `v1.0.0`.
- **Verification Gate:** 100% test pass rate; zero git working tree discrepancies; clean release verdict.

---

## 3. Dependency & Execution Sequence

| Milestone | Preceded By | Authorized Actions | Prohibited Actions |
| :--- | :--- | :--- | :--- |
| **S3.1** | S3.0 Audit Verdict | Delete orphaned web components; edit `vite.config.ts`; fix lint rules | Do NOT modify retrieval SQL or database schema |
| **S3.2** | S3.1 Completion | Move root `.md` files to `docs/archive/`; update script comments | Do NOT delete historical audit reports |
| **S3.3** | S3.2 Completion | Write `PORTFOLIO_SUMMARY.md`; capture UI screenshots in `docs/assets/` | Do NOT mutate showcase database seed data |
| **S3.4** | S3.3 Completion | Run test suites, typecheck, lint, build, demo:check; write release closure | Do NOT bypass any failing test or verification gate |
