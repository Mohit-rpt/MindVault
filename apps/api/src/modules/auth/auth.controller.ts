import { Request, Response, NextFunction } from 'express';
import {
  RegisterRequestSchema,
  LoginRequestSchema,
  ApiResponse,
  AuthResponseData,
  SessionDto,
  UserDto,
  WorkspaceDto,
} from '@mindvault/shared';
import { authService } from './auth.service.js';
import {
  setRefreshTokenCookie,
  clearRefreshTokenCookie,
  REFRESH_COOKIE_NAME,
} from './auth.security.js';
import { dbService } from '../../lib/db.js';
import {
  ForgotPasswordRequestSchema,
  ResetPasswordRequestSchema,
  VerifyEmailRequestSchema,
  ResendVerificationRequestSchema,
  DeleteAccountRequestSchema,
} from './auth.schemas.js';
import { randomBytes } from 'node:crypto';
import { getClientIp, resetRateLimitKey } from '../../middleware/redisRateLimiter.js';
import {
  buildGoogleAuthorizationUrl,
  exchangeGoogleCodeForIdToken,
  getGoogleOAuthConfig,
  isGoogleOAuthConfigured,
  safeCompareStrings,
  verifyGoogleIdToken,
} from './google-oauth.js';

const GOOGLE_OAUTH_STATE_COOKIE = 'mindvault_google_oauth_state';

