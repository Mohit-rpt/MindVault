"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Layers,
  MessageSquare,
  Minus,
  Network,
  Plus,
  ShieldCheck,
  Sparkles,
  X,
  type LucideIcon,
} from "lucide-react";
import Sidebar from "./Sidebar";
import ChatView from "./ChatView";
import SourcesView from "./SourcesView";
import GraphView, { KnowledgeGraphCanvas } from "./GraphView";
import { graphNodes } from "../../lib/demo";

export type ShellTab = "chat" | "sources" | "graph";

const TABS: {
  id: ShellTab;
  label: string;
  short: string;
  macLabel: string;
  icon: LucideIcon;
}[] = [
  { id: "chat", label: "Chat", short: "Chat", macLabel: "Chat Preview", icon: MessageSquare },
  { id: "sources", label: "Sources", short: "Sources", macLabel: "Source Documents", icon: Layers },
  { id: "graph", label: "Knowledge Graph", short: "Graph", macLabel: "Knowledge Graph", icon: Network },
];

const TRAFFIC_LIGHTS: { bg: string; Icon: LucideIcon }[] = [
  { bg: "#FF5F57", Icon: X },
  { bg: "#FEBC2E", Icon: Minus },
  { bg: "#28C840", Icon: Plus },
];

export default function ProductShell({
  mode,
  userName,
  className = "",
}: {
  mode: "demo" | "live";
  userName?: string;
  className?: string;
}) {
  const [tab, setTab] = useState<ShellTab>("chat");
  const [chatKey, setChatKey] = useState(0);
  const [citedSource, setCitedSource] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string>("rag");

  const trackRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [indicator, setIndicator] = useState({ left: 0, width: 0, ready: false });

  const updateIndicator = () => {
    const idx = TABS.findIndex((t) => t.id === tab);
    const btn = btnRefs.current[idx];
    if (btn) {
      setIndicator({ left: btn.offsetLeft, width: btn.offsetWidth, ready: true });
    }
  };

  useLayoutEffect(() => {
    updateIndicator();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  useEffect(() => {
    const onResize = () => updateIndicator();
    window.addEventListener("resize", onResize);
    const fontReady = document.fonts?.ready.then(() => updateIndicator());
    return () => {
      window.removeEventListener("resize", onResize);
      fontReady?.catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const openSource = (event: Event) => {
      const detail = (event as CustomEvent<{ name?: string | null }>).detail;
      setCitedSource(typeof detail?.name === "string" ? detail.name : null);
      setTab("sources");
    };

    window.addEventListener("mindvault:open-source", openSource);
    return () => window.removeEventListener("mindvault:open-source", openSource);
  }, []);

  const activeNode = useMemo(
    () => graphNodes.find((n) => n.id === selectedNodeId) ?? graphNodes[0],
    [selectedNodeId],
  );

  /* ---- shared body: chat / sources / knowledge graph (unchanged) ---- */
  const body = (
    <div className="min-h-0 flex-1">
      <div className={`flex h-full ${tab === "chat" ? "" : "hidden"}`}>
        <div className="min-w-0 flex-1">
          <ChatView
            key={chatKey}
            onCite={(name) => {
              setCitedSource(name);
              setTab("sources");
            }}
            onFocusNode={(nodeId) => setSelectedNodeId(nodeId)}
          />
        </div>

        {/* Live interactive Knowledge Graph side panel */}
        <aside className="hidden w-[320px] shrink-0 flex-col border-l border-line bg-[#faf6ec]/75 p-4 lg:flex xl:w-[360px]">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-[13.5px] font-semibold tracking-tight text-ink">
              Knowledge Graph
            </h3>
            <button
              onClick={() => setTab("graph")}
              className="group inline-flex items-center gap-1 text-[12px] font-medium text-fog transition hover:text-ink"
            >
              Expand
              <ArrowRight size={12} className="transition-transform group-hover:translate-x-0.5" />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-line/90 bg-[#fdfbf7] shadow-xs">
            <KnowledgeGraphCanvas
              selectedId={selectedNodeId}
              onSelect={setSelectedNodeId}
              compact
            />
          </div>

          <div className="mt-3 rounded-xl border border-line/80 bg-parchment px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-semibold text-ink">{activeNode.label}</span>
              <span className="text-[10px] font-medium text-fog">Click any node</span>
            </div>
            <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-ink-soft">
              {activeNode.blurb}
            </p>
          </div>
        </aside>
      </div>

      <div className={`h-full ${tab === "sources" ? "" : "hidden"}`}>
        <SourcesView highlight={citedSource} />
      </div>
      <div className={`h-full ${tab === "graph" ? "" : "hidden"}`}>
        <GraphView selectedId={selectedNodeId} onSelect={setSelectedNodeId} />
      </div>
    </div>
  );

  /* ---------------- Demo: macOS window frame ---------------- */
  if (mode === "demo") {
    return (
      <div
        className={`flex flex-col overflow-hidden rounded-[24px] border border-line bg-parchment shadow-[0_50px_100px_-32px_rgba(30,26,18,0.45)] sm:rounded-[28px] ${className}`}
      >
        {/* macOS title bar */}
        <div className="border-b border-line bg-gradient-to-b from-[#fbf8f0] to-[#f6f0e0]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-3 sm:px-5">
            {/* traffic lights */}
            <div className="group/dots flex items-center gap-2" aria-hidden="true">
              {TRAFFIC_LIGHTS.map(({ bg, Icon }) => (
                <span
                  key={bg}
                  className="flex h-3 w-3 items-center justify-center rounded-full shadow-[inset_0_0_2px_rgba(0,0,0,0.15)]"
                  style={{ background: bg }}
                >
                  <Icon
                    size={8}
                    strokeWidth={3}
                    className="text-black/45 opacity-0 transition-opacity duration-150 group-hover/dots:opacity-100"
                  />
                </span>
              ))}
            </div>

            <span className="hidden h-4 w-px bg-line sm:block" aria-hidden="true" />

            <p className="min-w-0 truncate font-mono text-[11.5px] text-ink-soft sm:text-[12px]">
              mindvault-workspace <span className="text-fog">/</span>{" "}
              <span className="text-fog">interactive-preview</span>
            </p>

            {/* segmented pill tabs (mac style) */}
            <div className="order-3 w-full md:order-none md:ml-auto md:w-auto">
              <div
                role="tablist"
                aria-label="Preview views"
                className="flex items-center gap-0.5 rounded-full border border-line bg-cream-deep/40 p-1 shadow-inner"
              >
                {TABS.map((t) => {
                  const active = tab === t.id;
                  return (
                    <button
                      key={t.id}
                      role="tab"
                      aria-selected={active}
                      onClick={() => setTab(t.id)}
                      className={`flex min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-2 py-1.5 text-[11.5px] transition-all duration-200 sm:gap-1.5 sm:px-3.5 sm:text-[12px] md:flex-none ${
                        active
                          ? "bg-parchment font-semibold text-ink shadow-[0_2px_8px_rgba(30,26,18,0.12)]"
                          : "font-medium text-fog hover:text-ink-soft"
                      }`}
                    >
                      <t.icon size={13} className={`shrink-0 ${active ? "text-gold" : ""}`} />
                      <span className="sm:hidden">{t.short}</span>
                      <span className="hidden sm:inline">{t.macLabel}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* status strip */}
          <div className="flex items-center gap-3 px-4 pb-3 pt-2.5 sm:px-5">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-mono text-[10.5px] font-medium text-emerald-700">
              <ShieldCheck size={12} />
              Interactive Preview · 0 API Calls
            </span>
            <span className="ml-auto hidden items-center gap-1.5 font-display text-[13px] italic text-fog sm:flex">
              <Sparkles size={12} className="text-gold" />
              Deterministic RAG Engine
            </span>
          </div>
        </div>

        {body}
      </div>
    );
  }

  /* ---------------- Live workspace (unchanged chrome) ---------------- */
  return (
    <div
      className={`flex overflow-hidden rounded-2xl border border-line bg-parchment shadow-[0_40px_90px_-30px_rgba(30,26,18,0.35)] ${className}`}
    >
      <Sidebar
        mode={mode}
        userName={userName}
        onNewChat={() => {
          setTab("chat");
          setChatKey((k) => k + 1);
        }}
        onOpenGraph={() => setTab("graph")}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* tab bar with sliding indicator */}
        <div className="relative flex items-stretch border-b border-line bg-[#faf8f0]/80">
          <div
            ref={trackRef}
            className="no-scrollbar relative flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-2.5 pt-2 sm:px-3 sm:pt-2.5"
            style={{
              WebkitMaskImage:
                "linear-gradient(to right, transparent 0, black 14px, black calc(100% - 14px), transparent 100%)",
              maskImage:
                "linear-gradient(to right, transparent 0, black 14px, black calc(100% - 14px), transparent 100%)",
            }}
          >
            {TABS.map((t, i) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  ref={(el) => {
                    btnRefs.current[i] = el;
                  }}
                  onClick={() => setTab(t.id)}
                  aria-pressed={active}
                  className={`flex shrink-0 items-center gap-1.5 rounded-t-lg px-2.5 pb-2.5 pt-2 text-[12px] transition-colors duration-200 min-[400px]:px-3.5 min-[400px]:text-[13px] ${
                    active ? "font-semibold text-ink" : "font-medium text-fog hover:text-ink-soft"
                  }`}
                >
                  <t.icon
                    size={14}
                    className={`transition-colors duration-200 ${active ? "text-gold" : ""}`}
                  />
                  <span className="hidden min-[400px]:inline">{t.label}</span>
                  <span className="min-[400px]:hidden">{t.short}</span>
                </button>
              );
            })}

            {/* Sliding gold indicator */}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute bottom-0 h-[2.5px] rounded-full bg-gradient-to-r from-gold via-gold to-gold/40 shadow-[0_0_10px_rgba(179,135,44,0.55)] transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
              style={{ left: indicator.left, width: indicator.width, opacity: indicator.ready ? 1 : 0 }}
            />
          </div>

          {/* Static status badge */}
          <div className="hidden shrink-0 items-center border-l border-line/70 px-3 min-[480px]:flex">
            <span className="flex items-center gap-1.5 whitespace-nowrap rounded-full bg-emerald-100 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-emerald-800">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              Live workspace
            </span>
          </div>
        </div>

        {body}
      </div>
    </div>
  );
}
