import { Router, Request, Response } from 'express';
import {
  type HealthCheckResponse,
  sanitizeErrorMessage,
  getSafeRedisEndpoint,
} from '@mindvault/shared';
import type { Redis } from 'ioredis';
import { prisma } from '../lib/prisma.js';
import { env } from '../config/env.js';
import { getApiRedisClient } from '../lib/redis.js';

export const healthRouter: Router = Router();

// Test override client if explicitly injected
let testRedisClient: Redis | null = null;

/**
 * Retrieves the Redis client for health checks and presence probes.
 * Uses the dedicated API Redis singleton client, or a test override if injected.
 */
export function getRedisHealthClient(): Redis | null {
  if (testRedisClient !== null) {
    return testRedisClient;
  }
  return getApiRedisClient();
}

/**
 * Test helper to allow injecting/resetting a mock client without creating connections.
 */
export function setRedisHealthClient(client: Redis | null): void {
  testRedisClient = client;
}

// Helper to probe PostgreSQL with a 1 s timeout.
async function performDbCheck() {
  let dbStatus: 'healthy' | 'unhealthy' | 'unknown' = 'unknown';
  let dbLatencyMs: number | undefined;
  let dbMessage = 'PostgreSQL check in progress';

  if (env.NODE_ENV === 'test') {
    if (process.env.DB_CHECK_FORCE_UNKNOWN === '1') {
      return {
        dbStatus: 'unknown' as const,
        dbLatencyMs: undefined,
        dbMessage: 'PostgreSQL connection status unknown',
      };
    }
    if (process.env.DB_CHECK_FORCE_FAIL === '1') {
      return {
        dbStatus: 'unhealthy' as const,
        dbLatencyMs: undefined,
        dbMessage: 'Forced DB failure (test)',
      };
    }
  }

  let timeoutId: NodeJS.Timeout | undefined;
  try {
    const dbStart = performance.now();
    let timerSettled = false;
    // Probe PostgreSQL schema integrity: verify connectivity AND required auth columns.
    // If connected to wrong database or unmigrated schema, this immediately detects drift.
    const queryPromise = prisma.$queryRaw`SELECT id, "emailVerified" FROM users LIMIT 1`.catch((err: any) => {
      // Safely handle late rejection without unhandled promise warnings
      if (timerSettled) return null;
      throw err;
    });
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        timerSettled = true;
        reject(new Error('PostgreSQL connection timeout (1000ms)'));
      }, 1000);
    });

    await Promise.race([queryPromise, timeoutPromise]);
    if (timeoutId) clearTimeout(timeoutId);
    dbLatencyMs = Math.round(performance.now() - dbStart);
    dbStatus = 'healthy';
    dbMessage = 'Connected to PostgreSQL';
  } catch (err) {
    dbStatus = 'unhealthy';
    dbMessage = err instanceof Error ? sanitizeErrorMessage(err.message) : 'Database connectivity check failed';
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }

  return { dbStatus, dbLatencyMs, dbMessage };
}

// Helper to probe Redis with a 1 s timeout using the shared BullMQ Redis client.
async function performRedisCheck() {
  let redisStatus: 'healthy' | 'unhealthy' | 'unknown' = 'unknown';
  let redisLatencyMs: number | undefined;
  let redisMessage = 'Redis check in progress';

  let timeoutId: NodeJS.Timeout | undefined;
  try {
    const client = getRedisHealthClient();
    if (!client) {
      redisStatus = 'unknown';
      redisMessage = 'Redis client uninitialized or unconfigured';
    } else {
      const redisStart = performance.now();
      let timerSettled = false;
      const pingPromise = client.ping().catch((err: any) => {
        // Safely handle late rejection without unhandled promise warnings
        if (timerSettled) return null;
        throw err;
      });
      const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          timerSettled = true;
          reject(new Error('Redis connection timeout (1000ms)'));
        }, 1000);
      });

      await Promise.race([pingPromise, timeoutPromise]);
      if (timeoutId) clearTimeout(timeoutId);
      redisLatencyMs = Math.round(performance.now() - redisStart);
      const endpoint = getSafeRedisEndpoint(env.REDIS_URL);
      redisStatus = 'healthy';
      redisMessage = `Connected to Redis (${endpoint.host}:${endpoint.port}${endpoint.isTls ? ' [TLS]' : ''})`;
    }
  } catch (err: any) {
    redisStatus = 'unhealthy';
    redisMessage = sanitizeErrorMessage(err?.message || 'Redis connectivity check failed');
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }

  return { redisStatus, redisLatencyMs, redisMessage };
}

