import { ArrowRight, Play } from "lucide-react";
import Reveal from "../Reveal";
import KnowledgeField from "./KnowledgeField";

export interface HeroProps {
  onGetStarted?: () => void;
}

export default function Hero({ onGetStarted }: HeroProps) {
  return (
    <section className="relative overflow-hidden bg-[#F7F5F0] pt-28 sm:pt-28 lg:pt-28 pb-6 sm:pb-8 lg:pb-10">
      <div className="pointer-events-none absolute -top-44 right-[-10%] h-[560px] w-[560px] rounded-full bg-gold-soft/40 blur-3xl" />
      <div className="pointer-events-none absolute left-[-15%] top-48 h-[420px] w-[420px] rounded-full bg-cream-deep/60 blur-3xl" />

      <div className="relative mx-auto max-w-7xl px-5 sm:px-8">
        <div className="grid grid-cols-1 items-center gap-8 lg:grid-cols-[0.95fr_1.05fr] lg:gap-8 xl:gap-12">
          <div className="min-w-0">
            <Reveal>
              <span className="inline-flex items-center gap-2 rounded-full border border-line bg-parchment px-3.5 py-1.5 text-[10.5px] font-semibold uppercase tracking-[0.18em] text-ink-soft shadow-sm">
                <span className="h-1.5 w-1.5 rounded-full bg-gold" />
                Your knowledge. Connected.
              </span>
            </Reveal>
            <Reveal delay={90}>
              <h1 className="mt-4 sm:mt-5 font-display text-[clamp(2.35rem,6vw,3.6rem)] xl:text-[4.6rem] text-balance leading-[1.02] tracking-[-0.01em] text-ink">
                Everything you know.{" "}
                <br className="max-lg:hidden" />
                One place to <em className="italic">think deeper.</em>
              </h1>
            </Reveal>
            <Reveal delay={180}>
              <p className="mt-4 sm:mt-5 max-w-md text-[15.5px] leading-relaxed text-ink-soft">
                Upload your documents, ask questions, and explore verified answers with citations
                — powered by advanced RAG.
              </p>
            </Reveal>
            <Reveal delay={260}>
              <div className="mt-6 sm:mt-7 flex flex-wrap items-center gap-3">
                <a
                  href="/register"
                  onClick={(e) => {
                    e.preventDefault();
                    onGetStarted?.();
                  }}
                  className="group flex items-center gap-2 rounded-full bg-ink px-6 py-3 text-[14px] font-semibold text-cream shadow-[0_14px_30px_-10px_rgba(30,26,18,0.5)] transition hover:-translate-y-0.5 hover:shadow-[0_20px_40px_-12px_rgba(30,26,18,0.55)] cursor-pointer"
                >
                  Get started
                  <ArrowRight size={16} className="transition-transform group-hover:translate-x-1" />
                </a>
                <a
                  href="#how-it-works"
                  className="group flex items-center gap-2.5 rounded-full border border-line bg-parchment px-5 py-3 text-[14px] font-semibold text-ink shadow-sm transition hover:-translate-y-0.5 hover:border-gold/60 hover:shadow-md"
                >
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-ink text-cream transition group-hover:scale-110">
                    <Play size={9} fill="currentColor" />
                  </span>
                  See how it works
                </a>
              </div>
            </Reveal>
            <Reveal delay={330}>
              <div className="mt-6 sm:mt-7 flex items-start gap-3.5 border-t border-line/80 pt-4 sm:pt-5">
                <span className="mt-1 h-9 w-px shrink-0 bg-gold/70" aria-hidden="true" />
                <p className="max-w-sm font-display text-[16.5px] italic leading-snug text-ink-soft">
                  Information does not remain isolated. It becomes{" "}
                  <em className="not-italic font-normal text-ink">interconnected knowledge.</em>
                </p>
              </div>
            </Reveal>
          </div>

          <Reveal delay={200} className="min-w-0">
            <KnowledgeField />
          </Reveal>
        </div>
      </div>
    </section>
  );
}
