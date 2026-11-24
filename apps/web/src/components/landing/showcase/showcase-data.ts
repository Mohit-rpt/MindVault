export interface ShowcaseCitation {
  id: string;
  sourceDocId: string;
  sourceTitle: string;
  section: string;
  snippet: string;
}

export interface ShowcaseQuestion {
  id: string;
  label: string;
  prompt: string;
  answer: string;
  citations: ShowcaseCitation[];
  groundingStatus: 'GROUNDED' | 'UNGROUNDED';
  confidenceScore: number;
  highlightedDocId: string;
}

export interface ShowcaseDocument {
  id: string;
  title: string;
  category: 'Specification' | 'Architecture' | 'Security' | 'Evaluation';
  fileSize: string;
  chunkCount: number;
  updatedAt: string;
  relevanceScore: number;
  excerpt: string;
  verbatimQuote: string;
  referencedInQuestionIds: string[];
}

export interface ShowcaseGraphNode {
  id: string;
  label: string;
  category: 'Ingestion' | 'Vector Search' | 'Lexical Search' | 'Fusion' | 'Reasoning' | 'Verification';
  x: number;
  y: number;
  degree: number;
  description: string;
}

export interface ShowcaseGraphEdge {
  id: string;
  source: string;
  target: string;
  label: string;
}

export const SHOWCASE_DOCUMENTS: ShowcaseDocument[] = [
  {
    id: 'doc-arch-spec',
    title: 'architecture-specification.md',
    category: 'Architecture',
    fileSize: '14.2 KB',
    chunkCount: 18,
    updatedAt: 'Nov 2026',
    relevanceScore: 0.94,
    excerpt:
      'MindVault couples dense pgvector embeddings with PostgreSQL Full-Text Search using Reciprocal Rank Fusion (RRF with k=60). As documents are ingested, each chunk generates both a 768-dimensional embedding and a tsvector lexical representation. Query execution dispatches parallel streams to both indexes and merges scores deterministically.',
    verbatimQuote:
      'Reciprocal Rank Fusion with k=60 balances semantic discovery against exact keyword matching, eliminating retrieval skew.',
    referencedInQuestionIds: ['q-hybrid-search'],
  },
  {
    id: 'doc-graphrag-spec',
    title: 'graphrag-entity-resolution.md',
    category: 'Specification',
    fileSize: '11.5 KB',
    chunkCount: 14,
    updatedAt: 'Nov 2026',
    relevanceScore: 0.89,
    excerpt:
      'Entity extraction runs during asynchronous background ingestion via BullMQ worker pipelines. Extracted entities undergo canonical name resolution and alias deduplication before relationship persistence into PostgreSQL. GraphRAG traverses 1-to-2 hop neighborhoods to assemble multi-document context graphs.',
    verbatimQuote:
      'Graph traversal constructs subgraphs linking previously disconnected documents to resolve complex thematic inquiries.',
    referencedInQuestionIds: ['q-graphrag-pipeline'],
  },
  {
    id: 'doc-memory-spec',
    title: 'bounded-conversational-memory.md',
    category: 'Architecture',
    fileSize: '8.4 KB',
    chunkCount: 9,
    updatedAt: 'Nov 2026',
    relevanceScore: 0.86,
    excerpt:
      'To prevent unbounded context growth and model distraction, MindVault uses a bounded sliding dialogue memory buffer. Earlier conversational turns are condensed into structured semantic summaries while the active retrieval engine continuously injects verified workspace chunks for each incoming prompt.',
    verbatimQuote:
      'Bounded memory buffers maintain coherent multi-turn conversation while strictly guarding against context window bloat.',
    referencedInQuestionIds: ['q-memory-boundary'],
  },
  {
    id: 'doc-security-policy',
    title: 'zero-trust-tenant-security.md',
    category: 'Security',
    fileSize: '9.1 KB',
    chunkCount: 11,
    updatedAt: 'Nov 2026',
    relevanceScore: 0.92,
    excerpt:
      'Every database query and storage call enforces an immutable workspace_id constraint. pgvector similarity searches and full-text ranking execute solely within the tenant partition. Cross-workspace data sharing is architecturally disallowed and validated across end-to-end multi-tenant isolation test suites.',
    verbatimQuote:
      'Tenant isolation is enforced in PostgreSQL WHERE predicates, composite indexes, and Redis job payload partitions.',
    referencedInQuestionIds: ['q-tenant-isolation'],
  },
];

