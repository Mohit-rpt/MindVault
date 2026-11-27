import argon2 from 'argon2';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { Response } from 'express';
import { env } from '../../config/env.js';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  name: string;
  jti: string;
}

export const REFRESH_COOKIE_NAME = 'mindvault_refresh_token';

/**
 * Hash passwords using Argon2id
 */
export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19456, // 19 MiB
    timeCost: 2,
    parallelism: 1,
  });
}

/**
 * Verify password against Argon2 hash
 */
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

/**
 * Generate short-lived JWT access token
 */
export function generateAccessToken(user: { id: string; email: string; name: string }): string {
  const payload: AccessTokenPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    jti: crypto.randomUUID(),
  };

  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_EXPIRY as jwt.SignOptions['expiresIn'],
  });
}

/**
 * Verify and decode JWT access token
 */
export function verifyAccessToken(token: string): AccessTokenPayload {
  return jwt.verify(token, env.JWT_ACCESS_SECRET) as AccessTokenPayload;
}

/**
 * Generate cryptographically secure random refresh token
 */
export function generateRefreshToken(): string {
  return crypto.randomBytes(40).toString('hex');
}

/**
 * Hash refresh token with SHA-256 before database storage
 */
export function hashRefreshToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Calculate refresh token expiration date
 */
export function getRefreshTokenExpiry(): Date {
  const expiry = new Date();
  expiry.setDate(expiry.getDate() + env.REFRESH_TOKEN_EXPIRY_DAYS);
  return expiry;
}

/**
 * Helper to build consistent cookie options for set and clear (§FIND-S37-06)
 */
export function getRefreshTokenCookieOptions() {
  const isSecure =
    env.COOKIE_SECURE !== undefined
      ? env.COOKIE_SECURE
      : env.NODE_ENV === 'production' || env.NODE_ENV === 'staging';

  const sameSite =
    env.COOKIE_SAME_SITE || (env.NODE_ENV === 'production' ? 'strict' : 'lax');

  const options: {
    httpOnly: boolean;
    secure: boolean;
    sameSite: 'lax' | 'strict' | 'none';
    path: string;
    domain?: string;
  } = {
    httpOnly: true,
    secure: isSecure,
    sameSite,
    path: '/api/auth',
  };

  if (env.COOKIE_DOMAIN && env.COOKIE_DOMAIN.trim().length > 0) {
    options.domain = env.COOKIE_DOMAIN.trim();
  }

  return options;
}

/**
 * Set secure, HttpOnly, SameSite refresh token cookie
 */
export function setRefreshTokenCookie(res: Response, token: string): void {
  const maxAgeMs = env.REFRESH_TOKEN_EXPIRY_DAYS * 24 * 60 * 60 * 1000;
  const options = getRefreshTokenCookieOptions();
  res.cookie(REFRESH_COOKIE_NAME, token, {
    ...options,
    maxAge: maxAgeMs,
  });
}

/**
 * Clear refresh token cookie on logout or invalidation
 */
export function clearRefreshTokenCookie(res: Response): void {
  const options = getRefreshTokenCookieOptions();
  res.clearCookie(REFRESH_COOKIE_NAME, options);
}

/**
 * Generate cryptographically secure random single-use lifecycle token
 * (used for email verification and password reset)
 */
export function generateLifecycleToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Hash lifecycle token with SHA-256 before database storage
 */
export function hashLifecycleToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Calculate password reset token expiration (1 hour)
 */
export function getPasswordResetExpiry(): Date {
  const expiry = new Date();
  expiry.setHours(expiry.getHours() + 1);
  return expiry;
}

/**
 * Calculate email verification token expiration (24 hours)
 */
export function getEmailVerificationExpiry(): Date {
  const expiry = new Date();
  expiry.setHours(expiry.getHours() + 24);
  return expiry;
}

