import React, { useState } from 'react';
import { ShowcaseChat } from './ShowcaseChat';
import { ShowcaseSources } from './ShowcaseSources';
import { ShowcaseGraph } from './ShowcaseGraph';
import { MessageSquare, FileText, Network, ShieldCheck } from 'lucide-react';

export const ProductShowcase: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'chat' | 'sources' | 'graph'>('chat');
  const [selectedDocId, setSelectedDocId] = useState<string>('doc-arch-spec');

  const handleNavigateToSources = (docId: string) => {
    setSelectedDocId(docId);
    setActiveTab('sources');
  };

  const handleNavigateToChat = (_questionId: string) => {
    setActiveTab('chat');
  };

  return (
    <div className="w-full max-w-5xl mx-auto rounded-2xl border border-theme-border bg-theme-surface shadow-composer overflow-hidden">
      {/* Window Title & Navigation Bar */}
      <header className="px-4 py-3 border-b border-theme-border bg-theme-surface-secondary/70 backdrop-blur-sm flex items-center justify-between flex-wrap gap-3">
        {/* Window Controls & Breadcrumb */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5" aria-hidden="true">
            <div className="w-2.5 h-2.5 rounded-full bg-rose-500/70" />
            <div className="w-2.5 h-2.5 rounded-full bg-amber-500/70" />
            <div className="w-2.5 h-2.5 rounded-full bg-emerald-500/70" />
          </div>

          <div className="h-4 w-px bg-theme-border hidden sm:block" />

          <div className="flex items-center gap-1.5 text-xs font-mono text-theme-text-muted">
            <span className="font-semibold text-theme-text">showcase-workspace</span>
            <span>/</span>
            <span>interactive-preview</span>
          </div>
        </div>

        {/* Tab Controls */}
        <div className="flex items-center p-1 rounded-xl bg-theme-bg/80 border border-theme-border">
          <button
            type="button"
            onClick={() => setActiveTab('chat')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeTab === 'chat'
                ? 'bg-theme-surface text-theme-accent shadow-xs font-semibold'
                : 'text-theme-text-muted hover:text-theme-text'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Chat Preview</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('sources')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeTab === 'sources'
                ? 'bg-theme-surface text-theme-accent shadow-xs font-semibold'
                : 'text-theme-text-muted hover:text-theme-text'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Source Documents</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('graph')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeTab === 'graph'
                ? 'bg-theme-surface text-theme-accent shadow-xs font-semibold'
                : 'text-theme-text-muted hover:text-theme-text'
            }`}
          >
            <Network className="w-3.5 h-3.5" />
            <span>Knowledge Graph</span>
          </button>
        </div>

        {/* Offline Demo Badge */}
        <div className="hidden lg:flex items-center gap-1.5 text-[11px] font-mono text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2.5 py-1 rounded-full border border-emerald-500/20">
          <ShieldCheck className="w-3 h-3" />
          <span>Interactive Preview • 0 API Calls</span>
        </div>
      </header>

      {/* Main Tab Panel */}
      <div className="p-4 sm:p-6 min-h-[460px]">
        {activeTab === 'chat' && <ShowcaseChat onNavigateToSources={handleNavigateToSources} />}
        {activeTab === 'sources' && (
          <ShowcaseSources
            selectedDocId={selectedDocId}
            onSelectDoc={setSelectedDocId}
            onNavigateToChat={handleNavigateToChat}
          />
        )}
        {activeTab === 'graph' && <ShowcaseGraph />}
      </div>
    </div>
  );
};