export const SHOWCASE_QUESTIONS: ShowcaseQuestion[] = [
  {
    id: 'q-hybrid-search',
    label: 'Hybrid Search & RRF',
    prompt: 'How does MindVault combine vector and keyword search?',
    answer:
      'MindVault implements Reciprocal Rank Fusion (RRF with k=60) to merge 768-dimensional dense vector embeddings with PostgreSQL Full-Text Search [S1]. Dense cosine distance captures conceptual themes and semantic intent, while lexical tsvector indexing ensures strict accuracy for code symbols, abbreviations, and exact names [S2]. Results are merged without cross-workspace leakage [S3].',
    citations: [
      {
        id: 'S1',
        sourceDocId: 'doc-arch-spec',
        sourceTitle: 'architecture-specification.md',
        section: '§3.2 Hybrid Retrieval Pipeline',
        snippet: 'Reciprocal Rank Fusion with k=60 balances semantic discovery against exact keyword matching.',
      },
      {
        id: 'S2',
        sourceDocId: 'doc-arch-spec',
        sourceTitle: 'architecture-specification.md',
        section: '§3.4 Lexical Indexing',
        snippet: 'Parallel streams query dense vector spaces and tsvector indexes before deterministic score fusion.',
      },
      {
        id: 'S3',
        sourceDocId: 'doc-security-policy',
        sourceTitle: 'zero-trust-tenant-security.md',
        section: '§2.1 Partitioned Search Scope',
        snippet: 'Every database query and similarity search executes solely within the tenant partition.',
      },
    ],
    groundingStatus: 'GROUNDED',
    confidenceScore: 0.99,
    highlightedDocId: 'doc-arch-spec',
  },
  {
    id: 'q-graphrag-pipeline',
    label: 'Knowledge Graph & GraphRAG',
    prompt: 'What is the relation between Document Ingestion and GraphRAG?',
    answer:
      'During asynchronous BullMQ background ingestion, uploaded documents are parsed, chunked, and embedded into pgvector [S1]. An entity resolution pass identifies key domain concepts, resolves aliases, and commits directed relations into PostgreSQL [S2]. When an inquiry requires multi-hop reasoning, GraphRAG traverses these relationship edges to assemble a connected knowledge subgraph [S3].',
    citations: [
      {
        id: 'S1',
        sourceDocId: 'doc-graphrag-spec',
        sourceTitle: 'graphrag-entity-resolution.md',
        section: '§1.1 Ingestion Lifecyle',
        snippet: 'Entity extraction runs during asynchronous background ingestion via BullMQ worker pipelines.',
      },
      {
        id: 'S2',
        sourceDocId: 'doc-graphrag-spec',
        sourceTitle: 'graphrag-entity-resolution.md',
        section: '§2.3 Canonical Alias Resolution',
        snippet: 'Extracted entities undergo canonical name resolution and alias deduplication before relationship persistence.',
      },
      {
        id: 'S3',
        sourceDocId: 'doc-graphrag-spec',
        sourceTitle: 'graphrag-entity-resolution.md',
        section: '§4.1 Multi-Hop Reasoning',
        snippet: 'Graph traversal constructs subgraphs linking previously disconnected documents.',
      },
    ],
    groundingStatus: 'GROUNDED',
    confidenceScore: 0.98,
    highlightedDocId: 'doc-graphrag-spec',
  },
  {
    id: 'q-memory-boundary',
    label: 'Conversational Memory',
    prompt: 'How does the conversational memory boundary prevent hallucination?',
    answer:
      'MindVault employs a bounded sliding conversational memory buffer that maintains recent multi-turn context while preventing token window exhaustion [S1]. Historical dialogue is periodically condensed into structured semantic checkpoints, ensuring that each new user question triggers fresh, grounded retrieval against verified workspace documents [S2].',
    citations: [
      {
        id: 'S1',
        sourceDocId: 'doc-memory-spec',
        sourceTitle: 'bounded-conversational-memory.md',
        section: '§2.0 Context Window Management',
        snippet: 'Bounded memory buffers maintain coherent multi-turn conversation while strictly guarding against context bloat.',
      },
      {
        id: 'S2',
        sourceDocId: 'doc-memory-spec',
        sourceTitle: 'bounded-conversational-memory.md',
        section: '§3.2 Grounded Turn Resolution',
        snippet: 'Earlier conversational turns are condensed into structured summaries while retrieval continuously injects verified workspace chunks.',
      },
    ],
    groundingStatus: 'GROUNDED',
    confidenceScore: 0.97,
    highlightedDocId: 'doc-memory-spec',
  },
  {
    id: 'q-tenant-isolation',
    label: 'Zero-Trust Isolation',
    prompt: 'How are tenant workspaces isolated at the database level?',
    answer:
      'Tenant isolation is enforced strictly at the database schema, query, and message queue layers [S1]. Every relational lookup, pgvector index scan, and document chunk retrieval is constrained with composite indexes starting with workspace_id [S2]. BullMQ job payloads partition background queues by tenant to ensure zero cross-workspace data leakage [S3].',
    citations: [
      {
        id: 'S1',
        sourceDocId: 'doc-security-policy',
        sourceTitle: 'zero-trust-tenant-security.md',
        section: '§1.0 Multi-Tenant Guardrails',
        snippet: 'Tenant isolation is enforced in PostgreSQL WHERE predicates, composite indexes, and Redis job partitions.',
      },
      {
        id: 'S2',
        sourceDocId: 'doc-security-policy',
        sourceTitle: 'zero-trust-tenant-security.md',
        section: '§2.2 Composite Index Strategy',
        snippet: 'Every database query and storage call enforces an immutable workspace_id constraint.',
      },
      {
        id: 'S3',
        sourceDocId: 'doc-security-policy',
        sourceTitle: 'zero-trust-tenant-security.md',
        section: '§3.1 Queue Isolation',
        snippet: 'Cross-workspace data sharing is architecturally disallowed and validated across end-to-end tests.',
      },
    ],
    groundingStatus: 'GROUNDED',
    confidenceScore: 1.0,
    highlightedDocId: 'doc-security-policy',
  },
];

