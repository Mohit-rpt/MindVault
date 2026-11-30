import React from "react";
import Navbar from "./Navbar";
import Hero from "./Hero";
import Features from "./Features";
import HowItWorks from "./HowItWorks";
import Footer from "./Footer";
import ProductShell from "../product/ProductShell";
import Reveal from "../Reveal";

export interface LandingPageProps {
  onNavigateToLogin: () => void;
  onNavigateToRegister: () => void;
}

export const LandingPage: React.FC<LandingPageProps> = ({
  onNavigateToLogin,
  onNavigateToRegister,
}) => {
  return (
    <div className="min-h-screen bg-cream text-ink selection:bg-gold-soft selection:text-ink">
      <Navbar
        onNavigateToLogin={onNavigateToLogin}
        onNavigateToRegister={onNavigateToRegister}
      />
      <main>
        <Hero onGetStarted={onNavigateToRegister} />

        <section id="product" className="relative scroll-mt-24 px-5 pb-24 pt-14 sm:px-8 sm:pt-20">
          <div id="showcase" className="relative mx-auto max-w-6xl">
            <div className="pointer-events-none absolute inset-x-0 top-24 h-72 rounded-[3rem] bg-gold-soft/40 blur-3xl" />
            <Reveal className="relative">
              <ProductShell mode="demo" className="h-[560px] sm:h-[620px]" />
            </Reveal>
          </div>
        </section>

        <Features />
        <HowItWorks
          onGetStarted={onNavigateToRegister}
          onSignIn={onNavigateToLogin}
        />
      </main>
      <Footer />
    </div>
  );
};

export default LandingPage;
