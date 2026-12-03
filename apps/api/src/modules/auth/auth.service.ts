import {
  RegisterRequest,
  LoginRequest,
  UserDto,
  WorkspaceDto,
  SessionDto,
} from '@mindvault/shared';
import { dbService } from '../../lib/db.js';
import {
  hashPassword,
  verifyPassword,
  generateAccessToken,
  generateRefreshToken,
  hashRefreshToken,
  getRefreshTokenExpiry,
  generateLifecycleToken,
  hashLifecycleToken,
  getPasswordResetExpiry,
  getEmailVerificationExpiry,
} from './auth.security.js';
import { env } from '../../config/env.js';
import type { EmailVerificationStatusDto } from './auth.schemas.js';
import type { GoogleUserProfile } from './google-oauth.js';

export class AuthService {
  async register(data: RegisterRequest): Promise<{
    user: UserDto;
    accessToken: string;
    refreshToken: string;
    activeWorkspace: WorkspaceDto;
  }> {
    const normalizedEmail = data.email.toLowerCase().trim();

    const existing = await dbService.findUserByEmail(normalizedEmail);
    if (existing) {
      const error = new Error('An account with this email address already exists');
      (error as unknown as { statusCode: number; code: string }).statusCode = 409;
      (error as unknown as { statusCode: number; code: string }).code = 'EMAIL_ALREADY_EXISTS';
      throw error;
    }

    const passwordHash = await hashPassword(data.password);

    const user = await dbService.createUser({
      name: data.name.trim(),
      email: normalizedEmail,
      passwordHash,
    });

    // Create initial personal workspace
    const baseSlug =
      user.name
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '') || 'workspace';
    const uniqueSlug = `${baseSlug}-${Math.random().toString(36).slice(2, 7)}`;

    const { workspace, member } = await dbService.createWorkspace({
      name: `${user.name}'s Workspace`,
      slug: uniqueSlug,
      ownerId: user.id,
    });

    // Create initial authenticated session
    const refreshToken = generateRefreshToken();
    const refreshTokenHash = hashRefreshToken(refreshToken);
    const expiresAt = getRefreshTokenExpiry();

    await dbService.createSession({
      userId: user.id,
      refreshTokenHash,
      expiresAt,
    });

    const userDto: UserDto = {
      id: user.id,
      name: user.name,
      email: user.email,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    };

    const workspaceDto: WorkspaceDto = {
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      createdAt: workspace.createdAt.toISOString(),
      updatedAt: workspace.updatedAt.toISOString(),
      role: member.role,
    };

    const accessToken = generateAccessToken(user);