export const SHOWCASE_GRAPH_NODES: ShowcaseGraphNode[] = [
  {
    id: 'node-ingest',
    label: 'Ingestion Pipeline',
    category: 'Ingestion',
    x: 100,
    y: 160,
    degree: 2,
    description: 'BullMQ worker process that parses documents, extracts text chunks, and computes 768-dim embeddings.',
  },
  {
    id: 'node-pgvector',
    label: 'pgvector Index',
    category: 'Vector Search',
    x: 290,
    y: 80,
    degree: 3,
    description: 'PostgreSQL HNSW index enabling low-latency cosine similarity search across high-dimensional vector space.',
  },
  {
    id: 'node-bm25',
    label: 'Full-Text Search',
    category: 'Lexical Search',
    x: 290,
    y: 240,
    degree: 3,
    description: 'PostgreSQL tsvector inverted index delivering exact keyword, acronym, and identifier matching.',
  },
  {
    id: 'node-rrf',
    label: 'RRF Fusion Engine',
    category: 'Fusion',
    x: 480,
    y: 160,
    degree: 4,
    description: 'Reciprocal Rank Fusion algorithm (k=60) that merges vector and lexical ranks without weight calibration.',
  },
  {
    id: 'node-graphrag',
    label: 'GraphRAG Traversal',
    category: 'Reasoning',
    x: 670,
    y: 90,
    degree: 3,
    description: 'Entity and relation navigator exploring 1-2 hop knowledge paths to connect thematic concepts across notes.',
  },
  {
    id: 'node-validator',
    label: 'Citation Validator',
    category: 'Verification',
    x: 670,
    y: 230,
    degree: 3,
    description: 'Verification layer that ties every assistant claim to verbatim chunk excerpts with verifiable citation tags.',
  },
];

export const SHOWCASE_GRAPH_EDGES: ShowcaseGraphEdge[] = [
  {
    id: 'e1',
    source: 'node-ingest',
    target: 'node-pgvector',
    label: 'EXTRACTS_CHUNKS',
  },
  {
    id: 'e2',
    source: 'node-ingest',
    target: 'node-bm25',
    label: 'INDEXES_TERMS',
  },
  {
    id: 'e3',
    source: 'node-pgvector',
    target: 'node-rrf',
    label: 'FEEDS_RANKING',
  },
  {
    id: 'e4',
    source: 'node-bm25',
    target: 'node-rrf',
    label: 'FEEDS_RANKING',
  },
  {
    id: 'e5',
    source: 'node-rrf',
    target: 'node-graphrag',
    label: 'EXPANDS_SUBGRAPH',
  },
  {
    id: 'e6',
    source: 'node-graphrag',
    target: 'node-validator',
    label: 'VERIFIES_EVIDENCE',
  },
];
