import React from 'react';
import {
  Layers,
  CheckCircle2,
  Network,
  History,
  Cpu,
  Lock,
} from 'lucide-react';

export const FeatureGrid: React.FC = () => {
  const features = [
    {
      icon: Layers,
      title: 'Hybrid Search & RRF (k=60)',
      category: 'Retrieval Engine',
      description:
        'Merges 768-dimensional pgvector cosine embeddings with PostgreSQL tsvector full-text search. Reciprocal Rank Fusion balances conceptual semantics with exact keyword precision.',
      badge: 'Dual-Engine',
    },
    {
      icon: CheckCircle2,
      title: 'Verifiable Grounded Citations',
      category: 'Evidence Verification',
      description:
        'Every factual claim attaches interactive [S1], [S2] citation chips tied to verbatim chunk excerpts. Never guess where an answer originated.',
      badge: '100% Auditable',
    },
    {
      icon: Network,
      title: 'GraphRAG Multi-Hop Reasoning',
      category: 'Knowledge Graph',
      description:
        'Asynchronous background workers extract canonical entities and directional relationships, linking thematic concepts across previously isolated documents.',
      badge: 'Relational Graph',
    },
    {
      icon: History,
      title: 'Bounded Conversational Memory',
      category: 'Context Buffer',
      description:
        'Prevents context drift and token window bloat using a sliding conversation buffer that summarizes historical turns while re-querying fresh vector evidence.',
      badge: 'Zero-Bloat',
    },
    {
      icon: Cpu,
      title: 'Decoupled Worker Architecture',
      category: 'Ingestion Pipeline',
      description:
        'Offloads parsing, chunking, embedding generation, and graph resolution to an independent BullMQ Redis worker, keeping API latency ultra-low.',
      badge: 'Background Queue',
    },
    {
      icon: Lock,
      title: 'Zero-Trust Tenant Isolation',
      category: 'Security & Privacy',
      description:
        'Guarantees complete workspace partitioning at the PostgreSQL query, composite index, and job queue levels. Zero cross-workspace data leakage.',
      badge: 'Strict Security',
    },
  ];

  return (
    <section id="features" className="py-16 sm:py-24 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      {/* Section Header */}
      <div className="text-center max-w-3xl mx-auto mb-12 sm:mb-16 space-y-3">
        <span className="text-xs font-mono uppercase tracking-wider text-theme-accent bg-theme-accent/10 px-3 py-1 rounded-full border border-theme-accent/20">
          Engineered for Rigor
        </span>
        <h2 className="text-3xl sm:text-4xl font-bold tracking-tight text-theme-text font-serif">
          Architectural Capabilities
        </h2>
        <p className="text-sm sm:text-base text-theme-text-secondary leading-relaxed">
          MindVault pairs vector similarity with lexical precision, relational graph traversal,
          and auditable evidence chains.
        </p>
      </div>

      {/* Feature Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {features.map((feature, idx) => {
          const Icon = feature.icon;
          return (
            <div
              key={idx}
              className="p-6 rounded-2xl bg-theme-surface border border-theme-border hover:border-theme-accent/40 transition-all duration-200 shadow-subtle hover:shadow-composer group flex flex-col justify-between space-y-4"
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="w-10 h-10 rounded-xl bg-theme-accent/10 border border-theme-accent/20 flex items-center justify-center text-theme-accent group-hover:bg-theme-accent group-hover:text-white transition-all shadow-xs">
                    <Icon className="w-5 h-5" />
                  </div>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-theme-surface-secondary text-theme-text-muted border border-theme-border">
                    {feature.badge}
                  </span>
                </div>

                <div>
                  <div className="text-[11px] font-mono text-theme-accent font-medium mb-1">
                    {feature.category}
                  </div>
                  <h3 className="text-base font-semibold text-theme-text group-hover:text-theme-accent transition-colors">
                    {feature.title}
                  </h3>
                </div>

                <p className="text-xs leading-relaxed text-theme-text-secondary">
                  {feature.description}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
