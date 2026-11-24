import React from 'react';
import {
  ArrowRight,
  Sparkles,
  ShieldCheck,
  Cpu,
  Layers,
  Network,
} from 'lucide-react';

interface LandingHeroProps {
  onGetStarted: () => void;
  onExploreDemo: () => void;
}

export const LandingHero: React.FC<LandingHeroProps> = ({ onGetStarted, onExploreDemo }) => {
  return (
    <section className="relative pt-12 pb-16 sm:pt-20 sm:pb-24 px-4 sm:px-6 lg:px-8 max-w-5xl mx-auto text-center space-y-8">
      {/* Eyebrow Pill */}
      <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-theme-accent/15 border border-theme-accent/30 text-theme-accent text-xs font-mono font-medium shadow-xs">
        <span className="w-1.5 h-1.5 rounded-full bg-theme-accent animate-pulse" />
        <span>YOUR KNOWLEDGE. CONNECTED.</span>
      </div>

      {/* Hero Headline */}
      <div className="space-y-3">
        <h1 className="text-4xl sm:text-6xl lg:text-7xl font-bold tracking-tight text-theme-text font-serif leading-[1.1]">
          Everything you know.
          <br />
          <span className="text-theme-accent font-serif italic font-normal">
            One place to think deeper.
          </span>
        </h1>

        <p className="max-w-2xl mx-auto text-sm sm:text-base text-theme-text-secondary leading-relaxed pt-2">
          Bring your research papers, engineering documentation, and complex notes together.
          Ask questions with multi-hop GraphRAG reasoning, inspect verbatim chunk citations,
          and explore your ideas in a verifiable, zero-leakage knowledge workspace.
        </p>
      </div>

      {/* Action CTAs */}
      <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
        <button
          type="button"
          onClick={onGetStarted}
          className="w-full sm:w-auto px-6 py-3 rounded-xl bg-theme-accent hover:opacity-90 text-white font-medium text-sm transition-all shadow-xs flex items-center justify-center gap-2"
        >
          <span>Get Started Free</span>
          <ArrowRight className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onExploreDemo}
          className="w-full sm:w-auto px-6 py-3 rounded-xl bg-theme-surface hover:bg-theme-surface-secondary text-theme-text border border-theme-border font-medium text-sm transition-all flex items-center justify-center gap-2"
        >
          <Sparkles className="w-4 h-4 text-theme-accent" />
          <span>Explore Interactive Demo</span>
        </button>
      </div>

      {/* Architectural Value Proofs */}
      <div className="pt-8 border-t border-theme-border/60 grid grid-cols-2 sm:grid-cols-4 gap-4 text-left">
        <div className="p-3 rounded-xl bg-theme-surface/50 border border-theme-border/50 space-y-1">
          <div className="flex items-center gap-1.5 text-xs font-mono text-theme-accent">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Zero-Leakage</span>
          </div>
          <div className="text-xs text-theme-text font-medium">Tenant Isolated</div>
          <div className="text-[11px] text-theme-text-muted">PostgreSQL composite index filters</div>
        </div>

        <div className="p-3 rounded-xl bg-theme-surface/50 border border-theme-border/50 space-y-1">
          <div className="flex items-center gap-1.5 text-xs font-mono text-theme-accent">
            <Layers className="w-3.5 h-3.5" />
            <span>Hybrid Search</span>
          </div>
          <div className="text-xs text-theme-text font-medium">RRF Fusion (k=60)</div>
          <div className="text-[11px] text-theme-text-muted">768-dim vectors + full-text search</div>
        </div>

        <div className="p-3 rounded-xl bg-theme-surface/50 border border-theme-border/50 space-y-1">
          <div className="flex items-center gap-1.5 text-xs font-mono text-theme-accent">
            <Network className="w-3.5 h-3.5" />
            <span>GraphRAG</span>
          </div>
          <div className="text-xs text-theme-text font-medium">Multi-Hop Reasoning</div>
          <div className="text-[11px] text-theme-text-muted">Entity resolution & edge paths</div>
        </div>

        <div className="p-3 rounded-xl bg-theme-surface/50 border border-theme-border/50 space-y-1">
          <div className="flex items-center gap-1.5 text-xs font-mono text-theme-accent">
            <Cpu className="w-3.5 h-3.5" />
            <span>Grounded Citations</span>
          </div>
          <div className="text-xs text-theme-text font-medium">Verifiable Sources</div>
          <div className="text-[11px] text-theme-text-muted">Every sentence backed by chunks</div>
        </div>
      </div>
    </section>
  );
};
