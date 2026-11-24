import React, { useState } from 'react';
import {
  SHOWCASE_QUESTIONS,
  type ShowcaseQuestion,
  type ShowcaseCitation,
} from './showcase-data';
import {
  Sparkles,
  CheckCircle2,
  BookOpen,
  ArrowRight,
  ExternalLink,
  ShieldCheck,
  Bot,
  User,
} from 'lucide-react';

interface ShowcaseChatProps {
  onNavigateToSources: (docId: string) => void;
}

export const ShowcaseChat: React.FC<ShowcaseChatProps> = ({ onNavigateToSources }) => {
  const [selectedQuestionId, setSelectedQuestionId] = useState<string>('q-hybrid-search');
  const [activeCitation, setActiveCitation] = useState<ShowcaseCitation | null>(null);

  const currentQuestion: ShowcaseQuestion =
    SHOWCASE_QUESTIONS.find((q) => q.id === selectedQuestionId) || SHOWCASE_QUESTIONS[0];

  const handleSelectQuestion = (qId: string) => {
    setSelectedQuestionId(qId);
    setActiveCitation(null);
  };

  // Helper to render answer text with interactive citation badges
  const renderFormattedAnswer = (text: string, citations: ShowcaseCitation[]) => {
    const parts = text.split(/(\[S\d+\])/g);

    return parts.map((part, index) => {
      const match = part.match(/\[(S\d+)\]/);
      if (match) {
        const citationId = match[1];
        const citation = citations.find((c) => c.id === citationId);
        const isSelected = activeCitation?.id === citationId;

        return (
          <button
            key={index}
            type="button"
            onClick={() => setActiveCitation((prev) => (prev?.id === citationId ? null : citation || null))}
            aria-label={`Citation ${part}: ${citation?.sourceTitle || 'Source document'}`}
            className={`inline-flex items-center px-1.5 py-0.5 mx-0.5 rounded text-xs font-mono font-medium transition-all ${
              isSelected
                ? 'bg-theme-accent text-white shadow-xs'
                : 'bg-theme-accent/15 text-theme-accent hover:bg-theme-accent/25 border border-theme-accent/30'
            }`}
          >
            {part}
          </button>
        );
      }
      return <span key={index}>{part}</span>;
    });
  };

  return (
    <div className="flex flex-col h-full space-y-4">
      {/* Sample Question Selector Pills */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-medium text-theme-text-muted uppercase tracking-wider">
            Select a verified question to test retrieval:
          </span>
          <span className="text-[11px] font-mono text-theme-accent flex items-center gap-1">
            <Sparkles className="w-3 h-3" />
            Deterministic RAG Engine
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {SHOWCASE_QUESTIONS.map((q) => {
            const isActive = q.id === selectedQuestionId;
            return (
              <button
                key={q.id}
                type="button"
                onClick={() => handleSelectQuestion(q.id)}
                className={`px-3 py-1.5 text-xs rounded-lg transition-all text-left flex items-center gap-2 border ${
                  isActive
                    ? 'bg-theme-accent text-white border-theme-accent shadow-xs'
                    : 'bg-theme-surface-secondary text-theme-text hover:bg-theme-surface-hover border-theme-border'
                }`}
              >
                <span>{q.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Conversation Area */}
      <div className="flex-1 bg-theme-bg/60 border border-theme-border rounded-xl p-4 sm:p-5 flex flex-col space-y-4 overflow-y-auto">
        {/* User Query Bubble */}
        <div className="flex items-start gap-3 justify-end">
          <div className="bg-theme-accent/15 border border-theme-accent/25 rounded-2xl rounded-tr-xs px-4 py-2.5 max-w-xl text-sm text-theme-text font-medium">
            {currentQuestion.prompt}
          </div>
          <div className="w-8 h-8 rounded-full bg-theme-accent/20 border border-theme-accent/30 flex items-center justify-center text-theme-accent shrink-0">
            <User className="w-4 h-4" />
          </div>
        </div>

        {/* MindVault Assistant Response */}
        <div className="flex items-start gap-3">
          <div className="w-8 h-8 rounded-full bg-theme-surface border border-theme-border flex items-center justify-center text-theme-accent shrink-0 font-serif font-bold text-xs shadow-xs">
            MV
          </div>

          <div className="space-y-3 max-w-2xl">
            {/* Grounding & Confidence Banner */}
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-medium bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                <CheckCircle2 className="w-3 h-3" />
                {currentQuestion.groundingStatus}
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] text-theme-text-muted font-mono">
                <ShieldCheck className="w-3 h-3 text-theme-accent" />
                Confidence: {(currentQuestion.confidenceScore * 100).toFixed(0)}%
              </span>
            </div>

            {/* Answer Content */}
            <div className="p-4 rounded-2xl rounded-tl-xs bg-theme-surface border border-theme-border text-sm leading-relaxed text-theme-text shadow-xs">
              {renderFormattedAnswer(currentQuestion.answer, currentQuestion.citations)}
            </div>

            {/* Active Citation Deep-Dive Card */}
            {activeCitation && (
              <div className="p-3.5 rounded-xl bg-theme-surface-secondary border border-theme-accent/30 text-xs space-y-2 animate-in fade-in duration-200">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 font-medium text-theme-accent">
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>
                      Citation [{activeCitation.id}] — {activeCitation.sourceTitle}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigateToSources(activeCitation.sourceDocId)}
                    className="inline-flex items-center gap-1 text-theme-accent hover:underline font-mono text-[11px]"
                  >
                    <span>View in Sources</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
                <div className="text-theme-text-secondary pl-2 border-l-2 border-theme-accent font-serif italic text-xs">
                  &ldquo;{activeCitation.snippet}&rdquo;
                </div>
                <div className="text-[11px] text-theme-text-muted font-mono">
                  Location: {activeCitation.section}
                </div>
              </div>
            )}

            {/* Referenced Sources Pills */}
            <div className="pt-1">
              <div className="text-[11px] text-theme-text-muted font-mono mb-1.5">
                Referenced Documents ({currentQuestion.citations.length}):
              </div>
              <div className="flex flex-wrap gap-1.5">
                {currentQuestion.citations.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onNavigateToSources(c.sourceDocId)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-theme-surface hover:bg-theme-surface-secondary border border-theme-border text-xs text-theme-text transition-colors group"
                  >
                    <span className="font-mono text-theme-accent font-medium">[{c.id}]</span>
                    <span className="text-theme-text-secondary group-hover:text-theme-text">
                      {c.sourceTitle}
                    </span>
                    <ExternalLink className="w-2.5 h-2.5 text-theme-text-muted group-hover:text-theme-accent" />
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
