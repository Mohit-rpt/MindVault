import React, { useState } from 'react';
import { CheckCircle2, Loader2, ArrowLeft, KeyRound } from 'lucide-react';
import { AuthCard, PasswordInput } from './AuthShell';

interface ResetPasswordFormProps {
  token?: string;
  onSuccess: () => void;
  onBackToLogin: () => void;
  onBackToHome?: () => void;
}

export const ResetPasswordForm: React.FC<ResetPasswordFormProps> = ({
  token: initialToken,
  onSuccess,
  onBackToLogin,
  onBackToHome,
}) => {
  const [token, setToken] = useState(() => {
    if (initialToken) return initialToken;
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      return params.get('token') || '';
    }
    return '';
  });

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!token.trim()) {
      setError('Reset token is missing. Please check your reset link or request a new one.');
      return;
    }

    if (newPassword.length < 8) {
      setError('Password must be at least 8 characters long');
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }

    setIsSubmitting(true);

    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: token.trim(),
          newPassword,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Failed to reset password');
      }

      setIsSuccess(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An unexpected error occurred');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthCard
      title="Set New Password"
      subtitle="Enter and confirm your new secure password below"
      onBackToHome={onBackToHome}
      error={error}
    >
      {isSuccess ? (
        <div className="space-y-4">
          <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400 text-xs flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500 mt-0.5" />
            <div>
              <p className="font-medium">Password Updated Successfully</p>
              <p className="mt-1 text-[11px] leading-relaxed text-theme-text-secondary">
                All existing sessions have been terminated for security. You can now sign in with your new password.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onSuccess}
            className="w-full py-2.5 px-4 bg-[#171816] hover:bg-[#2a2b28] dark:bg-theme-accent dark:hover:opacity-90 text-[#F7F5F0] font-medium text-sm rounded-xl shadow-subtle transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            <KeyRound className="w-4 h-4" />
            <span>Sign In Now</span>
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {!initialToken && (
            <div>
              <label htmlFor="reset-token" className="block text-xs font-medium text-theme-text mb-1.5">
                Reset Token
              </label>
              <input
                id="reset-token"
                type="text"
                required
                disabled={isSubmitting}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Paste reset token here"
                className="w-full px-3.5 py-2.5 bg-theme-surface-secondary/80 border border-theme-border rounded-xl text-xs font-mono text-theme-text placeholder-theme-text-muted focus:outline-none focus:bg-theme-surface focus:border-theme-accent focus:ring-2 focus:ring-theme-accent/15 transition-all"
              />
            </div>
          )}

          <div>
            <label htmlFor="reset-new-password" className="block text-xs font-medium text-theme-text mb-1.5">
              New Password
            </label>
            <PasswordInput
              id="reset-new-password"
              value={newPassword}
              onChange={setNewPassword}
              minLength={8}
              placeholder="At least 8 characters"
              autoComplete="new-password"
              disabled={isSubmitting}
            />
          </div>

          <div>
            <label
              htmlFor="reset-confirm-password"
              className="block text-xs font-medium text-theme-text mb-1.5"
            >
              Confirm New Password
            </label>
            <PasswordInput
              id="reset-confirm-password"
              value={confirmPassword}
              onChange={setConfirmPassword}
              minLength={8}
              placeholder="Re-enter new password"
              autoComplete="new-password"
              disabled={isSubmitting}
            />
          </div>

          <button
            type="submit"
            disabled={isSubmitting || !token.trim() || newPassword.length < 8}
            className="w-full py-2.5 px-4 bg-[#171816] hover:bg-[#2a2b28] dark:bg-theme-accent dark:hover:opacity-90 text-[#F7F5F0] font-medium text-sm rounded-xl shadow-subtle transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Updating Password...</span>
              </>
            ) : (
              'Reset Password'
            )}
          </button>

          <div className="pt-2 text-center">
            <button
              type="button"
              onClick={onBackToLogin}
              className="text-xs text-theme-text-muted hover:text-theme-text transition-colors inline-flex items-center gap-1.5"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Cancel and Return to Sign In</span>
            </button>
          </div>
        </form>
      )}
    </AuthCard>
  );
};
