import { createPublicKey, createVerify, timingSafeEqual, type JsonWebKey } from 'node:crypto';
import { env } from '../../config/env.js';

export interface GoogleUserProfile {
  sub: string;
  email: string;
  emailVerified: boolean;
  name?: string;
}

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

interface GoogleJwk extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const VALID_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

let cachedJwks: { keys: GoogleJwk[]; expiresAt: number } | null = null;

export function getGoogleOAuthConfig(): GoogleOAuthConfig | null {
  const clientId = (process.env.GOOGLE_CLIENT_ID ?? env.GOOGLE_CLIENT_ID ?? '').trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET ?? env.GOOGLE_CLIENT_SECRET ?? '').trim();
  const redirectUri = (process.env.GOOGLE_REDIRECT_URI ?? env.GOOGLE_REDIRECT_URI ?? '').trim();

  if (!clientId || !clientSecret || !redirectUri) {
    return null;
  }

  return { clientId, clientSecret, redirectUri };
}

export function isGoogleOAuthConfigured(): boolean {
  return getGoogleOAuthConfig() !== null;
}

export function buildGoogleAuthorizationUrl(
  config: GoogleOAuthConfig,
  state: string,
): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account',
  });
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

export function safeCompareStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function decodeBase64UrlJson<T>(segment: string): T {
  const jsonStr = Buffer.from(segment, 'base64url').toString('utf8');
  return JSON.parse(jsonStr) as T;
}

async function defaultFetchGoogleJwks(): Promise<GoogleJwk[]> {
  const now = Date.now();
  if (cachedJwks && cachedJwks.expiresAt > now) {
    return cachedJwks.keys;
  }

  const res = await fetch(GOOGLE_CERTS_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch Google OAuth certificates (HTTP ${res.status})`);
  }

  const body = (await res.json()) as { keys?: GoogleJwk[] };
  if (!Array.isArray(body.keys) || body.keys.length === 0) {
    throw new Error('Google OAuth certificates response contained no keys');
  }

  cachedJwks = {
    keys: body.keys,
    expiresAt: now + 60 * 60 * 1000, // 1 hour cache
  };
  return body.keys;
}

export function clearGoogleJwksCache(): void {
  cachedJwks = null;
}

/**
 * Cryptographically verifies a Google OIDC ID token using Google's RS256 JWKS
 * and validates issuer, audience, expiration, subject, and verified email.
 */
export async function verifyGoogleIdToken(
  idToken: string,
  expectedClientId: string,
  jwksFetcher: () => Promise<GoogleJwk[]> = defaultFetchGoogleJwks,
): Promise<GoogleUserProfile> {
  if (!idToken || typeof idToken !== 'string') {
    throw createOAuthError(401, 'INVALID_GOOGLE_TOKEN', 'Google ID token is missing.');
  }

  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw createOAuthError(401, 'INVALID_GOOGLE_TOKEN', 'Malformed Google ID token.');
  }

  const [headerB64, payloadB64, signatureB64] = parts;

  let header: { alg?: string; kid?: string };
  let payload: {
    iss?: string;
    aud?: string;
    sub?: string;
    email?: string;
    email_verified?: boolean | string;
    name?: string;
    exp?: number;
  };

  try {
    header = decodeBase64UrlJson(headerB64);
    payload = decodeBase64UrlJson(payloadB64);
  } catch {
    throw createOAuthError(401, 'INVALID_GOOGLE_TOKEN', 'Unable to decode Google ID token.');
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw createOAuthError(401, 'INVALID_GOOGLE_TOKEN', 'Unsupported Google ID token signature algorithm.');
  }

  const keys = await jwksFetcher();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    throw createOAuthError(401, 'INVALID_GOOGLE_TOKEN', 'Signing key not found for Google ID token.');
  }

  const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const signatureValid = verifier.verify(publicKey, Buffer.from(signatureB64, 'base64url'));
  if (!signatureValid) {
    throw createOAuthError(401, 'INVALID_GOOGLE_TOKEN', 'Invalid Google ID token signature.');
  }

  if (!payload.iss || !VALID_ISSUERS.has(payload.iss)) {
    throw createOAuthError(401, 'INVALID_GOOGLE_TOKEN', 'Invalid Google ID token issuer.');
  }

  if (payload.aud !== expectedClientId) {
    throw createOAuthError(401, 'INVALID_GOOGLE_TOKEN', 'Google ID token audience mismatch.');
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSeconds) {
    throw createOAuthError(401, 'EXPIRED_GOOGLE_TOKEN', 'Google authentication token has expired.');
  }

  if (!payload.sub || typeof payload.sub !== 'string') {
    throw createOAuthError(401, 'INVALID_GOOGLE_TOKEN', 'Google ID token missing subject identifier.');
  }

  if (!payload.email || typeof payload.email !== 'string') {
    throw createOAuthError(401, 'INVALID_GOOGLE_TOKEN', 'Google ID token missing email address.');
  }

  const emailVerified = payload.email_verified === true || payload.email_verified === 'true';
  if (!emailVerified) {
    throw createOAuthError(
      403,
      'GOOGLE_EMAIL_UNVERIFIED',
      'Your Google account email address is not verified.',
    );
  }

  return {
    sub: payload.sub,
    email: payload.email.toLowerCase().trim(),
    emailVerified: true,
    name: typeof payload.name === 'string' ? payload.name.trim() : undefined,
  };
}

export async function exchangeGoogleCodeForIdToken(
  code: string,
  config: GoogleOAuthConfig,
): Promise<string> {
  const body = new URLSearchParams({
    code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
    grant_type: 'authorization_code',
  });

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const data = (await response.json().catch(() => ({}))) as {
    id_token?: string;
    error?: string;
    error_description?: string;
  };

  if (!response.ok || !data.id_token) {
    throw createOAuthError(
      401,
      'GOOGLE_TOKEN_EXCHANGE_FAILED',
      data.error_description || data.error || 'Failed to exchange Google authorization code.',
    );
  }

  return data.id_token;
}

function createOAuthError(statusCode: number, code: string, message: string): Error {
  const err = new Error(message);
  (err as unknown as { statusCode: number; code: string }).statusCode = statusCode;
  (err as unknown as { statusCode: number; code: string }).code = code;
  return err;
}
