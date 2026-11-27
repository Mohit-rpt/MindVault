"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { X } from "lucide-react";
import styles from "./KnowledgeField.module.css";

/* ================= data ================= */

type NodeKind = "concept" | "keystone" | "olive" | "hub";
type ClusterId = "retrieval" | "architecture" | "memory" | "systems" | "evaluation";

type Node = {
  id: string;
  cluster: ClusterId | "hub";
  label: string;
  x: number;
  y: number;
  r: number;
  kind: NodeKind;
};

type Edge = { a: string; b: string; bridge?: boolean };

const NODES: Node[] = [
  { id: "hub", cluster: "hub", label: "Your Vault", x: 388, y: 262, r: 12, kind: "hub" },

  // Retrieval cluster
  { id: "r1", cluster: "retrieval", label: "RAG", x: 368, y: 104, r: 7.5, kind: "keystone" },
  { id: "r2", cluster: "retrieval", label: "Vector Search", x: 428, y: 84, r: 5.5, kind: "concept" },
  { id: "r3", cluster: "retrieval", label: "Embeddings", x: 468, y: 128, r: 5.5, kind: "concept" },
  { id: "r4", cluster: "retrieval", label: "Chunking", x: 352, y: 152, r: 5, kind: "concept" },
  { id: "r5", cluster: "retrieval", label: "Hybrid Search", x: 414, y: 152, r: 6.5, kind: "concept" },
  { id: "r6", cluster: "retrieval", label: "Re-ranking", x: 384, y: 196, r: 4.5, kind: "olive" },
  { id: "r7", cluster: "retrieval", label: "Recall@k", x: 452, y: 166, r: 4, kind: "concept" },

  // Architecture cluster
  { id: "a1", cluster: "architecture", label: "Pipelines", x: 478, y: 214, r: 5, kind: "concept" },
  { id: "a2", cluster: "architecture", label: "Indexing", x: 534, y: 190, r: 6.5, kind: "keystone" },
  { id: "a3", cluster: "architecture", label: "Latency", x: 568, y: 240, r: 5, kind: "concept" },
  { id: "a4", cluster: "architecture", label: "AI Architecture", x: 505, y: 268, r: 7, kind: "concept" },
  { id: "a5", cluster: "architecture", label: "Rerankers", x: 556, y: 302, r: 4.5, kind: "concept" },
  { id: "a6", cluster: "architecture", label: "Graph RAG", x: 462, y: 256, r: 4.5, kind: "concept" },

  // Memory cluster
  { id: "m1", cluster: "memory", label: "Persistent Memory", x: 356, y: 368, r: 5.5, kind: "concept" },
  { id: "m2", cluster: "memory", label: "Session Memory", x: 414, y: 352, r: 6.5, kind: "keystone" },
  { id: "m3", cluster: "memory", label: "Summaries", x: 452, y: 412, r: 5.5, kind: "concept" },
  { id: "m4", cluster: "memory", label: "Context Windows", x: 330, y: 420, r: 4.5, kind: "concept" },
  { id: "m5", cluster: "memory", label: "Consolidation", x: 398, y: 436, r: 6, kind: "concept" },
  { id: "m6", cluster: "memory", label: "Retention", x: 468, y: 378, r: 4, kind: "concept" },

  // Systems cluster
  { id: "s1", cluster: "systems", label: "Systems Thinking", x: 232, y: 192, r: 5.5, kind: "concept" },
  { id: "s2", cluster: "systems", label: "Feedback Loops", x: 286, y: 164, r: 4.5, kind: "concept" },
  { id: "s3", cluster: "systems", label: "Evaluation Loops", x: 208, y: 262, r: 6, kind: "concept" },
  { id: "s4", cluster: "systems", label: "Orchestration", x: 268, y: 252, r: 5.5, kind: "concept" },
  { id: "s5", cluster: "systems", label: "Observability", x: 300, y: 300, r: 4.5, kind: "olive" },
  { id: "s6", cluster: "systems", label: "Failure Modes", x: 238, y: 314, r: 5, kind: "concept" },

  // Evaluation cluster
  { id: "e1", cluster: "evaluation", label: "Benchmarks", x: 520, y: 398, r: 5, kind: "concept" },
  { id: "e2", cluster: "evaluation", label: "Precision@k", x: 574, y: 362, r: 4.5, kind: "concept" },
  { id: "e3", cluster: "evaluation", label: "Groundedness", x: 492, y: 452, r: 4.5, kind: "concept" },
  { id: "e4", cluster: "evaluation", label: "Retrieval Eval", x: 586, y: 428, r: 5, kind: "concept" },
];

