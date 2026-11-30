import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import express, { Express, Request, Response } from 'express';
import { createRedisRateLimiter, getClientIp, resetRateLimitKey } from '../../../middleware/redisRateLimiter.js';

describe('Login Rate Limiter Production Safety & Isolation Suite', () => {
  let app: Express;
  let testLimiter: any;

  beforeEach(() => {
    vi.clearAllMocks();
    app = express();
    app.set('trust proxy', true);
    app.use(express.json());

    // Configure a strict rate limiter with max: 3, 1 min window, and skipSuccessfulRequests: true
    testLimiter = createRedisRateLimiter({
      prefix: `login_test_${Date.now()}_${Math.random().toString(36).substring(7)}`,
      windowMs: 60 * 1000,
      max: 3,
      enforceInTest: true,
      skipSuccessfulRequests: true,
      failClosed: false,
      message: 'Too many login attempts. Please wait 1 minute before trying again.',
      keyGenerator: (req) => {
        const email = req.body?.email ? String(req.body.email).toLowerCase().trim() : '';
        const ip = getClientIp(req);
        return `${ip}:${email}`;
      },
    });

    // Mock login endpoint simulating authController
    app.post('/api/auth/login', testLimiter, async (req: Request, res: Response) => {
      const { email, password } = req.body || {};
      if (password === 'ValidPass123!') {
        // Reset strike count upon successful authentication
        const ip = getClientIp(req);
        await resetRateLimitKey(testLimiter.store?.prefix?.replace('mindvault:rl:', '').replace(/:$/, '') || 'auth_login', `${ip}:${email.toLowerCase().trim()}`);
        return res.status(200).json({ success: true, message: 'Logged in' });
      }
      return res.status(401).json({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } });
    });
  });

  it('allows legitimate logins without accumulating strikes against the limit', async () => {
    // 5 consecutive successful logins with valid credentials
    for (let i = 0; i < 5; i++) {
      const res = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.100')
        .send({ email: 'valid@mindvault.dev', password: 'ValidPass123!' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    }
  });

  it('triggers HTTP 429 when failed login attempts exceed the threshold', async () => {
    // 3 failed login attempts
    for (let i = 0; i < 3; i++) {
      const res = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.101')
        .send({ email: 'target@mindvault.dev', password: 'WrongPassword' });

      expect(res.status).toBe(401);
    }

    // 4th attempt should be blocked with 429
    const blockedRes = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '203.0.113.101')
      .send({ email: 'target@mindvault.dev', password: 'WrongPassword' });

    expect(blockedRes.status).toBe(429);
    expect(blockedRes.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
    expect(blockedRes.headers['retry-after']).toBeDefined();
  });

  it('isolates different client IPs so an attacker cannot lock out a legitimate user', async () => {
    // Attacker on IP 198.51.100.99 fails 3 times against victim's email
    for (let i = 0; i < 3; i++) {
      const res = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '198.51.100.99')
        .send({ email: 'victim@mindvault.dev', password: 'GuessedPassword' });

      expect(res.status).toBe(401);
    }

    // Attacker's 4th attempt from their IP is blocked
    const attackerBlocked = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '198.51.100.99')
      .send({ email: 'victim@mindvault.dev', password: 'GuessedPassword' });

    expect(attackerBlocked.status).toBe(429);

    // Legitimate user from IP 203.0.113.50 can still log in with valid credentials
    const legitimateRes = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '203.0.113.50')
      .send({ email: 'victim@mindvault.dev', password: 'ValidPass123!' });

    expect(legitimateRes.status).toBe(200);
    expect(legitimateRes.body.success).toBe(true);
  });

  it('isolates different email accounts on the same IP', async () => {
    // 3 failed attempts for user1 on shared IP
    for (let i = 0; i < 3; i++) {
      await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.200')
        .send({ email: 'user1@mindvault.dev', password: 'BadPassword' });
    }

    // user1 is rate-limited on this IP
    const user1Blocked = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '203.0.113.200')
      .send({ email: 'user1@mindvault.dev', password: 'BadPassword' });
    expect(user1Blocked.status).toBe(429);

    // user2 on the same IP can still attempt login without being blocked
    const user2Res = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '203.0.113.200')
      .send({ email: 'user2@mindvault.dev', password: 'AnotherPassword' });
    expect(user2Res.status).toBe(401); // 401 (not 429!)
  });

  it('direct Render request: ignores spoofed x-real-ip and accumulates strikes against cf-connecting-ip', async () => {
    // Attacker sends 3 failed attempts from IP 198.51.100.99, changing X-Real-IP each time to try to evade
    for (let i = 0; i < 3; i++) {
      const res = await request(app)
        .post('/api/auth/login')
        .set('CF-Connecting-IP', '198.51.100.99') // Direct connection from attacker
        .set('X-Real-IP', `1.1.1.${i + 1}`) // Attempted spoof
        .send({ email: 'target@mindvault.dev', password: 'WrongPassword' });

      expect(res.status).toBe(401);
    }

    // 4th attempt from attacker is blocked with 429, despite presenting yet another spoofed X-Real-IP
    const blockedRes = await request(app)
      .post('/api/auth/login')
      .set('CF-Connecting-IP', '198.51.100.99')
      .set('X-Real-IP', '1.1.1.99')
      .send({ email: 'target@mindvault.dev', password: 'WrongPassword' });

    expect(blockedRes.status).toBe(429);
    expect(blockedRes.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
  });

  it('pages-proxied requests: isolates two clients who share the same Cloudflare Pages node', async () => {
    process.env.PAGES_PROXY_SECRET = 'pages_secret_integration_test';
    const CF_PAGES_EGRESS_IP = '172.70.130.4';

    // User A on Pages proxy fails 3 times
    for (let i = 0; i < 3; i++) {
      const res = await request(app)
        .post('/api/auth/login')
        .set('CF-Connecting-IP', CF_PAGES_EGRESS_IP)
        .set('X-Real-IP', '203.0.113.10') // Client A real IP
        .set('X-MindVault-Proxy-Secret', 'pages_secret_integration_test')
        .send({ email: 'user-a@mindvault.dev', password: 'WrongPassword' });

      expect(res.status).toBe(401);
    }

    // User A 4th attempt is rate-limited
    const userABlocked = await request(app)
      .post('/api/auth/login')
      .set('CF-Connecting-IP', CF_PAGES_EGRESS_IP)
      .set('X-Real-IP', '203.0.113.10')
      .set('X-MindVault-Proxy-Secret', 'pages_secret_integration_test')
      .send({ email: 'user-a@mindvault.dev', password: 'WrongPassword' });
    expect(userABlocked.status).toBe(429);

    // User B through the same Cloudflare Pages node is NOT rate-limited
    const userBRes = await request(app)
      .post('/api/auth/login')
      .set('CF-Connecting-IP', CF_PAGES_EGRESS_IP)
      .set('X-Real-IP', '198.51.100.25') // Client B real IP
      .set('X-MindVault-Proxy-Secret', 'pages_secret_integration_test')
      .send({ email: 'user-b@mindvault.dev', password: 'WrongPassword' });
    expect(userBRes.status).toBe(401); // 401, NOT 429!

    delete process.env.PAGES_PROXY_SECRET;
  });

  it('direct request with forged proxy secret: fails verification and enforces direct cf-connecting-ip', async () => {
    process.env.PAGES_PROXY_SECRET = 'pages_secret_integration_test';

    // Attacker sends forged proxy secret from 198.51.100.88 trying to impersonate client 203.0.113.99
    for (let i = 0; i < 3; i++) {
      const res = await request(app)
        .post('/api/auth/login')
        .set('CF-Connecting-IP', '198.51.100.88')
        .set('X-Real-IP', '203.0.113.99')
        .set('X-MindVault-Proxy-Secret', 'forged_invalid_secret')
        .send({ email: 'target@mindvault.dev', password: 'WrongPassword' });

      expect(res.status).toBe(401);
    }

    // Attacker is blocked on their own IP (198.51.100.88)
    const attackerBlocked = await request(app)
      .post('/api/auth/login')
      .set('CF-Connecting-IP', '198.51.100.88')
      .set('X-Real-IP', '203.0.113.99')
      .set('X-MindVault-Proxy-Secret', 'forged_invalid_secret')
      .send({ email: 'target@mindvault.dev', password: 'WrongPassword' });
    expect(attackerBlocked.status).toBe(429);

    // Legitimate user (203.0.113.99) is unaffected
    const legitimateRes = await request(app)
      .post('/api/auth/login')
      .set('CF-Connecting-IP', '203.0.113.99')
      .send({ email: 'target@mindvault.dev', password: 'ValidPass123!' });
    expect(legitimateRes.status).toBe(200);

    delete process.env.PAGES_PROXY_SECRET;
  });

  it('respects Cloudflare Pages cf-connecting-ip and x-real-ip proxy headers', async () => {
    // Test Cloudflare Pages edge header
    const resCf = await request(app)
      .post('/api/auth/login')
      .set('CF-Connecting-IP', '198.51.100.77')
      .set('X-Forwarded-For', '198.51.100.77, 172.70.1.1')
      .send({ email: 'valid@mindvault.dev', password: 'ValidPass123!' });

    expect(resCf.status).toBe(200);

    // Test X-Real-IP edge header
    const resReal = await request(app)
      .post('/api/auth/login')
      .set('X-Real-IP', '198.51.100.88')
      .set('X-Forwarded-For', '198.51.100.88, 172.70.1.1')
      .send({ email: 'valid@mindvault.dev', password: 'ValidPass123!' });

    expect(resReal.status).toBe(200);
  });
});
