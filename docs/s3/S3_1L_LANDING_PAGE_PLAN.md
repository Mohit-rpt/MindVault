# MindVault — S3.1-L Landing Page Implementation & Verification Plan
## Public Landing Page, Interactive Product Showcase & Route Integration

**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Milestone:** S3.1-L  
**Status:** In Progress — Planned & Authorized  
**Repository Baseline:** `b95daa131316d2253a7d5cf69a1094d973640a01` on branch `main`  
**Theme Tokens:** Warm Cream (`#F7F5F0`) + Dark Graphite (`#171816`)  

---

## 1. Executive Summary & Objective

The objective of milestone **S3.1-L** is to implement a polished, modern, minimalist, and interactive public landing page for MindVault at route `/`. 

MindVault currently features authentication and an authenticated multi-tenant workspace application, but lacks a public-facing entrypoint for visitors. Milestone S3.1-L establishes a first-class marketing and demonstration experience that introduces MindVault's unique value proposition:
> **"Everything you know. One place to think deeper."**  
> *An evidence-grounded AI knowledge operating system combining hybrid dense/lexical search (RRF $k=60$), multi-hop GraphRAG, bounded conversational memory, and verifiable citations.*

---

## 2. Core Architecture & Component Hierarchy

The landing page is designed with modular, performant, and zero-dependency React components located under `apps/web/src/components/landing/`:

```
apps/web/src/components/landing/
├── LandingPage.tsx           # Primary layout container, scroll spy, navigation coordinator
├── LandingNavbar.tsx         # Sticky public header with brand, anchor navigation, theme toggle, auth CTAs
├── LandingHero.tsx           # High-impact editorial hero with typography, value proposition, and trust metrics
├── showcase/
│   ├── ProductShowcase.tsx   # Window-framed interactive product preview container
│   ├── ShowcaseChat.tsx      # Tab 1: Interactive chat with selectable queries, citations, and grounding status
│   ├── ShowcaseSources.tsx   # Tab 2: Document source browser with chunk excerpts and reverse backlinks
│   ├── ShowcaseGraph.tsx     # Tab 3: Interactive SVG knowledge graph with node selection and sub-graph highlighting
│   └── showcase-data.ts      # Deterministic pre-authored sample questions, answers, documents, and graph nodes
├── FeatureGrid.tsx           # 6 structured feature cards highlighting verified core capabilities
├── HowItWorks.tsx            # 3-step visual workflow guide (Ingest → Retrieve & Fuse → Grounded Synthesis)
├── LandingCTA.tsx            # Bottom conversion card driving workspace registration and sign-in
└── LandingFooter.tsx         # Restrained public footer with brand info, documentation, and GitHub references
```

---

## 3. Design System & Token Alignment

The landing page directly consumes MindVault's established Tailwind CSS theme tokens configured in `apps/web/src/index.css` and `apps/web/tailwind.config.ts`:

- **Backgrounds:** `bg-theme-bg` (`#F7F5F0` cream / `#171816` graphite), `bg-theme-surface`, `bg-theme-surface-secondary`
- **Text:** `text-theme-text` (`#252521` cream / `#ECECE6` graphite), `text-theme-text-secondary`, `text-theme-text-muted`
- **Borders:** `border-theme-border` (`#E5E2DA` cream / `#353630` graphite), `border-theme-border-subtle`
- **Accents:** `text-theme-accent` (`#8B7860` cream / `#B8A68B` graphite), `bg-theme-accent`
- **Typography:** `font-sans` (Inter), `font-mono` (JetBrains Mono), and `font-serif` (editorial accent headlines)
- **Theme Switcher:** Integrated into `LandingNavbar`, allowing visitors to experience both Warm Cream and Dark Graphite modes seamlessly.

---

## 4. Interactive Product Showcase Specification

The product showcase is the central interactive feature, providing visitors with an authentic taste of MindVault without requiring registration or making live backend API calls:

1. **Tab 1: Chat Demo (`ShowcaseChat.tsx`):**
   - 4 pre-authored questions demonstrating RRF search, GraphRAG, bounded memory, and multi-tenancy.
   - Interactive question selection pills with active indicator.
   - Smooth message transition with typing effect and assistant response.
   - Verbatim citation chips (`[S1]`, `[S2]`) with tooltip/hover metadata.
   - Grounding status badge (`GROUNDED • 100% confidence`).
   - One-click navigation to the referenced source document in Tab 2.