/**
 * Verifies whether incoming request has provided a valid internal diagnostics token
 */
export function isDiagnosticsAuthorized(req: Request): boolean {
  const token = process.env.INTERNAL_DIAGNOSTICS_TOKEN || env.INTERNAL_DIAGNOSTICS_TOKEN;
  if (!token || token.trim().length === 0) return false;
  const authHeader = req.headers['authorization'];
  const diagHeader = req.headers['x-diagnostics-token'];
  const diagQuery = typeof req.query.token === 'string' ? req.query.token : undefined;
  return Boolean(
    (diagHeader && diagHeader === token) ||
      (diagQuery && diagQuery === token) ||
      (authHeader && authHeader === `Bearer ${token}`),
  );
}

// Liveness probe – always returns 200.
healthRouter.get('/live', (_req: Request, res: Response) => {
  res.status(200).json({ status: 'alive' });
});

// Readiness probe – checks DB and Redis, returns 200 when both are healthy.
healthRouter.get('/ready', async (_req: Request, res: Response) => {
  const [{ dbStatus }, { redisStatus }] = await Promise.all([
    performDbCheck(),
    performRedisCheck(),
  ]);
  const overallHealthy = dbStatus === 'healthy' && redisStatus === 'healthy';
  if (overallHealthy) {
    res.status(200).json({ status: 'ready' });
  } else {
    res.status(503).json({ status: 'not_ready' });
  }
});

// Dependency Diagnostics probe (§FIND-S37-05)
// Public view: sanitized dependency status (zero credentials or internal hostnames)
// Authorized view: latency measurements, governance state, and memory metrics
healthRouter.get('/diagnostics', async (req: Request, res: Response) => {
  const [dbResult, redisResult] = await Promise.all([
    performDbCheck(),
    performRedisCheck(),
  ]);

  const isHealthy = dbResult.dbStatus === 'healthy' && redisResult.redisStatus === 'healthy';
  const overallStatus = isHealthy ? 'healthy' : 'degraded';
  const uptime = Math.floor(process.uptime());
  const timestamp = new Date().toISOString();

  const isAuthorized = isDiagnosticsAuthorized(req);

  if (!isAuthorized) {
    // Sanitized public telemetry view: zero hostnames, zero internal IPs, zero stack traces
    res.status(200).json({
      status: overallStatus,
      service: 'mindvault-api',
      version: '1.0.0',
      timestamp,
      uptime,
      dependencies: {
        database: {
          status: dbResult.dbStatus,
        },
        redis: {
          status: redisResult.redisStatus,
        },
      },
    });
    return;
  }

  // Authorized telemetry view
  const memory = process.memoryUsage();
  let workerSummary: { status: string; lastHeartbeatAt?: string; concurrency?: number } = {
    status: 'offline',
  };

  try {
    const client = getRedisHealthClient();
    if (client) {
      const raw = await client.get('mindvault:worker:heartbeat');
      if (raw) {
        const data = JSON.parse(raw);
        workerSummary = {
          status: data.status || 'online',
          lastHeartbeatAt: data.lastHeartbeatAt,
          concurrency: data.concurrency,
        };
      }
    }
  } catch {
    workerSummary = { status: 'unknown' };
  }

  res.status(200).json({
    status: overallStatus,
    service: 'mindvault-api',
    version: '1.0.0',
    timestamp,
    uptime,
    process: {
      pid: process.pid,
      nodeVersion: process.version,
      memory: {
        rssMb: Math.round((memory.rss / 1024 / 1024) * 100) / 100,
        heapTotalMb: Math.round((memory.heapTotal / 1024 / 1024) * 100) / 100,
        heapUsedMb: Math.round((memory.heapUsed / 1024 / 1024) * 100) / 100,
      },
    },
    dependencies: {
      database: {
        status: dbResult.dbStatus,
        latencyMs: dbResult.dbLatencyMs,
        message: dbResult.dbMessage,
      },
      redis: {
        status: redisResult.redisStatus,
        latencyMs: redisResult.redisLatencyMs,
        message: redisResult.redisMessage,
      },
    },
    governance: {
      rateLimitFailClosed: env.RATE_LIMIT_FAIL_CLOSED,
      trustProxy: env.TRUST_PROXY,
      cookieDomainConfigured: Boolean(env.COOKIE_DOMAIN),
      cookieSameSite: env.COOKIE_SAME_SITE,
      cookieSecure: env.COOKIE_SECURE ?? (env.NODE_ENV === 'production' || env.NODE_ENV === 'staging'),
    },
    worker: workerSummary,
  });
});

