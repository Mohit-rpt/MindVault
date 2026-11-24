import React, { useState } from 'react';
import {
  SHOWCASE_GRAPH_NODES,
  SHOWCASE_GRAPH_EDGES,
  type ShowcaseGraphNode,
} from './showcase-data';
import {
  Network,
  RotateCcw,
  Info,
  CheckCircle,
  Share2,
} from 'lucide-react';

export const ShowcaseGraph: React.FC = () => {
  const [selectedNodeId, setSelectedNodeId] = useState<string>('node-rrf');

  const selectedNode: ShowcaseGraphNode | undefined = SHOWCASE_GRAPH_NODES.find(
    (n) => n.id === selectedNodeId,
  );

  // Identify connected edges and nodes
  const connectedEdgeIds = new Set(
    SHOWCASE_GRAPH_EDGES.filter(
      (e) => e.source === selectedNodeId || e.target === selectedNodeId,
    ).map((e) => e.id),
  );

  const connectedNodeIds = new Set([
    selectedNodeId,
    ...SHOWCASE_GRAPH_EDGES.filter((e) => e.source === selectedNodeId).map((e) => e.target),
    ...SHOWCASE_GRAPH_EDGES.filter((e) => e.target === selectedNodeId).map((e) => e.source),
  ]);

  return (
    <div className="flex flex-col h-full space-y-4">
      {/* Top Controls Bar */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <Network className="w-4 h-4 text-theme-accent" />
          <span className="text-xs font-semibold text-theme-text font-mono">
            RAG & KNOWLEDGE GRAPH TOPOLOGY
          </span>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-theme-surface-secondary text-theme-text-muted border border-theme-border">
            6 Nodes • 6 Relations
          </span>
        </div>

        <button
          type="button"
          onClick={() => setSelectedNodeId('node-rrf')}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-theme-text-muted hover:text-theme-text rounded-md hover:bg-theme-surface-secondary transition-colors"
        >
          <RotateCcw className="w-3 h-3" />
          <span>Reset Selection</span>
        </button>
      </div>

      {/* SVG Interactive Canvas */}
      <div className="flex-1 bg-theme-bg/80 border border-theme-border rounded-xl p-3 relative overflow-hidden flex items-center justify-center min-h-[260px]">
        <svg
          viewBox="0 0 780 320"
          className="w-full h-auto max-h-[320px] select-none"
          role="img"
          aria-label="MindVault Architecture and Knowledge Graph Preview"
        >
          <defs>
            <marker
              id="arrow"
              viewBox="0 0 10 10"
              refX="22"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" className="text-theme-border" />
            </marker>
            <marker
              id="arrow-active"
              viewBox="0 0 10 10"
              refX="22"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" className="text-theme-accent" />
            </marker>
          </defs>

          {/* Render Edges */}
          {SHOWCASE_GRAPH_EDGES.map((edge) => {
            const sourceNode = SHOWCASE_GRAPH_NODES.find((n) => n.id === edge.source);
            const targetNode = SHOWCASE_GRAPH_NODES.find((n) => n.id === edge.target);
            if (!sourceNode || !targetNode) return null;

            const isConnected = connectedEdgeIds.has(edge.id);

            // Midpoint for label
            const midX = (sourceNode.x + targetNode.x) / 2;
            const midY = (sourceNode.y + targetNode.y) / 2;

            return (
              <g key={edge.id} className="transition-all duration-300">
                <line
                  x1={sourceNode.x}
                  y1={sourceNode.y}
                  x2={targetNode.x}
                  y2={targetNode.y}
                  stroke={isConnected ? 'var(--accent-color)' : 'var(--border-color)'}
                  strokeWidth={isConnected ? 2.5 : 1.25}
                  strokeDasharray={isConnected ? 'none' : '4 4'}
                  markerEnd={isConnected ? 'url(#arrow-active)' : 'url(#arrow)'}
                />
                <text
                  x={midX}
                  y={midY - 7}
                  textAnchor="middle"
                  className={`text-[9px] font-mono tracking-wider select-none ${
                    isConnected
                      ? 'fill-theme-accent font-semibold'
                      : 'fill-theme-text-muted opacity-70'
                  }`}
                >
                  {edge.label}
                </text>
              </g>
            );
          })}

          {/* Render Nodes */}
          {SHOWCASE_GRAPH_NODES.map((node) => {
            const isSelected = node.id === selectedNodeId;
            const isConnected = connectedNodeIds.has(node.id);

            return (
              <g
                key={node.id}
                role="button"
                tabIndex={0}
                aria-label={`Node: ${node.label}, Category: ${node.category}`}
                onClick={() => setSelectedNodeId(node.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    setSelectedNodeId(node.id);
                  }
                }}
                className="cursor-pointer group focus:outline-none"
              >
                {/* Glow ring if selected */}
                {isSelected && (
                  <circle
                    cx={node.x}
                    cy={node.y}
                    r={26}
                    fill="none"
                    stroke="var(--accent-color)"
                    strokeWidth={2}
                    strokeDasharray="3 3"
                    className="animate-spin-slow origin-center"
                  />
                )}

                {/* Node Outer Circle */}
                <circle
                  cx={node.x}
                  cy={node.y}
                  r={20}
                  fill={isSelected ? 'var(--accent-color)' : 'var(--bg-surface)'}
                  stroke={
                    isSelected
                      ? 'var(--accent-color)'
                      : isConnected
                        ? 'var(--accent-color)'
                        : 'var(--border-color)'
                  }
                  strokeWidth={isSelected ? 3 : isConnected ? 2 : 1.5}
                  className="transition-all duration-200 group-hover:scale-110"
                />

                {/* Node Center Dot or Letter */}
                <text
                  x={node.x}
                  y={node.y + 4}
                  textAnchor="middle"
                  className={`text-[11px] font-mono font-bold select-none ${
                    isSelected ? 'fill-white' : 'fill-theme-text'
                  }`}
                >
                  {node.degree}
                </text>

                {/* Node Label Below */}
                <text
                  x={node.x}
                  y={node.y + 36}
                  textAnchor="middle"
                  className={`text-[11px] font-mono transition-colors select-none ${
                    isSelected
                      ? 'fill-theme-accent font-semibold'
                      : 'fill-theme-text group-hover:fill-theme-accent'
                  }`}
                >
                  {node.label}
                </text>

                {/* Category Pill Above */}
                <text
                  x={node.x}
                  y={node.y - 26}
                  textAnchor="middle"
                  className="text-[9px] font-mono fill-theme-text-muted select-none"
                >
                  {node.category}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Selected Node Details Card */}
      {selectedNode && (
        <div className="p-4 rounded-xl bg-theme-surface border border-theme-border space-y-2 animate-in fade-in duration-200">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-theme-accent" />
              <h4 className="text-sm font-semibold text-theme-text font-mono">
                {selectedNode.label}
              </h4>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-theme-accent/15 text-theme-accent border border-theme-accent/25">
                {selectedNode.category}
              </span>
            </div>

            <div className="flex items-center gap-2 text-xs text-theme-text-muted font-mono">
              <Share2 className="w-3.5 h-3.5 text-theme-accent" />
              <span>Connectivity: {selectedNode.degree} Edges</span>
            </div>
          </div>

          <p className="text-xs text-theme-text-secondary leading-relaxed">
            {selectedNode.description}
          </p>
        </div>
      )}

      {/* Keyboard Accessibility Hint */}
      <div className="flex items-center justify-between text-[11px] text-theme-text-muted font-mono pt-1">
        <span>Click any node to inspect architectural connectivity and data flow.</span>
        <span>Keyboard: Tab + Enter</span>
      </div>
    </div>
  );
};
