import React, { useState } from 'react';
import { useTheme } from '../../context/ThemeContext';
import {
  Sun,
  Moon,
  Menu,
  X,
  ArrowRight,
  Sparkles,
} from 'lucide-react';

interface LandingNavbarProps {
  onNavigateToLogin: () => void;
  onNavigateToRegister: () => void;
}

export const LandingNavbar: React.FC<LandingNavbarProps> = ({
  onNavigateToLogin,
  onNavigateToRegister,
}) => {
  const { theme, toggleTheme } = useTheme();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  const handleScrollTo = (id: string) => {
    setIsMobileMenuOpen(false);
    const element = document.getElementById(id);
    if (element) {
      element.scrollIntoView({ behavior: 'smooth' });
    }
  };

  return (
    <nav className="sticky top-0 z-50 w-full bg-theme-bg/85 backdrop-blur-md border-b border-theme-border/70 transition-colors">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
        {/* Brand Logo */}
        <button
          type="button"
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          className="flex items-center gap-2.5 group focus:outline-none focus:ring-2 focus:ring-theme-accent rounded-lg"
          aria-label="MindVault Home"
        >
          <div className="w-8 h-8 rounded-lg bg-theme-accent/15 border border-theme-accent/25 flex items-center justify-center text-theme-accent font-serif font-bold text-sm group-hover:bg-theme-accent group-hover:text-white transition-all shadow-xs">
            MV
          </div>
          <div className="text-left">
            <span className="font-serif font-bold text-base text-theme-text tracking-tight block leading-none">
              MindVault
            </span>
            <span className="text-[10px] font-mono text-theme-text-muted leading-tight block">
              Knowledge OS
            </span>
          </div>
        </button>

        {/* Desktop Anchor Navigation */}
        <div className="hidden md:flex items-center gap-8">
          <button
            type="button"
            onClick={() => handleScrollTo('product')}
            className="text-xs font-medium text-theme-text-secondary hover:text-theme-text transition-colors"
          >
            Product
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('showcase')}
            className="text-xs font-medium text-theme-text-secondary hover:text-theme-text transition-colors flex items-center gap-1.5"
          >
            <Sparkles className="w-3 h-3 text-theme-accent" />
            <span>Interactive Demo</span>
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('features')}
            className="text-xs font-medium text-theme-text-secondary hover:text-theme-text transition-colors"
          >
            Architecture
          </button>
          <button
            type="button"
            onClick={() => handleScrollTo('how-it-works')}
            className="text-xs font-medium text-theme-text-secondary hover:text-theme-text transition-colors"
          >
            How It Works
          </button>
        </div>

        {/* Right Action CTAs */}
        <div className="hidden sm:flex items-center gap-3">
          {/* Theme Switcher Toggle */}
          <button
            type="button"
            onClick={toggleTheme}
            className="p-2 rounded-xl text-theme-text-muted hover:text-theme-text hover:bg-theme-surface-secondary border border-transparent hover:border-theme-border transition-colors"
            aria-label={`Switch to ${theme === 'cream' ? 'Dark Graphite' : 'Warm Cream'} theme`}
          >
            {theme === 'cream' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>

          {/* Sign In Button */}
          <button
            type="button"
            onClick={onNavigateToLogin}
            className="px-3.5 py-1.5 text-xs font-medium text-theme-text hover:bg-theme-surface-secondary rounded-xl border border-theme-border transition-colors"
          >
            Sign In
          </button>

          {/* Get Started Button */}
          <button
            type="button"
            onClick={onNavigateToRegister}
            className="px-4 py-1.5 text-xs font-medium text-white bg-theme-accent hover:opacity-90 rounded-xl transition-all shadow-xs flex items-center gap-1.5"
          >
            <span>Get Started</span>
            <ArrowRight className="w-3 h-3" />
          </button>
        </div>

        {/* Mobile Hamburger Button */}
        <div className="flex items-center gap-2 md:hidden">
          <button
            type="button"
            onClick={toggleTheme}
            className="p-2 rounded-lg text-theme-text-muted hover:text-theme-text"
            aria-label="Toggle theme"
          >
            {theme === 'cream' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            className="p-2 rounded-lg text-theme-text-muted hover:text-theme-text hover:bg-theme-surface-secondary"
            aria-label="Toggle menu"
            aria-expanded={isMobileMenuOpen}
          >
            {isMobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Drawer Menu */}
      {isMobileMenuOpen && (
        <div className="md:hidden border-b border-theme-border bg-theme-surface px-4 py-4 space-y-3 animate-in slide-in-from-top-2 duration-200">
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => handleScrollTo('product')}
              className="w-full text-left py-2 px-3 text-sm text-theme-text rounded-lg hover:bg-theme-surface-secondary"
            >
              Product
            </button>
            <button
              type="button"
              onClick={() => handleScrollTo('showcase')}
              className="w-full text-left py-2 px-3 text-sm text-theme-text rounded-lg hover:bg-theme-surface-secondary flex items-center gap-2"
            >
              <Sparkles className="w-3.5 h-3.5 text-theme-accent" />
              <span>Interactive Demo</span>
            </button>
            <button
              type="button"
              onClick={() => handleScrollTo('features')}
              className="w-full text-left py-2 px-3 text-sm text-theme-text rounded-lg hover:bg-theme-surface-secondary"
            >
              Architecture
            </button>
            <button
              type="button"
              onClick={() => handleScrollTo('how-it-works')}
              className="w-full text-left py-2 px-3 text-sm text-theme-text rounded-lg hover:bg-theme-surface-secondary"
            >
              How It Works
            </button>
          </div>

          <div className="pt-3 border-t border-theme-border flex flex-col gap-2">
            <button
              type="button"
              onClick={() => {
                setIsMobileMenuOpen(false);
                onNavigateToLogin();
              }}
              className="w-full py-2 text-center text-xs font-medium text-theme-text rounded-xl border border-theme-border hover:bg-theme-surface-secondary"
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setIsMobileMenuOpen(false);
                onNavigateToRegister();
              }}
              className="w-full py-2 text-center text-xs font-medium text-white bg-theme-accent rounded-xl hover:opacity-90"
            >
              Get Started Free
            </button>
          </div>
        </div>
      )}
    </nav>
  );
};
