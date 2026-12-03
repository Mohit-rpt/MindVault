import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { GraphNeighborhoodEdgeDto, GraphNeighborhoodNodeDto } from '@mindvault/shared';
import { GraphCanvas } from '../graph/GraphCanvas';
import {
  GRAPH_COLORS,
  GRAPH_HUB_RADIUS,
  GRAPH_VIEWBOX,
  KIND_COLOR,
  formatEdgeLabel,
  formatNodeLabel,
  getSatelliteRadius,
  mapEntityTypeToKind,
} from '../graph/graphTheme';

const SAMPLE_NODES: GraphNeighborhoodNodeDto[] = [
  {
    id: 'n1',
    label: 'Hybrid RAG',
    entityType: 'CONCEPT',
    degree: 4,
    depth: 0,
    description: 'Combines dense and sparse retrieval',
  },
  {
    id: 'n2',
    label: 'Research Paper.pdf',
    entityType: 'DOCUMENT',
    degree: 2,
    depth: 1,
    description: 'Primary RAG architecture paper',
  },
  {
    id: 'n3',
    label: 'Dr. Elena Vance',
    entityType: 'PERSON',
    degree: 3,
    depth: 1,
    description: 'Lead researcher',
  },
  {
    id: 'n4',
    label: 'Vector Index',
    entityType: 'TECHNOLOGY',
    degree: 1,
    depth: 2,
    description: 'Unconnected node when n2 is selected',
  },
];

const SAMPLE_EDGES: GraphNeighborhoodEdgeDto[] = [
  {
    id: 'e1',
    source: 'n1',
    target: 'n2',
    label: 'CITED_IN',
    description: 'Hybrid RAG is cited in Research Paper.pdf',
    weight: 0.91,
    confidence: 0.91,
    evidenceCount: 3,
  },
  {
    id: 'e2',
    source: 'n1',
    target: 'n3',
    label: 'AUTHORED_BY',
    description: 'Hybrid RAG authored by Dr. Elena Vance',
    weight: 0.85,
    confidence: 0.85,
    evidenceCount: 1,
  },
  {
    id: 'e3',
    source: 'n3',
    target: 'n4',
    label: 'USES',
    description: 'Dr. Elena Vance uses Vector Index',
    weight: 0.75,
    confidence: 0.75,
    evidenceCount: 1,
  },
];

describe('Workspace GraphCanvas (Landing-Page Black-Node Parity)', () => {
  it('matches landing-page GraphView proportions, palette, and entity-kind mapping', () => {
    expect(GRAPH_VIEWBOX).toEqual({
      width: 560,
      height: 445,
      centerX: 280,
      centerY: 222,
      glowRadius: 138,
      orbitRadii: [92, 164, 220],
    });
    expect(GRAPH_HUB_RADIUS).toBe(23);

    expect(KIND_COLOR.concept.fill).toBe('#1e1a12');
    expect(KIND_COLOR.document.fill).toBe('#7a7267');
    expect(KIND_COLOR.person.fill).toBe('#c5a067');

    expect(mapEntityTypeToKind('CONCEPT')).toBe('concept');
    expect(mapEntityTypeToKind('TECHNOLOGY')).toBe('concept');
    expect(mapEntityTypeToKind('DOCUMENT')).toBe('document');
    expect(mapEntityTypeToKind('PERSON')).toBe('person');

    expect(getSatelliteRadius(2)).toBeGreaterThanOrEqual(9);
    expect(getSatelliteRadius(20)).toBeLessThanOrEqual(12);
    expect(formatNodeLabel('Short')).toBe('Short');
    expect(formatEdgeLabel(null)).toBe('REL');
  });

  it('renders ambient glow, orbital rings (92, 164, 220), black hub/concept nodes, pinhole dots, animated edges, and legend', () => {
    const html = renderToStaticMarkup(
      React.createElement(GraphCanvas, {
        nodes: SAMPLE_NODES,
        edges: SAMPLE_EDGES,
        centerEntityId: 'n1',
        selectedEntityId: 'n1',
        selectedRelationId: 'e1',
        onSelectNode: () => {},
        onSelectEdge: () => {},
        onExpandNode: () => {},
      }),
    );

    // Exact landing-page viewBox, warm cream canvas, ambient glow, and orbital rings
    expect(html).toContain('viewBox="0 0 560 445"');
    expect(html).toContain(GRAPH_COLORS.canvasBg);
    expect(html).toContain('animate-hub-breathe');
    expect(html).toContain('r="138"');
    expect(html).toContain('r="92"');
    expect(html).toContain('r="164"');
    expect(html).toContain('r="220"');
    expect(html).toContain('animate-orbit-slow');

    // Central hub (r=23) + black-node (#1e1a12) + document (#7a7267) + person (#c5a067) + pinhole (#fdfbf4)
    expect(html).toContain('r="23"');
    expect(html).toContain('fill="#1e1a12"');
    expect(html).toContain('fill="#7a7267"');
    expect(html).toContain('fill="#c5a067"');
    expect(html).toContain('fill="#fdfbf4"');

    // Selection pulse ring + active animated dotted edges + inactive dimmed edge
    expect(html).toContain('animate-pulse-ring');
    expect(html).toContain('animate-dash-flow');
    expect(html).toContain('stroke="#a58143"');
    expect(html).toContain('stroke="#ddd5c4"');
    expect(html).toContain('animateMotion');

    // Unfocused node (n4, not connected to n1) is dimmed
    expect(html).toContain('opacity:0.38');

    // Selected relationship label & node labels & legend pill
    expect(html).toContain('CITED_IN');
    expect(html).not.toContain('AUTHORED_BY');
    expect(html).toContain('Hybrid RAG');
    expect(html).toContain('Research Paper.pdf');
    expect(html).toContain('Dr. Elena Vance');
    expect(html).toContain('Documents');
    expect(html).toContain('Concepts');
    expect(html).toContain('People');
  });

  it('does not arbitrarily mark a node as hub when centerEntityId is null', () => {
    const html = renderToStaticMarkup(
      React.createElement(GraphCanvas, {
        nodes: SAMPLE_NODES,
        edges: SAMPLE_EDGES,
        centerEntityId: null,
        selectedEntityId: 'n2',
        selectedRelationId: null,
        onSelectNode: () => {},
        onSelectEdge: () => {},
        onExpandNode: () => {},
      }),
    );

    expect(html).not.toContain('r="23"');
  });
});
