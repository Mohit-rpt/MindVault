import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';

// Mock prisma before importing app or healthRouter
vi.mock('../lib/prisma.js', () => ({
  prisma: {
    $queryRaw: vi.fn(),
  },
}));

import { createApp } from '../app.js';
import { prisma } from '../lib/prisma.js';
import { setRedisHealthClient } from './health.js';
import { setApiRedisClient } from '../lib/redis.js';

describe('S3.7.3 Health Check & Dependency Diagnostics Hardening Suite (§FIND-S37-05)', () => {
  const originalEnv = { ...process.env };
  const TEST_DIAGNOSTICS_TOKEN = 'test_secret_diagnostics_token_secure_999';

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.DB_CHECK_FORCE_UNKNOWN;
    delete process.env.DB_CHECK_FORCE_FAIL;
    process.env.INTERNAL_DIAGNOSTICS_TOKEN = TEST_DIAGNOSTICS_TOKEN;
    vi.clearAllMocks();
    setRedisHealthClient(null);
    setApiRedisClient(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    setRedisHealthClient(null);
    setApiRedisClient(undefined);
    process.env = { ...originalEnv };
  });

  describe('1. Liveness Probe Isolation', () => {
    it('returns HTTP 200 { status: "alive" } even when DB and Redis are completely unreachable', async () => {
      // Simulate complete database failure
      (prisma.$queryRaw as any).mockRejectedValue(new Error('FATAL: Database connection refused'));

      // Simulate complete Redis failure
      setRedisHealthClient({
        ping: vi.fn().mockRejectedValue(new Error('FATAL: Redis server unreachable')),
      } as any);

      const app = createApp();
      const res = await request(app).get('/api/health/live');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'alive' });
      // Liveness must not even attempt a DB query
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });
  });

  describe('2. Bounded Readiness Probe', () => {
    it('returns HTTP 200 { status: "ready" } when DB and Redis are healthy', async () => {
      (prisma.$queryRaw as any).mockResolvedValueOnce([{ '?column?': 1 }]);
      setRedisHealthClient({
        ping: vi.fn().mockResolvedValue('PONG'),
      } as any);

      const app = createApp();
      const res = await request(app).get('/api/health/ready');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ready' });
    });

    it('returns HTTP 503 { status: "not_ready" } when DB is unreachable', async () => {
      (prisma.$queryRaw as any).mockRejectedValueOnce(new Error('Connection lost'));
      setRedisHealthClient({
        ping: vi.fn().mockResolvedValue('PONG'),
      } as any);

      const app = createApp();
      const res = await request(app).get('/api/health/ready');

      expect(res.status).toBe(503);
      expect(res.body).toEqual({ status: 'not_ready' });
    });

    it('returns HTTP 503 { status: "not_ready" } when Redis is down', async () => {
      (prisma.$queryRaw as any).mockResolvedValueOnce([{ '?column?': 1 }]);
      setRedisHealthClient({
        ping: vi.fn().mockRejectedValue(new Error('Redis timeout')),
      } as any);

      const app = createApp();
      const res = await request(app).get('/api/health/ready');

      expect(res.status).toBe(503);
      expect(res.body).toEqual({ status: 'not_ready' });
    });
  });

  describe('3. Public Dependency Diagnostics Sanitization', () => {
    it('returns sanitized dependency overview without leaking latency or host details', async () => {
      (prisma.$queryRaw as any).mockResolvedValueOnce([{ '?column?': 1 }]);
      setRedisHealthClient({
        ping: vi.fn().mockResolvedValue('PONG'),
      } as any);

      const app = createApp();
      const res = await request(app).get('/api/health/diagnostics');

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('healthy');
      expect(res.body.service).toBe('mindvault-api');
      expect(res.body.version).toBe('1.0.0');
      expect(typeof res.body.uptime).toBe('number');
      expect(res.body.dependencies).toBeDefined();
      expect(res.body.dependencies.database.status).toBe('healthy');
      expect(res.body.dependencies.redis.status).toBe('healthy');

      // Crucial Sanitization Assurances:
      // Must NOT leak latency numbers in public view
      expect(res.body.dependencies.database.latencyMs).toBeUndefined();
      expect(res.body.dependencies.redis.latencyMs).toBeUndefined();
      // Must NOT leak messages, connection hosts, or passwords
      expect(res.body.dependencies.database.message).toBeUndefined();
      expect(res.body.dependencies.redis.message).toBeUndefined();
      // Must NOT expose system memory, pid, or node details
      expect(res.body.process).toBeUndefined();
      expect(res.body.governance).toBeUndefined();
    });

    it('reports status: "degraded" in public view when a dependency is down', async () => {
      (prisma.$queryRaw as any).mockRejectedValueOnce(new Error('Database unavailable'));
      setRedisHealthClient({
        ping: vi.fn().mockResolvedValue('PONG'),
      } as any);

      const app = createApp();
      const res = await request(app).get('/api/health/diagnostics');

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('degraded');
      expect(res.body.dependencies.database.status).toBe('unhealthy');
      expect(res.body.dependencies.redis.status).toBe('healthy');
      // No raw error messages leaked
      expect(res.body.dependencies.database.message).toBeUndefined();
    });
  });

  describe('4. Authorized Dependency Diagnostics', () => {
    const mockWorkerHeartbeat = {
      workerId: 'render-worker-prod-instance-01',
      status: 'online',
      lastHeartbeatAt: new Date().toISOString(),
      concurrency: 4,
    };

    it('returns full diagnostic metrics when authorized via x-diagnostics-token header', async () => {
      (prisma.$queryRaw as any).mockResolvedValueOnce([{ '?column?': 1 }]);
      setRedisHealthClient({
        ping: vi.fn().mockResolvedValue('PONG'),
        get: vi.fn().mockResolvedValue(JSON.stringify(mockWorkerHeartbeat)),
      } as any);

      const app = createApp();
      const res = await request(app)
        .get('/api/health/diagnostics')
        .set('x-diagnostics-token', TEST_DIAGNOSTICS_TOKEN);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('healthy');
      expect(res.body.dependencies.database.latencyMs).toBeDefined();
      expect(res.body.dependencies.redis.latencyMs).toBeDefined();
      expect(res.body.process).toBeDefined();
      expect(res.body.process.memory).toBeDefined();
      expect(res.body.governance).toBeDefined();
      expect(res.body.governance.rateLimitFailClosed).toBe(true);
      expect(res.body.worker).toBeDefined();
      expect(res.body.worker.status).toBe('online');
      expect(res.body.worker.concurrency).toBe(4);
    });

    it('authenticates diagnostics via Authorization Bearer token header', async () => {
      (prisma.$queryRaw as any).mockResolvedValueOnce([{ '?column?': 1 }]);
      setRedisHealthClient({
        ping: vi.fn().mockResolvedValue('PONG'),
        get: vi.fn().mockResolvedValue(null),
      } as any);

      const app = createApp();
      const res = await request(app)
        .get('/api/health/diagnostics')
        .set('Authorization', `Bearer ${TEST_DIAGNOSTICS_TOKEN}`);

      expect(res.status).toBe(200);
      expect(res.body.process).toBeDefined();
      expect(res.body.dependencies.database.latencyMs).toBeDefined();
    });

    it('rejects invalid diagnostics token and falls back to sanitized public view', async () => {
      (prisma.$queryRaw as any).mockResolvedValueOnce([{ '?column?': 1 }]);
      setRedisHealthClient({
        ping: vi.fn().mockResolvedValue('PONG'),
      } as any);

      const app = createApp();
      const res = await request(app)
        .get('/api/health/diagnostics')
        .set('x-diagnostics-token', 'wrong_invalid_token');

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('healthy');
      // Prohibited private metrics remain hidden
      expect(res.body.process).toBeUndefined();
      expect(res.body.governance).toBeUndefined();
      expect(res.body.dependencies.database.latencyMs).toBeUndefined();
    });
  });

  describe('5. Worker Decoupling from API Health Probes', () => {
    it('offline worker does not degrade API readiness or diagnostics status', async () => {
      (prisma.$queryRaw as any).mockResolvedValueOnce([{ '?column?': 1 }]);
      setRedisHealthClient({
        ping: vi.fn().mockResolvedValue('PONG'),
        get: vi.fn().mockResolvedValue(null), // no worker heartbeat
      } as any);

      const app = createApp();
      const res = await request(app)
        .get('/api/health/diagnostics')
        .set('x-diagnostics-token', TEST_DIAGNOSTICS_TOKEN);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('healthy');
      expect(res.body.worker.status).toBe('offline');
    });
  });
});
