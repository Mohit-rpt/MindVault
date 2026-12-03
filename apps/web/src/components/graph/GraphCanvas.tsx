import React, { useId, useMemo, useRef, useState } from 'react';
import { Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import type { GraphNeighborhoodEdgeDto, GraphNeighborhoodNodeDto } from '@mindvault/shared';
import {
  GRAPH_COLORS,
  GRAPH_HUB_RADIUS,
  GRAPH_VIEWBOX,
  KIND_COLOR,
  formatEdgeLabel,
  formatNodeLabel,
  getSatelliteRadius,
  mapEntityTypeToKind,
  type LandingGraphNodeKind,
} from './graphTheme';

interface GraphCanvasProps {
  nodes: GraphNeighborhoodNodeDto[];
  edges: GraphNeighborhoodEdgeDto[];
  centerEntityId?: string | null;
  selectedEntityId?: string | null;
  selectedRelationId?: string | null;
  onSelectNode: (nodeId: string) => void;
  onSelectEdge: (edgeId: string) => void;
  onExpandNode: (nodeId: string) => void;
}

interface NodePosition {
  id: string;
  x: number;
  y: number;
  radius: number;
  isHub: boolean;
  kind: LandingGraphNodeKind;
  node: GraphNeighborhoodNodeDto;
}

export const GraphCanvas: React.FC<GraphCanvasProps> = ({
  nodes,
  edges,
  centerEntityId,
  selectedEntityId,
  selectedRelationId,
  onSelectNode,
  onSelectEdge,
  onExpandNode,
}) => {
  const uid = useId().replace(/:/g, '');
  const containerRef = useRef<HTMLDivElement>(null);

  // Pan & Zoom transform state
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [panStart, setPanStart] = useState({ x: 0, y: 0 });

  // Hover state
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);

  // Dragging node state
  const [draggedNodeId, setDraggedNodeId] = useState<string | null>(null);
  const [customPositions, setCustomPositions] = useState<Record<string, { x: number; y: number }>>(
    {},
  );

  const glowId = `mv-hub-glow-${uid}`;
  const dotGlowId = `mv-dot-glow-${uid}`;

  // Compute node positions aligned to the 560x445 landing-page orbital proportions (92, 164, 220)
  const nodePositions = useMemo(() => {
    const map = new Map<string, NodePosition>();
    if (nodes.length === 0) return map;

    const { centerX, centerY, orbitRadii } = GRAPH_VIEWBOX;

    // Only treat the explicit workspace centerEntityId as the hub node
    const hubNode = centerEntityId ? nodes.find((n) => n.id === centerEntityId) : undefined;
    const satelliteNodes = hubNode ? nodes.filter((n) => n.id !== hubNode.id) : nodes;

    if (hubNode) {
      const custom = customPositions[hubNode.id];
      map.set(hubNode.id, {
        id: hubNode.id,
        x: custom ? custom.x : centerX,
        y: custom ? custom.y : centerY,
        radius: GRAPH_HUB_RADIUS,
        isHub: true,
        kind: mapEntityTypeToKind(hubNode.entityType),
        node: hubNode,
      });
    }

    const innerRingCount = Math.min(6, satelliteNodes.length);
    const outerRingCount = Math.max(0, satelliteNodes.length - innerRingCount);

    satelliteNodes.forEach((node, idx) => {
      const custom = customPositions[node.id];
      const isInner = idx < innerRingCount;
      const ringRadius = isInner ? orbitRadii[0] : orbitRadii[1];
      const ringCount = isInner ? innerRingCount : outerRingCount;
      const ringIndex = isInner ? idx : idx - innerRingCount;
      const angleOffset = isInner
        ? -Math.PI / 2
        : -Math.PI / 2 + Math.PI / Math.max(1, innerRingCount);
      const angle = angleOffset + (2 * Math.PI * ringIndex) / Math.max(1, ringCount);

      const px = custom ? custom.x : centerX + ringRadius * Math.cos(angle);
      const py = custom ? custom.y : centerY + ringRadius * Math.sin(angle);

      map.set(node.id, {
        id: node.id,
        x: px,
        y: py,
        radius: getSatelliteRadius(node.degree),
        isHub: false,
        kind: mapEntityTypeToKind(node.entityType),
        node,
      });
    });

    return map;
  }, [nodes, centerEntityId, customPositions]);

  // Zoom handlers
  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.1 : -0.1;
    setZoom((prev) => Math.max(0.4, Math.min(2.5, prev + delta)));
  };

  const handleZoomIn = () => setZoom((prev) => Math.min(2.5, prev + 0.2));
  const handleZoomOut = () => setZoom((prev) => Math.max(0.4, prev - 0.2));
  const handleResetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setCustomPositions({});
  };

  // Pan & Drag handlers
  const handleMouseDown = (e: React.MouseEvent) => {
    if (draggedNodeId) return;
    setIsPanning(true);
    setPanStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (draggedNodeId && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const scaleX = GRAPH_VIEWBOX.width / rect.width;
      const scaleY = GRAPH_VIEWBOX.height / rect.height;
      const rawX = (e.clientX - rect.left - pan.x - rect.width / 2) / zoom + rect.width / 2;
      const rawY = (e.clientY - rect.top - pan.y - rect.height / 2) / zoom + rect.height / 2;

      setCustomPositions((prev) => ({
        ...prev,
        [draggedNodeId]: {
          x: rawX * scaleX,
          y: rawY * scaleY,
        },
      }));
      return;
    }

    if (isPanning) {
      setPan({ x: e.clientX - panStart.x, y: e.clientY - panStart.y });
    }
  };

  const handleMouseUp = () => {
    setIsPanning(false);
    setDraggedNodeId(null);
  };

  // Connected nodes & edges for focus/dimming (matches GraphView.tsx)
  const focusNodeId = selectedEntityId || centerEntityId || null;
  const activeNodeId = hoveredNodeId || focusNodeId;

  const { connectedIds, connectedEdgeSet } = useMemo(() => {
    const nodeIds = new Set<string>();
    const edgeSet = new Set<string>();
    if (!activeNodeId) return { connectedIds: nodeIds, connectedEdgeSet: edgeSet };
    nodeIds.add(activeNodeId);
    for (const e of edges) {
      if (e.source === activeNodeId || e.target === activeNodeId) {
        edgeSet.add(e.id);
        nodeIds.add(e.source);
        nodeIds.add(e.target);
      }
    }
    return { connectedIds: nodeIds, connectedEdgeSet: edgeSet };
  }, [edges, activeNodeId]);

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      className="relative flex h-full w-full items-center justify-center overflow-hidden bg-[#fdfbf7] select-none cursor-grab active:cursor-grabbing"
    >
      <svg
        viewBox={`0 0 ${GRAPH_VIEWBOX.width} ${GRAPH_VIEWBOX.height}`}
        preserveAspectRatio="xMidYMid meet"
        className="h-full w-full select-none"
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          transformOrigin: 'center center',
          transition: isPanning || draggedNodeId ? 'none' : 'transform 0.15s ease-out',
        }}
      >
        <defs>
          <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={GRAPH_COLORS.glowStart} stopOpacity="0.46" />
            <stop offset="48%" stopColor={GRAPH_COLORS.glowMid} stopOpacity="0.18" />
            <stop offset="100%" stopColor={GRAPH_COLORS.canvasBg} stopOpacity="0" />
          </radialGradient>
          <filter id={dotGlowId} x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="2" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Warm ambient radial glow centered on the hub */}
        <circle
          cx={GRAPH_VIEWBOX.centerX}
          cy={GRAPH_VIEWBOX.centerY}
          r={GRAPH_VIEWBOX.glowRadius}
          fill={`url(#${glowId})`}
          className="animate-hub-breathe"
          style={{ transformOrigin: `${GRAPH_VIEWBOX.centerX}px ${GRAPH_VIEWBOX.centerY}px` }}
        />

        {/* Subtle concentric orbital guide rings (92, 164, 220) */}
        <circle
          cx={GRAPH_VIEWBOX.centerX}
          cy={GRAPH_VIEWBOX.centerY}
          r={GRAPH_VIEWBOX.orbitRadii[0]}
          fill="none"
          stroke={GRAPH_COLORS.orbitInner}
          strokeWidth={1}
          opacity={0.7}
        />
        <circle
          cx={GRAPH_VIEWBOX.centerX}
          cy={GRAPH_VIEWBOX.centerY}
          r={GRAPH_VIEWBOX.orbitRadii[1]}
          fill="none"
          stroke={GRAPH_COLORS.orbitInner}
          strokeWidth={1}
          strokeDasharray="3 5"
          opacity={0.65}
          className="animate-orbit-slow"
          style={{ transformOrigin: `${GRAPH_VIEWBOX.centerX}px ${GRAPH_VIEWBOX.centerY}px` }}
        />
        <circle
          cx={GRAPH_VIEWBOX.centerX}
          cy={GRAPH_VIEWBOX.centerY}
          r={GRAPH_VIEWBOX.orbitRadii[2]}
          fill="none"
          stroke={GRAPH_COLORS.orbitOuter}
          strokeWidth={0.8}
          opacity={0.45}
        />

        {/* 1. Inactive subtle background edges */}
        <g className="edges-inactive-layer">
          {edges.map((edge) => {
            const isEdgeActive =
              connectedEdgeSet.has(edge.id) ||
              selectedRelationId === edge.id ||
              hoveredEdgeId === edge.id;
            if (isEdgeActive) return null;

            const srcPos = nodePositions.get(edge.source);
            const tgtPos = nodePositions.get(edge.target);
            if (!srcPos || !tgtPos) return null;

            return (
              <g
                key={`bg-${edge.id}`}
                className="cursor-pointer"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectEdge(edge.id);
                }}
                onMouseEnter={() => setHoveredEdgeId(edge.id)}
                onMouseLeave={() => setHoveredEdgeId(null)}
              >
                <line
                  x1={srcPos.x}
                  y1={srcPos.y}
                  x2={tgtPos.x}
                  y2={tgtPos.y}
                  stroke="transparent"
                  strokeWidth={14}
                />
                <line
                  x1={srcPos.x}
                  y1={srcPos.y}
                  x2={tgtPos.x}
                  y2={tgtPos.y}
                  stroke={GRAPH_COLORS.edgeInactive}
                  strokeWidth={1}
                  opacity={0.42}
                  style={{ transition: 'opacity 0.35s ease' }}
                />
              </g>
            );
          })}
        </g>

        {/* 2. Active animated dotted connections + gliding golden pulses + relationship labels */}
        <g className="edges-active-layer">
          {edges.map((edge, idx) => {
            const isEdgeActive =
              connectedEdgeSet.has(edge.id) ||
              selectedRelationId === edge.id ||
              hoveredEdgeId === edge.id;
            if (!isEdgeActive) return null;

            const srcPos = nodePositions.get(edge.source);
            const tgtPos = nodePositions.get(edge.target);
            if (!srcPos || !tgtPos) return null;

            const motionPath = `M ${srcPos.x} ${srcPos.y} L ${tgtPos.x} ${tgtPos.y}`;
            const dur = `${2.0 + (idx % 3) * 0.45}s`;
            const midX = (srcPos.x + tgtPos.x) / 2;
            const midY = (srcPos.y + tgtPos.y) / 2;
            const relText = formatEdgeLabel(edge.label);
            const relPillW = Math.max(36, relText.length * 5.2 + 12);

            return (
              <g
                key={`act-${edge.id}`}
                className="cursor-pointer"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectEdge(edge.id);
                }}
                onMouseEnter={() => setHoveredEdgeId(edge.id)}
                onMouseLeave={() => setHoveredEdgeId(null)}
              >
                <line
                  x1={srcPos.x}
                  y1={srcPos.y}
                  x2={tgtPos.x}
                  y2={tgtPos.y}
                  stroke="transparent"
                  strokeWidth={14}
                />
                <line
                  x1={srcPos.x}
                  y1={srcPos.y}
                  x2={tgtPos.x}
                  y2={tgtPos.y}
                  stroke={GRAPH_COLORS.edgeActive}
                  strokeWidth={1.55}
                  strokeDasharray="2.6 3.6"
                  strokeLinecap="round"
                  className="animate-dash-flow"
                />
                <circle
                  r={2.2}
                  fill={GRAPH_COLORS.pulseDot}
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

                {/* Pill-backed relationship label on hover/selection for clean edge evidence discovery */}
                {(hoveredEdgeId === edge.id || selectedRelationId === edge.id) && (
                  <g style={{ pointerEvents: 'none' }}>
                    <rect
                      x={midX - relPillW / 2}
                      y={midY - 8}
                      width={relPillW}
                      height={14}
                      rx={5}
                      fill={GRAPH_COLORS.canvasBg}
                      fillOpacity={0.94}
                      stroke={GRAPH_COLORS.edgeActive}
                      strokeWidth={0.7}
                    />
                    <text
                      x={midX}
                      y={midY + 2}
                      textAnchor="middle"
                      fontSize={8.5}
                      fontWeight={600}
                      fill={GRAPH_COLORS.edgeActive}
                      letterSpacing="0.02em"
                    >
                      {relText}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </g>

        {/* 3. Nodes */}
        <g className="nodes-layer">
          {Array.from(nodePositions.values()).map((pos) => {
            const isSel = selectedEntityId === pos.id || (!selectedEntityId && centerEntityId === pos.id);
            const isConn = connectedIds.has(pos.id);
            const isHov = hoveredNodeId === pos.id;
            const isFocused = !activeNodeId || isSel || isConn;
            const dimmed = Boolean(activeNodeId) && !isFocused && !isHov;
            const palette = KIND_COLOR[pos.kind];
            const displayLabel = formatNodeLabel(pos.node.label);
            const pillW = Math.max(46, displayLabel.length * 6.0 + 14);
            const labelY = pos.y + pos.radius + (pos.isHub ? 17 : 15);

            return (
              <g
                key={pos.id}
                className="cursor-pointer"
                style={{
                  opacity: dimmed ? 0.38 : 1,
                  transition: 'opacity 0.35s ease',
                }}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  setDraggedNodeId(pos.id);
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectNode(pos.id);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onExpandNode(pos.id);
                }}
                onMouseEnter={() => setHoveredNodeId(pos.id)}
                onMouseLeave={() => setHoveredNodeId(null)}
              >
                {/* Generous invisible hit area */}
                <circle cx={pos.x} cy={pos.y} r={Math.max(pos.radius + 12, 22)} fill="transparent" />

                {/* Expanding pulse ring on selected node */}
                {isSel && (
                  <circle
                    cx={pos.x}
                    cy={pos.y}
                    r={pos.radius + 6}
                    fill="none"
                    stroke={GRAPH_COLORS.pulseRing}
                    strokeWidth={1.4}
                    className="animate-pulse-ring"
                    style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
                  />
                )}

                {/* Crisp static golden outer halo ring on selected or hovered node */}
                {(isSel || isHov) && (
                  <circle
                    cx={pos.x}
                    cy={pos.y}
                    r={pos.radius + (pos.isHub ? 6 : 5.5)}
                    fill="none"
                    stroke={isSel ? GRAPH_COLORS.pulseRing : GRAPH_COLORS.hoverHalo}
                    strokeWidth={isSel ? 1.5 : 1.1}
                    opacity={isSel ? 0.92 : 0.75}
                  />
                )}

                {/* Soft shadow halo for central hub node */}
                {pos.isHub && (
                  <circle
                    cx={pos.x}
                    cy={pos.y}
                    r={pos.radius + 4}
                    fill={GRAPH_COLORS.hubShadow}
                    opacity={0.08}
                  />
                )}

                {/* Main node circle */}
                <circle
                  cx={pos.x}
                  cy={pos.y}
                  r={pos.radius}
                  fill={dimmed ? palette.muted : palette.fill}
                  stroke={GRAPH_COLORS.nodeStroke}
                  strokeWidth={pos.isHub ? 2.5 : 1.5}
                  style={{
                    transform: isSel ? 'scale(1.1)' : isHov ? 'scale(1.07)' : 'scale(1)',
                    transformBox: 'fill-box',
                    transformOrigin: 'center',
                    transition:
                      'transform 0.25s cubic-bezier(0.22, 1, 0.36, 1), fill 0.3s ease',
                  }}
                />

                {/* Signature crisp inner pinhole dot on satellite nodes */}
                {!pos.isHub && (
                  <circle
                    cx={pos.x}
                    cy={pos.y}
                    r={Math.max(2.3, pos.radius * 0.27)}
                    fill={GRAPH_COLORS.pinhole}
                    style={{ pointerEvents: 'none' }}
                  />
                )}

                {/* Pill-backed node label */}
                <g style={{ pointerEvents: 'none' }}>
                  <rect
                    x={pos.x - pillW / 2}
                    y={labelY - 10}
                    width={pillW}
                    height={16}
                    rx={5}
                    fill={GRAPH_COLORS.canvasBg}
                    fillOpacity={isFocused ? 0.92 : 0.75}
                  />
                  <text
                    x={pos.x}
                    y={labelY + 1}
                    textAnchor="middle"
                    fontSize={10.8}
                    fontWeight={isFocused || pos.isHub ? 600 : 500}
                    fill={isFocused ? GRAPH_COLORS.labelFocused : GRAPH_COLORS.labelMuted}
                    letterSpacing="-0.01em"
                  >
                    {displayLabel}
                  </text>
                </g>
              </g>
            );
          })}
        </g>
      </svg>

      {/* Bottom Overlay: Centered Legend Pill + Workspace Zoom Controls */}
      <div className="pointer-events-none absolute inset-x-3 bottom-3 flex items-center justify-between gap-2 sm:inset-x-4">
        <div className="hidden w-24 lg:block" aria-hidden="true" />

        {/* Floating bottom legend pill matching GraphView.tsx */}
        <div className="flex items-center gap-3 rounded-full border border-line/90 bg-parchment/95 px-3.5 py-1.5 text-[11px] font-medium text-ink-soft shadow-[0_6px_20px_-8px_rgba(30,26,18,0.2)] backdrop-blur-sm sm:gap-5 sm:px-5 sm:py-2 sm:text-[12px]">
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ background: KIND_COLOR.document.fill }}
            />
            {KIND_COLOR.document.label}
          </span>
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ background: KIND_COLOR.concept.fill }}
            />
            {KIND_COLOR.concept.label}
          </span>
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ background: KIND_COLOR.person.fill }}
            />
            {KIND_COLOR.person.label}
          </span>
        </div>

        {/* Floating Workspace Zoom & Reset Controls */}
        <div className="pointer-events-auto flex shrink-0 items-center gap-1 rounded-xl border border-line/90 bg-[#fdfbf7]/95 p-1 shadow-[0_6px_20px_-8px_rgba(30,26,18,0.2)] backdrop-blur-sm sm:gap-1.5 sm:p-1.5">
          <button
            onClick={handleZoomIn}
            className="rounded-lg p-1.5 text-[#7a7267] transition-colors hover:bg-[#faf6ec] hover:text-[#1e1a12]"
            title="Zoom In"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            onClick={handleZoomOut}
            className="rounded-lg p-1.5 text-[#7a7267] transition-colors hover:bg-[#faf6ec] hover:text-[#1e1a12]"
            title="Zoom Out"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <div className="mx-0.5 h-4 w-px bg-[#e8e0cf]" />
          <button
            onClick={handleResetView}
            className="rounded-lg p-1.5 text-[#7a7267] transition-colors hover:bg-[#faf6ec] hover:text-[#1e1a12]"
            title="Reset View"
          >
            <Maximize2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Canvas Hint Badge */}
      <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2 rounded-lg border border-line/80 bg-[#fdfbf7]/90 px-2.5 py-1 text-[10px] font-medium text-[#7a7267] backdrop-blur-sm">
        <span>Click to Inspect • Double-click to Expand • Drag to Move</span>
      </div>
    </div>
  );
};
