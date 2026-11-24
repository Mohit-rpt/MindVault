import React from 'react';
import {
  UploadCloud,
  Cpu,
  CheckCircle2,
  ArrowRight,
  FileText,
  Search,
  Sparkles,
  Network,
} from 'lucide-react';

export const HowItWorks: React.FC = () => {
  const steps = [
    {
      step: '01',
      title: 'Upload & Vectorize',
      headline: 'Ingest notes, docs & research',
      description:
        'Upload markdown notes, technical specs, and articles. The BullMQ worker parses content, splits text into coherent chunks, and computes 768-dimensional embeddings into pgvector.',
      badge: 'BullMQ Pipeline',
      icon: UploadCloud,
      mock: (
        <div className="p-4 rounded-xl bg-theme-surface-secondary border border-theme-border font-mono text-[11px] space-y-2">
          <div className="flex items-center justify-between text-theme-text-muted">
            <span className="flex items-center gap-1.5 text-theme-text">
              <FileText className="w-3.5 h-3.5 text-theme-accent" />
              spec-v2.md
            </span>
            <span className="text-emerald-600 dark:text-emerald-400 font-semibold">100% COMPLETE</span>
          </div>
          <div className="w-full bg-theme-border h-1.5 rounded-full overflow-hidden">
            <div className="bg-theme-accent h-full w-full rounded-full" />
          </div>
          <div className="text-[10px] text-theme-text-muted">
            18 Chunks Vectorized • 768-dim HNSW Index • Entities Extracted
          </div>
        </div>
      ),
    },
    {
      step: '02',
      title: 'Hybrid Retrieval & RRF',
      headline: 'Parallel dense and lexical ranking',
      description:
        'When you query, MindVault fires simultaneous searches across dense pgvector embeddings and lexical full-text indexes, fusing ranks deterministically via RRF (k=60).',
      badge: 'Dual Retrieval',
      icon: Search,
      mock: (
        <div className="p-4 rounded-xl bg-theme-surface-secondary border border-theme-border font-mono text-[11px] space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-theme-text-muted">1. Dense Cosine Similarity</span>
            <span className="text-theme-accent font-semibold">Score: 0.94</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-theme-text-muted">2. Full-Text BM25 Match</span>
            <span className="text-theme-accent font-semibold">Score: 0.88</span>
          </div>
          <div className="pt-1.5 border-t border-theme-border flex items-center justify-between font-semibold text-theme-text">
            <span>Fused RRF Rank (k=60)</span>
            <span className="text-emerald-600 dark:text-emerald-400">Top Rank #1</span>
          </div>
        </div>
      ),
    },
    {
      step: '03',
      title: 'Grounded Synthesis',
      headline: 'Verifiable answers with citations',
      description:
        'Gemini constructs clear, concise answers anchored in retrieved chunks. Every claim is cited with [S1], [S2] badges tied to verbatim text and graph relations.',
      badge: 'Verifiable AI',
      icon: CheckCircle2,
      mock: (
        <div className="p-4 rounded-xl bg-theme-surface-secondary border border-theme-border text-[11px] space-y-2">
          <div className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-mono text-[10px] font-semibold">
            <CheckCircle2 className="w-3 h-3" />
            <span>GROUNDED • 100% VERIFIED</span>
          </div>
          <p className="text-theme-text-secondary leading-relaxed">
            MindVault combines vector similarity with BM25 indexing{' '}
            <span className="font-mono text-theme-accent font-semibold">[S1]</span> without
            cross-tenant leakage{' '}
            <span className="font-mono text-theme-accent font-semibold">[S2]</span>.
          </p>
        </div>
      ),
    },
  ];

  return (
    <section id="how-it-works" className="py-16 sm:py-24 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto border-t border-theme-border/60">
      {/* Section Header */}
      <div className="text-center max-w-3xl mx-auto mb-12 sm:mb-16 space-y-3">
        <span className="text-xs font-mono uppercase tracking-wider text-theme-accent bg-theme-accent/10 px-3 py-1 rounded-full border border-theme-accent/20">
          The Execution Flow
        </span>
        <h2 className="text-3xl sm:text-4xl font-bold tracking-tight text-theme-text font-serif">
          How MindVault Works
        </h2>
        <p className="text-sm sm:text-base text-theme-text-secondary leading-relaxed">
          From unstructured notes and research papers to structured, verifiable answers.
        </p>
      </div>

      {/* 3 Step Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {steps.map((s, idx) => {
          const Icon = s.icon;
          return (
            <div
              key={idx}
              className="p-6 sm:p-7 rounded-2xl bg-theme-surface border border-theme-border flex flex-col justify-between space-y-6 shadow-subtle hover:shadow-composer transition-all"
            >
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="font-serif font-bold text-2xl text-theme-accent">
                    {s.step}
                  </span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-theme-surface-secondary text-theme-text-muted border border-theme-border">
                    {s.badge}
                  </span>
                </div>

                <div>
                  <h3 className="text-lg font-semibold text-theme-text font-serif">
                    {s.title}
                  </h3>
                  <div className="text-xs font-mono text-theme-accent mt-0.5">
                    {s.headline}
                  </div>
                </div>

                <p className="text-xs text-theme-text-secondary leading-relaxed">
                  {s.description}
                </p>
              </div>

              {/* Visual Mock Card */}
              <div className="pt-2">{s.mock}</div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
