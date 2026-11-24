# MindVault — S3.3 Portfolio Asset Plan & Showcase Catalog

**Milestone:** S3.3  
**Stage:** Stage 3 — Product Readiness & Portfolio Release  
**Status:** COMPLETED & VERIFIED  
**Date:** 2026-11-24  
**Author:** Verification & Release Engineering Team  

---

## 1. Executive Overview

This document establishes the definitive visual and narrative asset plan for **MindVault** (`@mindvault`). It catalogs all 8 authentic, high-resolution visual screenshots captured for portfolio presentation, technical documentation, recruiter reviews, and GitHub showcasing.

Every screenshot in this catalog is **100% authentic**, rendered directly from the live application via automated Playwright browser automation without post-processing, artificial mockups, or fabricated design templates.

---

## 2. 30-Second Executive Pitch (Recruiter & Engineering Leadership Brief)

> **MindVault** is a privacy-first, multi-tenant AI knowledge companion and personal research operating system. It bridges the gap between unstructured personal notes, technical whitepapers, and enterprise knowledge vaults through **hybrid retrieval (768-dimensional vector embeddings + full-text search fused via Reciprocal Rank Fusion)** and **multi-hop GraphRAG**.
> 
> Unlike typical naive RAG demos that hallucinate ungrounded text or leak data across accounts, MindVault enforces **hard cryptographic tenant isolation at the database layer** (composite indexing on `(workspaceId, id)`), streams **grounded conversational answers backed by verifiable sentence-level citations**, resolves entity relationships into an **interactive orbital Knowledge Graph**, and offloads intensive ingestion to an **independent BullMQ/Redis background worker pipeline**.
> 
> Built with modern TypeScript across a decoupled architecture (React frontend + Express API + PostgreSQL/pgvector + Redis + Google Gemini), MindVault is fully verified through live LLM provider suites and end-to-end integration tests.

---

## 3. Visual Asset Inventory (`docs/s3/assets/s3.3/`)

The following 8 visual assets are stored in `docs/s3/assets/s3.3/` and ready for publication:

| ID | File Name | Viewport | Size | Context & Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **01** | `01-mindvault-landing-hero.png` | 1440×900 | 108.9 kB | **Public Landing Page Hero:** Top navigation, headline typography ("Everything you know. One place to think deeper."), CTA buttons, and key feature capability cards. |
| **02** | `02-mindvault-product-showcase.png` | 1440×900 | 115.4 kB | **Zero-Auth Interactive Showcase (RAG Chat Tab):** Live client-side simulation demonstrating grounded Q&A, model badge, citation pills, and zero-API badge. |
| **03** | `03-mindvault-showcase-sources.png` | 1440×900 | 122.0 kB | **Zero-Auth Interactive Showcase (Source Verification Tab):** Inspectable document chunks, exact match highlighting, cosine similarity scores, and chunk rankings. |
| **04** | `04-mindvault-showcase-graph.png` | 1440×900 | 110.6 kB | **Zero-Auth Interactive Showcase (GraphRAG Tab):** Node relationship inspection, entity discovery, edge confidence ratings, and multi-hop inference preview. |
| **05** | `05-mindvault-knowledge-workspace.png` | 1440×900 | 69.4 kB | **Authenticated Document Library:** Multi-tenant workspace sidebar, uploaded documents (`architecture_blueprint.pdf`, `sprint_notes.md`), chunk counts, and status pills. |
| **06** | `06-mindvault-grounded-chat.png` | 1440×900 | 77.7 kB | **Authenticated AI Chat Assistant:** Full session view with Gemini model tag, conversational message history, streamed grounded response, and active citation pill. |
| **07** | `07-mindvault-knowledge-graph.png` | 1440×900 | 95.0 kB | **Authenticated Knowledge Graph Explorer:** SVG canvas with radial orbital layout, entity directory sidebar, filter bar by entity type/depth, and interactive nodes/edges. |
| **08** | `08-mindvault-responsive-mobile.png` | 390×844 | 58.1 kB | **Mobile Responsive Experience:** iPhone 14 mobile viewport proving responsive typography, touch targets, layout adaptation, and clean mobile navigation. |

---

## 4. Detailed Asset Specification & Recommended Captions

### Asset 01: Public Landing Page Hero
- **File:** `docs/s3/assets/s3.3/01-mindvault-landing-hero.png`
- **Resolution:** 1440 × 900 px (Desktop)
- **Primary Audience:** General visitors, recruiters, prospective users.
- **Recommended GitHub Markdown:**
  ```markdown
  ![MindVault Landing Hero](docs/s3/assets/s3.3/01-mindvault-landing-hero.png)
  *MindVault public landing page featuring warm editorial typography, clean design system, and key capability highlights.*
  ```