const NODE_BY_ID = new Map(NODES.map((n) => [n.id, n]));

const EDGES: Edge[] = [
  // Retrieval (intra-cluster)
  { a: "r1", b: "r2" }, { a: "r1", b: "r4" }, { a: "r1", b: "r5" }, { a: "r1", b: "r6" },
  { a: "r2", b: "r3" }, { a: "r2", b: "r7" }, { a: "r3", b: "r7" }, { a: "r4", b: "r5" },
  { a: "r5", b: "r6" }, { a: "r5", b: "r7" },
  // Architecture
  { a: "a1", b: "a2" }, { a: "a1", b: "a4" }, { a: "a1", b: "a6" }, { a: "a2", b: "a3" },
  { a: "a2", b: "a4" }, { a: "a3", b: "a5" }, { a: "a4", b: "a5" }, { a: "a4", b: "a6" },
  { a: "a5", b: "a6" },
  // Memory
  { a: "m1", b: "m2" }, { a: "m1", b: "m4" }, { a: "m1", b: "m5" }, { a: "m2", b: "m3" },
  { a: "m2", b: "m5" }, { a: "m2", b: "m6" }, { a: "m3", b: "m5" }, { a: "m4", b: "m5" },
  { a: "m3", b: "m6" },
  // Systems
  { a: "s1", b: "s2" }, { a: "s1", b: "s3" }, { a: "s1", b: "s4" }, { a: "s2", b: "s4" },
  { a: "s3", b: "s4" }, { a: "s3", b: "s6" }, { a: "s4", b: "s5" }, { a: "s4", b: "s6" },
  { a: "s5", b: "s6" }, { a: "s2", b: "s3" },
  // Evaluation
  { a: "e1", b: "e2" }, { a: "e1", b: "e3" }, { a: "e1", b: "e4" }, { a: "e2", b: "e4" },
  { a: "e3", b: "e4" },
  // Consolidation hub links
  { a: "hub", b: "r5" }, { a: "hub", b: "a4" }, { a: "hub", b: "m5" }, { a: "hub", b: "s4" },
  // Long meaningful bridges between distant clusters
  { a: "r5", b: "a1", bridge: true },
  { a: "s4", b: "r6", bridge: true },
  { a: "m2", b: "a4", bridge: true },
  { a: "s5", b: "m1", bridge: true },
  { a: "m3", b: "e1", bridge: true },
  { a: "e2", b: "a5", bridge: true },
];

const edgeKey = (a: string, b: string) => [a, b].sort().join("|");

const ADJ = new Map<string, string[]>();
const EDGE_KEYS = new Map<string, Edge>();
for (const e of EDGES) {
  ADJ.set(e.a, [...(ADJ.get(e.a) ?? []), e.b]);
  ADJ.set(e.b, [...(ADJ.get(e.b) ?? []), e.a]);
  EDGE_KEYS.set(edgeKey(e.a, e.b), e);
}

type DocType = "PDF" | "MD" | "DOCX" | "URL" | "TXT";
type Doc = {
  id: string;
  name: string;
  sub: string;
  ext: DocType;
  color: string;
  x: number;
  y: number;
  links: string[];
  enterX: number;
  enterY: number;
};

