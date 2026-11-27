"use client";

import { useId, useMemo, useState } from "react";
import { graphEdges, graphNodes, type GraphEdge, type GraphNodeKind } from "../../lib/demo";

const KIND_COLOR: Record<GraphNodeKind, { fill: string; muted: string; label: string }> = {
  document: { fill: "#7a7267", muted: "#b5aea2", label: "Document" },
  concept: { fill: "#1e1a12", muted: "#a59e92", label: "Concept" },
  person: { fill: "#c5a067", muted: "#d9c4a1", label: "Person" },
};

export function KnowledgeGraphCanvas({
  selectedId,
  onSelect,
  compact = false,
}: {
  selectedId: string;
  onSelect: (id: string) => void;
  compact?: boolean;
}) {
  const uid = useId().replace(/:/g, "");
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const byId = useMemo(
    () => Object.fromEntries(graphNodes.map((n) => [n.id, n])),
    [],
  );

  const { connectedIds, activeEdges } = useMemo(() => {
    const ids = new Set<string>([selectedId]);
    const active: GraphEdge[] = [];
    for (const e of graphEdges) {
      if (e.from === selectedId || e.to === selectedId) {
        active.push(e);
        ids.add(e.from === selectedId ? e.to : e.from);
      }
    }
    return { connectedIds: ids, activeEdges: active };
  }, [selectedId]);

  const glowId = `mv-hub-glow-${uid}`;
  const dotGlowId = `mv-dot-glow-${uid}`;

  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-[#fdfbf7]">
      <svg
        viewBox="0 0 560 445"
        className="h-full w-full select-none"
        preserveAspectRatio="xMidYMid meet"
      >
        <defs>
          <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#d9c39b" stopOpacity="0.46" />
            <stop offset="48%" stopColor="#eadbc0" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#fdfbf7" stopOpacity="0" />
          </radialGradient>
          <filter id={dotGlowId} x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="2" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Warm ambient radial glow centered on the MindVault hub */}
        <circle
          cx={280}
          cy={222}
          r={138}
          fill={`url(#${glowId})`}
          className="animate-hub-breathe"
          style={{ transformOrigin: "280px 222px" }}
        />

        {/* Subtle concentric orbital guide rings */}
        <circle
          cx={280}
          cy={222}
          r={92}
          fill="none"
          stroke="#e8e0cf"
          strokeWidth={1}
          opacity={0.7}
        />
        <circle
          cx={280}
          cy={222}
          r={164}
          fill="none"
          stroke="#e8e0cf"
          strokeWidth={1}
          strokeDasharray="3 5"
          opacity={0.65}
          className="animate-orbit-slow"
          style={{ transformOrigin: "280px 222px" }}
        />
        <circle
          cx={280}
          cy={222}
          r={220}
          fill="none"
          stroke="#ece5d6"
          strokeWidth={0.8}
          opacity={0.45}
        />

        {/* Inactive subtle background edges */}
        {graphEdges.map((e) => {
          const isActive = activeEdges.includes(e);
          if (isActive) return null;
          const a = byId[e.from];
          const b = byId[e.to];
          if (!a || !b) return null;
          return (
            <line
              key={`bg-${e.from}-${e.to}`}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              stroke="#ddd5c4"
              strokeWidth={1}
              opacity={0.42}
              style={{ transition: "opacity 0.35s ease" }}
            />
          );
        })}

        {/* Active animated dotted connections + gliding golden pulses */}
        {activeEdges.map((e, idx) => {
          const sourceNode = byId[selectedId];
          const targetId = e.from === selectedId ? e.to : e.from;
          const targetNode = byId[targetId];
          if (!sourceNode || !targetNode) return null;
          const motionPath = `M ${sourceNode.x} ${sourceNode.y} L ${targetNode.x} ${targetNode.y}`;
          const dur = `${2.0 + (idx % 3) * 0.45}s`;

          return (
            <g key={`act-${e.from}-${e.to}`}>
              <line
                x1={sourceNode.x}
                y1={sourceNode.y}
                x2={targetNode.x}
                y2={targetNode.y}
                stroke="#a58143"
                strokeWidth={1.55}
                strokeDasharray="2.6 3.6"
                strokeLinecap="round"
                className="animate-dash-flow"
              />
              <circle
                r={2.2}
                fill="#b3872c"
                filter={`url(#${dotGlowId})`}
                opacity={0.9}
              >
                <animateMotion
                  dur={dur}
                  repeatCount="indefinite"
                  path={motionPath}
                  begin={`${idx * 0.28}s`}
                />
              </circle>
            </g>
          );
        })}

        {/* Nodes */}
        {graphNodes.map((n) => {
          const isSel = n.id === selectedId;
          const isConn = connectedIds.has(n.id);
          const isHov = hoveredId === n.id;
          const isFocused = isSel || isConn;
          const dimmed = !isFocused && !isHov;
          const palette = KIND_COLOR[n.kind];
          const showLabel = n.showLabelAlways || isFocused || isHov;
          const pillW = Math.max(46, n.label.length * 6.0 + 14);
          const labelY = n.y + n.r + (n.isHub ? 17 : 15);

          return (
            <g
              key={n.id}
              onClick={() => onSelect(n.id)}
              onMouseEnter={() => setHoveredId(n.id)}
              onMouseLeave={() => setHoveredId(null)}
              className="cursor-pointer"
              style={{
                opacity: dimmed ? 0.38 : 1,
                transition: "opacity 0.35s ease",
              }}
            >
              {/* Generous invisible hit area for effortless clicking */}
              <circle cx={n.x} cy={n.y} r={Math.max(n.r + 12, 22)} fill="transparent" />

              {/* Expanding pulse ring on selected node */}
              {isSel && (
                <circle
                  cx={n.x}
                  cy={n.y}
                  r={n.r + 6}
                  fill="none"
                  stroke="#b3872c"
                  strokeWidth={1.4}
                  className="animate-pulse-ring"
                  style={{ transformBox: "fill-box", transformOrigin: "center" }}
                />
              )}

              {/* Crisp static golden outer halo ring on selected (or hover) node */}
              {(isSel || isHov) && (
                <circle
                  cx={n.x}
                  cy={n.y}
                  r={n.r + (n.isHub ? 6 : 5.5)}
                  fill="none"
                  stroke={isSel ? "#b3872c" : "#cbb489"}
                  strokeWidth={isSel ? 1.5 : 1.1}
                  opacity={isSel ? 0.92 : 0.75}
                />
              )}

              {/* Soft shadow halo for central MindVault hub */}
              {n.isHub && (
                <circle
                  cx={n.x}
                  cy={n.y}
                  r={n.r + 4}
                  fill="#1e1a12"
                  opacity={0.08}
                />
              )}

              {/* Main node circle */}
              <circle
                cx={n.x}
                cy={n.y}
                r={n.r}
                fill={dimmed ? palette.muted : palette.fill}
                stroke="#fdfbf7"
                strokeWidth={n.isHub ? 2.5 : 1.5}
                style={{
                  transform: isSel ? "scale(1.1)" : isHov ? "scale(1.07)" : "scale(1)",
                  transformBox: "fill-box",
                  transformOrigin: "center",
                  transition: "transform 0.25s cubic-bezier(0.22, 1, 0.36, 1), fill 0.3s ease",
                }}
              />

              {/* Signature crisp inner pinhole dot on satellite nodes */}
              {!n.isHub && (
                <circle
                  cx={n.x}
                  cy={n.y}
                  r={Math.max(2.3, n.r * 0.27)}
                  fill="#fdfbf4"
                  style={{ pointerEvents: "none" }}
                />
              )}

              {/* Pill-backed label */}
              {showLabel && (
                <g style={{ pointerEvents: "none" }}>
                  <rect
                    x={n.x - pillW / 2}
                    y={labelY - 10}
                    width={pillW}
                    height={16}
                    rx={5}
                    fill="#fdfbf7"
                    fillOpacity={isFocused ? 0.92 : 0.75}
                  />
                  <text
                    x={n.x}
                    y={labelY + 1}
                    textAnchor="middle"
                    fontSize={compact ? 10.5 : 10.8}
                    fontWeight={isFocused || n.isHub ? 600 : 500}
                    fill={isFocused ? "#1e1a12" : "#7a7267"}
                    letterSpacing="-0.01em"
                  >
                    {n.label}
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </svg>

      {/* Floating bottom legend pill */}
      <div
        className={`pointer-events-none absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center rounded-full border border-line/90 bg-parchment/95 shadow-[0_6px_20px_-8px_rgba(30,26,18,0.2)] backdrop-blur-sm ${
          compact ? "gap-3.5 px-4 py-1.5 text-[11px]" : "gap-5 px-5 py-2 text-[12px]"
        } font-medium text-ink-soft`}
      >
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: KIND_COLOR.document.fill }} />
          Documents
        </span>
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: KIND_COLOR.concept.fill }} />
          Concepts
        </span>
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: KIND_COLOR.person.fill }} />
          People
        </span>
      </div>
    </div>
  );
}

