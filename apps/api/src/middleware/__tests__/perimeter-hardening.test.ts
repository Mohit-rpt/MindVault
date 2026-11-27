import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import express, { Request, Response } from 'express';
import cors from 'cors';
import {
  parseCorsOrigins,
  isOriginAllowed,
  parseTrustProxy,
  validateApiEnv,
  env,
} from '../../config/env.js';
import {
  getRefreshTokenCookieOptions,
  setRefreshTokenCookie,
  clearRefreshTokenCookie,
  REFRESH_COOKIE_NAME,
} from '../../modules/auth/auth.security.js';
import { createApp } from '../../app.js';
import { csrfProtection } from '../csrfProtection.js';

describe('S3.7.3 Perimeter Hardening, CORS & Proxy Security Suite (§FIND-S37-06)', () => {
  describe('1. CORS Origin Parser & Matcher', () => {
    it('parses comma-separated origins with whitespace trimming', () => {
      const raw = 'https://app.mindvault.com, https://mindvault.com , https://preview.pages.dev ';
      const parsed = parseCorsOrigins(raw);
      expect(parsed).toEqual([
        'https://app.mindvault.com',
        'https://mindvault.com',
        'https://preview.pages.dev',
      ]);
    });

    it('falls back to default localhost origin when input is empty or undefined', () => {
      expect(parseCorsOrigins('')).toEqual(['http://localhost:5173']);
      expect(parseCorsOrigins(undefined)).toEqual(['http://localhost:5173']);
      expect(parseCorsOrigins('   ')).toEqual(['http://localhost:5173']);
    });

    it('accurately identifies allowed and disallowed origins', () => {
      const allowed = ['https://app.mindvault.com', 'https://mindvault.com'];
      expect(isOriginAllowed('https://app.mindvault.com', allowed)).toBe(true);
      expect(isOriginAllowed('https://mindvault.com', allowed)).toBe(true);
      // Disallow unlisted domains
      expect(isOriginAllowed('https://attacker.com', allowed)).toBe(false);
      // Disallow subdomain spoofing
      expect(isOriginAllowed('https://app.mindvault.com.attacker.com', allowed)).toBe(false);
      // Disallow protocol mismatch
      expect(isOriginAllowed('http://app.mindvault.com', allowed)).toBe(false);
      // Undefined or empty origin returns false
      expect(isOriginAllowed(undefined, allowed)).toBe(false);
      expect(isOriginAllowed('', allowed)).toBe(false);
    });

    it('rejects wildcard origin (*) in production and staging environments', () => {
      const prodEnvWithWildcard = {
        NODE_ENV: 'production',
        PORT: '4000',
        CORS_ORIGIN: '*',
        DATABASE_URL: 'postgresql://prod_user:prod_pass@neon.tech/db?sslmode=require',
        REDIS_URL: 'rediss://default:token@upstash.io:6379',
        JWT_ACCESS_SECRET: 'super_strong_production_jwt_access_secret_64_bytes_entropy_mindvault',
        COOKIE_SECRET: 'super_strong_production_cookie_secret_64_bytes_entropy_mindvault_secure',
        GEMINI_API_KEY: 'AIzaSy_production_secret_key_testing_12345',
        LLM_PROVIDER: 'gemini',
        EMBEDDING_PROVIDER: 'gemini',
      };

      const result = validateApiEnv(prodEnvWithWildcard);
      expect(result.success).toBe(false);
      if (!result.success) {
        const corsIssue = result.error.issues.find((i) => i.path.includes('CORS_ORIGIN'));
        expect(corsIssue).toBeDefined();
        expect(corsIssue?.message).toContain('CORS_ORIGIN cannot be wildcard (*) with credentials');
      }
    });

    it('rejects COOKIE_DOMAIN if supplied with protocol scheme', () => {
      const prodEnvWithBadCookieDomain = {
        NODE_ENV: 'production',
        PORT: '4000',
        CORS_ORIGIN: 'https://mindvault.com',
        COOKIE_DOMAIN: 'https://mindvault.com',
        DATABASE_URL: 'postgresql://prod_user:prod_pass@neon.tech/db?sslmode=require',
        REDIS_URL: 'rediss://default:token@upstash.io:6379',
        JWT_ACCESS_SECRET: 'super_strong_production_jwt_access_secret_64_bytes_entropy_mindvault',
        COOKIE_SECRET: 'super_strong_production_cookie_secret_64_bytes_entropy_mindvault_secure',
        GEMINI_API_KEY: 'AIzaSy_production_secret_key_testing_12345',
        LLM_PROVIDER: 'gemini',
        EMBEDDING_PROVIDER: 'gemini',
      };

      const result = validateApiEnv(prodEnvWithBadCookieDomain);
      expect(result.success).toBe(false);
      if (!result.success) {
        const cookieIssue = result.error.issues.find((i) => i.path.includes('COOKIE_DOMAIN'));
        expect(cookieIssue).toBeDefined();
        expect(cookieIssue?.message).toContain('must not include protocol');
      }
    });
  });

  describe('2. CORS Middleware Integration with Express App', () => {
    it('allows preflight OPTIONS requests for configured origins with credentials and standard headers', async () => {
      const app = createApp();
      const res = await request(app)
        .options('/api/health/live')
        .set('Origin', 'http://localhost:5173')
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'Content-Type,Authorization,X-Workspace-ID');

      expect(res.status).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
      expect(res.headers['access-control-allow-credentials']).toBe('true');
      expect(res.headers['access-control-allow-methods']).toContain('POST');
      expect(res.headers['access-control-allow-headers']).toContain('X-Workspace-ID');
    });

    it('omits Access-Control-Allow-Origin for unlisted/disallowed origins', async () => {
      const app = createApp();
      const res = await request(app)
        .get('/api/health/live')
        .set('Origin', 'https://unauthorized-malicious-site.com');

      expect(res.status).toBe(200);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('handles dynamic multi-origin configuration gracefully', async () => {
      const multiOriginList = ['https://app.mindvault.com', 'https://mindvault.com'];
      const dynamicApp = express();
      dynamicApp.use(
        cors({
          origin: (origin, cb) => {
            if (!origin) return cb(null, multiOriginList[0]);
            if (isOriginAllowed(origin, multiOriginList)) return cb(null, origin);
            return cb(null, false);
          },
          credentials: true,
        }),
      );
      dynamicApp.get('/api/ping', (_req, res) => res.json({ pong: true }));

      // Primary origin
      const res1 = await request(dynamicApp)
        .get('/api/ping')
        .set('Origin', 'https://app.mindvault.com');
      expect(res1.headers['access-control-allow-origin']).toBe('https://app.mindvault.com');
      expect(res1.headers['access-control-allow-credentials']).toBe('true');

      // Secondary origin
      const res2 = await request(dynamicApp)
        .get('/api/ping')
        .set('Origin', 'https://mindvault.com');
      expect(res2.headers['access-control-allow-origin']).toBe('https://mindvault.com');
      expect(res2.headers['access-control-allow-credentials']).toBe('true');

      // Attacker origin
      const res3 = await request(dynamicApp)
        .get('/api/ping')
        .set('Origin', 'https://evil.com');
      expect(res3.headers['access-control-allow-origin']).toBeUndefined();
    });
  });

  describe('3. Trusted Proxy Configuration & Client IP Resolution', () => {
    it('parses TRUST_PROXY values into appropriate types', () => {
      expect(parseTrustProxy('1')).toBe(1);
      expect(parseTrustProxy('2')).toBe(2);
      expect(parseTrustProxy('true')).toBe(true);
      expect(parseTrustProxy('false')).toBe(false);
      expect(parseTrustProxy('loopback')).toBe('loopback');
      expect(parseTrustProxy(undefined)).toBe(1);
      expect(parseTrustProxy('')).toBe(1);
    });

    it('correctly extracts client IP through proxy chain when trust proxy is active', async () => {
      // Test 1-hop proxy (e.g. Render reverse proxy forwarding single client IP)
      const proxyApp1 = express();
      proxyApp1.set('trust proxy', 1);

      proxyApp1.get('/ip-test', (req: Request, res: Response) => {
        res.json({ clientIp: req.ip });
      });

      const res1 = await request(proxyApp1)
        .get('/ip-test')
        .set('X-Forwarded-For', '203.0.113.195');

      expect(res1.body.clientIp).toBe('203.0.113.195');

      // Test 2-hop proxy chain (e.g. Cloudflare Edge -> Render Reverse Proxy -> API)
      const proxyApp2 = express();
      proxyApp2.set('trust proxy', 2);

      proxyApp2.get('/ip-test', (req: Request, res: Response) => {
        res.json({ clientIp: req.ip });
      });

      const res2 = await request(proxyApp2)
        .get('/ip-test')
        .set('X-Forwarded-For', '203.0.113.195, 198.51.100.1');

      expect(res2.body.clientIp).toBe('203.0.113.195');
    });
  });

  describe('4. Cookie Security Attributes & Cross-Subdomain Configuration', () => {
    it('produces standard cookie options with HttpOnly and configured Path', () => {
      const options = getRefreshTokenCookieOptions();
      expect(options.httpOnly).toBe(true);
      expect(options.path).toBe('/api/auth');
      expect(['lax', 'strict', 'none']).toContain(options.sameSite);
    });

    it('setRefreshTokenCookie and clearRefreshTokenCookie produce matching cookie attributes', () => {
      const setMockRes = { cookie: vi.fn() } as any;
      const clearMockRes = { clearCookie: vi.fn() } as any;

      setRefreshTokenCookie(setMockRes, 'token_xyz_123');
      clearRefreshTokenCookie(clearMockRes);

      expect(setMockRes.cookie).toHaveBeenCalledWith(
        REFRESH_COOKIE_NAME,
        'token_xyz_123',
        expect.objectContaining({
          httpOnly: true,
          path: '/api/auth',
        }),
      );

      expect(clearMockRes.clearCookie).toHaveBeenCalledWith(
        REFRESH_COOKIE_NAME,
        expect.objectContaining({
          httpOnly: true,
          path: '/api/auth',
        }),
      );

      // Verify path matches exactly between set and clear
      const setOptions = setMockRes.cookie.mock.calls[0][2];
      const clearOptions = clearMockRes.clearCookie.mock.calls[0][1];
      expect(setOptions.path).toBe(clearOptions.path);
      expect(setOptions.domain).toBe(clearOptions.domain);
      expect(setOptions.secure).toBe(clearOptions.secure);
      expect(setOptions.sameSite).toBe(clearOptions.sameSite);
    });
  });

  describe('5. HTTP Security Headers with Helmet', () => {
    it('enforces comprehensive HTTP security headers across the application', async () => {
      const app = createApp();
      const res = await request(app).get('/api/health/live');

      // Clickjacking protection (§SEC-08)
      expect(res.headers['x-frame-options']).toBe('DENY');
      // MIME-sniffing prevention (§SEC-08)
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      // Technology stack obscuration (§SEC-08)
      expect(res.headers['x-powered-by']).toBeUndefined();
      // Referrer privacy
      expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
      // Cross-origin resource sharing policy for SPA
      expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    });
  });

  describe('6. CSRF Multi-Origin Protection', () => {
    it('allows mutation requests when Origin matches configured origins', async () => {
      const csrfApp = express();
      csrfApp.use(csrfProtection);
      csrfApp.post('/api/auth/refresh', (_req, res) => res.json({ success: true }));

      const res = await request(csrfApp)
        .post('/api/auth/refresh')
        .set('Origin', env.CORS_ORIGIN);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it('allows mutation requests with custom anti-CSRF headers regardless of Origin', async () => {
      const csrfApp = express();
      csrfApp.use(csrfProtection);
      csrfApp.post('/api/auth/refresh', (_req, res) => res.json({ success: true }));

      const res = await request(csrfApp)
        .post('/api/auth/refresh')
        .set('Origin', 'https://arbitrary-client.com')
        .set('X-Requested-With', 'XMLHttpRequest');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });
  });
});