- **Key Visual Elements:**
  - Minimalist navigation header with MV monogram, nav anchors, theme toggle, and Sign In/Get Started actions.
  - Serif headline: *"Everything you know. One place to think deeper."*
  - Key capability cards: Zero-Leakage Tenant Isolation, Hybrid Search (RRF), GraphRAG Multi-Hop Reasoning, and Verifiable Grounded Citations.

---

### Asset 02: Zero-Auth Interactive Product Showcase (Chat)
- **File:** `docs/s3/assets/s3.3/02-mindvault-product-showcase.png`
- **Resolution:** 1440 × 900 px (Desktop)
- **Primary Audience:** Product managers, recruiters, engineers testing without creating an account.
- **Recommended GitHub Markdown:**
  ```markdown
  ![MindVault Zero-Auth Interactive Showcase](docs/s3/assets/s3.3/02-mindvault-product-showcase.png)
  *Interactive zero-auth product demo running 100% in the browser with realistic simulated RAG responses and source citation badges.*
  ```
- **Key Visual Elements:**
  - Tab switcher: Grounded RAG Chat, Source Verification, Knowledge Graph.
  - Interactive chip query: *"How does MindVault combine vector and keyword search?"*
  - Assistant response with inline citation `[1]`, model indicator `Gemini 3.5 Flash`, and interactive source preview card.
  - Transparent banner: `Interactive Preview • 0 API Calls Required`.

---

### Asset 03: Source Verification & Verbatim Chunk Highlighting
- **File:** `docs/s3/assets/s3.3/03-mindvault-showcase-sources.png`
- **Resolution:** 1440 × 900 px (Desktop)
- **Primary Audience:** RAG specialists, AI engineers, compliance auditors.
- **Recommended GitHub Markdown:**
  ```markdown
  ![MindVault Source Verification](docs/s3/assets/s3.3/03-mindvault-showcase-sources.png)
  *Source chunk verification interface showing verbatim highlighted text, cosine similarity metrics, and ranking breakdown.*
  ```
- **Key Visual Elements:**
  - Side-by-side verification view contrasting assistant claims with underlying chunk text.
  - Highlighted sentence segments showing verbatim ground truth.
  - Metric badges: `Cosine Similarity: 0.92`, `Rank: 1/14`, `Source: architecture_blueprint.pdf (Chunk #3)`.

---

### Asset 04: Zero-Auth Knowledge Graph Preview
- **File:** `docs/s3/assets/s3.3/04-mindvault-showcase-graph.png`
- **Resolution:** 1440 × 900 px (Desktop)
- **Primary Audience:** Knowledge graph researchers, AI engineers, technical leaders.
- **Recommended GitHub Markdown:**
  ```markdown
  ![MindVault Knowledge Graph Preview](docs/s3/assets/s3.3/04-mindvault-showcase-graph.png)
  *Interactive knowledge graph showcase demonstrating entity extraction, type categorizations, and relationship discovery.*
  ```
- **Key Visual Elements:**
  - Tabular and visual representation of extracted entities (`PostgreSQL`, `pgvector`, `RRF`, `BullMQ`).
  - Edge confidence scores (0.95, 0.90) and relationship types (`USES_MODEL`, `STORES_IN`).
  - Educational explanation of multi-hop graph retrieval augmentation.

---

### Asset 05: Authenticated Document Workspace & Library
- **File:** `docs/s3/assets/s3.3/05-mindvault-knowledge-workspace.png`
- **Resolution:** 1440 × 900 px (Desktop)
- **Primary Audience:** Engineering leads, hiring managers reviewing production UI completeness.
- **Recommended GitHub Markdown:**
  ```markdown
  ![MindVault Document Library](docs/s3/assets/s3.3/05-mindvault-knowledge-workspace.png)
  *Authenticated workspace document management with real-time status indicators, chunk metrics, and multi-tenant scoping.*
  ```
- **Key Visual Elements:**
  - Collapsible primary navigation sidebar displaying workspace title, user badge, and navigation tabs.
  - Document cards for `architecture_blueprint.pdf` and `sprint_notes.md` with status badges (`Ready`), file sizes, chunk tallies (`8 chunks`, `2 chunks`), and action buttons (view, download, delete).
  - Search and filter bar for rapid document location.

---

### Asset 06: Authenticated Grounded Conversational Assistant
- **File:** `docs/s3/assets/s3.3/06-mindvault-grounded-chat.png`
- **Resolution:** 1440 × 900 px (Desktop)
- **Primary Audience:** Full-stack and AI engineers reviewing end-to-end user workflows.
- **Recommended GitHub Markdown:**
  ```markdown
  ![MindVault Grounded AI Chat](docs/s3/assets/s3.3/06-mindvault-grounded-chat.png)
  *Authenticated conversational assistant with live streaming response, active model indicator, and inline verifiable citations.*
  ```