const DOCS: Doc[] = [
  { id: "paper", name: "Research Paper", sub: "PDF · 48 CHUNKS", ext: "PDF", color: "#bd4532", x: 446, y: 12, links: ["r2", "r3"], enterX: 42, enterY: -34 },
  { id: "spec", name: "Product Spec", sub: "DOCX · 24 CHUNKS", ext: "DOCX", color: "#3471ad", x: 500, y: 92, links: ["a2", "r3"], enterX: 48, enterY: -8 },
  { id: "notes", name: "Technical Notes", sub: "MD · 32 CHUNKS", ext: "MD", color: "#5e735c", x: 96, y: 92, links: ["r4", "s4"], enterX: -46, enterY: -28 },
  { id: "arxiv", name: "Retrieval Paper", sub: "URL · arxiv.org", ext: "URL", color: "#aa8130", x: 88, y: 452, links: ["r1", "s3"], enterX: -50, enterY: 36 },
  { id: "meeting", name: "Q3 Planning", sub: "TXT · 12 CHUNKS", ext: "TXT", color: "#898277", x: 246, y: 506, links: ["m4", "m5"], enterX: 0, enterY: 48 },
];

const INGEST_META: Record<string, { identify: string; settle: string }> = {
  paper: { identify: "LINK  VECTOR SEARCH · EMBEDDINGS", settle: "SETTLE  RETRIEVAL CLUSTER" },
  spec: { identify: "LINK  INDEXING · PIPELINES", settle: "SETTLE  ARCHITECTURE CLUSTER" },
  notes: { identify: "LINK  ORCHESTRATION · CHUNKING", settle: "SETTLE  SYSTEMS CLUSTER" },
  arxiv: { identify: "LINK  RAG · EVALUATION LOOPS", settle: "SETTLE  RAG PAPER BRIDGED" },
  meeting: { identify: "LINK  CONSOLIDATION · CONTEXT", settle: "SETTLE  MEMORY CLUSTER" },
};

const CLUSTERS: { id: ClusterId; name: string; x: number; y: number }[] = [
  { id: "retrieval", name: "Retrieval", x: 296, y: 78 },
  { id: "architecture", name: "Architecture", x: 548, y: 162 },
  { id: "memory", name: "Memory", x: 412, y: 470 },
  { id: "systems", name: "Systems", x: 226, y: 146 },
  { id: "evaluation", name: "Evaluation", x: 544, y: 344 },
];

/* ================= component ================= */

