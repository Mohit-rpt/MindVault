import { describe, it, expect } from 'vitest';
import {
  SHOWCASE_DOCUMENTS,
  SHOWCASE_QUESTIONS,
  SHOWCASE_GRAPH_NODES,
  SHOWCASE_GRAPH_EDGES,
} from '../apps/web/src/components/landing/showcase/showcase-data';
import { LandingPage } from '../apps/web/src/components/landing/LandingPage';
import { LandingNavbar } from '../apps/web/src/components/landing/LandingNavbar';
import { LandingHero } from '../apps/web/src/components/landing/LandingHero';
import { ProductShowcase } from '../apps/web/src/components/landing/showcase/ProductShowcase';
import { ShowcaseChat } from '../apps/web/src/components/landing/showcase/ShowcaseChat';
import { ShowcaseSources } from '../apps/web/src/components/landing/showcase/ShowcaseSources';
import { ShowcaseGraph } from '../apps/web/src/components/landing/showcase/ShowcaseGraph';
import { FeatureGrid } from '../apps/web/src/components/landing/FeatureGrid';
import { HowItWorks } from '../apps/web/src/components/landing/HowItWorks';
import { LandingCTA } from '../apps/web/src/components/landing/LandingCTA';
import { LandingFooter } from '../apps/web/src/components/landing/LandingFooter';

describe('S3.1-L: Landing Page & Showcase Architecture Tests', () => {
  describe('Showcase Data Fixture Integrity', () => {
    it('should define exactly 4 deterministic showcase questions with valid RAG citations', () => {
      expect(SHOWCASE_QUESTIONS).toHaveLength(4);

      for (const q of SHOWCASE_QUESTIONS) {
        expect(q.id).toBeDefined();
        expect(q.label.length).toBeGreaterThan(0);
        expect(q.prompt.length).toBeGreaterThan(0);
        expect(q.answer.length).toBeGreaterThan(0);
        expect(q.groundingStatus).toBe('GROUNDED');
        expect(q.confidenceScore).toBeGreaterThanOrEqual(0.9);
        expect(q.citations.length).toBeGreaterThan(0);

        // Every citation must reference an existing document in SHOWCASE_DOCUMENTS
        for (const citation of q.citations) {
          expect(citation.id).toMatch(/^S\d+$/);
          const docExists = SHOWCASE_DOCUMENTS.some((d) => d.id === citation.sourceDocId);
          expect(docExists).toBe(true);
          expect(citation.snippet.length).toBeGreaterThan(0);
          expect(citation.section.length).toBeGreaterThan(0);
        }
      }
    });

    it('should define exactly 4 realistic technical showcase documents', () => {
      expect(SHOWCASE_DOCUMENTS).toHaveLength(4);

      for (const doc of SHOWCASE_DOCUMENTS) {
        expect(doc.id).toBeDefined();
        expect(doc.title).toMatch(/\.md$/);
        expect(doc.chunkCount).toBeGreaterThan(0);
        expect(doc.relevanceScore).toBeGreaterThanOrEqual(0.8);
        expect(doc.excerpt.length).toBeGreaterThan(20);
        expect(doc.verbatimQuote.length).toBeGreaterThan(10);
        expect(doc.category).toMatch(/^(Specification|Architecture|Security|Evaluation)$/);
      }
    });

    it('should define a valid 6-node, 6-edge Knowledge Graph topology', () => {
      expect(SHOWCASE_GRAPH_NODES).toHaveLength(6);
      expect(SHOWCASE_GRAPH_EDGES).toHaveLength(6);

      const nodeIds = new Set(SHOWCASE_GRAPH_NODES.map((n) => n.id));

      // Each node has valid coordinates, degree, and description
      for (const node of SHOWCASE_GRAPH_NODES) {
        expect(node.x).toBeGreaterThan(0);
        expect(node.y).toBeGreaterThan(0);
        expect(node.degree).toBeGreaterThan(0);
        expect(node.description.length).toBeGreaterThan(20);
      }

      // Each edge links valid existing nodes
      for (const edge of SHOWCASE_GRAPH_EDGES) {
        expect(nodeIds.has(edge.source)).toBe(true);
        expect(nodeIds.has(edge.target)).toBe(true);
        expect(edge.label.length).toBeGreaterThan(0);
      }
    });
  });

  describe('Component Definitions & Module Exports', () => {
    it('should successfully export all landing page components as valid React components', () => {
      expect(typeof LandingPage).toBe('function');
      expect(typeof LandingNavbar).toBe('function');
      expect(typeof LandingHero).toBe('function');
      expect(typeof ProductShowcase).toBe('function');
      expect(typeof ShowcaseChat).toBe('function');
      expect(typeof ShowcaseSources).toBe('function');
      expect(typeof ShowcaseGraph).toBe('function');
      expect(typeof FeatureGrid).toBe('function');
      expect(typeof HowItWorks).toBe('function');
      expect(typeof LandingCTA).toBe('function');
      expect(typeof LandingFooter).toBe('function');
    });
  });

  describe('Route & Auth Guard Simulation Contract', () => {
    const resolveView = (
      user: { id: string; email: string } | null,
      path: string,
    ): 'landing' | 'login' | 'register' | 'workspace' => {
      if (user) return 'workspace';
      if (path === '/login') return 'login';
      if (path === '/register') return 'register';
      return 'landing';
    };

    it('should resolve unauthenticated visitor at / to landing page', () => {
      expect(resolveView(null, '/')).toBe('landing');
    });

    it('should resolve unauthenticated visitor at /login to login form', () => {
      expect(resolveView(null, '/login')).toBe('login');
    });

    it('should resolve unauthenticated visitor at /register to register form', () => {
      expect(resolveView(null, '/register')).toBe('register');
    });

    it('should redirect authenticated user to workspace regardless of entry route', () => {
      const mockUser = { id: 'usr-123', email: 'alice@mindvault.dev' };
      expect(resolveView(mockUser, '/')).toBe('workspace');
      expect(resolveView(mockUser, '/login')).toBe('workspace');
      expect(resolveView(mockUser, '/register')).toBe('workspace');
      expect(resolveView(mockUser, '/app')).toBe('workspace');
    });
  });
});
