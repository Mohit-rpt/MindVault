export type DemoAnswer = {
  lines: string[];
  citations: string[];
};

export type DemoQuestion = {
  id: string;
  label: string;
  keywords: string[];
  focusNodeId: string;
  answer: DemoAnswer;
};

export const demoQuestions: DemoQuestion[] = [
  {
    id: "summarize",
    label: "Summarize my research",
    keywords: ["summarize", "summary", "overview", "recap", "brief"],
    focusNodeId: "core",
    answer: {
      lines: [
        "Across your 6 indexed documents, three recurring themes emerge: systems thinking, retrieval-augmented generation, and reliable AI architecture.",
        "Your research paper emphasizes end-to-end architecture decisions, while your technical notes focus on retrieval quality and evaluation.",
        "Net takeaway: treat retrieval as a first-class system component — chunk, embed, index, and cite every answer back to its source.",
      ],
      citations: ["Research Paper.pdf", "Technical Notes.md"],
    },
  },
  {
    id: "connected",
    label: "How are these concepts connected?",
    keywords: ["connect", "connected", "relation", "related", "link", "graph", "between"],
    focusNodeId: "rag",
    answer: {
      lines: [
        "RAG connects directly to Research Paper.pdf, Vector Search, Hybrid Search, and your MindVault core — grounding generation in verified passages.",
        "Vector Search finds semantically similar passages through embeddings, while Hybrid Search pairs semantic recall with exact keyword matching.",
        "Click any node in the Knowledge Graph to trace its live connections and see how each idea relates across your vault.",
      ],
      citations: ["Research Paper.pdf", "arXiv: Retrieval-Augmented Generation"],
    },
  },
  {
    id: "main-ideas",
    label: "What are the main ideas across my research?",
    keywords: ["main", "ideas", "themes", "takeaways", "key", "across"],
    focusNodeId: "architecture",
    answer: {
      lines: [
        "Based on your documents, three recurring themes emerge:",
        "1. Systems thinking and AI architecture — design the whole pipeline, not just the model.",
        "2. Information retrieval and RAG — grounding beats prompting alone.",
        "3. Building reliable AI applications — citations, evaluation, and iteration.",
      ],
      citations: ["Research Paper.pdf", "Technical Notes.md", "Product Spec.docx"],
    },
  },
  {
    id: "vector",
    label: "Which sources mention vector search?",
    keywords: ["vector", "embedding", "semantic", "search", "index", "similarity"],
    focusNodeId: "vector",
    answer: {
      lines: [
        "Vector search is discussed in 3 of your sources. The research paper covers embedding models and ANN indexes; the technical notes compare cosine similarity vs. dot product.",
        "Related concept: Hybrid Search combines vector recall with keyword scoring so rare technical terms are never missed.",
      ],
      citations: ["Research Paper.pdf", "Technical Notes.md", "arXiv: Retrieval-Augmented Generation"],
    },
  },
];

export const fallbackAnswer: DemoAnswer = {
  lines: [
    "I searched across your indexed knowledge and found relevant passages in 4 sources.",
    "Every answer in MindVault is grounded in your documents — each claim links back to the exact source it came from.",
    "Try asking “How are these concepts connected?”, or click a node in the Knowledge Graph to explore visually.",
  ],
  citations: ["Research Paper.pdf", "Technical Notes.md"],
};

export type DemoSource = {
  name: string;
  type: "PDF" | "DOC" | "MD" | "URL" | "TXT";
  chunks: number;
  vectors: number;
  updated: string;
  status: "Indexed" | "Indexing";
};

export const demoSources: DemoSource[] = [
  { name: "Research Paper.pdf", type: "PDF", chunks: 48, vectors: 3482, updated: "2h ago", status: "Indexed" },
  { name: "Technical Notes.md", type: "MD", chunks: 32, vectors: 2210, updated: "5h ago", status: "Indexed" },
  { name: "Product Spec.docx", type: "DOC", chunks: 24, vectors: 1687, updated: "Yesterday", status: "Indexed" },
  { name: "arXiv: Retrieval-Augmented Generation", type: "URL", chunks: 61, vectors: 4105, updated: "2d ago", status: "Indexed" },
  { name: "Meeting Notes — Q3 planning.txt", type: "TXT", chunks: 12, vectors: 802, updated: "3d ago", status: "Indexed" },
  { name: "Design Review Deck.pdf", type: "PDF", chunks: 18, vectors: 1240, updated: "4d ago", status: "Indexing" },
];

export const sourceTypeColor: Record<DemoSource["type"], string> = {
  PDF: "#c2452d",
  DOC: "#2f6fb2",
  MD: "#5c6b4f",
  URL: "#b3872c",
  TXT: "#8b8271",
};

export type GraphNodeKind = "document" | "concept" | "person";

