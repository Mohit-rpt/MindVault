import { Router } from 'express';
import { authController } from './auth.controller.js';
import { authenticate } from '../../middleware/authenticate.js';
import { createRedisRateLimiter, getClientIp } from '../../middleware/redisRateLimiter.js';
import { csrfProtection } from '../../middleware/csrfProtection.js';

export const authRouter: Router = Router();

// Abuse-resistant rate limiters (§FIND-S37-07)
export const loginRateLimiter = createRedisRateLimiter({
  prefix: 'auth_login',
  windowMs: 60 * 1000, // 1 minute
  max: 5, // 5 failed attempts per 1 min
  skipSuccessfulRequests: true, // Only count failed attempts towards brute-force limits
  failClosed: true,
  message: 'Too many login attempts. Please wait 1 minute before trying again.',
  keyGenerator: (req) => {
    const email = req.body?.email ? String(req.body.email).toLowerCase().trim() : '';
    const ip = getClientIp(req);
    return `${ip}:${email}`;
  },
});

export const registerRateLimiter = createRedisRateLimiter({
  prefix: 'auth_register',
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // 5 requests per 15 mins
  failClosed: true,
  message: 'Too many registration attempts. Please try again later.',
  keyGenerator: (req) => getClientIp(req),
});

export const forgotPasswordRateLimiter = createRedisRateLimiter({
  prefix: 'auth_forgot',
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 3, // 3 requests per 15 mins
  failClosed: true,
  message: 'Too many password reset requests. Please wait a few minutes before trying again.',
  keyGenerator: (req) => {
    const email = req.body?.email ? String(req.body.email).toLowerCase().trim() : '';
    const ip = getClientIp(req);
    return `${ip}:${email}`;
  },
});

export const resetPasswordRateLimiter = createRedisRateLimiter({
  prefix: 'auth_reset',
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // 5 requests per 15 mins
  failClosed: true,
  message: 'Too many password reset submissions. Please try again later.',
  keyGenerator: (req) => getClientIp(req),
});

export const resendVerificationRateLimiter = createRedisRateLimiter({
  prefix: 'auth_resend_verify',
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // 5 requests per 15 mins
  failClosed: true,
  message: 'Too many verification email requests. Please try again in a few minutes.',
  keyGenerator: (req) => {
    const email = req.body?.email ? String(req.body.email).toLowerCase().trim() : '';
    const userId = (req as any).user?.id || '';
    const ip = getClientIp(req);
    return `${ip}:${userId || email}`;
  },
});

export const verifyEmailRateLimiter = createRedisRateLimiter({
  prefix: 'auth_verify',
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // 10 requests per 15 mins
  failClosed: true,
  message: 'Too many email verification attempts. Please try again later.',
  keyGenerator: (req) => getClientIp(req),
});

const optionalAuthenticate = (req: any, res: any, next: any) => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authenticate(req, res, next);
  }
  next();
};

// Public auth endpoints
authRouter.post('/register', registerRateLimiter, (req, res, next) => {
  authController.register(req, res, next);
});

authRouter.post('/login', loginRateLimiter, (req, res, next) => {
  authController.login(req, res, next);
});

// Google OAuth 2.0 / OpenID Connect endpoints
authRouter.get('/google/status', (req, res) => {
  authController.googleStatus(req, res);
});

authRouter.get('/google/start', (req, res) => {
  authController.googleStart(req, res);
});

authRouter.get('/google/callback', (req, res) => {
  void authController.googleCallback(req, res);
});

// Password reset endpoints
authRouter.post('/forgot-password', forgotPasswordRateLimiter, (req, res, next) => {
  authController.forgotPassword(req, res, next);
});

authRouter.post('/reset-password', resetPasswordRateLimiter, (req, res, next) => {
  authController.resetPassword(req, res, next);
});

// Email verification endpoints
authRouter.post('/verify-email/request', optionalAuthenticate, resendVerificationRateLimiter, (req, res, next) => {
  authController.requestEmailVerification(req, res, next);
});

authRouter.post('/verify-email', verifyEmailRateLimiter, (req, res, next) => {
  authController.verifyEmail(req, res, next);
});

authRouter.get('/verification-status', authenticate, (req, res, next) => {
  authController.getVerificationStatus(req, res, next);
});

// Cookie-based session rotation & logout (with CSRF protection)
authRouter.post('/refresh', csrfProtection, (req, res, next) => {
  authController.refresh(req, res, next);
});

authRouter.post('/logout', csrfProtection, (req, res, next) => {
  authController.logout(req, res, next);
});

// Authenticated session, identity & account management routes
authRouter.get('/me', authenticate, (req, res, next) => {
  authController.getMe(req, res, next);
});

authRouter.get('/sessions', authenticate, (req, res, next) => {
  authController.getSessions(req, res, next);
});

authRouter.delete('/sessions/:id', authenticate, (req, res, next) => {
  authController.revokeSession(req, res, next);
});

authRouter.delete('/account', authenticate, (req, res, next) => {
  authController.deleteAccount(req, res, next);
});