    return {
      user: userDto,
      accessToken,
      refreshToken,
      activeWorkspace: workspaceDto,
    };
  }

  async login(data: LoginRequest): Promise<{
    user: UserDto;
    accessToken: string;
    refreshToken: string;
    activeWorkspace?: WorkspaceDto;
  }> {
    const normalizedEmail = data.email.toLowerCase().trim();

    const user = await dbService.findUserByEmail(normalizedEmail);
    if (!user || !user.passwordHash || !user.passwordHash.startsWith('$')) {
      const error = new Error('Invalid email or password');
      (error as unknown as { statusCode: number; code: string }).statusCode = 401;
      (error as unknown as { statusCode: number; code: string }).code = 'INVALID_CREDENTIALS';
      throw error;
    }

    const isValidPassword = await verifyPassword(data.password, user.passwordHash);
    if (!isValidPassword) {
      const error = new Error('Invalid email or password');
      (error as unknown as { statusCode: number; code: string }).statusCode = 401;
      (error as unknown as { statusCode: number; code: string }).code = 'INVALID_CREDENTIALS';
      throw error;
    }

    // Create new rotating session
    const refreshToken = generateRefreshToken();
    const refreshTokenHash = hashRefreshToken(refreshToken);
    const expiresAt = getRefreshTokenExpiry();

    await dbService.createSession({
      userId: user.id,
      refreshTokenHash,
      expiresAt,
    });

    const userDto: UserDto = {
      id: user.id,
      name: user.name,
      email: user.email,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    };

    // Find default active workspace for user
    const workspaces = await dbService.findUserWorkspaces(user.id);
    let activeWorkspace: WorkspaceDto | undefined;
    if (workspaces.length > 0) {
      const firstWs = workspaces[0];
      activeWorkspace = {
        id: firstWs.id,
        name: firstWs.name,
        slug: firstWs.slug,
        createdAt: firstWs.createdAt.toISOString(),
        updatedAt: firstWs.updatedAt.toISOString(),
        role: firstWs.role,
      };
    }

    const accessToken = generateAccessToken(user);

    return {
      user: userDto,
      accessToken,
      refreshToken,
      activeWorkspace,
    };
  }

  async refresh(rawRefreshToken: string): Promise<{
    accessToken: string;
    newRefreshToken: string;
    user: UserDto;
  }> {
    if (!rawRefreshToken) {
      const error = new Error('Refresh token missing');
      (error as unknown as { statusCode: number; code: string }).statusCode = 401;
      (error as unknown as { statusCode: number; code: string }).code = 'MISSING_REFRESH_TOKEN';
      throw error;
    }

    const refreshTokenHash = hashRefreshToken(rawRefreshToken);
    const session = await dbService.findSessionByHash(refreshTokenHash);

    if (!session) {
      const error = new Error('Invalid or expired refresh token');
      (error as unknown as { statusCode: number; code: string }).statusCode = 401;
      (error as unknown as { statusCode: number; code: string }).code = 'INVALID_REFRESH_TOKEN';
      throw error;
    }

    // Token reuse detection: If session was already revoked, someone may be reusing an old token!
    if (session.revokedAt !== null) {
      // Revoke all active sessions for this user family
      await dbService.revokeAllUserSessions(session.userId);
      const error = new Error(
        'Refresh token reuse detected. All sessions for this account have been revoked for security.',
      );
      (error as unknown as { statusCode: number; code: string }).statusCode = 401;
      (error as unknown as { statusCode: number; code: string }).code = 'TOKEN_REUSE_DETECTED';
      throw error;
    }

    // Expiry check
    if (session.expiresAt.getTime() < Date.now()) {
      await dbService.revokeSession(session.id);
      const error = new Error('Session expired. Please log in again.');
      (error as unknown as { statusCode: number; code: string }).statusCode = 401;
      (error as unknown as { statusCode: number; code: string }).code = 'SESSION_EXPIRED';
      throw error;
    }

    const user = await dbService.findUserById(session.userId);
    if (!user) {
      const error = new Error('User not found');
      (error as unknown as { statusCode: number; code: string }).statusCode = 401;
      (error as unknown as { statusCode: number; code: string }).code = 'USER_NOT_FOUND';
      throw error;
    }

    // Rotate refresh token: revoke old session to detect future reuse, create new session
    await dbService.revokeSession(session.id);

    const newRefreshToken = generateRefreshToken();
    const newRefreshTokenHash = hashRefreshToken(newRefreshToken);
    const newExpiresAt = getRefreshTokenExpiry();

    await dbService.createSession({
      userId: user.id,
      refreshTokenHash: newRefreshTokenHash,
      expiresAt: newExpiresAt,
    });

    const accessToken = generateAccessToken(user);

    return {
      accessToken,
      newRefreshToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        createdAt: user.createdAt.toISOString(),
        updatedAt: user.updatedAt.toISOString(),
      },
    };
  }

  async logout(rawRefreshToken?: string): Promise<void> {
    if (rawRefreshToken) {
      const hash = hashRefreshToken(rawRefreshToken);
      const session = await dbService.findSessionByHash(hash);
      if (session) {
        await dbService.revokeSession(session.id);
      }
    }
  }

  async listSessions(userId: string, currentRefreshToken?: string): Promise<SessionDto[]> {
    const sessions = await dbService.listActiveSessions(userId);
    const currentHash = currentRefreshToken ? hashRefreshToken(currentRefreshToken) : undefined;

    return sessions.map((s) => ({
      id: s.id,
      createdAt: s.createdAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      isCurrent: currentHash ? s.refreshTokenHash === currentHash : false,
    }));
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const active = await dbService.listActiveSessions(userId);
    const target = active.find((s) => s.id === sessionId);

    if (!target) {
      const error = new Error('Session not found or does not belong to you');
      (error as unknown as { statusCode: number; code: string }).statusCode = 404;
      (error as unknown as { statusCode: number; code: string }).code = 'SESSION_NOT_FOUND';
      throw error;
    }

    await dbService.revokeSession(sessionId);
  }

  async requestPasswordReset(email: string): Promise<{
    success: boolean;
    message: string;
    debugToken?: string;
  }> {
    const normalizedEmail = email.toLowerCase().trim();
    const user = await dbService.findUserByEmail(normalizedEmail);

    // Anti-enumeration defense: always return the same generic message even if user does not exist
    if (!user) {
      return {
        success: true,
        message: 'If an account with that email exists, password reset instructions have been sent.',
      };
    }

    const token = generateLifecycleToken();
    const tokenHash = hashLifecycleToken(token);
    const expiresAt = getPasswordResetExpiry();

    await dbService.createPasswordResetToken({
      userId: user.id,
      tokenHash,
      expiresAt,
    });

    if (env.NODE_ENV !== 'production') {
      console.log(`[MINDVAULT_AUTH_SIMULATED_EMAIL] Password reset link for ${user.email}: token=${token}`);
    }

    return {
      success: true,
      message: 'If an account with that email exists, password reset instructions have been sent.',
      debugToken: env.NODE_ENV !== 'production' ? token : undefined,
    };
  }

  async resetPassword(token: string, newPassword: string): Promise<{ success: boolean; message: string }> {
    const tokenHash = hashLifecycleToken(token);
    const record = await dbService.findPasswordResetToken(tokenHash);

    if (!record || record.usedAt !== null || record.expiresAt.getTime() <= Date.now()) {
      const error = new Error('Password reset token is invalid, expired, or has already been used');
      (error as unknown as { statusCode: number; code: string }).statusCode = 400;
      (error as unknown as { statusCode: number; code: string }).code = 'INVALID_OR_EXPIRED_TOKEN';
      throw error;
    }

    const newPasswordHash = await hashPassword(newPassword);
    await dbService.consumePasswordResetToken(record.id, record.userId, newPasswordHash);

    return {
      success: true,
      message: 'Your password has been successfully reset. Please log in with your new password.',
    };
  }

  async requestEmailVerification(params: {
    userId?: string;
    email?: string;
  }): Promise<{ success: boolean; message: string; debugToken?: string }> {
    let user = null;
    if (params.userId) {
      user = await dbService.findUserById(params.userId);
    } else if (params.email) {
      user = await dbService.findUserByEmail(params.email.toLowerCase().trim());
    }

    // Anti-enumeration defense
    if (!user) {
      return {
        success: true,
        message: 'If an account with that email exists, verification instructions have been sent.',
      };
    }

    if (user.emailVerified) {
      return {
        success: true,
        message: 'This email address is already verified.',
      };
    }

    const token = generateLifecycleToken();
    const tokenHash = hashLifecycleToken(token);
    const expiresAt = getEmailVerificationExpiry();

    await dbService.createEmailVerificationToken({
      userId: user.id,
      tokenHash,
      expiresAt,
    });

    if (env.NODE_ENV !== 'production') {
      console.log(`[MINDVAULT_AUTH_SIMULATED_EMAIL] Verification link for ${user.email}: token=${token}`);
    }

    return {
      success: true,
      message: 'Verification email has been sent. Please check your inbox.',
      debugToken: env.NODE_ENV !== 'production' ? token : undefined,
    };
  }

  async verifyEmail(token: string): Promise<{ success: boolean; message: string }> {
    const tokenHash = hashLifecycleToken(token);
    const record = await dbService.findEmailVerificationToken(tokenHash);

    if (!record || record.usedAt !== null || record.expiresAt.getTime() <= Date.now()) {
      const error = new Error('Email verification token is invalid, expired, or has already been used');
      (error as unknown as { statusCode: number; code: string }).statusCode = 400;
      (error as unknown as { statusCode: number; code: string }).code = 'INVALID_OR_EXPIRED_TOKEN';
      throw error;
    }

    await dbService.consumeEmailVerificationToken(record.id, record.userId);

    return {
      success: true,
      message: 'Your email address has been verified successfully.',
    };
  }

  async getEmailVerificationStatus(userId: string): Promise<EmailVerificationStatusDto> {
    const user = await dbService.findUserById(userId);
    if (!user) {
      const error = new Error('User not found');
      (error as unknown as { statusCode: number; code: string }).statusCode = 404;
      (error as unknown as { statusCode: number; code: string }).code = 'USER_NOT_FOUND';
      throw error;
    }

    return {
      email: user.email,
      isVerified: Boolean(user.emailVerified),
      verifiedAt: user.emailVerifiedAt ? user.emailVerifiedAt.toISOString() : null,
    };
  }

  async deleteAccount(userId: string, passwordConfirmation: string): Promise<void> {
    const user = await dbService.findUserById(userId);
    if (!user) {
      const error = new Error('User not found');
      (error as unknown as { statusCode: number; code: string }).statusCode = 404;
      (error as unknown as { statusCode: number; code: string }).code = 'USER_NOT_FOUND';
      throw error;
    }

    if (!user.passwordHash || !user.passwordHash.startsWith('$')) {
      const error = new Error(
        'This account uses Google Sign-In without a password. Use Forgot Password to set a password before deleting.',
      );
      (error as unknown as { statusCode: number; code: string }).statusCode = 401;
      (error as unknown as { statusCode: number; code: string }).code = 'PASSWORD_NOT_SET';
      throw error;
    }

    const isValid = await verifyPassword(passwordConfirmation, user.passwordHash);
    if (!isValid) {
      const error = new Error('Incorrect password confirmation. Account deletion rejected.');
      (error as unknown as { statusCode: number; code: string }).statusCode = 401;
      (error as unknown as { statusCode: number; code: string }).code = 'INVALID_CREDENTIALS';
      throw error;
    }

    await dbService.deleteUserAccount(userId);
  }

  /**
   * Authenticates or registers a user via a server-verified Google OIDC profile.
   * Uses Google's stable `sub` identifier as primary key, safely links verified emails,
   * and preserves workspace provisioning and rotating refresh sessions.
   */
  async authenticateWithGoogle(profile: GoogleUserProfile): Promise<{
    user: UserDto;
    accessToken: string;
    refreshToken: string;
    activeWorkspace?: WorkspaceDto;
  }> {
    if (!profile.emailVerified) {
      const error = new Error('Your Google account email address is not verified.');
      (error as unknown as { statusCode: number; code: string }).statusCode = 403;
      (error as unknown as { statusCode: number; code: string }).code = 'GOOGLE_EMAIL_UNVERIFIED';
      throw error;
    }

    const normalizedEmail = profile.email.toLowerCase().trim();
    let user = await dbService.findUserByGoogleSub(profile.sub);
    let activeWorkspace: WorkspaceDto | undefined;

    if (!user) {
      const existingByEmail = await dbService.findUserByEmail(normalizedEmail);
      if (existingByEmail) {
        if (existingByEmail.googleSub && existingByEmail.googleSub !== profile.sub) {
          const error = new Error('This email is already linked to a different Google account.');
          (error as unknown as { statusCode: number; code: string }).statusCode = 409;
          (error as unknown as { statusCode: number; code: string }).code = 'GOOGLE_ACCOUNT_CONFLICT';
          throw error;
        }
        user = await dbService.linkGoogleSub(existingByEmail.id, profile.sub);
      } else {
        const displayName =
          profile.name && profile.name.trim().length > 0
            ? profile.name.trim()
            : normalizedEmail.split('@')[0] || 'MindVault User';

        user = await dbService.createUser({
          name: displayName,
          email: normalizedEmail,
          passwordHash: '',
          googleSub: profile.sub,
          emailVerified: true,
          emailVerifiedAt: new Date(),
        });

        const baseSlug =
          displayName
            .toLowerCase()
            .replace(/[^a-z0-9]/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-|-$/g, '') || 'workspace';
        const uniqueSlug = `${baseSlug}-${Math.random().toString(36).slice(2, 7)}`;

        const { workspace, member } = await dbService.createWorkspace({
          name: `${displayName}'s Workspace`,
          slug: uniqueSlug,
          ownerId: user.id,
        });

        activeWorkspace = {
          id: workspace.id,
          name: workspace.name,
          slug: workspace.slug,
          createdAt: workspace.createdAt.toISOString(),
          updatedAt: workspace.updatedAt.toISOString(),
          role: member.role,
        };
      }
    }

    if (!activeWorkspace) {
      const workspaces = await dbService.findUserWorkspaces(user.id);
      if (workspaces.length > 0) {
        const firstWs = workspaces[0];
        activeWorkspace = {
          id: firstWs.id,
          name: firstWs.name,
          slug: firstWs.slug,
          createdAt: firstWs.createdAt.toISOString(),
          updatedAt: firstWs.updatedAt.toISOString(),
          role: firstWs.role,
        };
      }
    }

    const refreshToken = generateRefreshToken();
    const refreshTokenHash = hashRefreshToken(refreshToken);
    const expiresAt = getRefreshTokenExpiry();

    await dbService.createSession({
      userId: user.id,
      refreshTokenHash,
      expiresAt,
    });

    const userDto: UserDto = {
      id: user.id,
      name: user.name,
      email: user.email,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    };

    const accessToken = generateAccessToken(user);

    return {
      user: userDto,
      accessToken,
      refreshToken,
      activeWorkspace,
    };
  }
}

export const authService = new AuthService();
