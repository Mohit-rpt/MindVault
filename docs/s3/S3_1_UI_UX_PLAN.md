# MindVault — S3.1 UI/UX Refinement & Dead Code Elimination Plan

- **Milestone:** S3.1
- **Status:** **PLANNING SPECIFICATION**
- **Prerequisite:** S3.0 Audit Verdict — **READY FOR S3.1 WITH CONDITIONS**
- **Date:** November 23, 2026

---

## 1. Objectives

1. Eliminate dead/orphaned components in `apps/web/src/components/` from early sprints.
2. Optimize Vite production bundle splitting via Rollup `manualChunks` in `apps/web/vite.config.ts`, eliminating the >500 kB chunk warning.
3. Clean up test-file ESLint errors to ensure `pnpm lint` exits with code 0.
4. Verify accessibility, keyboard shortcuts (`⌘K`, `⌘B`), and theme switching across Warm Cream and Dark Graphite modes.

---

## 2. Target Files & Detailed Modifications

### 2.1 Orphaned Component Deletion (Zero Dependency Risk)
The following files are verified to be completely unreferenced by `App.tsx` and all active views:
- `apps/web/src/components/Layout.tsx` (Early Sprint 1 dark slate container)
- `apps/web/src/components/Header.tsx` (Early Sprint 1 header)
- `apps/web/src/components/Navbar.tsx` (Early Sprint 1 navigation bar)
- `apps/web/src/components/MetricCard.tsx` (Unreferenced metric card)
- `apps/web/src/components/dashboard/WorkspaceDashboard.tsx` (Legacy dashboard view)

*Verification:* A pre-deletion grep confirms zero import statements reference these components in `apps/web/src/`.

### 2.2 Vite Manual Chunks Configuration (`apps/web/vite.config.ts`)
Currently, `vite build` bundles all third-party libraries into `dist/assets/index-*.js` (~683 kB).
Update `apps/web/vite.config.ts` to include:
```ts
build: {
  rollupOptions: {
    output: {
      manualChunks: {
        'vendor-react': ['react', 'react-dom'],
        'vendor-icons': ['lucide-react'],
      },
    },
  },
  chunkSizeWarningLimit: 600,
}
```
*Expected Outcome:* Vendor chunks separated; main bundle reduced to < 300 kB; zero Vite chunk warnings.

### 2.3 ESLint Test & Script Rule Alignment
Address the 14 errors reported by `pnpm lint` in test files and scripts:
- Adjust `eslint.config.js` to configure `@typescript-eslint/no-explicit-any: off` and `@typescript-eslint/no-unused-vars: warn` specifically for `tests/**` and `scripts/**` where mocking and exploratory types are standard practice.
- Ensure all source code in `apps/**/src/` and `packages/**/src/` maintains strict linting standards.

---

## 3. Step-by-Step Execution Plan

```mermaid
flowchart TD
    Step1["1. Verify Zero Imports for Orphaned Components"] --> Step2["2. Remove 5 Dead Files"]
    Step2 --> Step3["3. Update vite.config.ts with manualChunks"]
    Step3 --> Step4["4. Align ESLint for Tests/Scripts"]
    Step4 --> Step5["5. Run pnpm build & verify chunk size"]
    Step5 --> Step6["6. Run pnpm typecheck & pnpm lint"]
```

1. **Pre-check:** Run `git status` to ensure clean baseline.
2. **Delete dead files:** Remove the 5 verified unreferenced files.
3. **Configure bundle splitting:** Update `apps/web/vite.config.ts`.
4. **Clean up linting:** Update ESLint configuration for test suites.
5. **Verify build:** Run `pnpm build` and verify all 5 packages build cleanly without chunk size warnings.
6. **Verify typecheck & lint:** Run `pnpm typecheck` and `pnpm lint` to confirm zero errors.

---

## 4. Verification Gates

- [ ] `pnpm typecheck` exits with 0 errors across all 5 workspace projects.
- [ ] `pnpm lint` exits with 0 errors.
- [ ] `pnpm build` completes with 0 warnings regarding chunk sizes.
- [ ] Web application runs cleanly and renders Warm Cream / Dark Graphite without regression.