export default function KnowledgeField() {
  const [mode, setMode] = useState<"network" | "connections">("network");
  const [hovered, setHovered] = useState<{ type: "node" | "doc" | "cluster"; id: string } | null>(null);
  const [selected, setSelected] = useState<{ type: "node" | "doc"; id: string } | null>(null);
  const [selectedCluster, setSelectedCluster] = useState<ClusterId | null>(null);
  const [cycle, setCycle] = useState<number>(() =>
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? 3 // land on the idle step — static network for reduced motion
      : 0,
  );

  const frameRef = useRef<HTMLDivElement>(null);
  const parallaxRef = useRef<HTMLDivElement>(null);
  const pointerRef = useRef({ nx: 0, ny: 0, tx: 0, ty: 0 });

  /* consolidation cycle: 1.5s per step — ingest → identify → settle → idle */
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    const t = window.setInterval(() => setCycle((c) => c + 1), 1500);
    return () => window.clearInterval(t);
  }, []);

  const STEP_PHASES = ["ingest", "identify", "settle", "idle"] as const;
  const phase = STEP_PHASES[cycle % 4];
  const cycleDoc = DOCS[Math.floor(cycle / 4) % DOCS.length].id;

  /* subtle 3D parallax without re-rendering */
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    let raf = 0;
    const tick = () => {
      const p = pointerRef.current;
      p.nx += (p.tx - p.nx) * 0.06;
      p.ny += (p.ty - p.ny) * 0.06;
      if (parallaxRef.current) {
        parallaxRef.current.style.transform = `perspective(1150px) rotateY(${(p.nx * 6.5).toFixed(3)}deg) rotateX(${(-p.ny * 5.5).toFixed(3)}deg)`;
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, []);

  const onPointerMove = useCallback((e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse") return;
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect) return;
    pointerRef.current.tx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
    pointerRef.current.ty = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
  }, []);

  const resetPointer = useCallback(() => {
    pointerRef.current.tx = 0;
    pointerRef.current.ty = 0;
  }, []);

  const toggleNodeSelect = useCallback((id: string) => {
    setSelected((prev) => (prev?.type === "node" && prev.id === id ? null : { type: "node", id }));
  }, []);
  const toggleDocSelect = useCallback((id: string) => {
    setSelected((prev) => (prev?.type === "doc" && prev.id === id ? null : { type: "doc", id }));
  }, []);

  /* focus sets for dimming / highlighting */
  const focus = useMemo(() => {
    const nodeFocus = (id: string) => {
      const nodes = new Set<string>([id, ...(ADJ.get(id) ?? [])]);
      const keys = new Set<string>();
      for (const e of EDGES) if (e.a === id || e.b === id) keys.add(edgeKey(e.a, e.b));
      return { nodes, keys };
    };
    const docFocus = (id: string) => {
      const doc = DOCS.find((d) => d.id === id);
      const nodes = new Set<string>(doc ? doc.links : []);
      const keys = new Set<string>((doc?.links ?? []).map((l) => `doc|${id}|${l}`));
      return { nodes, keys };
    };
    const clusterFocus = (id: string) => {
      const nodes = new Set<string>(NODES.filter((n) => n.cluster === id).map((n) => n.id));
      const keys = new Set<string>();
      for (const e of EDGES) if (nodes.has(e.a) || nodes.has(e.b)) keys.add(edgeKey(e.a, e.b));
      return { nodes, keys };
    };

    if (hovered?.type === "node" || (selected?.type === "node" && !hovered)) {
      return nodeFocus(hovered?.type === "node" ? hovered.id : (selected as { id: string }).id);
    }
    if (hovered?.type === "doc" || (selected?.type === "doc" && !hovered)) {
      return docFocus(hovered?.type === "doc" ? hovered.id : (selected as { id: string }).id);
    }
    if (hovered?.type === "cluster") return clusterFocus(hovered.id);
    if (selectedCluster) return clusterFocus(selectedCluster);
    return null;
  }, [hovered, selected, selectedCluster]);

  const focusActive = focus !== null;

  const statusText = useMemo(() => {
    const doc = DOCS.find((d) => d.id === cycleDoc) ?? DOCS[0];
    const meta = INGEST_META[doc.id];
    if (phase === "ingest") return `INGEST  ${doc.name.toUpperCase().replace(/ /g, " ")}`;
    if (phase === "identify") return meta.identify;
    if (phase === "settle") return meta.settle;
    return "IDLE  —  MONITORING VAULT";
  }, [cycleDoc, phase]);

  const cycleTargets = useMemo(() => new Set((DOCS.find((d) => d.id === cycleDoc) ?? DOCS[0]).links), [cycleDoc]);

  const selectedClusterInfo = selectedCluster
    ? {
        nodeList: NODES.filter((n) => n.cluster === selectedCluster),
        docs: DOCS.filter((d) => d.links.some((l) => NODES.find((n) => n.id === l)?.cluster === selectedCluster)),
        name: CLUSTERS.find((c) => c.id === selectedCluster)?.name ?? "",
      }
    : null;

  return (
    <div
      ref={frameRef}
      className={styles.frame}
      onPointerMove={onPointerMove}
      onPointerLeave={resetPointer}
      role="img"
      aria-label="Organic interactive knowledge network connecting five clusters — retrieval, architecture, memory, systems and evaluation — linked by documents in your vault."
    >
      <div className={styles.viewport}>
        <div ref={parallaxRef} className={styles.parallax}>
          <svg viewBox="0 0 640 560" className={styles.canvas} role="presentation">
            <defs>
              <radialGradient id="mv-node" cx="38%" cy="34%" r="72%">
                <stop offset="0%" stopColor="#48423a" />
                <stop offset="55%" stopColor="#332f27" />
                <stop offset="100%" stopColor="#201d17" />
              </radialGradient>
              <radialGradient id="mv-gold" cx="38%" cy="34%" r="75%">
                <stop offset="0%" stopColor="#e2bd63" />
                <stop offset="55%" stopColor="#b3872c" />
                <stop offset="100%" stopColor="#7c5a17" />
              </radialGradient>
              <radialGradient id="mv-olive" cx="38%" cy="34%" r="75%">
                <stop offset="0%" stopColor="#8a8d64" />
                <stop offset="100%" stopColor="#565a3c" />
              </radialGradient>
              <radialGradient id="mv-hub" cx="40%" cy="36%" r="75%">
                <stop offset="0%" stopColor="#36312a" />
                <stop offset="100%" stopColor="#141109" />
              </radialGradient>
              <radialGradient id="mv-glow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#c8a04a" stopOpacity="0.32" />
                <stop offset="55%" stopColor="#c8a04a" stopOpacity="0.08" />
                <stop offset="100%" stopColor="#c8a04a" stopOpacity="0" />
              </radialGradient>
            </defs>

            {/* soft consolidation glow behind the hub */}
            <ellipse cx="388" cy="262" rx="150" ry="132" fill="url(#mv-glow)" pointerEvents="none" />

            {/* document → concept edges (subtle) */}
            {DOCS.map((d) =>
              d.links.map((l) => {
                const n = NODE_BY_ID.get(l);
                if (!n) return null;
                const cardCx = d.x + 62;
                const cardCy = d.y + 17;
                const active =
                  (hovered?.type === "doc" && hovered.id === d.id) ||
                  (selected?.type === "doc" && selected.id === d.id) ||
                  (cycleDoc === d.id && phase !== "idle");
                return (
                  <line
                    key={`${d.id}-${l}`}
                    x1={cardCx}
                    y1={cardCy}
                    x2={n.x}
                    y2={n.y}
                    stroke={active ? "#b3872c" : "#d9d2c0"}
                    strokeWidth={active ? 1.4 : 1}
                    strokeDasharray={active ? "3 4" : "2 4"}
                    opacity={focusActive && !focus?.keys.has(`doc|${d.id}|${l}`) && !active ? 0.15 : active ? 1 : 0.8}
                    className={active ? styles.edgeMatch : undefined}
                  />
                );
              }),
            )}

            {/* network edges */}
            {EDGES.map((e) => {
              const a = NODE_BY_ID.get(e.a);
              const b = NODE_BY_ID.get(e.b);
              if (!a || !b) return null;
              const key = edgeKey(e.a, e.b);
              const isMatch = focus?.keys.has(key) ?? false;
              const inConnectionsFocus = mode === "connections";
              const klass = isMatch
                ? styles.edgeMatch
                : inConnectionsFocus && e.bridge
                  ? styles.edgeBridgeHot
                  : e.bridge
                    ? styles.edgeBridge
                    : inConnectionsFocus
                      ? `${styles.edge} ${styles.edgeQuietInConnections}`
                      : focusActive
                        ? `${styles.edge} ${styles.edgeFaded}`
                        : styles.edge;
              return (
                <line key={key} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={klass} />
              );
            })}

            {/* traveling recall pulses along two bridges */}
            {["m2|a4", "r5|a1"].map((k) => {
              const e = EDGE_KEYS.get(k);
              const a = e && NODE_BY_ID.get(e.a);
              const b = e && NODE_BY_ID.get(e.b);
              if (!a || !b) return null;
              return (
                <circle key={`pulse-${k}`} r="2.6" fill="#c5973b" opacity="0.95" pointerEvents="none">
                  <animateMotion
                    dur="3.6s"
                    repeatCount="indefinite"
                    path={`M ${a.x} ${a.y} Q ${(a.x + b.x) / 2 + 14} ${(a.y + b.y) / 2 - 18} ${b.x} ${b.y}`}
                  />
                </circle>
              );
            })}

            {/* nodes */}
            {NODES.map((n, i) => {
              const isHub = n.kind === "hub";
              const inFocus = focus?.nodes.has(n.id) ?? false;
              const dimmed = focusActive && !inFocus;
              const isCycleTarget = cycleTargets.has(n.id) && phase !== "idle" && phase !== "ingest";
              const isHot = isCycleTarget || inFocus;
              const fill = n.kind === "keystone" ? "url(#mv-gold)" : n.kind === "olive" ? "url(#mv-olive)" : n.kind === "hub" ? "url(#mv-hub)" : "url(#mv-node)";
              const showLabel =
                n.kind === "keystone" || isHot || n.cluster === "hub";
              const driftClass = isHub ? "" : i % 3 === 0 ? styles.driftA : i % 3 === 1 ? styles.driftB : styles.driftC;
              const driftStyle: CSSProperties = isHub ? {} : { animationDelay: `${(i * 1.37) % 9}s` };

              return (
                <g
                  key={n.id}
                  className={`${styles.node} ${dimmed ? styles.nodeFaded : ""} ${isHot ? styles.nodeTarget : ""}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${n.label} concept node`}
                  onMouseEnter={() => setHovered({ type: "node", id: n.id })}
                  onMouseLeave={() => setHovered(null)}
                  onFocus={() => setHovered({ type: "node", id: n.id })}
                  onBlur={() => setHovered(null)}
                  onClick={() => toggleNodeSelect(n.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      toggleNodeSelect(n.id);
                    }
                  }}
                >
                  <circle cx={n.x} cy={n.y} r={Math.max(n.r + 9, 15)} fill="transparent" />
                  <g className={driftClass} style={driftStyle}>
                    <g className={`${styles.nodeCore} ${phase === "settle" && cycleTargets.has(n.id) ? styles.nodeSettle : ""}`}>
                      {isHub && <circle cx={n.x} cy={n.y} r={n.r + 4.5} fill="none" stroke="#b3872c" strokeOpacity="0.35" strokeWidth="1" strokeDasharray="2 4" />}
                      <circle cx={n.x} cy={n.y} r={n.r} fill={fill} stroke="#f7f5f0" strokeWidth={isHub ? 2 : 1.2} />
                      {isHub && <circle cx={n.x} cy={n.y} r="4.2" fill="#c8a04a" />}
                      <circle className={styles.nodeHalo} cx={n.x} cy={n.y} r={n.r + 3} />
                    </g>
                  </g>
                  {showLabel && (
                    <text
                      x={n.x}
                      y={n.y + n.r + (isHub ? 18 : 14)}
                      textAnchor="middle"
                      className={styles.docSub}
                      style={{ fontSize: isHub ? 7 : 8, fontWeight: 700, fill: isHot ? "#a87c33" : "#6f675a", letterSpacing: "0.08em", textTransform: "uppercase", pointerEvents: "none" }}
                    >
                      {n.label}
                    </text>
                  )}
                </g>
              );
            })}

            {/* cluster labels */}
            {CLUSTERS.map((c) => (
              <text
                key={c.id}
                x={c.x}
                y={c.y}
                textAnchor="middle"
                className={`${styles.clusterLabel} ${selectedCluster === c.id || mode === "connections" ? styles.clusterLabelActive : ""}`}
                role="button"
                tabIndex={0}
                aria-label={`${c.name} cluster — view contents`}
                onMouseEnter={() => setHovered({ type: "cluster", id: c.id })}
                onMouseLeave={() => setHovered(null)}
                onClick={() => setSelectedCluster((p) => (p === c.id ? null : c.id))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelectedCluster((p) => (p === c.id ? null : c.id));
                  }
                }}
              >
                {c.name}
              </text>
            ))}

            {/* document cards at the periphery */}
            {DOCS.map((d) => {
              const isCycle = cycleDoc === d.id && phase !== "idle";
              const isDocFocused =
                (hovered?.type === "doc" && hovered.id === d.id) ||
                (selected?.type === "doc" && selected.id === d.id);
              const linkedToFocus = focus ? d.links.some((l) => focus.nodes.has(l)) : false;
              const dimmed = focusActive && !isDocFocused && !isCycle && !linkedToFocus;
              return (
                <g
                  key={d.id}
                  className={`${styles.docCard} ${isCycle ? styles.docActive : ""} ${dimmed && selected === null ? styles.docFaded : ""}`}
                  transform={`translate(${d.x}, ${d.y})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${d.name} document — highlight linked knowledge`}
                  onMouseEnter={() => setHovered({ type: "doc", id: d.id })}
                  onMouseLeave={() => setHovered(null)}
                  onFocus={() => setHovered({ type: "doc", id: d.id })}
                  onBlur={() => setHovered(null)}
                  onClick={() => toggleDocSelect(d.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      toggleDocSelect(d.id);
                    }
                  }}
                >
                  <g
                    className={styles.docInner}
                    style={{ "--enter-x": `${d.enterX}px`, "--enter-y": `${d.enterY}px` } as CSSProperties}
                  >
                    <rect width="124" height="34" rx="7" fill="#fffdf6" stroke="#e0d8c6" strokeWidth="1" />
                    <rect className={styles.docBadge} x="5" y="5.5" width="23" height="23" rx="5" fill={d.color} />
                    <text className={styles.docExt} x="16.5" y="19.5" textAnchor="middle">{d.ext}</text>
                    <text className={styles.docLabel} x="34" y="15">{d.name}</text>
                    <text className={styles.docSub} x="34" y="24.5">{d.sub}</text>
                  </g>
                </g>
              );
            })}
          </svg>
        </div>

        {/* mode toggle */}
        <div className={styles.toggle} role="group" aria-label="Network visualization mode">
          {(["network", "connections"] as const).map((m) => (
            <button
              key={m}
              className={`${styles.toggleBtn} ${mode === m ? styles.toggleBtnActive : ""}`}
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
            >
              {m}
            </button>
          ))}
        </div>

        {/* live consolidation status readout */}
        <div className={styles.status} aria-live="polite">
          <span className={styles.statusDot} />
          <span className={styles.statusText}>{statusText}</span>
        </div>

        {/* legend */}
        <div className={styles.legend} aria-hidden="true">
          <span className={styles.legendItem}>
            <svg width="10" height="10"><circle cx="5" cy="5" r="4" fill="#332f27" /></svg>
            Concepts
          </span>
          <span className={styles.legendItem}>
            <svg width="10" height="10"><circle cx="5" cy="5" r="4" fill="#b3872c" /></svg>
            Keystones
          </span>
          <span className={styles.legendItem}>
            <span className={styles.legendEdge} />
            Bridges
          </span>
        </div>

        {/* cluster detail panel */}
        {selectedClusterInfo && selectedCluster && (
          <div className={styles.panel} role="dialog" aria-label={`${selectedClusterInfo.name} cluster contents`}>
            <button className={styles.panelClose} onClick={() => setSelectedCluster(null)} aria-label="Close cluster panel">
              <X size={13} />
            </button>
            <p className={styles.panelTag}>Cluster</p>
            <h3 className={styles.panelTitle}>{selectedClusterInfo.name}</h3>
            <div className={styles.panelList}>
              {selectedClusterInfo.nodeList.filter((n) => n.id !== "hub").slice(0, 6).map((n) => (
                <span key={n.id} className={styles.panelChip}>{n.label}</span>
              ))}
            </div>
            {selectedClusterInfo.docs.length > 0 && (
              <div className="mt-2.5 border-t border-line/70 pt-2.5">
                <p className={styles.panelTag} style={{ color: "#97907f" }}>Sources</p>
                {selectedClusterInfo.docs.map((d) => (
                  <div key={d.id} className={styles.panelDoc}>
                    <span className={styles.panelDocBadge} style={{ background: d.color }}>{d.ext}</span>
                    {d.name}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
