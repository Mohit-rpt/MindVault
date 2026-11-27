import React, { useState } from 'react';
import { Lock, AlertCircle, CheckCircle2, Loader2, ArrowLeft, KeyRound } from 'lucide-react';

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
    <div className="w-full max-w-md mx-auto p-8 rounded-2xl bg-theme-surface border border-theme-border shadow-xl backdrop-blur-sm">
      <div className="mb-6 text-center">
        {onBackToHome ? (
          <button
            type="button"
            onClick={onBackToHome}
            className="w-10 h-10 rounded-xl bg-theme-accent/10 border border-theme-accent/20 flex items-center justify-center text-theme-accent mx-auto mb-3 font-serif font-bold text-lg hover:bg-theme-accent hover:text-white transition-all shadow-xs cursor-pointer"
            title="Return to Home"
          >
            MV
          </button>
        ) : (
          <div className="w-10 h-10 rounded-xl bg-theme-accent/10 border border-theme-accent/20 flex items-center justify-center text-theme-accent mx-auto mb-3 font-serif font-bold text-lg">
            MV
          </div>
        )}
        <h2 className="text-2xl font-bold text-theme-text tracking-tight font-serif">
          Set New Password
        </h2>
        <p className="text-xs text-theme-text-muted mt-1.5">
          Enter and confirm your new secure password below
        </p>
      </div>

      {error && (
        <div className="mb-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-rose-500" />
          <span>{error}</span>
        </div>
      )}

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
            className="w-full py-2.5 px-4 bg-theme-accent hover:opacity-90 text-white font-medium text-sm rounded-xl shadow-xs transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            <KeyRound className="w-4 h-4" />
            <span>Sign In Now</span>
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {!initialToken && (
            <div>
              <label className="block text-xs font-medium text-theme-text mb-1.5">
                Reset Token
              </label>
              <input
                type="text"
                required
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Paste reset token here"
                className="w-full px-3 py-2 bg-theme-surface-secondary border border-theme-border rounded-xl text-xs font-mono text-theme-text placeholder-theme-text-muted focus:outline-none focus:border-theme-accent transition-colors"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-theme-text mb-1.5">
              New Password
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-theme-text-muted absolute left-3 top-3" />
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="At least 8 characters"
                className="w-full pl-9 pr-3 py-2 bg-theme-surface-secondary border border-theme-border rounded-xl text-sm text-theme-text placeholder-theme-text-muted focus:outline-none focus:border-theme-accent transition-colors"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-theme-text mb-1.5">
              Confirm New Password
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-theme-text-muted absolute left-3 top-3" />
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter new password"
                className="w-full pl-9 pr-3 py-2 bg-theme-surface-secondary border border-theme-border rounded-xl text-sm text-theme-text placeholder-theme-text-muted focus:outline-none focus:border-theme-accent transition-colors"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={isSubmitting || !token.trim() || newPassword.length < 8}
            className="w-full py-2.5 px-4 bg-theme-accent hover:opacity-90 text-white font-medium text-sm rounded-xl shadow-xs transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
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
    </div>
  );
};