// Legacy health endpoint – preserves exact previous response behavior and status calculation.
healthRouter.get('/', async (_req: Request, res: Response) => {
  const memory = process.memoryUsage();
  const { dbStatus, dbLatencyMs, dbMessage } = await performDbCheck();

  const healthPayload: HealthCheckResponse & {
    process: {
      pid: number;
      nodeVersion: string;
      memory: {
        rssMb: number;
        heapTotalMb: number;
        heapUsedMb: number;
      };
    };
  } = {
    status: dbStatus === 'healthy' ? 'healthy' : 'degraded',
    service: 'mindvault-api',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
    uptime: Math.floor(process.uptime()),
    process: {
      pid: process.pid,
      nodeVersion: process.version,
      memory: {
        rssMb: Math.round((memory.rss / 1024 / 1024) * 100) / 100,
        heapTotalMb: Math.round((memory.heapTotal / 1024 / 1024) * 100) / 100,
        heapUsedMb: Math.round((memory.heapUsed / 1024 / 1024) * 100) / 100,
      },
    },
    dependencies: {
      database: {
        status: dbStatus,
        latencyMs: dbLatencyMs,
        message: dbMessage,
      },
      redis: {
        status: 'unknown',
        message: 'Redis queue connectivity verification deferred to Phase 2 (BullMQ ingestion)',
      },
    },
  };

  res.status(200).json(healthPayload);
});

// Worker observability probe – inspects background worker heartbeat in Redis without affecting API readiness
healthRouter.get('/worker', async (req: Request, res: Response) => {
  try {
    const client = getRedisHealthClient();
    if (!client) {
      res.status(200).json({
        status: 'unknown',
        message: 'Redis client uninitialized or unconfigured',
      });
      return;
    }

    const raw = await client.get('mindvault:worker:heartbeat');
    if (!raw) {
      res.status(200).json({
        status: 'offline',
        message:
          'No active worker heartbeat found. Worker is offline; queued jobs remain durable in Upstash Redis.',
      });
      return;
    }

    const data = JSON.parse(raw);

    const isAuthorized = isDiagnosticsAuthorized(req);

    if (isAuthorized) {
      res.status(200).json({
        status: data.status || 'online',
        workerId: data.workerId,
        lastHeartbeatAt: data.lastHeartbeatAt,
        lastJobAt: data.lastJobAt,
        lastJobId: data.lastJobId,
        lastDocId: data.lastDocId,
        concurrency: data.concurrency,
        environment: data.environment,
        system: data.system,
      });
      return;
    }

    // Public sanitized operational status (zero physical host info, zero document IDs)
    res.status(200).json({
      status: data.status || 'online',
      lastHeartbeatAt: data.lastHeartbeatAt,
      concurrency: data.concurrency,
      environment: data.environment,
    });
  } catch (err: any) {
    res.status(200).json({
      status: 'unknown',
      message: `Failed to inspect worker heartbeat: ${sanitizeErrorMessage(err.message)}`,
    });
  }
});

// Companion observability probe – inspects local companion heartbeat in Redis
healthRouter.get('/companion', async (req: Request, res: Response) => {
  try {
    const client = getRedisHealthClient();
    if (!client) {
      res.status(200).json({
        status: 'unknown',
        message: 'Redis client uninitialized or unconfigured',
      });
      return;
    }

    const raw = await client.get('mindvault:companion:heartbeat');
    if (!raw) {
      res.status(200).json({
        status: 'offline',
        message: 'No active companion heartbeat found. Local companion is offline.',
      });
      return;
    }

    const data = JSON.parse(raw);

    const isAuthorized = isDiagnosticsAuthorized(req);

    if (isAuthorized) {
      res.status(200).json({
        status: 'online',
        deviceId: data.deviceId,
        deviceName: data.deviceName,
        companionStatus: data.companionStatus,
        workerState: data.workerState,
        uptimeSeconds: data.uptimeSeconds,
        idleCountdownSeconds: data.idleCountdownSeconds,
        activeJobsCount: data.activeJobsCount,
        system: data.system,
      });
      return;
    }

    // Public sanitized operational status (zero physical host info, zero device IDs)
    res.status(200).json({
      status: 'online',
      companionStatus: data.companionStatus,
      workerState: data.workerState,
    });
  } catch (err: any) {
    res.status(200).json({
      status: 'unknown',
      message: `Failed to inspect companion heartbeat: ${sanitizeErrorMessage(err.message)}`,
    });
  }
});
