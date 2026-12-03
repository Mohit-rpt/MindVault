import React, { useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { Mail, User, Loader2 } from 'lucide-react';
import {
  AuthCard,
  GoogleAuthButton,
  PasswordInput,
  readAuthErrorFromUrl,
} from './AuthShell';

interface RegisterFormProps {
  onSwitchToLogin: () => void;
  onBackToHome?: () => void;
}

export const RegisterForm: React.FC<RegisterFormProps> = ({ onSwitchToLogin, onBackToHome }) => {
  const { register } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(() => readAuthErrorFromUrl());
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }

    if (password.length < 8) {
      setError('Password must be at least 8 characters long');
      return;
    }

    setIsSubmitting(true);

    try {
      await register({ name, email, password });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthCard
      title="Create your Account"
      subtitle="Start your personal knowledge workspace"
      onBackToHome={onBackToHome}
      error={error}
      footer={
        <>
          <div>
            Already have an account?{' '}
            <button
              type="button"
              onClick={onSwitchToLogin}
              className="text-theme-text hover:underline font-medium"
            >
              Sign in
            </button>
          </div>

          {onBackToHome && (
            <div>
              <button
                type="button"
                onClick={onBackToHome}
                className="text-theme-text-muted hover:text-theme-text transition-colors"
              >
                ← Back to Home
              </button>
            </div>
          )}
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="register-name" className="block text-xs font-medium text-theme-text mb-1.5">
            Full Name
          </label>
          <div className="relative">
            <User className="w-4 h-4 text-theme-text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="register-name"
              type="text"
              required
              autoComplete="name"
              disabled={isSubmitting}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ada Lovelace"
              className="w-full pl-10 pr-3.5 py-2.5 bg-theme-surface-secondary/80 border border-theme-border rounded-xl text-sm text-theme-text placeholder-theme-text-muted focus:outline-none focus:bg-theme-surface focus:border-theme-accent focus:ring-2 focus:ring-theme-accent/15 transition-all disabled:opacity-60"
            />
          </div>
        </div>

        <div>
          <label htmlFor="register-email" className="block text-xs font-medium text-theme-text mb-1.5">
            Email Address
          </label>
          <div className="relative">
            <Mail className="w-4 h-4 text-theme-text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="register-email"
              type="email"
              required
              autoComplete="email"
              disabled={isSubmitting}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="ada@example.com"
              className="w-full pl-10 pr-3.5 py-2.5 bg-theme-surface-secondary/80 border border-theme-border rounded-xl text-sm text-theme-text placeholder-theme-text-muted focus:outline-none focus:bg-theme-surface focus:border-theme-accent focus:ring-2 focus:ring-theme-accent/15 transition-all disabled:opacity-60"
            />
          </div>
        </div>

        <div>
          <label htmlFor="register-password" className="block text-xs font-medium text-theme-text mb-1.5">
            Password <span className="text-theme-text-muted font-normal">(min 8 characters)</span>
          </label>
          <PasswordInput
            id="register-password"
            value={password}
            onChange={setPassword}
            minLength={8}
            autoComplete="new-password"
            disabled={isSubmitting}
          />
        </div>

        <div>
          <label
            htmlFor="register-confirm-password"
            className="block text-xs font-medium text-theme-text mb-1.5"
          >
            Confirm Password
          </label>
          <PasswordInput
            id="register-confirm-password"
            value={confirmPassword}
            onChange={setConfirmPassword}
            minLength={8}
            autoComplete="new-password"
            disabled={isSubmitting}
          />
        </div>

        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full py-2.5 px-4 bg-[#171816] hover:bg-[#2a2b28] dark:bg-theme-accent dark:hover:opacity-90 text-[#F7F5F0] font-medium text-sm rounded-xl shadow-subtle transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-theme-accent"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Creating account &amp; workspace...</span>
            </>
          ) : (
            'Get Started'
          )}
        </button>
      </form>

      <GoogleAuthButton mode="register" disabled={isSubmitting} />
    </AuthCard>
  );
};
