import React, { useState } from 'react';
import { Mail, CheckCircle2, Loader2, ArrowLeft } from 'lucide-react';
import { AuthCard } from './AuthShell';

interface ForgotPasswordFormProps {
  onBackToLogin: () => void;
  onBackToHome?: () => void;
}

export const ForgotPasswordForm: React.FC<ForgotPasswordFormProps> = ({
  onBackToLogin,
  onBackToHome,
}) => {
  const [email, setEmail] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);

    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Failed to submit password reset request');
      }

      setSubmitted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An unexpected error occurred');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthCard
      title="Reset Your Password"
      subtitle="Enter your registered email address and we'll send you instructions to reset your password."
      onBackToHome={onBackToHome}
      error={error}
    >
      {submitted ? (
        <div className="space-y-4">
          <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400 text-xs flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500 mt-0.5" />
            <div>
              <p className="font-medium">Instructions Sent</p>
              <p className="mt-1 text-[11px] leading-relaxed text-theme-text-secondary">
                If an account with <span className="font-semibold text-theme-text">{email}</span> exists,
                a password reset link has been dispatched. Please check your inbox and spam folder.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onBackToLogin}
            className="w-full py-2.5 px-4 bg-[#171816] hover:bg-[#2a2b28] dark:bg-theme-accent dark:hover:opacity-90 text-[#F7F5F0] font-medium text-sm rounded-xl shadow-subtle transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Return to Sign In</span>
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="forgot-email" className="block text-xs font-medium text-theme-text mb-1.5">
              Email Address
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-theme-text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="forgot-email"
                type="email"
                required
                autoComplete="email"
                disabled={isSubmitting}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full pl-10 pr-3.5 py-2.5 bg-theme-surface-secondary/80 border border-theme-border rounded-xl text-sm text-theme-text placeholder-theme-text-muted focus:outline-none focus:bg-theme-surface focus:border-theme-accent focus:ring-2 focus:ring-theme-accent/15 transition-all disabled:opacity-60"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={isSubmitting || !email.trim()}
            className="w-full py-2.5 px-4 bg-[#171816] hover:bg-[#2a2b28] dark:bg-theme-accent dark:hover:opacity-90 text-[#F7F5F0] font-medium text-sm rounded-xl shadow-subtle transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Sending Instructions...</span>
              </>
            ) : (
              'Send Reset Instructions'
            )}
          </button>

          <div className="pt-2 text-center">
            <button
              type="button"
              onClick={onBackToLogin}
              className="text-xs text-theme-text-muted hover:text-theme-text transition-colors inline-flex items-center gap-1.5"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Sign In</span>
            </button>
          </div>
        </form>
      )}
    </AuthCard>
  );
};
