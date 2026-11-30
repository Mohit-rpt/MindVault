import { Request, Response, NextFunction } from 'express';
import rateLimit, { type Store, type Options, type ClientRateLimitInfo } from 'express-rate-limit';
import { env } from '../config/env.js';
import { getApiRedisClient } from '../lib/redis.js';
import { AppError } from './errorHandler.js';
import { isCloudflareIp, isValidIp, verifyProxySecret } from './ipUtils.js';

export interface RedisRateLimiterOptions {
  prefix: string;
  windowMs: number;
  max: number;
  failClosed?: boolean;
  message?: string;
  keyGenerator?: (req: Request) => string;
  skipSuccessfulRequests?: boolean;
  skipFailedRequests?: boolean;
  enforceInTest?: boolean;
}

/**
 * Distributed Redis-backed Rate Limit Store (§NET-01, §ARC-02)
 * Atomic Lua script (incr + pexpire + pttl) guarantees race-free enforcement across replicas.
 * Supports configurable failClosed behavior.
 */
export class RedisRateLimitStore implements Store {
  public prefix: string;
  private windowMs: number = 60 * 1000;
  private memoryFallback = new Map<string, { totalHits: number; resetTime: Date }>();
  private redisOverride?: any;
  public failClosed: boolean;

  constructor(prefix: string, redisOverride?: any, failClosed = false) {
    this.prefix = `mindvault:rl:${prefix}:`;
    this.redisOverride = redisOverride;
    this.failClosed = failClosed;
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  private getRedis(): any {
    return this.redisOverride || getApiRedisClient();
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    const redis = this.getRedis();
    const redisKey = `${this.prefix}${key}`;
    const windowMs = this.windowMs;

    if (redis && typeof redis.eval === 'function') {
      try {
        const LUA_INCR = `
          local current = redis.call('incr', KEYS[1])
          if current == 1 then
            redis.call('pexpire', KEYS[1], ARGV[1])
          else
            local existingTtl = redis.call('pttl', KEYS[1])
            if existingTtl <= 0 then
              redis.call('pexpire', KEYS[1], ARGV[1])
            end
          end
          local ttl = redis.call('pttl', KEYS[1])
          return { current, ttl }
        `;
        const res = (await redis.eval(LUA_INCR, 1, redisKey, String(windowMs))) as [number, number];
        const totalHits = Number(res[0]);
        const ttl = Number(res[1]) > 0 ? Number(res[1]) : windowMs;
        const resetTime = new Date(Date.now() + ttl);
        return { totalHits, resetTime };
      } catch {
        if (this.failClosed) {
          throw new AppError(
            503,
            'SERVICE_UNAVAILABLE',
            'Security rate limiting service is currently unavailable. Please try again shortly.',
          );
        }
      }
    } else if (this.failClosed) {
      if (
        env.NODE_ENV === 'production' ||
        this.redisOverride === 'disconnected' ||
        (this.redisOverride && typeof this.redisOverride.eval !== 'function')
      ) {
        throw new AppError(
          503,
          'SERVICE_UNAVAILABLE',
          'Security rate limiting service is currently unavailable. Please try again shortly.',
        );
      }
    }

    // In-memory fallback
    const now = Date.now();
    let entry = this.memoryFallback.get(key);
    if (!entry || entry.resetTime.getTime() <= now) {
      entry = { totalHits: 1, resetTime: new Date(now + windowMs) };
    } else {
      entry.totalHits += 1;
    }
    this.memoryFallback.set(key, entry);
    return entry;
  }

  async decrement(key: string): Promise<void> {
    const redis = this.getRedis();
    if (redis && typeof redis.decr === 'function') {
      try {
        await redis.decr(`${this.prefix}${key}`);
        return;
      } catch {
        // Fall back to memory
      }
    }
    const entry = this.memoryFallback.get(key);
    if (entry && entry.totalHits > 0) {
      entry.totalHits -= 1;
    }
  }

  async resetKey(key: string): Promise<void> {
    const redis = this.getRedis();
    if (redis && typeof redis.del === 'function') {
      try {
        await redis.del(`${this.prefix}${key}`);
        return;
      } catch {
        // Fall back to memory
      }
    }
    this.memoryFallback.delete(key);
  }
}

/**
 * Resets a specific rate limit key across Redis or in-memory fallback store.
 */
export async function resetRateLimitKey(prefix: string, key: string): Promise<void> {
  try {
    const store = new RedisRateLimitStore(prefix);
    await store.resetKey(key);
  } catch {
    // Non-blocking fail-open
  }
}

export function sendRateLimitExceededResponse(
  res: Response,
  windowMs: number,
  customMessage?: string,
) {
  const retryAfterSeconds = Math.ceil(windowMs / 1000);
  res.setHeader('Retry-After', retryAfterSeconds);
  res.status(429).json({
    success: false,
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: customMessage || 'Too many requests. Please try again later.',
    },
    meta: {
      retryAfter: retryAfterSeconds,
      timestamp: new Date().toISOString(),
    },
  });
}

