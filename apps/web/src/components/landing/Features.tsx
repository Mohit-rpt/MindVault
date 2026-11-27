"use client";

import { useEffect, useRef, useState, type ReactNode, type PointerEvent } from "react";
import {
  BadgeCheck,
  FileText,
  Files,
  History,
  Network,
  Search,
  ScanSearch,
} from "lucide-react";
import Reveal from "../Reveal";

/* ---------- live mini-demos ---------- */

const SEARCH_QUERIES = ["retrieval architecture", "vector search", "grounded answers"];

function HybridSearchDemo() {
  const [queryIndex, setQueryIndex] = useState(0);
  const [typed, setTyped] = useState("");

  useEffect(() => {
    let i = 0;
    const t = window.setInterval(() => {
      const query = SEARCH_QUERIES[queryIndex];
      i += 1;
      if (i <= query.length) {
        setTyped(query.slice(0, i));
      } else {
        window.clearInterval(t);
        window.setTimeout(() => {
          setTyped("");
          setQueryIndex((q) => (q + 1) % SEARCH_QUERIES.length);
        }, 1400);
      }
    }, 78);
    return () => window.clearInterval(t);
  }, [queryIndex]);

  return (
    <div className="mt-4 rounded-xl border border-line/80 bg-cream/60 p-3" data-live-demo>
      <div className="flex items-center gap-2 rounded-full border border-line/70 bg-parchment px-3 py-1.5">
        <Search size={12} className="shrink-0 text-fog" />
        <span className="min-w-0 flex-1 truncate text-[11px] text-ink-soft">
          {typed}
          <span
            className="ml-0.5 inline-block h-3 w-[6px] animate-[caretBlink_1s_step-end_infinite] bg-gold align-[-2px]"
            aria-hidden="true"
          />
        </span>
        <span className="shrink-0 rounded-full bg-gold-soft/70 px-2 py-0.5 text-[10px] font-semibold text-gold">
          96%
        </span>
      </div>
      <div className="mt-2.5 space-y-1.5">
        {[
          { label: "Research Paper.pdf — architecture notes", score: 94, delay: "0.05s" },
          { label: "Technical Notes.md — retrieval quality", score: 88, delay: "0.35s" },
        ].map((r) => (
          <div key={r.label} className="flex items-center gap-2">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-gold" />
            <span className="min-w-0 flex-1 truncate text-[11.5px] text-ink-soft">{r.label}</span>
            <span className="relative h-1 w-12 shrink-0 overflow-hidden rounded-full bg-line/70">
              <span
                className="absolute inset-0 origin-left animate-[grow-x_0.9s_ease_both] rounded-full bg-gold"
                style={{ animationDelay: r.delay, width: `${r.score}%` }}
              />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function GraphDemo() {
  const nodes = [
    { x: 148, y: 92, r: 20, fill: "#1e1a12", ring: true },
    { x: 48, y: 40, r: 9, fill: "#b3872c" },
    { x: 238, y: 52, r: 9, fill: "#b3872c", ring: true },
    { x: 62, y: 150, r: 8, fill: "#8b8271" },
    { x: 230, y: 148, r: 9, fill: "#b3872c" },
    { x: 148, y: 22, r: 7, fill: "#8b8271" },
    { x: 236, y: 96, r: 7, fill: "#b3872c" },
  ];
  const edges: [number, number][] = [
    [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 6], [1, 5], [2, 6], [3, 4], [4, 6],
  ];
  return (
    <div className="mt-4 overflow-hidden rounded-xl border border-line/80 bg-cream/60" data-live-demo>
      <svg viewBox="0 0 300 176" className="block h-40 w-full" aria-hidden="true">
        <circle
          cx="148" cy="92" r="62" fill="none" stroke="#e3dbc7" strokeWidth="1"
          strokeDasharray="3 6" className="animate-spin-slower"
          style={{ transformOrigin: "148px 92px" }}
        />
        {edges.map(([a, b], i) => (
          <line
            key={i}
            x1={nodes[a].x} y1={nodes[a].y} x2={nodes[b].x} y2={nodes[b].y}
            stroke="#cfc4ab" strokeWidth="1.1"
          />
        ))}
        {nodes.map((n, i) => (
          <g key={i}>
            {n.ring && (
              <circle
                cx={n.x} cy={n.y} r={n.r + 5} fill="none" stroke="#b3872c" strokeWidth="1.2"
                className="animate-[ping-soft_2.2s_ease-out_infinite]"
                style={{ transformBox: "fill-box", transformOrigin: "center", animationDelay: `${i * 0.55}s` }}
              />
            )}
            <circle cx={n.x} cy={n.y} r={n.r} fill={n.fill}>
              {n.r <= 10 && (
                <animate attributeName="opacity" values="0.65;1;0.65" dur={`${2.4 + i * 0.3}s`} repeatCount="indefinite" />
              )}
            </circle>
            {n.r > 14 && (
              <text x={n.x} y={n.y} textAnchor="middle" dominantBaseline="central" fontSize="8" fontWeight="600" fill="#fdfbf4">
                Vault
              </text>
            )}
          </g>
        ))}
      </svg>
      <div className="flex items-center justify-center gap-4 border-t border-line/70 bg-parchment/80 py-2 text-[10.5px] font-medium text-fog">
        <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-[#1e1a12]" /> Concepts</span>
        <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-[#b3872c]" /> Sources</span>
        <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-[#8b8271]" /> Notes</span>
      </div>
    </div>
  );
}

function GroundedDemo() {
  return (
    <div className="mt-4 rounded-xl border border-line/80 bg-cream/60 p-3" data-live-demo>
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-ink text-cream">
          <BadgeCheck size={12} />
        </span>
        <p className="max-w-[19ch] text-[11.5px] leading-snug text-ink-soft">
          “Every claim links back to its verified passage.”
        </p>
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {["Research Paper.pdf", "Technical Notes.md"].map((s, i) => (
          <span
            key={s}
            className="flex animate-[chipPop_0.5s_ease_both] items-center gap-1.5 rounded-full border border-line bg-parchment px-2.5 py-1 text-[10.5px] font-medium text-ink-soft"
            style={{ animationDelay: `${0.35 + i * 0.4}s` }}
          >
            <FileText size={10} className="text-gold" />
            {s}
          </span>
        ))}
      </div>
    </div>
  );
}

function MemoryDemo() {
  return (
    <div className="mt-4 rounded-xl border border-line/80 bg-cream/60 p-3" data-live-demo>
      <div className="flex items-center gap-4">
        {["Session 1", "Session 2", "Session 3"].map((s) => (
          <div key={s} className="flex flex-col items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border-2 border-gold bg-parchment" />
            <span className="text-[9.5px] font-medium text-fog">{s}</span>
          </div>
        ))}
      </div>
      <div className="relative mt-3 h-[3px] overflow-visible rounded-full bg-line/70">
        <span
          className="absolute top-1/2 h-[11px] w-[11px] -translate-y-1/2 rounded-full bg-gold shadow-[0_0_10px_rgba(179,135,44,0.7)] animate-[memorySweep_2.8s_linear_infinite]"
          aria-hidden="true"
        />
        <span className="absolute left-[33%] top-1/2 h-[3px] w-[34%] -translate-y-1/2 rounded-full bg-gold/85" />
      </div>
      <p className="mt-3 text-[10.5px] leading-snug text-fog">
        Thinking history persists across sessions — pick up where you left off.
      </p>
    </div>
  );
}

const FORMAT_CHIPS = [
  { ext: "PDF", color: "#c2452d" },
  { ext: "DOC", color: "#2f6fb2" },
  { ext: "MD", color: "#5c6b4f" },
  { ext: "URL", color: "#b3872c" },
];

function FormatDemo() {
  const [active, setActive] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setActive((a) => (a + 1) % FORMAT_CHIPS.length), 1300);
    return () => window.clearInterval(t);
  }, []);

  return (
    <div className="mt-4 rounded-xl border border-line/80 bg-cream/60 p-3" data-live-demo>
      <div className="flex items-center gap-2">
        {FORMAT_CHIPS.map((c, i) => (
          <span
            key={c.ext}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[8px] font-bold tracking-wide text-white transition-all duration-500"
            style={{
              background: c.color,
              opacity: i === active ? 1 : 0.4,
              transform: i === active ? "scale(1.18) translateY(-2px)" : "scale(1)",
              boxShadow: i === active ? `0 8px 16px -6px ${c.color}66` : undefined,
            }}
          >
            {c.ext}
          </span>
        ))}
      </div>
      <p className="mt-3 text-[11px] leading-snug text-fog">
        <span className="font-semibold text-ink-soft">6 sources</span> indexed — PDFs, notes, links & more.
      </p>
    </div>
  );
}

/* ---------- card chrome ---------- */

function FeatureCard({
  icon,
  title,
  desc,
  children,
  className = "",
  delay = 0,
}: {
  icon: ReactNode;
  title: string;
  desc: string;
  children: ReactNode;
  className?: string;
  delay?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 50, y: 40 });

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    setPos({
      x: ((e.clientX - rect.left) / rect.width) * 100,
      y: ((e.clientY - rect.top) / rect.height) * 100,
    });
  };

  return (
    <Reveal delay={delay} className={`h-full ${className}`}>
      <div
        ref={ref}
        onPointerMove={onMove}
        className="group relative flex h-full flex-col overflow-hidden rounded-3xl border border-line bg-parchment p-6 transition-all duration-300 hover:-translate-y-1.5 hover:border-gold/50 hover:shadow-[0_28px_55px_-24px_rgba(30,26,18,0.35)]"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100"
          style={{
            background: `radial-gradient(260px circle at ${pos.x}% ${pos.y}%, rgba(179,135,44,0.15), transparent 70%)`,
          }}
        />
        <div className="relative flex items-start justify-between">
          <span
            className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-gold-soft to-gold/40 text-gold shadow-inner transition-transform duration-300 group-hover:scale-110 group-hover:rotate-3"
          >
            {icon}
          </span>
          <span className="flex items-center gap-1.5 rounded-full border border-line/70 bg-cream/60 px-2 py-1 text-[9px] font-semibold uppercase tracking-[0.14em] text-fog">
            <span className="relative flex h-1.5 w-1.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60" />
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
            </span>
            Live
          </span>
        </div>
        <h3 className="relative mt-4 text-[17px] font-semibold tracking-tight text-ink">{title}</h3>
        <p className="relative mt-1 text-[13px] leading-relaxed text-fog">{desc}</p>
        <div className="relative flex-1">{children}</div>
      </div>
    </Reveal>
  );
}

/* ---------- section ---------- */

export default function Features() {
  return (
    <section id="features" className="scroll-mt-24 px-5 py-20 sm:px-8 sm:py-24">
      <div className="mx-auto max-w-7xl">
        <Reveal className="text-center">
          <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-gold">
            Powerful features
          </p>
          <h2 className="mt-3 font-display text-[clamp(2rem,4vw,3.1rem)] leading-tight text-ink">
            A smarter way to work <em className="italic">with knowledge</em>
          </h2>
          <p className="mx-auto mt-3 max-w-md text-[14px] text-fog">
            Five systems, one vault — search, ground, connect, remember and ingest.
          </p>
        </Reveal>

        <div className="mt-12 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-12">
          <FeatureCard
            icon={<ScanSearch size={20} strokeWidth={1.8} />}
            title="Hybrid Search"
            desc="Find exactly what you need — keywords and meaning."
            className="lg:col-span-7"
            delay={0}
          >
            <HybridSearchDemo />
          </FeatureCard>

          <FeatureCard
            icon={<Network size={20} strokeWidth={1.8} />}
            title="Knowledge Graph"
            desc="Discover connections across your knowledge."
            className="lg:col-span-5"
            delay={80}
          >
            <GraphDemo />
          </FeatureCard>

          <FeatureCard
            icon={<BadgeCheck size={20} strokeWidth={1.8} />}
            title="Grounded Answers"
            desc="Get reliable responses with citations."
            className="lg:col-span-4"
            delay={140}
          >
            <GroundedDemo />
          </FeatureCard>

          <FeatureCard
            icon={<History size={20} strokeWidth={1.8} />}
            title="Persistent Memory"
            desc="Continue your thoughts across sessions."
            className="lg:col-span-4"
            delay={200}
          >
            <MemoryDemo />
          </FeatureCard>

          <FeatureCard
            icon={<Files size={20} strokeWidth={1.8} />}
            title="Multi-Format Support"
            desc="PDFs, notes, links, and more."
            className="lg:col-span-4"
            delay={260}
          >
            <FormatDemo />
          </FeatureCard>
        </div>

        <Reveal delay={280} className="mt-6 flex items-center justify-center gap-2 text-[11px] font-medium uppercase tracking-[0.16em] text-fog">
          <Search size={12} className="text-gold" />
          Every system reacts in real time — try hovering over each card
        </Reveal>
      </div>
    </section>
  );
}