export type GraphNode = {
  id: string;
  label: string;
  kind: GraphNodeKind;
  isHub?: boolean;
  showLabelAlways?: boolean;
  x: number;
  y: number;
  r: number;
  blurb: string;
};

export type GraphEdge = { from: string; to: string };

export const graphNodes: GraphNode[] = [
  {
    id: "core",
    label: "MindVault",
    kind: "concept",
    isHub: true,
    showLabelAlways: true,
    x: 280,
    y: 222,
    r: 23,
    blurb: "Your connected knowledge core. Every document, concept, and contributor links back here so answers stay grounded and explorable.",
  },
  {
    id: "rag",
    label: "RAG",
    kind: "concept",
    showLabelAlways: true,
    x: 190,
    y: 146,
    r: 11,
    blurb: "Retrieval-Augmented Generation anchors LLM responses in passages retrieved from Research Paper.pdf via Vector Search and Hybrid Search.",
  },
  {
    id: "paper",
    label: "Research Paper.pdf",
    kind: "document",
    showLabelAlways: true,
    x: 118,
    y: 96,
    r: 9,
    blurb: "48 indexed chunks and 3,482 vectors covering retrieval architectures, chunking strategies, and benchmark evaluations.",
  },
  {
    id: "vector",
    label: "Vector Search",
    kind: "concept",
    showLabelAlways: true,
    x: 146,
    y: 242,
    r: 10,
    blurb: "Semantic similarity retrieval using dense embeddings to surface conceptually related passages even when exact words differ.",
  },
  {
    id: "hybrid",
    label: "Hybrid Search",
    kind: "concept",
    showLabelAlways: true,
    x: 208,
    y: 312,
    r: 10,
    blurb: "Combines dense vector search with lexical BM25 ranking for precise technical terms and conceptual depth together.",
  },
  {
    id: "systems",
    label: "Systems Thinking",
    kind: "concept",
    showLabelAlways: true,
    x: 300,
    y: 88,
    r: 9.5,
    blurb: "Designs ingestion, chunking, retrieval, and citation verification as one cohesive architecture rather than isolated prompts.",
  },
  {
    id: "architecture",
    label: "AI Architecture",
    kind: "concept",
    showLabelAlways: true,
    x: 378,
    y: 140,
    r: 10,
    blurb: "End-to-end blueprint connecting document pipelines, vector indices, rerankers, and persistent memory across sessions.",
  },
  {
    id: "graph",
    label: "Knowledge Graph",
    kind: "concept",
    showLabelAlways: true,
    x: 382,
    y: 282,
    r: 10,
    blurb: "Maps co-occurring concepts, source documents, and people across your workspace so hidden relationships become visible.",
  },
  {
    id: "notes",
    label: "Technical Notes.md",
    kind: "document",
    showLabelAlways: false,
    x: 446,
    y: 212,
    r: 8.5,
    blurb: "32 indexed chunks comparing cosine vs. dot-product similarity, hybrid weighting, and graph extraction heuristics.",
  },
  {
    id: "citations",
    label: "Citations",
    kind: "document",
    showLabelAlways: false,
    x: 332,
    y: 342,
    r: 8,
    blurb: "Traceable inline source references linking every synthesized claim directly back to its verified passage.",
  },
  {
    id: "lewis",
    label: "Dr. Patrick Lewis",
    kind: "person",
    showLabelAlways: false,
    x: 462,
    y: 126,
    r: 8,
    blurb: "Lead author of the foundational RAG paper referenced across your indexed arXiv notes and AI Architecture documents.",
  },
  {
    id: "elena",
    label: "Elena Vance",
    kind: "person",
    showLabelAlways: false,
    x: 92,
    y: 178,
    r: 8,
    blurb: "Research collaborator who annotated Research Paper.pdf and contributed evaluation notes on Vector Search recall.",
  },
];

export const graphEdges: GraphEdge[] = [
  // Primary RAG cluster (highlights cleanly like reference)
  { from: "rag", to: "core" },
  { from: "rag", to: "paper" },
  { from: "rag", to: "vector" },
  { from: "rag", to: "hybrid" },
  // Broader connected constellation
  { from: "core", to: "systems" },
  { from: "core", to: "architecture" },
  { from: "core", to: "graph" },
  { from: "core", to: "hybrid" },
  { from: "systems", to: "architecture" },
  { from: "systems", to: "paper" },
  { from: "architecture", to: "graph" },
  { from: "architecture", to: "notes" },
  { from: "architecture", to: "lewis" },
  { from: "graph", to: "notes" },
  { from: "graph", to: "citations" },
  { from: "graph", to: "hybrid" },
  { from: "vector", to: "hybrid" },
  { from: "vector", to: "elena" },
  { from: "paper", to: "elena" },
  { from: "notes", to: "lewis" },
  { from: "hybrid", to: "citations" },
];
