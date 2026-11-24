import React from 'react';
import { LandingNavbar } from './LandingNavbar';
import { LandingHero } from './LandingHero';
import { ProductShowcase } from './showcase/ProductShowcase';
import { FeatureGrid } from './FeatureGrid';
import { HowItWorks } from './HowItWorks';
import { LandingCTA } from './LandingCTA';
import { LandingFooter } from './LandingFooter';

interface LandingPageProps {
  onNavigateToLogin: () => void;
  onNavigateToRegister: () => void;
}

export const LandingPage: React.FC<LandingPageProps> = ({
  onNavigateToLogin,
  onNavigateToRegister,
}) => {
  const handleExploreDemo = () => {
    const el = document.getElementById('showcase');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth' });
    }
  };

  return (
    <div className="min-h-screen bg-theme-bg text-theme-text selection:bg-theme-accent/25 selection:text-theme-text flex flex-col transition-colors">
      {/* Sticky Public Navigation Bar */}
      <LandingNavbar
        onNavigateToLogin={onNavigateToLogin}
        onNavigateToRegister={onNavigateToRegister}
      />

      {/* Main Content Flow */}
      <main className="flex-1">
        {/* Section 1: Hero */}
        <div id="product">
          <LandingHero
            onGetStarted={onNavigateToRegister}
            onExploreDemo={handleExploreDemo}
          />
        </div>

        {/* Section 2: Interactive Product Showcase */}
        <section id="showcase" className="py-12 sm:py-16 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
          <div className="text-center max-w-2xl mx-auto mb-8 space-y-2">
            <span className="text-xs font-mono uppercase tracking-wider text-theme-accent bg-theme-accent/10 px-3 py-1 rounded-full border border-theme-accent/20">
              Interactive Product Demo
            </span>
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-theme-text font-serif">
              Experience MindVault in Action
            </h2>
            <p className="text-xs sm:text-sm text-theme-text-secondary">
              Test multi-turn reasoning, inspect verifiable chunk citations, and navigate the
              architectural knowledge graph in real time.
            </p>
          </div>

          <ProductShowcase />
        </section>

        {/* Section 3: Feature Grid */}
        <FeatureGrid />

        {/* Section 4: How It Works */}
        <HowItWorks />

        {/* Section 5: Bottom Conversion CTA */}
        <LandingCTA
          onGetStarted={onNavigateToRegister}
          onSignIn={onNavigateToLogin}
        />
      </main>

      {/* Restrained Public Footer */}
      <LandingFooter
        onNavigateToLogin={onNavigateToLogin}
        onNavigateToRegister={onNavigateToRegister}
      />
    </div>
  );
};