/**
 * Safely extracts the canonical client IP from reverse proxy and CDN headers.
 *
 * Operational & Security Guarantees:
 * 1. Direct requests to Render:
 *    When traffic connects directly to Render through its Cloudflare edge,
 *    Render's edge populates 'cf-connecting-ip' with the authentic public IP.
 *    Arbitrary client-supplied 'x-real-ip' or 'x-forwarded-for' headers are STRICTLY IGNORED.
 * 2. Requests proxied through Cloudflare Pages:
 *    When traffic is proxied through our Cloudflare Pages isolate ('functions/api/[[path]].ts'),
 *    the request is validated via:
 *    a) Authenticated proxy secret ('x-mindvault-proxy-secret' matching PAGES_PROXY_SECRET), OR
 *    b) Cloudflare CIDR network verification ('cf-connecting-ip' is an authentic Cloudflare edge IP).
 *    Once verified, the original user IP securely forwarded in 'x-real-ip' (or 'x-forwarded-for')
 *    is recovered.
 * 3. Validation:
 *    Extracted IP is strictly validated against IPv4 and IPv6 format.
 */
export function getClientIp(req: Request): string {
  const rawCfIp = req.headers?.['cf-connecting-ip'];
  const rawRealIp = req.headers?.['x-real-ip'];
  const rawXff = req.headers?.['x-forwarded-for'];
  const rawProxySecret = req.headers?.['x-mindvault-proxy-secret'];

  const cfIp =
    typeof rawCfIp === 'string' && rawCfIp.trim().length > 0
      ? rawCfIp.trim().split(',')[0].trim()
      : undefined;
  const realIp =
    typeof rawRealIp === 'string' && rawRealIp.trim().length > 0
      ? rawRealIp.trim().split(',')[0].trim()
      : undefined;
  const xff =
    typeof rawXff === 'string' && rawXff.trim().length > 0
      ? rawXff.split(',')[0].trim()
      : undefined;
  const proxySecret =
    typeof rawProxySecret === 'string' && rawProxySecret.trim().length > 0
      ? rawProxySecret.trim()
      : undefined;

  // 1. Authenticated Proxy Secret Verification
  const configuredSecret = (env as any).PAGES_PROXY_SECRET || process.env.PAGES_PROXY_SECRET;
  const hasValidProxySecret =
    configuredSecret && proxySecret
      ? verifyProxySecret(proxySecret, configuredSecret)
      : false;

  // 2. Cloudflare Network CIDR Origin Verification
  const isCfConnectingIp = cfIp ? isCloudflareIp(cfIp) : false;

  // A request is a verified trusted proxy request if:
  // - It provided a cryptographically verified proxy secret, OR
  // - In the absence of a configured secret, cf-connecting-ip is proven to be a Cloudflare edge IP
  //   and a valid client IP was forwarded in x-real-ip.
  const isTrustedPagesProxy = hasValidProxySecret
    ? true
    : isCfConnectingIp && Boolean(realIp && isValidIp(realIp));

  if (isTrustedPagesProxy) {
    if (realIp && isValidIp(realIp)) {
      return realIp;
    }
    if (xff && isValidIp(xff)) {
      return xff;
    }
  }

  // 3. Direct Requests to Render (or unauthenticated requests with spoofed headers)
  // For direct connections, cf-connecting-ip is populated by Render's Cloudflare edge
  // with the caller's authentic public IP. Do NOT trust arbitrary x-real-ip or x-forwarded-for.
  if (cfIp && isValidIp(cfIp)) {
    return cfIp;
  }

  // 4. Fallback for environments lacking Cloudflare edge headers (local dev, vitest unit tests)
  if (realIp && isValidIp(realIp)) {
    return realIp;
  }
  if (xff && isValidIp(xff)) {
    return xff;
  }

  return req.ip && isValidIp(req.ip) ? req.ip : req.ip || 'anon';
}

