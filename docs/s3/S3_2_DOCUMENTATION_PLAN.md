# MindVault — S3.2 Documentation & Repository Release Polish Plan

- **Milestone:** S3.2
- **Status:** **PLANNING SPECIFICATION**
- **Prerequisite:** S3.1 Completion
- **Date:** November 23, 2026

---

## 1. Objectives

1. Eliminate root directory clutter by relocating the 110 historical audit, milestone, and phase markdown files from the repository root into a structured `docs/archive/` hierarchy.
2. Maintain root directory cleanliness adhering to standard open-source repository conventions.
3. Update `scripts/start-local-worker.ps1` documentation comments to reflect the official Google Gemini + local Redis architecture.
4. Verify all internal document links in `README.md` and `docs/DEMO_WALKTHROUGH.md` resolve correctly.

---

## 2. Root Reorganization Specification

### 2.1 Files Remaining in Repository Root
The repository root should contain strictly standard configuration, licensing, and primary entrypoint files:
- `README.md` — Primary project documentation and architecture catalog
- `LICENSE` — MIT License
- `package.json` — Root monorepo workspace manifest
- `pnpm-workspace.yaml` — pnpm workspace configuration
- `pnpm-lock.yaml` — Deterministic lockfile
- `docker-compose.yml` — Container infrastructure definitions
- `.env.example` — Environment variable template
- `.gitignore` — Git ignore rules
- `tsconfig.json` & `vitest.config.ts` & `playwright.config.ts` & `eslint.config.js` — Build & test configs

### 2.2 Reorganization of 110 Historical Files
Historical markdown files currently residing in the root directory will be organized into `docs/archive/` by original sprint/phase:
- `docs/archive/phase-3/`: Files matching `PHASE_3_*`
- `docs/archive/phase-4/`: Files matching `PHASE_4_*`
- `docs/archive/phase-6/`: Files matching `PHASE_6_*`
- `docs/archive/phase-7/`: Files matching `PHASE_7_*`
- `docs/archive/stages/`: Files matching `STAGE_1_*`, `STAGE_2_*`, `STAGE_3_*`
- `docs/archive/post-milestones/`: Files matching `POST_MILESTONE_*`, `PRE_COMMIT_*`, `PHASE_POST_*`
- Diagnostic logs (`test-failures.log`, `vitest-diagnostic.log`) moved to `docs/archive/logs/` or `.gitignore`

*Critical Safety Rule:* Files must be moved (`git mv`), never deleted, ensuring complete audit traceability is preserved.

### 2.3 Script Header Alignment
Update `scripts/start-local-worker.ps1` lines 1–32 to replace legacy references to "Cloud Upstash Redis" and "local Ollama" with "Local Redis (Port 6379)" and "Google Gemini Cloud API", matching the actual script execution logic.

---

## 3. Step-by-Step Execution Plan

```mermaid
flowchart TD
    Step1["1. Create docs/archive/ Directories"] --> Step2["2. Execute git mv for Historical Files"]
    Step2 --> Step3["3. Update scripts/start-local-worker.ps1 Headers"]
    Step3 --> Step4["4. Audit Documentation Links"]
    Step4 --> Step5["5. Verify Clean Root Directory"]
```

1. **Create directories:** `docs/archive/phase-3`, `docs/archive/phase-4`, `docs/archive/phase-6`, `docs/archive/stages`, `docs/archive/logs`.
2. **Move files:** Execute batch `git mv` operations by prefix.
3. **Align scripts:** Edit PowerShell launcher comment header.
4. **Audit links:** Verify links in `README.md` and `docs/DEMO_WALKTHROUGH.md`.
5. **Verify root:** Ensure `(Get-ChildItem -File -Filter "*.md").Count` in root is 1 (`README.md`).

---

## 4. Verification Gates

- [ ] Repository root contains only 1 markdown file (`README.md`).
- [ ] Historical audit reports are preserved under `docs/archive/` and accessible for auditing.
- [ ] `scripts/start-local-worker.ps1` header matches active architecture.
- [ ] `git status` shows clean moves with zero lost files.