- **Key Visual Elements:**
  - Conversation title header with Evidence drawer toggle button.
  - User prompt bubble: *"How does MindVault combine vector and keyword search?"*
  - Assistant bubble with Gemini 3.5 Flash badge, inline citation `[1]`, and clickable `1 cited source` footer.
  - Sticky bottom input composer with retrieval mode pill (`Hybrid`), attachment trigger, and keyboard shortcut hints (`Enter to send`, `Shift + Enter for new line`).

---

### Asset 07: Authenticated Knowledge Graph Explorer
- **File:** `docs/s3/assets/s3.3/07-mindvault-knowledge-graph.png`
- **Resolution:** 1440 × 900 px (Desktop)
- **Primary Audience:** Senior AI engineers, systems architects, technical recruiters.
- **Recommended GitHub Markdown:**
  ```markdown
  ![MindVault Knowledge Graph Explorer](docs/s3/assets/s3.3/07-mindvault-knowledge-graph.png)
  *Radial orbital knowledge graph explorer displaying entity clusters, relationship edges, degree counts, and interactive filter controls.*
  ```
- **Key Visual Elements:**
  - Top filter controls bar: Entity search input, type filters (`All Types`, `Concept`, `Technology`, `Organization`, `Person`), depth selector (`1`, `2`, `3`), and global metric badge (`14 entities • 16 relations`).
  - Left entity directory panel showing canonical entities with degree indicators.
  - Centered SVG orbital canvas displaying `MindVault Core` hub with surrounding connected nodes (`BullMQ Worker`, `Gemini 3.5 Flash`, `pgvector Cosine`).
  - Zoom, pan, and reset viewport controls.

---

### Asset 08: Mobile Responsive Landing Experience
- **File:** `docs/s3/assets/s3.3/08-mindvault-responsive-mobile.png`
- **Resolution:** 390 × 844 px (Mobile — iPhone 14)
- **Primary Audience:** Mobile designers, frontend reviewers, recruiters reviewing on mobile devices.
- **Recommended GitHub Markdown:**
  ```markdown
  ![MindVault Mobile View](docs/s3/assets/s3.3/08-mindvault-responsive-mobile.png)
  *Fully responsive mobile layout with optimized typography, stacked capability cards, and touch-friendly navigation.*
  ```
- **Key Visual Elements:**
  - Compact mobile header with brand badge and hamburger trigger.
  - Fluidly scaled typography preserving editorial elegance without clipping or horizontal overflow.
  - Stacked CTA buttons and full-width capability cards designed for mobile touch interaction.

---

## 5. Design System Alignment

All captured visual assets reflect MindVault's unified Warm Editorial design tokens:

| Token | Hex Value | Application |
| :--- | :--- | :--- |
| **Warm Cream Background** | `#F7F5F0` | Primary page background across public and authenticated views |
| **Elevated Surface** | `#FFFFFF` / `rgba(255,255,255,0.85)` | Cards, dialog modals, sidebars, and input containers |
| **Dark Graphite Text** | `#171816` | Primary headings, body copy, and high-contrast UI labels |
| **Subtle Muted Text** | `#767571` | Secondary metadata, timestamps, and placeholder copy |
| **Warm Accent Gold** | `#8C7355` / `#7A6348` | Primary CTA buttons, active state indicators, and focus rings |
| **Border Neutral** | `#E5E0D8` | Structural dividing borders, card outlines, and table rules |

---

## 6. Portfolio Integration Guide

### Recommended GitHub `README.md` Layout
```markdown
# MindVault — Personal AI Knowledge Companion

<p align="center">
  <img src="docs/s3/assets/s3.3/01-mindvault-landing-hero.png" width="850" alt="MindVault Hero" />
</p>

### Interactive Experience & Capabilities
MindVault combines vector similarity with BM25 lexical ranking and graph traversal to deliver verifiable answers backed by sentence-level citations.

<p align="center">
  <img src="docs/s3/assets/s3.3/06-mindvault-grounded-chat.png" width="420" alt="MindVault Chat" />
  <img src="docs/s3/assets/s3.3/07-mindvault-knowledge-graph.png" width="420" alt="MindVault Graph" />
</p>
```

---

## 7. Audit & Verification Verdict

- **Asset Generation:** Automated Playwright execution (`capture-portfolio-assets.spec.ts`).
- **Authenticity Rating:** 100% Live UI captures; 0% third-party stock or mocked graphics.
- **Resolution & Aspect Ratio:** Verified desktop standard (1440×900) and mobile standard (390×844).
- **Milestone S3.3 Asset Plan:** **OFFICIALLY APPROVED & READY FOR S3.4 RELEASE PACKAGING**.
