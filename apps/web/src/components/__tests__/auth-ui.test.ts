import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import Logo from '../Logo';
import { PasswordInput } from '../auth/AuthShell';
import { LoginForm } from '../auth/LoginForm';
import { RegisterForm } from '../auth/RegisterForm';
import { ForgotPasswordForm } from '../auth/ForgotPasswordForm';
import { ResetPasswordForm } from '../auth/ResetPasswordForm';
import { VerifyEmailView } from '../auth/VerifyEmailView';

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    login: vi.fn(),
    register: vi.fn(),
  }),
}));

describe('Premium Authentication UI & Branding', () => {
  it('replaces MV placeholder with landing-page circular brain Logo across all auth views', () => {
    const logoHtml = renderToStaticMarkup(React.createElement(Logo, { size: 42 }));
    expect(logoHtml).toContain('rounded-full bg-ink');
    expect(logoHtml).toContain('lucide-brain');
    expect(logoHtml).toContain('text-cream');

    const views = [
      React.createElement(LoginForm, {
        onSwitchToRegister: vi.fn(),
        onForgotPassword: vi.fn(),
        onBackToHome: vi.fn(),
      }),
      React.createElement(RegisterForm, {
        onSwitchToLogin: vi.fn(),
        onBackToHome: vi.fn(),
      }),
      React.createElement(ForgotPasswordForm, {
        onBackToLogin: vi.fn(),
        onBackToHome: vi.fn(),
      }),
      React.createElement(ResetPasswordForm, {
        token: 'tok_123',
        onSuccess: vi.fn(),
        onBackToLogin: vi.fn(),
        onBackToHome: vi.fn(),
      }),
      React.createElement(VerifyEmailView, {
        onBackToLogin: vi.fn(),
        onBackToHome: vi.fn(),
      }),
    ];

    for (const view of views) {
      const html = renderToStaticMarkup(view);
      expect(html).toContain('rounded-full bg-ink');
      expect(html).toContain('lucide-brain');
      expect(html).not.toContain('>MV<');
    }
  });

  it('renders Continue with Google button and Or continue with divider on Login and Register', () => {
    const loginHtml = renderToStaticMarkup(
      React.createElement(LoginForm, { onSwitchToRegister: vi.fn() }),
    );
    expect(loginHtml).toContain('Continue with Google');
    expect(loginHtml).toContain('Or continue with');

    const registerHtml = renderToStaticMarkup(
      React.createElement(RegisterForm, { onSwitchToLogin: vi.fn() }),
    );
    expect(registerHtml).toContain('Continue with Google');
    expect(registerHtml).toContain('Or continue with');
  });

  it('renders accessible PasswordInput with Eye toggle, non-submit button type, and preserves value', () => {
    const html = renderToStaticMarkup(
      React.createElement(PasswordInput, {
        id: 'test-pw',
        value: 'SuperSecret123!',
        onChange: vi.fn(),
      }),
    );

    expect(html).toContain('type="password"');
    expect(html).toContain('value="SuperSecret123!"');
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-label="Show password"');
    expect(html).toContain('lucide-eye');

    const resetHtml = renderToStaticMarkup(
      React.createElement(ResetPasswordForm, {
        token: 'tok_123',
        onSuccess: vi.fn(),
        onBackToLogin: vi.fn(),
      }),
    );
    expect(resetHtml.match(/aria-label="Show password"/g)?.length).toBe(2);
  });
});
