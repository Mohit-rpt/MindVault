import React, { useState } from 'react';
import { Eye, EyeOff, Lock, AlertCircle, Loader2 } from 'lucide-react';
import Logo from '../Logo';

export function readAuthErrorFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const authError = params.get('auth_error');
  if (authError && authError.trim().length > 0) {
    params.delete('auth_error');
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`;
    window.history.replaceState(null, '', nextUrl);
    return authError.trim();
  }
  return null;
}

interface AuthCardProps {
  title: string;
  subtitle: string;
  onBackToHome?: () => void;
  error?: string | null;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

export const AuthCard: React.FC<AuthCardProps> = ({
  title,
  subtitle,
  onBackToHome,
  error,
  children,
  footer,
}) => {
  return (
    <div className="w-full max-w-[420px] mx-auto p-7 sm:p-9 rounded-2xl bg-theme-surface border border-theme-border shadow-[0_12px_40px_-12px_rgba(23,24,22,0.08)]">
      <div className="mb-7 text-center">
        {onBackToHome ? (
          <button
            type="button"
            onClick={onBackToHome}
            className="inline-flex items-center justify-center rounded-full mx-auto mb-4 transition-transform hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-theme-accent focus-visible:ring-offset-2 focus-visible:ring-offset-theme-surface cursor-pointer"
            title="Return to Home"
            aria-label="MindVault Home"
          >
            <Logo size={42} />
          </button>
        ) : (
          <div className="inline-flex items-center justify-center mx-auto mb-4">
            <Logo size={42} />
          </div>
        )}
        <h2 className="text-[26px] leading-tight font-semibold text-theme-text tracking-tight font-serif">
          {title}
        </h2>
        <p className="text-[13px] text-theme-text-secondary mt-1.5 leading-relaxed">{subtitle}</p>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-5 p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 shrink-0 text-rose-500 mt-0.5" />
          <span className="leading-relaxed">{error}</span>
        </div>
      )}

      {children}

      {footer && (
        <div className="mt-6 pt-5 border-t border-theme-border/60 text-center text-xs text-theme-text-muted space-y-2.5">
          {footer}
        </div>
      )}
    </div>
  );
};

interface PasswordInputProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  minLength?: number;
  autoComplete?: string;
  disabled?: boolean;
}

export const PasswordInput: React.FC<PasswordInputProps> = ({
  id,
  value,
  onChange,
  placeholder = '••••••••',
  required = true,
  minLength,
  autoComplete,
  disabled = false,
}) => {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative">
      <Lock className="w-4 h-4 text-theme-text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
      <input
        id={id}
        type={visible ? 'text' : 'password'}
        required={required}
        minLength={minLength}
        autoComplete={autoComplete}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full pl-10 pr-10 py-2.5 bg-theme-surface-secondary/80 border border-theme-border rounded-xl text-sm text-theme-text placeholder-theme-text-muted focus:outline-none focus:bg-theme-surface focus:border-theme-accent focus:ring-2 focus:ring-theme-accent/15 transition-all disabled:opacity-60"
      />
      <button
        type="button"
        onClick={() => setVisible((prev) => !prev)}
        disabled={disabled}
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-theme-text-muted hover:text-theme-text hover:bg-theme-surface-hover/70 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-theme-accent disabled:opacity-50"
      >
        {visible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
      </button>
    </div>
  );
};

interface GoogleAuthButtonProps {
  mode: 'login' | 'register';
  disabled?: boolean;
}

export const GoogleAuthButton: React.FC<GoogleAuthButtonProps> = ({
  mode,
  disabled = false,
}) => {
  const [isRedirecting, setIsRedirecting] = useState(false);

  const handleGoogleContinue = () => {
    if (disabled || isRedirecting) return;
    setIsRedirecting(true);
    window.location.assign(`/api/auth/google/start?mode=${mode}`);
  };

  return (
    <div className="mt-5">
      <div className="relative flex items-center justify-center my-4">
        <div className="w-full border-t border-theme-border/80" />
        <span className="px-3 bg-theme-surface text-[10px] font-medium tracking-[0.12em] uppercase text-theme-text-muted whitespace-nowrap">
          Or continue with
        </span>
        <div className="w-full border-t border-theme-border/80" />
      </div>

      <button
        type="button"
        onClick={handleGoogleContinue}
        disabled={disabled || isRedirecting}
        className="w-full py-2.5 px-4 rounded-xl border border-theme-border bg-white dark:bg-theme-surface-secondary text-[#171816] dark:text-theme-text hover:bg-[#FAF9F6] dark:hover:bg-theme-surface-hover font-medium text-sm shadow-subtle transition-all flex items-center justify-center gap-2.5 disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-theme-accent"
      >
        {isRedirecting ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin text-theme-text-muted" />
            <span>Connecting to Google...</span>
          </>
        ) : (
          <>
            <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
              />
              <path
                fill="#FBBC05"
                d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
              />
              <path
                fill="#EA4335"
                d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
              />
            </svg>
            <span>Continue with Google</span>
          </>
        )}
      </button>
    </div>
  );
};