export function createRedisRateLimiter(options: RedisRateLimiterOptions) {
  const store = new RedisRateLimitStore(
    options.prefix,
    undefined,
    options.failClosed ?? env.RATE_LIMIT_FAIL_CLOSED,
  );

  return rateLimit({
    windowMs: options.windowMs,
    max: env.NODE_ENV === 'test' && !options.enforceInTest ? 1000 : options.max,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: options.skipSuccessfulRequests ?? false,
    skipFailedRequests: options.skipFailedRequests ?? false,
    store,
    keyGenerator: (req: Request) => {
      if (options.keyGenerator) {
        return options.keyGenerator(req);
      }
      const user = (req as any).user;
      const workspaceId = (req as any).workspaceId || req.headers['x-workspace-id'];
      if (user?.id) {
        return `${user.id}:${workspaceId || 'global'}`;
      }
      return getClientIp(req);
    },
    handler: (_req: Request, res: Response, _next: NextFunction) => {
      sendRateLimitExceededResponse(res, options.windowMs, options.message);
    },
  });
}

// Pre-configured rate limiters

export const distributedAuthRateLimiter = createRedisRateLimiter({
  prefix: 'auth',
  windowMs: 15 * 60 * 1000, // 15 mins
  max: 15,
  failClosed: true,
  message: 'Too many authentication attempts. Please try again in a few minutes.',
  keyGenerator: (req: Request) => {
    const email = req.body?.email ? String(req.body.email).toLowerCase().trim() : '';
    return `${req.ip || 'anon'}:${email}`;
  },
});

export const distributedUploadRateLimiter = createRedisRateLimiter({
  prefix: 'upload',
  windowMs: 60 * 1000, // 1 min
  max: 10, // 10 uploads/min per user/workspace
  failClosed: true,
  message: 'Upload rate limit exceeded. Please wait a minute before uploading additional documents.',
  keyGenerator: (req: Request) => {
    const user = (req as any).user;
    const ws = (req as any).workspaceId || req.headers['x-workspace-id'] || 'default';
    return `${user?.id || req.ip}:${ws}`;
  },
});

export const distributedChatRateLimiter = createRedisRateLimiter({
  prefix: 'chat',
  windowMs: 60 * 1000, // 1 min
  max: 20, // 20 requests/min per user
  failClosed: true,
  message: 'Chat request rate limit exceeded. Please wait a moment before sending another message.',
  keyGenerator: (req: Request) => {
    const user = (req as any).user;
    return user?.id || req.ip || 'anon';
  },
});

export const distributedSearchRateLimiter = createRedisRateLimiter({
  prefix: 'search',
  windowMs: 60 * 1000, // 1 min
  max: 30, // 30 vector searches/min per user
  failClosed: false,
  message: 'Search query rate limit exceeded. Please wait a moment before searching again.',
  keyGenerator: (req: Request) => {
    const user = (req as any).user;
    return user?.id || req.ip || 'anon';
  },
});
