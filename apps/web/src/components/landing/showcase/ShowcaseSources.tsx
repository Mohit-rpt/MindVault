import React from 'react';
import {
  SHOWCASE_DOCUMENTS,
  type ShowcaseDocument,
} from './showcase-data';
import {
  FileText,
  Layers,
  Calendar,
  MessageSquare,
  ArrowRight,
  Shield,
  Search,
} from 'lucide-react';

interface ShowcaseSourcesProps {
  selectedDocId: string;
  onSelectDoc: (id: string) => void;
  onNavigateToChat: (questionId: string) => void;
}

export const ShowcaseSources: React.FC<ShowcaseSourcesProps> = ({
  selectedDocId,
  onSelectDoc,
  onNavigateToChat,
}) => {
  const activeDoc: ShowcaseDocument =
    SHOWCASE_DOCUMENTS.find((d) => d.id === selectedDocId) || SHOWCASE_DOCUMENTS[0];

  return (
    <div className="grid grid-cols-1 md:grid-cols-12 gap-4 h-full">
      {/* Left Column: Document Index */}
      <div className="md:col-span-5 flex flex-col space-y-2 border-b md:border-b-0 md:border-r border-theme-border pb-4 md:pb-0 md:pr-4">
        <div className="flex items-center justify-between text-xs text-theme-text-muted font-mono mb-1">
          <span>WORKSPACE SOURCES ({SHOWCASE_DOCUMENTS.length})</span>
          <span>RELEVANCE</span>
        </div>

        <div className="space-y-2 overflow-y-auto">
          {SHOWCASE_DOCUMENTS.map((doc) => {
            const isSelected = doc.id === activeDoc.id;
            return (
              <button
                key={doc.id}
                type="button"
                onClick={() => onSelectDoc(doc.id)}
                className={`w-full text-left p-3 rounded-xl border transition-all ${
                  isSelected
                    ? 'bg-theme-accent/15 border-theme-accent shadow-xs'
                    : 'bg-theme-surface border-theme-border hover:bg-theme-surface-secondary'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText
                      className={`w-4 h-4 shrink-0 ${
                        isSelected ? 'text-theme-accent' : 'text-theme-text-muted'
                      }`}
                    />
                    <span className="text-xs font-mono font-medium text-theme-text truncate">
                      {doc.title}
                    </span>
                  </div>
                  <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-theme-surface-secondary text-theme-text-secondary border border-theme-border shrink-0">
                    {(doc.relevanceScore * 100).toFixed(0)}%
                  </span>
                </div>

                <div className="flex items-center gap-3 mt-2 text-[11px] text-theme-text-muted font-mono">
                  <span className="flex items-center gap-1">
                    <Layers className="w-3 h-3" />
                    {doc.chunkCount} chunks
                  </span>
                  <span>{doc.fileSize}</span>
                  <span className="px-1 rounded bg-theme-surface-secondary text-[10px]">
                    {doc.category}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right Column: Chunk & Excerpt Inspection */}
      <div className="md:col-span-7 flex flex-col space-y-4 overflow-y-auto pl-0 md:pl-2">
        {/* Document Header */}
        <div className="flex items-center justify-between flex-wrap gap-2 pb-3 border-b border-theme-border">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-theme-text font-mono">{activeDoc.title}</h3>
              <span className="text-[10px] uppercase font-mono px-2 py-0.5 rounded-full bg-theme-accent/15 text-theme-accent border border-theme-accent/25">
                {activeDoc.category}
              </span>
            </div>
            <div className="flex items-center gap-3 mt-1 text-[11px] text-theme-text-muted font-mono">
              <span className="flex items-center gap-1">
                <Calendar className="w-3 h-3" />
                Updated {activeDoc.updatedAt}
              </span>
              <span>•</span>
              <span>{activeDoc.chunkCount} Vectorized Chunks</span>
              <span>•</span>
              <span>{activeDoc.fileSize}</span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-theme-surface-secondary border border-theme-border text-xs font-mono">
            <Search className="w-3.5 h-3.5 text-theme-accent" />
            <span>Hybrid Match: {(activeDoc.relevanceScore * 100).toFixed(0)}%</span>
          </div>
        </div>

        {/* Excerpt Section */}
        <div className="space-y-2">
          <span className="text-xs font-mono uppercase text-theme-text-muted">
            Chunk Excerpt (Index-Partitioned):
          </span>
          <div className="p-4 rounded-xl bg-theme-surface border border-theme-border text-xs leading-relaxed text-theme-text font-mono space-y-3">
            <p className="text-theme-text-secondary">{activeDoc.excerpt}</p>
            <div className="p-3 rounded-lg bg-theme-accent/10 border-l-2 border-theme-accent text-theme-text font-serif italic text-xs">
              &ldquo;{activeDoc.verbatimQuote}&rdquo;
            </div>
          </div>
        </div>

        {/* Backlinks to Chat Questions */}
        {activeDoc.referencedInQuestionIds.length > 0 && (
          <div className="p-3.5 rounded-xl bg-theme-surface-secondary border border-theme-border space-y-2">
            <div className="flex items-center gap-2 text-xs font-medium text-theme-text">
              <MessageSquare className="w-3.5 h-3.5 text-theme-accent" />
              <span>Referenced in Chat Query:</span>
            </div>
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-xs text-theme-text-secondary">
                This document provides verbatim ground truth for the demo questions.
              </span>
              <button
                type="button"
                onClick={() => onNavigateToChat(activeDoc.referencedInQuestionIds[0])}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-theme-accent hover:opacity-90 text-white text-xs font-medium transition-all shadow-xs"
              >
                <span>Ask Question in Chat</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
