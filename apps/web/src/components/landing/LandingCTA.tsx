import React from 'react';
import { ArrowRight, ShieldCheck, Sparkles } from 'lucide-react';

interface LandingCTAProps {
  onGetStarted: () => void;
  onSignIn: () => void;
}

export const LandingCTA: React.FC<LandingCTAProps> = ({ onGetStarted, onSignIn }) => {
  return (
    <section className="py-16 sm:py-20 px-4 sm:px-6 lg:px-8 max-w-5xl mx-auto">
      <div className="rounded-3xl bg-theme-surface border border-theme-border/80 p-8 sm:p-12 text-center space-y-6 shadow-composer relative overflow-hidden">
        {/* Subtle Background Glow */}
        <div
          className="absolute -top-24 -left-24 w-72 h-72 rounded-full bg-theme-accent/10 blur-3xl pointer-events-none"
          aria-hidden="true"
        />
        <div
          className="absolute -bottom-24 -right-24 w-72 h-72 rounded-full bg-theme-accent/10 blur-3xl pointer-events-none"
          aria-hidden="true"
        />

        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-theme-accent/15 border border-theme-accent/30 text-theme-accent text-xs font-mono font-medium">
          <Sparkles className="w-3.5 h-3.5" />
          <span>START THINKING DEEPER TODAY</span>
        </div>

        <div className="space-y-3 max-w-2xl mx-auto">
          <h2 className="text-3xl sm:text-5xl font-bold tracking-tight text-theme-text font-serif">
            Build your personal knowledge workspace.
          </h2>
          <p className="text-sm sm:text-base text-theme-text-secondary leading-relaxed">
            Bring clarity to your documents, connect your ideas, and experience verifiable AI
            grounded in your own truth.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={onGetStarted}
            className="w-full sm:w-auto px-7 py-3 rounded-xl bg-theme-accent hover:opacity-90 text-white font-medium text-sm transition-all shadow-xs flex items-center justify-center gap-2"
          >
            <span>Get Started Free</span>
            <ArrowRight className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onSignIn}
            className="w-full sm:w-auto px-7 py-3 rounded-xl bg-theme-surface-secondary hover:bg-theme-surface-hover text-theme-text border border-theme-border font-medium text-sm transition-all flex items-center justify-center gap-2"
          >
            <span>Sign In to Vault</span>
          </button>
        </div>

        <div className="pt-4 flex items-center justify-center gap-6 text-xs text-theme-text-muted font-mono flex-wrap">
          <span className="flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-theme-accent" />
            Zero-Leakage Multi-Tenancy
          </span>
          <span>•</span>
          <span>PostgreSQL & pgvector</span>
          <span>•</span>
          <span>MIT License</span>
        </div>
      </div>
    </section>
  );
};