2. **Tab 2: Sources Demo (`ShowcaseSources.tsx`):**
   - 4 realistic technical documents (`architecture-specification.md`, `hybrid-retrieval-rf-k60.md`, `graphrag-entity-resolution.md`, `zero-trust-tenant-security.md`).
   - Split layout: document list with chunk counts and relevance scores on the left; formatted excerpt with highlighted verbatim quotes on the right.
   - Direct backlink: "Used in Chat Demo Question #..." allowing visitors to jump between evidence and generation.

3. **Tab 3: Knowledge Graph Demo (`ShowcaseGraph.tsx`):**
   - Pure SVG interactive knowledge graph featuring 6 canonical architectural nodes (`Ingestion Pipeline`, `pgvector Index`, `Full-Text Search`, `RRF Fusion Engine`, `GraphRAG Traversal`, `Citation Validator`).
   - 6 labeled relational edges (`EXTRACTS_CHUNKS`, `INDEXES_TERMS`, `FEEDS_RANKING`, `EXPANDS_SUBGRAPH`, `VERIFIES_EVIDENCE`).
   - Dynamic node selection with glow highlights, connected edge brightening, and an architectural detail card.
   - Keyboard accessible navigation and clear selection controls.
   - Zero external canvas or heavy graph dependencies, keeping the bundle strictly optimized.

---

## 5. Route Integration & Auth Guard Architecture

The routing integration in `apps/web/src/App.tsx` handles visitors and authenticated users cleanly:

- **Browser Pathname Routing:** Lightweight, native History API (`window.history.pushState` and `popstate` event listener) ensures zero additional bundle weight.
- **Route Matrix:**
  | Route | Unauthenticated User (`!user`) | Authenticated User (`user !== null`) |
  |---|---|---|
  | `/` | Renders `LandingPage` | Renders Main Workspace Application |
  | `/login` | Renders `LoginForm` (with "Back to Home") | Renders Main Workspace Application |
  | `/register` | Renders `RegisterForm` (with "Back to Home") | Renders Main Workspace Application |
  | `/app` | Redirects to `/login` | Renders Main Workspace Application |
- **Transitions:**
  - Clicking "Sign In" in the navbar navigates to `/login`.
  - Clicking "Get Started" navigates to `/register`.
  - Clicking the MindVault brand logo or "Back to Home" in `LoginForm`/`RegisterForm` navigates back to `/`.
  - Browser Back and Forward buttons work seamlessly.
  - Logging in switches `user` from null to `UserDto`, rendering the workspace instantly.
  - Logging out resets `user` to null and smoothly returns to `/`.

---

## 6. Verification & Quality Gates

| Gate ID | Target Verification | Verification Method |
|---|---|---|
| S31L-01 | Baseline Git state captured | `git rev-parse HEAD`, `git status` |
| S31L-02 | Existing changes protected | Git status comparison against baseline |
| S31L-03 | Public landing page created at `/` | Route inspection and component rendering |
| S31L-04 | Visual theme matches Warm Cream & Graphite | CSS token and data-theme audit |
| S31L-05 | Hero section is clear and polished | Content and visual layout check |
| S31L-06 | Existing product experience represented | Showcase matches real architecture |
| S31L-07 | Interactive deterministic demo | Offline fixtures with zero live API calls |
| S31L-08 | Chat preview verified | Question switching, citations, grounding |
| S31L-09 | Sources preview verified | Document selection and excerpt display |
| S31L-10 | Knowledge Graph preview verified | SVG rendering, node selection, edge highlight |
| S31L-11 | Demo clearly labeled as sample | Badge: "Deterministic Showcase Preview" |
| S31L-12 | Login/register navigation integrated | Pathname updates and backlink navigation |
| S31L-13 | Authenticated routing preserved | User session displays workspace |
| S31L-14 | Responsive layout verified | Viewports from 320px to 1440px |
| S31L-15 | Accessibility basics verified | Keyboard nav, focus states, ARIA roles |
| S31L-16 | Landing page performance assessed | Rollup chunks remain < 500 kB |
| S31L-17 | Frontend typecheck passed | `pnpm --filter @mindvault/web exec tsc --noEmit` |
| S31L-18 | Frontend lint passed | `pnpm exec eslint apps/web` |
| S31L-19 | Frontend tests passed | Unit tests for landing components |
| S31L-20 | Frontend build passed | `pnpm --filter @mindvault/web build` |
| S31L-21 | Monorepo verification performed | `pnpm typecheck`, `pnpm build`, `pnpm demo:check` |
| S31L-22 | No unauthorized core architecture changes | Independent diff review |
| S31L-23 | Complete diff independently reviewed | Git diff examination |
| S31L-24 | Closure report produced | `S3_1L_CLOSURE.md` authored |