export default function GraphView({
  selectedId: controlledId,
  onSelect: controlledOnSelect,
}: {
  selectedId?: string;
  onSelect?: (id: string) => void;
}) {
  const [internalId, setInternalId] = useState<string>("rag");
  const selectedId = controlledId ?? internalId;
  const setSelectedId = controlledOnSelect ?? setInternalId;

  const byId = useMemo(
    () => Object.fromEntries(graphNodes.map((n) => [n.id, n])),
    [],
  );
  const selected = byId[selectedId] ?? graphNodes[0];

  const connectedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const e of graphEdges) {
      if (e.from === selectedId) ids.add(e.to);
      if (e.to === selectedId) ids.add(e.from);
    }
    return [...ids];
  }, [selectedId]);

  const kindInfo = KIND_COLOR[selected.kind];

  return (
    <div className="flex h-full flex-col lg:flex-row">
      <div className="relative min-h-[320px] flex-1 sm:min-h-[380px]">
        <KnowledgeGraphCanvas selectedId={selectedId} onSelect={setSelectedId} />
      </div>

      <aside className="w-full shrink-0 border-t border-line bg-[#faf6ec] p-5 lg:w-72 lg:border-l lg:border-t-0">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-fog">
            Selected node
          </p>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-parchment px-2.5 py-0.5 text-[10px] font-semibold text-ink-soft">
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: kindInfo.fill }} />
            {kindInfo.label}
          </span>
        </div>
        <h4 className="mt-1.5 font-display text-[26px] leading-tight text-ink">
          {selected.label}
        </h4>
        <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">{selected.blurb}</p>
        <p className="mt-5 text-[10px] font-semibold uppercase tracking-[0.16em] text-fog">
          Connected to ({connectedIds.length})
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {connectedIds.map((id) => (
            <button
              key={id}
              onClick={() => setSelectedId(id)}
              className="rounded-full border border-line bg-parchment px-2.5 py-1 text-[11px] font-medium text-ink-soft transition hover:-translate-y-px hover:border-gold hover:text-ink"
            >
              {byId[id]?.label ?? id}
            </button>
          ))}
        </div>
      </aside>
    </div>
  );
}