export class AuthController {
  async register(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = RegisterRequestSchema.parse(req.body);
      const result = await authService.register(data);

      setRefreshTokenCookie(res, result.refreshToken);

      const response: ApiResponse<AuthResponseData> = {
        success: true,
        data: {
          user: result.user,
          accessToken: result.accessToken,
          activeWorkspace: result.activeWorkspace,
        },
        meta: { timestamp: new Date().toISOString() },
      };

      res.status(201).json(response);
    } catch (err) {
      next(err);
    }
  }

  async login(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = LoginRequestSchema.parse(req.body);
      const result = await authService.login(data);

      setRefreshTokenCookie(res, result.refreshToken);

      // On successful authentication, reset accumulated failed attempt counter for client IP + email
      try {
        const clientIp = getClientIp(req);
        const email = data.email.toLowerCase().trim();
        await resetRateLimitKey('auth_login', `${clientIp}:${email}`);
      } catch {
        // Non-blocking fail-open
      }

      const response: ApiResponse<AuthResponseData> = {
        success: true,
        data: {
          user: result.user,
          accessToken: result.accessToken,
          activeWorkspace: result.activeWorkspace,
        },
        meta: { timestamp: new Date().toISOString() },
      };

      res.status(200).json(response);
    } catch (err) {
      next(err);
    }
  }

  async refresh(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
      if (!rawToken) {
        clearRefreshTokenCookie(res);
        res.status(401).json({
          success: false,
          error: {
            code: 'MISSING_REFRESH_COOKIE',
            message: 'Refresh token cookie is missing',
          },
          meta: { timestamp: new Date().toISOString() },
        });
        return;
      }

      const result = await authService.refresh(rawToken);
      setRefreshTokenCookie(res, result.newRefreshToken);

      const response: ApiResponse<{ user: UserDto; accessToken: string }> = {
        success: true,
        data: {
          user: result.user,
          accessToken: result.accessToken,
        },
        meta: { timestamp: new Date().toISOString() },
      };

      res.status(200).json(response);
    } catch (err) {
      clearRefreshTokenCookie(res);
      next(err);
    }
  }

  async logout(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
      await authService.logout(rawToken);
      clearRefreshTokenCookie(res);

      const response: ApiResponse<{ message: string }> = {
        success: true,
        data: { message: 'Logged out successfully' },
        meta: { timestamp: new Date().toISOString() },
      };

      res.status(200).json(response);
    } catch (err) {
      clearRefreshTokenCookie(res);
      next(err);
    }
  }

  async getMe(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Not authenticated' },
          meta: { timestamp: new Date().toISOString() },
        });
        return;
      }

      const user = await dbService.findUserById(req.user.id);
      if (!user) {
        res.status(404).json({
          success: false,
          error: { code: 'USER_NOT_FOUND', message: 'User record not found' },
          meta: { timestamp: new Date().toISOString() },
        });
        return;
      }

      const workspaces = await dbService.findUserWorkspaces(user.id);
      const workspacesDto: WorkspaceDto[] = workspaces.map((w) => ({
        id: w.id,
        name: w.name,
        slug: w.slug,
        createdAt: w.createdAt.toISOString(),
        updatedAt: w.updatedAt.toISOString(),
        role: w.role,
      }));

      const response: ApiResponse<{ user: UserDto; workspaces: WorkspaceDto[] }> = {
        success: true,
        data: {
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            createdAt: user.createdAt.toISOString(),
            updatedAt: user.updatedAt.toISOString(),
          },
          workspaces: workspacesDto,
        },
        meta: { timestamp: new Date().toISOString() },
      };

      res.status(200).json(response);
    } catch (err) {
      next(err);
    }
  }

  async getSessions(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Not authenticated' },
          meta: { timestamp: new Date().toISOString() },
        });
        return;
      }

      const currentToken = req.cookies?.[REFRESH_COOKIE_NAME];
      const sessions = await authService.listSessions(req.user.id, currentToken);

      const response: ApiResponse<SessionDto[]> = {
        success: true,
        data: sessions,
        meta: { timestamp: new Date().toISOString() },
      };

      res.status(200).json(response);
    } catch (err) {
      next(err);
    }
  }

  async revokeSession(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Not authenticated' },
          meta: { timestamp: new Date().toISOString() },
        });
        return;
      }

      const { id } = req.params;
      await authService.revokeSession(req.user.id, id);

      const response: ApiResponse<{ message: string }> = {
        success: true,
        data: { message: 'Session revoked successfully' },
        meta: { timestamp: new Date().toISOString() },
      };

      res.status(200).json(response);
    } catch (err) {
      next(err);
    }
  }

  async forgotPassword(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = ForgotPasswordRequestSchema.parse(req.body);
      const result = await authService.requestPasswordReset(data.email);

      res.status(200).json({
        success: true,
        data: result,
        meta: { timestamp: new Date().toISOString() },
      });
    } catch (err) {
      next(err);
    }
  }

  async resetPassword(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = ResetPasswordRequestSchema.parse(req.body);
      const result = await authService.resetPassword(data.token, data.newPassword);

      // Invalidate refresh token cookie if client had one active
      clearRefreshTokenCookie(res);

      res.status(200).json({
        success: true,
        data: result,
        meta: { timestamp: new Date().toISOString() },
      });
    } catch (err) {
      next(err);
    }
  }

  async requestEmailVerification(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = ResendVerificationRequestSchema.parse(req.body);
      const userId = req.user?.id;
      const result = await authService.requestEmailVerification({
        userId,
        email: data.email,
      });

      res.status(200).json({
        success: true,
        data: result,
        meta: { timestamp: new Date().toISOString() },
      });
    } catch (err) {
      next(err);
    }
  }

  async verifyEmail(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = VerifyEmailRequestSchema.parse(req.body);
      const result = await authService.verifyEmail(data.token);

      res.status(200).json({
        success: true,
        data: result,
        meta: { timestamp: new Date().toISOString() },
      });
    } catch (err) {
      next(err);
    }
  }

  async getVerificationStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Not authenticated' },
          meta: { timestamp: new Date().toISOString() },
        });
        return;
      }

      const status = await authService.getEmailVerificationStatus(req.user.id);
      res.status(200).json({
        success: true,
        data: status,
        meta: { timestamp: new Date().toISOString() },
      });
    } catch (err) {
      next(err);
    }
  }

  async deleteAccount(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Not authenticated' },
          meta: { timestamp: new Date().toISOString() },
        });
        return;
      }

      const data = DeleteAccountRequestSchema.parse(req.body);
      await authService.deleteAccount(req.user.id, data.password);
      clearRefreshTokenCookie(res);

      res.status(200).json({
        success: true,
        data: { message: 'Your account has been permanently deleted.' },
        meta: { timestamp: new Date().toISOString() },
      });
    } catch (err) {
      next(err);
    }
  }

  googleStatus(_req: Request, res: Response): void {
    res.status(200).json({
      success: true,
      data: { enabled: isGoogleOAuthConfigured() },
      meta: { timestamp: new Date().toISOString() },
    });
  }

  googleStart(req: Request, res: Response): void {
    const mode = req.query.mode === 'register' ? 'register' : 'login';
    const returnPath = mode === 'register' ? '/register' : '/login';
    const config = getGoogleOAuthConfig();

    if (!config) {
      const msg = encodeURIComponent(
        'Google Sign-In is not configured on this server. Configure GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI.',
      );
      res.redirect(302, `${returnPath}?auth_error=${msg}`);
      return;
    }

    const state = randomBytes(24).toString('hex');
    res.cookie(GOOGLE_OAUTH_STATE_COOKIE, `${state}.${mode}`, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 10 * 60 * 1000,
      path: '/',
    });

    res.redirect(302, buildGoogleAuthorizationUrl(config, state));
  }

  async googleCallback(req: Request, res: Response): Promise<void> {
    const rawCookie = req.cookies?.[GOOGLE_OAUTH_STATE_COOKIE];
    res.clearCookie(GOOGLE_OAUTH_STATE_COOKIE, { path: '/' });

    const [expectedState, cookieMode] =
      typeof rawCookie === 'string' ? rawCookie.split('.') : ['', 'login'];
    const returnPath = cookieMode === 'register' ? '/register' : '/login';

    const redirectWithError = (message: string) => {
      res.redirect(302, `${returnPath}?auth_error=${encodeURIComponent(message)}`);
    };

    try {
      const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
      if (oauthError) {
        redirectWithError(
          oauthError === 'access_denied'
            ? 'Google sign-in was cancelled.'
            : `Google authentication failed (${oauthError}).`,
        );
        return;
      }

      const config = getGoogleOAuthConfig();
      if (!config) {
        redirectWithError('Google Sign-In is not configured on this server.');
        return;
      }

      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const state = typeof req.query.state === 'string' ? req.query.state : '';

      if (!code || !state || !expectedState || !safeCompareStrings(state, expectedState)) {
        redirectWithError('Invalid or expired Google sign-in session. Please try again.');
        return;
      }

      const idToken = await exchangeGoogleCodeForIdToken(code, config);
      const profile = await verifyGoogleIdToken(idToken, config.clientId);
      const result = await authService.authenticateWithGoogle(profile);

      setRefreshTokenCookie(res, result.refreshToken);
      res.redirect(302, '/');
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to complete Google sign-in. Please try again.';
      redirectWithError(msg);
    }
  }
}

export const authController = new AuthController();
