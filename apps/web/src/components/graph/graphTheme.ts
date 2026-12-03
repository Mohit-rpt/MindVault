export type LandingGraphNodeKind = 'document' | 'concept' | 'person';

export const GRAPH_VIEWBOX = {
  width: 560,
  height: 445,
  centerX: 280,
  centerY: 222,
  glowRadius: 138,
  orbitRadii: [92, 164, 220] as const,
} as const;

export const GRAPH_HUB_RADIUS = 23;

export const GRAPH_COLORS = {
  canvasBg: '#fdfbf7',
  glowStart: '#d9c39b',
  glowMid: '#eadbc0',
  orbitInner: '#e8e0cf',
  orbitOuter: '#ece5d6',
  edgeInactive: '#ddd5c4',
  edgeActive: '#a58143',
  pulseDot: '#b3872c',
  pulseRing: '#b3872c',
  hoverHalo: '#cbb489',
  nodeStroke: '#fdfbf7',
  pinhole: '#fdfbf4',
  hubShadow: '#1e1a12',
  labelFocused: '#1e1a12',
  labelMuted: '#7a7267',
} as const;

export const KIND_COLOR: Record<
  LandingGraphNodeKind,
  { fill: string; muted: string; label: string }
> = {
  document: { fill: '#7a7267', muted: '#b5aea2', label: 'Documents' },
  concept: { fill: '#1e1a12', muted: '#a59e92', label: 'Concepts' },
  person: { fill: '#c5a067', muted: '#d9c4a1', label: 'People' },
};

export function mapEntityTypeToKind(entityType?: string | null): LandingGraphNodeKind {
  const normalized = String(entityType || '').trim().toUpperCase();
  if (normalized === 'PERSON') return 'person';
  if (
    normalized === 'DOCUMENT' ||
    normalized === 'SOURCE' ||
    normalized === 'FILE' ||
    normalized === 'ORGANIZATION' ||
    normalized === 'LOCATION'
  ) {
    return 'document';
  }
  return 'concept';
}

export function getSatelliteRadius(degree?: number | null): number {
  const safeDegree = Math.max(1, degree ?? 1);
  return Math.max(9, Math.min(12, 8 + Math.round(safeDegree * 0.6)));
}

export function formatNodeLabel(label: string, maxLength = 22): string {
  const trimmed = label.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength - 1)}…`;
}

export function formatEdgeLabel(label?: string | null, maxLength = 18): string {
  const trimmed = (label || 'REL').trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength - 1)}…`;
}
