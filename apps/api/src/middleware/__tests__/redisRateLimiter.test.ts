import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  RedisRateLimitStore,
  createRedisRateLimiter,
  sendRateLimitExceededResponse,
  getClientIp,
  resetRateLimitKey,
} from '../redisRateLimiter.js';
import { setApiRedisClient } from '../../lib/redis.js';
import { AppError } from '../errorHandler.js';

describe('Sprint 4: Distributed Redis Rate Limiter Suite', () => {
  let mockRedis: any;

  beforeEach(() => {
    vi.clearAllMocks();
    mockRedis = {
      eval: vi.fn(),
      decr: vi.fn(),
      del: vi.fn(),
    };
  });

  describe('RedisRateLimitStore with Atomic Lua Scripts', () => {
    it('increments counter atomically and calculates reset time via Redis Lua script', async () => {
      mockRedis.eval.mockResolvedValueOnce([1, 55000]); // [current=1, ttl=55000ms]
      const store = new RedisRateLimitStore('test', mockRedis, true);
      store.init({ windowMs: 60000 } as any);

      const res = await store.increment('client-ip-1');
      expect(res.totalHits).toBe(1);
      expect(res.resetTime).toBeInstanceOf(Date);
      expect(mockRedis.eval).toHaveBeenCalledTimes(1);
    });

    it('throws 503 SERVICE_UNAVAILABLE when failClosed is true and Redis errors', async () => {
      mockRedis.eval.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      const store = new RedisRateLimitStore('test', mockRedis, true);
      store.init({ windowMs: 60000 } as any);

      await expect(store.increment('client-ip-2')).rejects.toThrow(AppError);
      try {
        await store.increment('client-ip-2');
      } catch (err: any) {
        expect(err.statusCode).toBe(503);
        expect(err.code).toBe('SERVICE_UNAVAILABLE');
      }
    });

    it('degrades gracefully to memory fallback when failClosed is false and Redis errors', async () => {
      mockRedis.eval.mockRejectedValueOnce(new Error('Redis Timeout'));
      const store = new RedisRateLimitStore('test', mockRedis, false);
      store.init({ windowMs: 60000 } as any);

      const res1 = await store.increment('client-ip-3');
      expect(res1.totalHits).toBe(1);

      mockRedis.eval.mockRejectedValueOnce(new Error('Redis Timeout'));
      const res2 = await store.increment('client-ip-3');
      expect(res2.totalHits).toBe(2);
    });

    it('receives and uses dedicated API Redis client when redisOverride is not passed', async () => {
      const mockSharedRedis = {
        eval: vi.fn().mockResolvedValueOnce([1, 45000]),
      };
      setApiRedisClient(mockSharedRedis as any);

      // Pass undefined for redisOverride
      const store = new RedisRateLimitStore('shared_test', undefined, true);
      store.init({ windowMs: 60000 } as any);

      const res = await store.increment('client-shared-1');
      expect(res.totalHits).toBe(1);
      expect(mockSharedRedis.eval).toHaveBeenCalledTimes(1);

      setApiRedisClient(undefined);
    });

    it('prefers redisOverride over dedicated API Redis client', async () => {
      const mockSharedRedis = {
        eval: vi.fn().mockResolvedValueOnce([1, 45000]),
      };
      setApiRedisClient(mockSharedRedis as any);

      mockRedis.eval.mockResolvedValueOnce([1, 50000]);
      // Pass mockRedis explicitly as redisOverride
      const store = new RedisRateLimitStore('override_test', mockRedis, true);
      store.init({ windowMs: 60000 } as any);

      const res = await store.increment('client-override-1');
      expect(res.totalHits).toBe(1);
      expect(mockRedis.eval).toHaveBeenCalledTimes(1);
      expect(mockSharedRedis.eval).not.toHaveBeenCalled();

      setApiRedisClient(undefined);
    });

    it('throws 503 SERVICE_UNAVAILABLE when failClosed is true and redisOverride is disconnected', async () => {
      const store = new RedisRateLimitStore('disconnected_test', 'disconnected', true);
      store.init({ windowMs: 60000 } as any);

      await expect(store.increment('client-fail-1')).rejects.toThrow(AppError);
    });
  });

  describe('createRedisRateLimiter Middleware Factory', () => {
    it('sets Retry-After header and returns standardized JSON on rate limit exceeded', () => {
      const res: any = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
        setHeader: vi.fn(),
      };

      // Invoke error response handler directly
      sendRateLimitExceededResponse(res, 30000, 'Custom rate limit hit');

      expect(res.status).toHaveBeenCalledWith(429);
      expect(res.setHeader).toHaveBeenCalledWith('Retry-After', 30);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: {
            code: 'RATE_LIMIT_EXCEEDED',
            message: 'Custom rate limit hit',
          },
          meta: expect.objectContaining({
            retryAfter: 30,
          }),
        }),
      );
    });
  });

  describe('getClientIp Canonical Client IP Extraction & Proxy Header Prioritization', () => {
    const PROXY_SECRET = 'test_pages_proxy_secret_key_123456';

    it('direct Render request: strictly uses cf-connecting-ip and rejects spoofed x-real-ip', () => {
      const req = {
        headers: {
          'cf-connecting-ip': '198.51.100.10',
          'x-real-ip': '1.1.1.1', // Attacker attempted spoof
          'x-forwarded-for': '1.1.1.1, 198.51.100.10',
        },
        ip: '10.0.0.1',
      } as any;
      expect(getClientIp(req)).toBe('198.51.100.10');
    });

    it('pages-proxied request with secret: correctly recovers original client IP from x-real-ip', () => {
      process.env.PAGES_PROXY_SECRET = PROXY_SECRET;
      const req = {
        headers: {
          'cf-connecting-ip': '172.70.130.4', // Cloudflare Pages edge node
          'x-real-ip': '203.0.113.88', // Original user IP
          'x-mindvault-proxy-secret': PROXY_SECRET,
        },
        ip: '10.24.0.1',
      } as any;
      expect(getClientIp(req)).toBe('203.0.113.88');
      delete process.env.PAGES_PROXY_SECRET;
    });

    it('pages-proxied request with CIDR detection: recovers client IP when cf-connecting-ip is a Cloudflare IP', () => {
      delete process.env.PAGES_PROXY_SECRET;
      const req = {
        headers: {
          'cf-connecting-ip': '172.70.130.4', // Inside Cloudflare CIDR 172.64.0.0/13
          'x-real-ip': '203.0.113.88',
        },
        ip: '10.24.0.1',
      } as any;
      expect(getClientIp(req)).toBe('203.0.113.88');
    });

    it('direct request with spoofed proxy secret: rejects spoofed secret and enforces direct cf-connecting-ip', () => {
      process.env.PAGES_PROXY_SECRET = PROXY_SECRET;
      const req = {
        headers: {
          'cf-connecting-ip': '198.51.100.10', // Attacker's real IP
          'x-mindvault-proxy-secret': 'invalid_forged_secret',
          'x-real-ip': '1.1.1.1', // Attacker attempted spoof
        },
        ip: '10.0.0.1',
      } as any;
      expect(getClientIp(req)).toBe('198.51.100.10');
      delete process.env.PAGES_PROXY_SECRET;
    });

    it('direct IPv6 request: extracts verified IPv6 address and rejects spoofed headers', () => {
      const req = {
        headers: {
          'cf-connecting-ip': '2607:f8b0:4005:805::200e',
          'x-real-ip': '1.1.1.1',
        },
        ip: '10.0.0.1',
      } as any;
      expect(getClientIp(req)).toBe('2607:f8b0:4005:805::200e');
    });

    it('pages-proxied IPv6 client: recovers original client IPv6 address', () => {
      process.env.PAGES_PROXY_SECRET = PROXY_SECRET;
      const req = {
        headers: {
          'cf-connecting-ip': '172.70.130.4',
          'x-real-ip': '2001:db8::abcd:1234',
          'x-mindvault-proxy-secret': PROXY_SECRET,
        },
      } as any;
      expect(getClientIp(req)).toBe('2001:db8::abcd:1234');
      delete process.env.PAGES_PROXY_SECRET;
    });

    it('falls back to x-real-ip in local dev or test when cf-connecting-ip is absent', () => {
      const req = {
        headers: {
          'x-real-ip': '198.51.100.20',
          'x-forwarded-for': '198.51.100.30, 10.0.0.1',
        },
        ip: '10.0.0.1',
      } as any;
      expect(getClientIp(req)).toBe('198.51.100.20');
    });

    it('extracts left-most public client address from x-forwarded-for when direct headers absent', () => {
      const req = {
        headers: {
          'x-forwarded-for': '203.0.113.50, 172.70.1.1, 10.24.0.1',
        },
        ip: '10.24.0.1',
      } as any;
      expect(getClientIp(req)).toBe('203.0.113.50');
    });

    it('falls back to req.ip when proxy headers are absent', () => {
      const req = {
        headers: {},
        ip: '192.168.1.100',
      } as any;
      expect(getClientIp(req)).toBe('192.168.1.100');
    });

    it('falls back to "anon" when neither headers nor req.ip are available', () => {
      const req = {
        headers: {},
      } as any;
      expect(getClientIp(req)).toBe('anon');
    });
  });

  describe('skipSuccessfulRequests & Rate Limit Reset Lifecycle', () => {
    it('does not increment strike counter when skipSuccessfulRequests is true and request succeeds', async () => {
      let memoryHits = 0;
      mockRedis.eval.mockImplementation(async () => {
        memoryHits += 1;
        return [memoryHits, 60000];
      });
      mockRedis.decr.mockImplementation(async () => {
        if (memoryHits > 0) memoryHits -= 1;
        return memoryHits;
      });

      const store = new RedisRateLimitStore('success_test', mockRedis, false);
      store.init({ windowMs: 60000 } as any);

      // First attempt increments
      const hit1 = await store.increment('user-success-key');
      expect(hit1.totalHits).toBe(1);

      // Successful request triggers decrement (simulating express-rate-limit skipSuccessfulRequests)
      await store.decrement('user-success-key');
      expect(mockRedis.decr).toHaveBeenCalledWith('mindvault:rl:success_test:user-success-key');
    });

    it('resets accumulated strikes completely when resetRateLimitKey is called', async () => {
      mockRedis.del.mockResolvedValueOnce(1);
      const store = new RedisRateLimitStore('reset_test', mockRedis, false);

      await store.resetKey('client-key-to-reset');
      expect(mockRedis.del).toHaveBeenCalledWith('mindvault:rl:reset_test:client-key-to-reset');
    });

    it('resets in-memory fallback entry when resetKey is called without Redis', async () => {
      const store = new RedisRateLimitStore('mem_reset_test', undefined, false);
      store.init({ windowMs: 60000 } as any);

      await store.increment('mem-key-1');
      await store.increment('mem-key-1');

      // Reset
      await store.resetKey('mem-key-1');

      // Next increment starts fresh at 1
      const res = await store.increment('mem-key-1');
      expect(res.totalHits).toBe(1);
    });
  });

  describe('IP and Email Isolation in Multi-Tenant Environments', () => {
    it('isolates different client IPs using the same email address', async () => {
      const store = new RedisRateLimitStore('isolation_test', undefined, false);
      store.init({ windowMs: 60000 } as any);

      // Client A attempts 5 times
      for (let i = 0; i < 5; i++) {
        await store.increment('203.0.113.10:victim@example.com');
      }

      // Client B (legitimate user from different IP) attempts
      const clientBRes = await store.increment('198.51.100.25:victim@example.com');
      expect(clientBRes.totalHits).toBe(1); // Client B is NOT blocked by Client A's strikes
    });

    it('isolates different email addresses on the same client IP', async () => {
      const store = new RedisRateLimitStore('email_iso_test', undefined, false);
      store.init({ windowMs: 60000 } as any);

      // 5 failed attempts for email1
      for (let i = 0; i < 5; i++) {
        await store.increment('203.0.113.10:user1@example.com');
      }

      // First attempt for email2 on same IP
      const email2Res = await store.increment('203.0.113.10:user2@example.com');
      expect(email2Res.totalHits).toBe(1); // User 2 is NOT blocked by User 1's strikes
    });
  });
});
