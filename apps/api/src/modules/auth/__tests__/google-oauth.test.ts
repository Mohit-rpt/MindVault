import { createSign, generateKeyPairSync } from 'node:crypto';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../../app.js';
import { InMemoryDatabaseService, setDatabaseService } from '../../../lib/db.js';
import { authService } from '../auth.service.js';
import { clearGoogleJwksCache, verifyGoogleIdToken } from '../google-oauth.js';

function createSignedJwt(
  payload: Record<string, unknown>,
  privateKeyPem: string,
  kid = 'test-key-1',
): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  signer.end();
  const signature = signer.sign(privateKeyPem).toString('base64url');
  return `${header}.${body}.${signature}`;
}

describe('Google OAuth 2.0 / OIDC Authentication', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = {
    ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
    kid: 'test-key-1',
    alg: 'RS256',
    use: 'sig',
  };
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const clientId = 'test-google-client-id.apps.googleusercontent.com';

  let memoryDb: InMemoryDatabaseService;
  let app: any;

  beforeEach(() => {
    memoryDb = new InMemoryDatabaseService();
    setDatabaseService(memoryDb);
    clearGoogleJwksCache();
    app = createApp();
  });

  afterEach(() => {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.GOOGLE_REDIRECT_URI;
  });

  it('verifies a valid RS256 Google ID token', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = createSignedJwt(
      {
        iss: 'https://accounts.google.com',
        aud: clientId,
        sub: 'google-sub-123',
        email: 'Ada@Example.com',
        email_verified: true,
        name: 'Ada Lovelace',
        exp: now + 300,
      },
      privatePem,
    );

    const profile = await verifyGoogleIdToken(token, clientId, async () => [publicJwk]);
    expect(profile).toEqual({
      sub: 'google-sub-123',
      email: 'ada@example.com',
      emailVerified: true,
      name: 'Ada Lovelace',
    });
  });

  it('rejects expired, tampered, wrong-audience, and unverified-email Google ID tokens', async () => {
    const now = Math.floor(Date.now() / 1000);

    const expiredToken = createSignedJwt(
      {
        iss: 'https://accounts.google.com',
        aud: clientId,
        sub: 'google-sub-123',
        email: 'ada@example.com',
        email_verified: true,
        exp: now - 10,
      },
      privatePem,
    );
    await expect(
      verifyGoogleIdToken(expiredToken, clientId, async () => [publicJwk]),
    ).rejects.toThrow('expired');

    const wrongAudToken = createSignedJwt(
      {
        iss: 'https://accounts.google.com',
        aud: 'other-client-id',
        sub: 'google-sub-123',
        email: 'ada@example.com',
        email_verified: true,
        exp: now + 300,
      },
      privatePem,
    );
    await expect(
      verifyGoogleIdToken(wrongAudToken, clientId, async () => [publicJwk]),
    ).rejects.toThrow('audience');

    const unverifiedEmailToken = createSignedJwt(
      {
        iss: 'https://accounts.google.com',
        aud: clientId,
        sub: 'google-sub-123',
        email: 'ada@example.com',
        email_verified: false,
        exp: now + 300,
      },
      privatePem,
    );
    await expect(
      verifyGoogleIdToken(unverifiedEmailToken, clientId, async () => [publicJwk]),
    ).rejects.toThrow('not verified');

    const validToken = createSignedJwt(
      {
        iss: 'https://accounts.google.com',
        aud: clientId,
        sub: 'google-sub-123',
        email: 'ada@example.com',
        email_verified: true,
        exp: now + 300,
      },
      privatePem,
    );
    const tampered = `${validToken.slice(0, -4)}AAAA`;
    await expect(
      verifyGoogleIdToken(tampered, clientId, async () => [publicJwk]),
    ).rejects.toThrow('signature');
  });

  it('registers new Google users with personal workspace, signs in returning Google users by sub, and safely links verified existing email accounts', async () => {
    // 1. New Google user registration
    const first = await authService.authenticateWithGoogle({
      sub: 'sub-new-user',
      email: 'newuser@mindvault.dev',
      emailVerified: true,
      name: 'Grace Hopper',
    });

    expect(first.user.email).toBe('newuser@mindvault.dev');
    expect(first.activeWorkspace?.name).toBe("Grace Hopper's Workspace");
    expect(first.accessToken).toBeTruthy();
    expect(first.refreshToken).toBeTruthy();

    // Google-only user cannot crash password login
    await expect(
      authService.login({ email: 'newuser@mindvault.dev', password: 'any-password' }),
    ).rejects.toThrow('Invalid email or password');

    // 2. Returning Google user login via sub (even if email case/format differs)
    const returning = await authService.authenticateWithGoogle({
      sub: 'sub-new-user',
      email: 'newuser@mindvault.dev',
      emailVerified: true,
      name: 'Grace Hopper',
    });
    expect(returning.user.id).toBe(first.user.id);
    expect(returning.activeWorkspace?.id).toBe(first.activeWorkspace?.id);

    // 3. Existing password user links Google safely on verified email match
    const reg = await authService.register({
      name: 'Existing User',
      email: 'existing@mindvault.dev',
      password: 'StrongPassword123!',
    });

    const linked = await authService.authenticateWithGoogle({
      sub: 'sub-linked-1',
      email: 'existing@mindvault.dev',
      emailVerified: true,
      name: 'Existing User',
    });
    expect(linked.user.id).toBe(reg.user.id);

    // Existing password still works after Google linking
    const pwLogin = await authService.login({
      email: 'existing@mindvault.dev',
      password: 'StrongPassword123!',
    });
    expect(pwLogin.user.id).toBe(reg.user.id);

    // 4. Rejects conflicting Google sub on already-linked email
    await expect(
      authService.authenticateWithGoogle({
        sub: 'sub-attacker-different',
        email: 'existing@mindvault.dev',
        emailVerified: true,
      }),
    ).rejects.toThrow('different Google account');
  });

  it('reports Google OAuth configuration status and handles unconfigured/invalid callback safely', async () => {
    const statusUnconfigured = await request(app).get('/api/auth/google/status');
    expect(statusUnconfigured.status).toBe(200);
    expect(statusUnconfigured.body.data.enabled).toBe(false);

    const startUnconfigured = await request(app).get('/api/auth/google/start?mode=login');
    expect(startUnconfigured.status).toBe(302);
    expect(startUnconfigured.headers.location).toContain('/login?auth_error=');

    process.env.GOOGLE_CLIENT_ID = clientId;
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
    process.env.GOOGLE_REDIRECT_URI = 'http://localhost:5173/api/auth/google/callback';

    const statusConfigured = await request(app).get('/api/auth/google/status');
    expect(statusConfigured.status).toBe(200);
    expect(statusConfigured.body.data.enabled).toBe(true);

    const badCallback = await request(app).get('/api/auth/google/callback?code=abc&state=bad');
    expect(badCallback.status).toBe(302);
    expect(badCallback.headers.location).toContain('/login?auth_error=');
  });
});
