# MindVault — S3.2 Historical Document Archival Plan
## Systematic Relocation of 109 Root-Level Development Artifacts

**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Milestone:** S3.2  
**Status:** AUTHORIZED & PLANNED  
**Archive Target Root:** `docs/archive/`  
**Relocation Command:** `git mv <source> <destination>` (Preserves Git history & commits)  

---

## 1. Archival Objectives & Design Principles

1. **Clean Root Repository:** Materially reduce root clutter by removing 109 historical Markdown reports, leaving only the primary `README.md`, `LICENSE`, and essential monorepo configuration files.
2. **Preservation Over Deletion:** Zero reports are deleted. All point-in-time security audits, implementation logs, and architectural records are preserved verbatim for auditing and portfolio review.
3. **Preserve Git History:** Every tracked file is relocated using `git mv` so Git's commit lineage and blame annotations remain intact.
4. **Logical Classification:** The 109 files are sorted into 3 focused subdirectories under `docs/archive/`:
   - `docs/archive/audits/` (39 files: Point-in-time security, SQL correctness, and architectural audits)
   - `docs/archive/milestones/` (55 files: Phase implementation, verification, and commit execution reports)
   - `docs/archive/legacy-plans/` (15 files: Historical roadmaps, ADRs, blueprints, and task breakdowns)
5. **Archive Discoverability:** An archive index document (`docs/archive/README.md`) will be created to explain the structure, clarify historical context, and direct developers to active documentation.

---

## 2. Directory Creation Plan

Before executing `git mv`, ensure the target directories exist:
- `docs/archive/audits`
- `docs/archive/milestones`
- `docs/archive/legacy-plans`

---

## 3. Relocation Mapping Matrix

### A. Target: `docs/archive/audits/` (39 Files)
```
git mv MINDVAULT_MASTER_AUDIT_REPORT.md docs/archive/audits/
git mv PHASE_1B_1_INDEPENDENT_AUDIT.md docs/archive/audits/
git mv PHASE_1B_2_FINAL_INDEPENDENT_RE_AUDIT.md docs/archive/audits/
git mv PHASE_1B_2_INDEPENDENT_AUDIT.md docs/archive/audits/
git mv PHASE_1B_3R_INDEPENDENT_AUDIT.md docs/archive/audits/
git mv PHASE_1B_3_INDEPENDENT_AUDIT.md docs/archive/audits/
git mv PHASE_1B_4_1_INDEPENDENT_AUDIT.md docs/archive/audits/
git mv PHASE_1B_4_2_INDEPENDENT_AUDIT.md docs/archive/audits/
git mv PHASE_1B_4_3_INDEPENDENT_AUDIT.md docs/archive/audits/
git mv PHASE_1B_4_4_INDEPENDENT_AUDIT.md docs/archive/audits/
git mv PHASE_1B_5_AUDIT_REMEDIATION_REPORT.md docs/archive/audits/
git mv PHASE_1B_5_INDEPENDENT_AUDIT.md docs/archive/audits/
git mv PHASE_1B_5_SECOND_INDEPENDENT_AUDIT.md docs/archive/audits/
git mv PHASE_1B_INDEPENDENT_ARCHITECTURE_CHALLENGE.md docs/archive/audits/
git mv PHASE_2_0_SECURITY_ARCHITECTURE_ASSESSMENT.md docs/archive/audits/
git mv PHASE_3_0_PRODUCT_READINESS_ASSESSMENT.md docs/archive/audits/
git mv PHASE_6_4_4_ARCHITECTURE_AUDIT.md docs/archive/audits/
git mv PHASE_6_4_5_ARCHITECTURE_AUDIT.md docs/archive/audits/
git mv PHASE_6_4_5_FINAL_VERIFICATION_AUDIT.md docs/archive/audits/
git mv PHASE_6_5_ARCHITECTURE_AUDIT.md docs/archive/audits/
git mv PHASE_6_6_1_INDEPENDENT_SQL_CORRECTNESS_AUDIT.md docs/archive/audits/
git mv PHASE_6_6_2_2_READINESS_AUDIT.md docs/archive/audits/
git mv PHASE_6_6_2_ARCHITECTURE_AND_READINESS_AUDIT.md docs/archive/audits/
git mv PHASE_6_6_2_FINAL_VERIFICATION_AUDIT.md docs/archive/audits/
git mv PHASE_6_6_3_READINESS_AUDIT.md docs/archive/audits/
git mv PHASE_6_6_ARCHITECTURE_AUDIT.md docs/archive/audits/
git mv PHASE_6_6_FINAL_READINESS_AUDIT.md docs/archive/audits/
git mv PHASE_7_2_1_FINAL_AUDIT.md docs/archive/audits/
git mv PHASE_POST_1_1_READINESS_AUDIT.md docs/archive/audits/
git mv PHASE_POST_1_3_1_REMEDIATION_READINESS_AUDIT.md docs/archive/audits/
git mv PHASE_POST_1_3_2_CLOSURE_AUDIT.md docs/archive/audits/
git mv PHASE_POST_1_3_2_GEMINI_EVALUATION_READINESS.md docs/archive/audits/
git mv POST_MILESTONE_3_2_RELEASE_ASSESSMENT.md docs/archive/audits/
git mv STAGE_2_CHANGE_CLASSIFICATION_AUDIT.md docs/archive/audits/
git mv STAGE_3_COMMIT_READINESS_AUDIT.md docs/archive/audits/
git mv MILESTONE_3_3_1_README_AUDIT_AND_PLAN.md docs/archive/audits/
git mv MILESTONE_3_3_4_PUBLIC_RELEASE_AUDIT.md docs/archive/audits/
git mv MILESTONE_3_3_7_FINAL_PUBLIC_RELEASE_AUDIT.md docs/archive/audits/
git mv MILESTONE_3_3_8_RELEASE_COMMIT_CLASSIFICATION_REPORT.md docs/archive/audits/
```

