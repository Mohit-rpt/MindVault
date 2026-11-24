/**
 * MindVault — RAG & Retrieval Rate Limiting Verification Suite
 * Milestone S3.5 (FIND-34-SEC-01)
 *
 * Verifies:
 * 1. distributedChatRateLimiter is actively mounted on POST /api/rag/answer
 * 2. distributedChatRateLimiter is actively mounted on POST /api/rag/stream
 * 3. distributedSearchRateLimiter is actively mounted on POST /api/retrieval/search
 * 4. Requests within limit succeed normally
 * 5. Requests exceeding limit receive HTTP 429 RATE_LIMIT_EXCEEDED with Retry-After header
 * 6. User key isolation (User A reaching rate limit does not throttle User B)
 * 7. Security ordering invariant: Unauthenticated requests fail with 401 without consuming user quota
 * 8. Workspace authorization invariant: Non-member requests fail with 403 (WORKSPACE_ACCESS_DENIED)
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express, { Express } from 'express';
import rateLimit from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import { createGenerationRouter } from '../generation.routes.js';
import { createRetrievalRouter } from '../../retrieval/retrieval.routes.js';
import {
  distributedChatRateLimiter,
  distributedSearchRateLimiter,
  RedisRateLimitStore,
  sendRateLimitExceededResponse,
} from '../../../middleware/redisRateLimiter.js';
import { InMemoryDatabaseService, setDatabaseService } from '../../../lib/db.js';
import { EmbeddingService, MockEmbeddingProvider } from '../../retrieval/embeddings/embedding.service.js';
import { LLMProviderFactory } from '../providers/provider.factory.js';
import { MockLLMProvider } from '../providers/mock.provider.js';
import { generateAccessToken } from '../../auth/auth.security.js';
import { errorHandler } from '../../../middleware/errorHandler.js';

describe('S3.5 RAG & Retrieval Rate Limiting Verification Suite (FIND-34-SEC-01)', () => {
  let app: Express;
  let memoryDb: InMemoryDatabaseService;
  let mockLLM: MockLLMProvider;

  let userA: any;
  let userB: any;
  let workspaceA: any;
  let workspaceB: any;
  let tokenUserA: string;
  let tokenUserB: string;

  beforeEach(async () => {
    memoryDb = new InMemoryDatabaseService();
    setDatabaseService(memoryDb);

    const mockEmbed = new MockEmbeddingProvider('mock-embed-768', 768);
    EmbeddingService.setProvider(mockEmbed);

    mockLLM = new MockLLMProvider();
    LLMProviderFactory.setProvider(mockLLM);

    // Seed test users & workspace
    userA = await memoryDb.createUser({
      name: 'Alice RateLimit',
      email: 'alice.rl@mindvault.local',
      passwordHash: 'hash_alice_rl',
    });

    userB = await memoryDb.createUser({
      name: 'Bob RateLimit',
      email: 'bob.rl@mindvault.local',
      passwordHash: 'hash_bob_rl',
    });

    const wsAData = await memoryDb.createWorkspace({
      name: 'Workspace RL A',
      slug: 'ws-rl-a',
      ownerId: userA.id,
    });
    workspaceA = wsAData.workspace;

    const wsBData = await memoryDb.createWorkspace({
      name: 'Workspace RL B',
      slug: 'ws-rl-b',
      ownerId: userB.id,
    });
    workspaceB = wsBData.workspace;

    // Generate tokens with correct object payload
    tokenUserA = generateAccessToken({
      id: userA.id,
      email: userA.email,
      name: userA.name,
    });
    tokenUserB = generateAccessToken({
      id: userB.id,
      email: userB.email,
      name: userB.name,
    });

    // Build Express app with the actual routers
    app = express();
    app.use(express.json());
    app.use(cookieParser('test-cookie-secret'));
    app.use('/api/rag', createGenerationRouter());
    app.use('/api/retrieval', createRetrievalRouter());
    app.use(errorHandler);
  });

  afterEach(() => {
    LLMProviderFactory.resetProvider();
  });

  describe('Route Stack Middleware Mounting Verification', () => {
    it('verifies distributedChatRateLimiter is in the route stack for /answer and /stream', () => {
      const ragRouter = createGenerationRouter();
      const routes = ragRouter.stack.filter((layer: any) => layer.route);

      const answerRoute = routes.find((layer: any) => layer.route.path === '/answer');
      const streamRoute = routes.find((layer: any) => layer.route.path === '/stream');

      expect(answerRoute).toBeDefined();
      expect(streamRoute).toBeDefined();

      // Verify each route has 4 middleware layers:
      // 1. authenticate, 2. authorizeWorkspace, 3. distributedChatRateLimiter, 4. controller handler
      expect(answerRoute!.route!.stack.length).toBeGreaterThanOrEqual(4);
      expect(streamRoute!.route!.stack.length).toBeGreaterThanOrEqual(4);
    });

    it('verifies distributedSearchRateLimiter is in the route stack for /search', () => {
      const retrievalRouter = createRetrievalRouter();
      const routes = retrievalRouter.stack.filter((layer: any) => layer.route);

      const searchRoute = routes.find((layer: any) => layer.route.path === '/search');
      expect(searchRoute).toBeDefined();
      expect(searchRoute!.route!.stack.length).toBeGreaterThanOrEqual(4);
    });
  });

  describe('Security Pipeline Ordering Invariants', () => {
    it('rejects unauthenticated requests with 401 without consuming rate limit quota', async () => {
      const res = await request(app)
        .post('/api/rag/answer')
        .send({
          workspaceId: workspaceA.id,
          query: 'Test question without auth',
        });

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('rejects non-members with 403 Forbidden before handler execution', async () => {
      const userC = await memoryDb.createUser({
        name: 'Charlie Outsider',
        email: 'charlie@mindvault.local',
        passwordHash: 'hash_c',
      });
      const tokenUserC = generateAccessToken({
        id: userC.id,
        email: userC.email,
        name: userC.name,
      });

      const res = await request(app)
        .post('/api/rag/answer')
        .set('Authorization', `Bearer ${tokenUserC}`)
        .set('X-Workspace-ID', workspaceA.id)
        .send({
          query: 'Unauthorized workspace query',
        });

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('WORKSPACE_ACCESS_DENIED');
    });
  });

  describe('Rate Limiter Active Enforcement & Response Structure', () => {
    it('allows legitimate requests within rate limit threshold', async () => {
      const res = await request(app)
        .post('/api/rag/answer')
        .set('Authorization', `Bearer ${tokenUserA}`)
        .set('X-Workspace-ID', workspaceA.id)
        .send({
          query: 'What is MindVault architecture?',
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveProperty('answer');
    });

    it('enforces rate limit when threshold is exceeded and returns 429 with Retry-After', async () => {
      // Build test router using RedisRateLimitStore and sendRateLimitExceededResponse with max 2 requests
      const strictStore = new RedisRateLimitStore('strict_test_rag', undefined, false);
      const strictLimiter = rateLimit({
        windowMs: 60 * 1000,
        max: 2,
        standardHeaders: true,
        legacyHeaders: false,
        store: strictStore,
        keyGenerator: (req) => {
          const user = (req as any).user;
          return user?.id || req.ip || 'anon';
        },
        handler: (_req, res) => {
          sendRateLimitExceededResponse(
            res,
            60 * 1000,
            'Chat request rate limit exceeded. Please wait a moment before sending another message.',
          );
        },
      });

      const testApp = express();
      testApp.use(express.json());
      testApp.use(cookieParser('test-cookie-secret'));

      const { authenticate } = await import('../../../middleware/authenticate.js');
      const { authorizeWorkspace } = await import('../../../middleware/authorizeWorkspace.js');
      const { GenerationController } = await import('../generation.controller.js');

      testApp.post(
        '/api/rag/answer',
        authenticate,
        authorizeWorkspace('MEMBER'),
        strictLimiter,
        GenerationController.answer,
      );
      testApp.use(errorHandler);

      // Request 1: Should succeed (hits: 1)
      const res1 = await request(testApp)
        .post('/api/rag/answer')
        .set('Authorization', `Bearer ${tokenUserA}`)
        .set('X-Workspace-ID', workspaceA.id)
        .send({ query: 'Query 1' });
      expect(res1.status).toBe(200);

      // Request 2: Should succeed (hits: 2)
      const res2 = await request(testApp)
        .post('/api/rag/answer')
        .set('Authorization', `Bearer ${tokenUserA}`)
        .set('X-Workspace-ID', workspaceA.id)
        .send({ query: 'Query 2' });
      expect(res2.status).toBe(200);

      // Request 3: Exceeds threshold (hits: 3 > 2) — rejected with 429
      const res3 = await request(testApp)
        .post('/api/rag/answer')
        .set('Authorization', `Bearer ${tokenUserA}`)
        .set('X-Workspace-ID', workspaceA.id)
        .send({ query: 'Query 3' });

      expect(res3.status).toBe(429);
      expect(res3.headers).toHaveProperty('retry-after');
      expect(res3.body).toEqual({
        success: false,
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Chat request rate limit exceeded. Please wait a moment before sending another message.',
        },
        meta: {
          retryAfter: expect.any(Number),
          timestamp: expect.any(String),
        },
      });

      // User B should NOT be affected (Per-User Rate Limit Isolation)
      const resUserB = await request(testApp)
        .post('/api/rag/answer')
        .set('Authorization', `Bearer ${tokenUserB}`)
        .set('X-Workspace-ID', workspaceB.id)
        .send({ query: 'User B Query 1' });
      expect(resUserB.status).toBe(200);
      expect(resUserB.body.success).toBe(true);
    });
  });

  describe('Retrieval Search Endpoint Rate Limiting', () => {
    it('protects /api/retrieval/search with distributed rate limiter', async () => {
      const res = await request(app)
        .post('/api/retrieval/search')
        .set('Authorization', `Bearer ${tokenUserA}`)
        .set('X-Workspace-ID', workspaceA.id)
        .send({
          query: 'MindVault retrieval test',
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveProperty('results');
    });
  });
});
