import React, { useState, useEffect } from 'react';
import { Mail, CheckCircle2, AlertCircle, Loader2, ArrowLeft, Send } from 'lucide-react';

interface VerifyEmailViewProps {
  onBackToLogin: () => void;
  onBackToHome?: () => void;
  onContinueToApp?: () => void;
}

export const VerifyEmailView: React.FC<VerifyEmailViewProps> = ({
  onBackToLogin,
  onBackToHome,
  onContinueToApp,
}) => {
  const [token, setToken] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      return params.get('token') || null;
    }
    return null;
  });

  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Manual request state
  const [requestEmail, setRequestEmail] = useState('');
  const [isRequesting, setIsRequesting] = useState(false);
  const [requestSent, setRequestSent] = useState(false);

  useEffect(() => {
    if (!token) return;

    let mounted = true;
    async function performVerification() {
      setVerifying(true);
      setError(null);

      try {
        const res = await fetch('/api/auth/verify-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });

        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error?.message || 'Email verification failed');
        }

        if (mounted) {
          setVerified(true);
        }
      } catch (err) {
        if (mounted) {
          setError(err instanceof Error ? err.message : 'Invalid or expired verification link');
        }
      } finally {
        if (mounted) {
          setVerifying(false);
        }
      }
    }

    performVerification();
    return () => {
      mounted = false;
    };
  }, [token]);

  const handleRequestVerification = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsRequesting(true);

    try {
      const res = await fetch('/api/auth/verify-email/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: requestEmail.trim() }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Failed to request verification email');
      }

      setRequestSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An error occurred');
    } finally {
      setIsRequesting(false);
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
          Email Verification
        </h2>
        <p className="text-xs text-theme-text-muted mt-1.5">
          Verify your email address to secure your MindVault account
        </p>
      </div>

      {verifying && (
        <div className="py-8 flex flex-col items-center justify-center gap-3 text-center">
          <Loader2 className="w-6 h-6 animate-spin text-theme-accent" />
          <p className="text-sm font-medium text-theme-text">Verifying your email address...</p>
          <p className="text-xs text-theme-text-muted">Please wait a moment.</p>
        </div>
      )}

      {verified && (
        <div className="space-y-4">
          <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400 text-xs flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500 mt-0.5" />
            <div>
              <p className="font-medium text-sm">Email Address Verified!</p>
              <p className="mt-1 text-[11px] leading-relaxed text-theme-text-secondary">
                Your email address has been verified successfully. Your account is now in full standing.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onContinueToApp || onBackToLogin}
            className="w-full py-2.5 px-4 bg-theme-accent hover:opacity-90 text-white font-medium text-sm rounded-xl shadow-xs transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            <span>Proceed to MindVault</span>
          </button>
        </div>
      )}

      {!verifying && !verified && (
        <div className="space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-500" />
              <span>{error}</span>
            </div>
          )}

          {requestSent ? (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400 text-xs flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500 mt-0.5" />
                <div>
                  <p className="font-medium">Verification Link Sent</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-theme-text-secondary">
                    If an account with that email exists and requires verification, a link has been dispatched.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={onBackToLogin}
                className="w-full py-2 px-4 rounded-xl border border-theme-border text-xs text-theme-text hover:bg-theme-surface-secondary transition-colors"
              >
                Return to Sign In
              </button>
            </div>
          ) : (
            <form onSubmit={handleRequestVerification} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-theme-text mb-1.5">
                  Request New Verification Link
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-theme-text-muted absolute left-3 top-3" />
                  <input
                    type="email"
                    required
                    value={requestEmail}
                    onChange={(e) => setRequestEmail(e.target.value)}
                    placeholder="Enter your registered email"
                    className="w-full pl-9 pr-3 py-2 bg-theme-surface-secondary border border-theme-border rounded-xl text-sm text-theme-text placeholder-theme-text-muted focus:outline-none focus:border-theme-accent transition-colors"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={isRequesting || !requestEmail.trim()}
                className="w-full py-2.5 px-4 bg-theme-accent hover:opacity-90 text-white font-medium text-sm rounded-xl shadow-xs transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                {isRequesting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Dispatching Link...</span>
                  </>
                ) : (
                  <>
                    <Send className="w-3.5 h-3.5" />
                    <span>Send Verification Email</span>
                  </>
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
        </div>
      )}
    </div>
  );
};
