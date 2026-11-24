import React from 'react';
import { Github, ExternalLink } from 'lucide-react';

interface LandingFooterProps {
  onNavigateToLogin: () => void;
  onNavigateToRegister: () => void;
}

export const LandingFooter: React.FC<LandingFooterProps> = ({
  onNavigateToLogin,
  onNavigateToRegister,
}) => {
  const handleScrollTo = (id: string) => {
    const element = document.getElementById(id);
    if (element) {
      element.scrollIntoView({ behavior: 'smooth' });
    }
  };

  return (
    <footer className="border-t border-theme-border bg-theme-surface/30 text-theme-text-secondary py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-7xl mx-auto flex flex-col md:flex-row items-center justify-between gap-6">
        {/* Brand Block */}
        <div className="flex items-center gap-3">
          <div className="w-7 h-7 rounded-lg bg-theme-accent/15 border border-theme-accent/25 flex items-center justify-center text-theme-accent font-serif font-bold text-xs">
            MV
          </div>
          <div>
            <div className="text-sm font-semibold text-theme-text font-serif">MindVault</div>
            <div className="text-[11px] text-theme-text-muted font-mono">
              Evidence-Grounded AI Knowledge Operating System
            </div>
          </div>
        </div>

        {/* Navigation Anchors */}
        <div className="flex items-center gap-6 text-xs font-mono">
          <button
            type="button"
            onClick={() => handleScrollTo('product')}
            className="hover:text-theme-text transition-colors"
          >
            Product
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('showcase')}
            className="hover:text-theme-text transition-colors"
          >
            Showcase
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('features')}
            className="hover:text-theme-text transition-colors"
          >
            Architecture
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('how-it-works')}
            className="hover:text-theme-text transition-colors"
          >
            How It Works
          </button>
          <button
            type="button"
            onClick={onNavigateToLogin}
            className="hover:text-theme-text transition-colors"
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={onNavigateToRegister}
            className="text-theme-accent hover:underline font-medium"
          >
            Get Started
          </button>
        </div>

        {/* External Links & Copyright */}
        <div className="flex items-center gap-4 text-xs font-mono text-theme-text-muted">
          <a
            href="https://github.com/mohitmishra786/mindvault"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1.5 hover:text-theme-text transition-colors"
          >
            <Github className="w-3.5 h-3.5" />
            <span>GitHub</span>
            <ExternalLink className="w-2.5 h-2.5" />
          </a>
          <span>•</span>
          <span>© 2026 MindVault</span>
        </div>
      </div>
    </footer>
  );
};