### B. Target: `docs/archive/milestones/` (55 Files)
```
git mv GEMINI_ONLY_TRANSITION_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv GIT_COMMIT_EXECUTION_REPORT.md docs/archive/milestones/
git mv MILESTONE_3_3_2_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv MILESTONE_3_3_3_DOCUMENTATION_VERIFICATION_REPORT.md docs/archive/milestones/
git mv MILESTONE_3_3_5_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv MILESTONE_3_3_6_GIT_COMMIT_REPORT.md docs/archive/milestones/
git mv PHASE_1B_0_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_1B_1_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_1B_2_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_1B_2_REMEDIATION_REPORT.md docs/archive/milestones/
git mv PHASE_1B_3R_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_1B_3_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_1B_4_1_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_1B_4_2_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_1B_4_3_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_1B_4_4_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_1B_5_0_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_1B_6_GEMINI_DATA_TRANSITION_REPORT.md docs/archive/milestones/
git mv PHASE_1B_PLANNING_COMPLETION_REPORT.md docs/archive/milestones/
git mv PHASE_2_1_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_2_2_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_2_4_FINAL_SECURITY_VALIDATION_REPORT.md docs/archive/milestones/
git mv PHASE_3_1_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_3_2_1_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_3_2_2_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_3_2_3_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_3_2_4_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_3_3_11_PUBLICATION_REPORT.md docs/archive/milestones/
git mv PHASE_3_3_9_FOUR_LOCAL_COMMITS_EXECUTION_REPORT.md docs/archive/milestones/
git mv PHASE_6_4_4_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_6_4_5_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_6_5_1_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_6_5_2_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_6_5_3_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_6_5_4_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_6_5_5_VERIFICATION_REPORT.md docs/archive/milestones/
git mv PHASE_6_6_1_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_6_6_1_REMEDIATION_REPORT.md docs/archive/milestones/
git mv PHASE_6_6_2_1_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_6_6_2_2_CLARIFICATION_ADDENDUM.md docs/archive/milestones/
git mv PHASE_6_6_2_2_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_6_6_3_1_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_6_6_3_FINAL_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_6_7_FINAL_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_6_8_FINAL_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_6_9_FINAL_HARDENING_REPORT.md docs/archive/milestones/
git mv PHASE_7_2_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_POST_1_2_IMPLEMENTATION_REPORT.md docs/archive/milestones/
git mv PHASE_POST_1_3_2_GEMINI_FINAL_EVALUATION_REPORT.md docs/archive/milestones/
git mv PRE_COMMIT_VERIFICATION_REPORT.md docs/archive/milestones/
git mv STAGE_1_COMMIT_EXECUTION_REPORT.md docs/archive/milestones/
git mv STAGE_1_PRIVACY_AND_COMMIT_READINESS_REPORT.md docs/archive/milestones/
git mv STAGE_2_COMMIT_EXECUTION_REPORT.md docs/archive/milestones/
git mv STAGE_3_ARCHIVAL_EXECUTION_REPORT.md docs/archive/milestones/
git mv STAGE_3_ARCHIVAL_PREPARATION_REPORT.md docs/archive/milestones/
```

### C. Target: `docs/archive/legacy-plans/` (15 Files)
```
git mv ARCHITECTURE_PLANNER.md docs/archive/legacy-plans/
git mv IMPLEMENTATION_ROADMAP.md docs/archive/legacy-plans/
git mv PHASE_1B_4_MIXED_MODEL_QUERY_SAFETY_BLUEPRINT.md docs/archive/legacy-plans/
git mv PHASE_1B_5_RE_EMBEDDING_COORDINATOR_BLUEPRINT.md docs/archive/legacy-plans/
git mv PHASE_1B_ARCHITECTURE_DECISION_RECORD.md docs/archive/legacy-plans/
git mv PHASE_1B_CONSOLIDATED_GEMINI_MIGRATION_PLAN.md docs/archive/legacy-plans/
git mv PHASE_1B_EMBEDDING_MIGRATION_SAFETY_DESIGN.md docs/archive/legacy-plans/
git mv PHASE_1B_OLLAMA_TO_GEMINI_DEPENDENCY_MATRIX.md docs/archive/legacy-plans/
git mv PHASE_3_2_READINESS_AND_IMPLEMENTATION_PLAN.md docs/archive/legacy-plans/
git mv PHASE_6_4_AUDIT_AND_PLAN.md docs/archive/legacy-plans/
git mv PHASE_6_6_3_IMPLEMENTATION_PLAN.md docs/archive/legacy-plans/
git mv PHASE_6_6_ARCHITECTURE_BLUEPRINT.md docs/archive/legacy-plans/
git mv PHASE_6_6_EVALUATION_PLAN.md docs/archive/legacy-plans/
git mv PHASE_6_6_REFINEMENT_CHANGELOG.md docs/archive/legacy-plans/
git mv PHASE_6_6_TASK_BREAKDOWN.md docs/archive/legacy-plans/
```
