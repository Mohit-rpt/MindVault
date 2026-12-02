import { createHash } from 'node:crypto';
import { z } from 'zod';

// Service Health Envelopes
export const ServiceStatusSchema = z.enum(['healthy', 'degraded', 'unhealthy', 'unknown']);
export type ServiceStatus = z.infer<typeof ServiceStatusSchema>;

export const HealthCheckResponseSchema = z.object({
  status: ServiceStatusSchema,
  service: z.string(),
  version: z.string(),
  timestamp: z.string(),
  uptime: z.number(),
  dependencies: z.record(
    z.string(),
    z.object({
      status: ServiceStatusSchema,
      latencyMs: z.number().optional(),
      message: z.string().optional(),
    }),
  ),
});
export type HealthCheckResponse = z.infer<typeof HealthCheckResponseSchema>;

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
    details?: unknown;
  };
  meta?: {
    timestamp: string;
    requestId?: string;
  };
}

// ---------------------------------------------------------------------------
// Phase 1: Authentication & Workspace Schemas & Contracts
// ---------------------------------------------------------------------------

export const WorkspaceRoleEnum = z.enum(['OWNER', 'ADMIN', 'MEMBER']);
export type WorkspaceRole = z.infer<typeof WorkspaceRoleEnum>;

// User Types
export interface UserDto {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  updatedAt: string;
}

// Auth Request Schemas
export const RegisterRequestSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, { message: 'Name must be at least 2 characters long' })
    .max(100, { message: 'Name cannot exceed 100 characters' }),
  email: z.string().trim().toLowerCase().email({ message: 'Must be a valid email address' }),
  password: z
    .string()
    .min(8, { message: 'Password must be at least 8 characters long' })
    .max(128, { message: 'Password cannot exceed 128 characters' }),
});
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

export const LoginRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email({ message: 'Must be a valid email address' }),
  password: z.string().min(1, { message: 'Password is required' }),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

// Auth Response Types
export interface AuthResponseData {
  user: UserDto;
  accessToken: string;
  activeWorkspace?: WorkspaceDto;
}

// Session Types
export interface SessionDto {
  id: string;
  createdAt: string;
  expiresAt: string;
  isCurrent?: boolean;
}

// Workspace Schemas & Types
export const CreateWorkspaceSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, { message: 'Workspace name must be at least 2 characters' })
    .max(100, { message: 'Workspace name cannot exceed 100 characters' }),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/, {
      message: 'Slug can only contain lowercase alphanumeric characters and hyphens',
    })
    .min(2, { message: 'Slug must be at least 2 characters' })
    .max(100, { message: 'Slug cannot exceed 100 characters' })
    .optional(),
});
export type CreateWorkspaceRequest = z.infer<typeof CreateWorkspaceSchema>;

export const UpdateWorkspaceSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, { message: 'Workspace name must be at least 2 characters' })
    .max(100, { message: 'Workspace name cannot exceed 100 characters' })
    .optional(),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/, {
      message: 'Slug can only contain lowercase alphanumeric characters and hyphens',
    })
    .min(2, { message: 'Slug must be at least 2 characters' })
    .max(100, { message: 'Slug cannot exceed 100 characters' })
    .optional(),
});
export type UpdateWorkspaceRequest = z.infer<typeof UpdateWorkspaceSchema>;

export interface WorkspaceMemberDto {
  id: string;
  userId: string;
  workspaceId: string;
  role: WorkspaceRole;
  joinedAt: string;
  user?: {
    id: string;
    name: string;
    email: string;
  };
}

export interface WorkspaceDto {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  updatedAt: string;
  role?: WorkspaceRole;
  members?: WorkspaceMemberDto[];
}

// ---------------------------------------------------------------------------
// Phase 2: Document Ingestion & Chunking Schemas & Contracts
// ---------------------------------------------------------------------------

export const DocumentStatusEnum = z.enum([
  'UPLOADED',
  'QUEUED',
  'PROCESSING',
  'COMPLETED',
  'FAILED',
  'DELETING',
]);
export type DocumentStatus = z.infer<typeof DocumentStatusEnum>;

export interface DocumentDto {
  id: string;
  workspaceId: string;
  uploadedById: string;
  originalName: string;
  mimeType: string;
  extension: string;
  sizeBytes: number;
  checksum: string;
  status: DocumentStatus;
  errorMessage?: string | null;
  pageCount?: number | null;
  chunkCount: number;
  embeddingModel?: string | null;
  embeddingDimension?: number | null;
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  processedAt?: string | null;
}

export interface DocumentChunkDto {
  id: string;
  documentId: string;
  workspaceId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number;
  pageStart?: number | null;
  pageEnd?: number | null;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface DocumentStatusDto {
  id: string;
  status: DocumentStatus;
  processingStage?: string;
  chunkCount: number;
  pageCount?: number | null;
  errorMessage?: string | null;
  updatedAt: string;
}

export const DocumentListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: DocumentStatusEnum.optional(),
  search: z.string().trim().optional(),
});
export type DocumentListQuery = z.infer<typeof DocumentListQuerySchema>;

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// Ingestion Pipeline & Object Storage Interfaces
export interface StorageObjectMetadata {
  contentLength: number;
  contentType?: string;
  checksum?: string;
  lastModified?: Date;
}

export interface WorkspaceQuotaLimits {
  maxDocuments: number;
  maxStorageBytes: number;
  maxFileSizeBytes: number;
  maxChatMessagesPerDay: number;
}

export interface WorkspaceQuotaUsage {
  documentCount: number;
  storageBytes: number;
  chatMessagesToday: number;
}

export interface DocumentStorageProvider {
  save(storageKey: string, buffer: Buffer, metadata?: { contentType?: string }): Promise<void>;
  read(storageKey: string): Promise<Buffer>;
  delete(storageKey: string): Promise<void>;
  exists(storageKey: string): Promise<boolean>;
  getMetadata?(storageKey: string): Promise<StorageObjectMetadata | null>;
  saveStream?(
    storageKey: string,
    stream: NodeJS.ReadableStream,
    metadata?: { contentType?: string; contentLength?: number },
  ): Promise<void>;
  readStream?(storageKey: string): Promise<NodeJS.ReadableStream>;
  deleteMany?(storageKeys: string[]): Promise<void>;
}

export interface ExtractedPage {
  pageNumber: number;
  text: string;
}

export interface ExtractionResult {
  extractedText: string;
  pageCount?: number;
  pages?: ExtractedPage[];
  metadata?: Record<string, unknown>;
  warnings?: string[];
}

export interface ChunkingOptions {
  targetTokens?: number;
  maxTokens?: number;
  overlapTokens?: number;
}

export interface ChunkItem {
  chunkIndex: number;
  totalChunks?: number;
  content: string;
  tokenCount: number;
  startChar?: number;
  endChar?: number;
  heading?: string;
  section?: string;
  pageStart?: number | null;
  pageEnd?: number | null;
  metadata?: Record<string, unknown>;
}

export interface GenerateEmbeddingsOptions {
  signal?: AbortSignal;
}

export interface EmbeddingProvider {
  readonly modelName: string;
  readonly dimension: number;
  generateEmbedding(text: string): Promise<number[]>;
  generateEmbeddings(texts: string[], options?: GenerateEmbeddingsOptions): Promise<number[][]>;
}

export interface IngestionJobOwner {
  workspaceId: string;
  queueName: string;
  jobId: string;
}

export interface LeaseDeferralState {
  count: number;
  firstDeferredAtMs: number;
  blockedByOwner?: IngestionJobOwner;
}

export interface IngestionDispatchIntent {
  intentToken: string;
  jobId: string;
  queueName: string;
  createdAt: string;
  enqueuedAt: string | null;
  revokedAt?: string | null;
  ambiguousEnqueueAt?: string | null;
}

export interface IngestionRoutingAuthority {
  capability: 'local' | 'cloud';
  queueName: string;
  routingEpoch: number;
  updatedAt?: string;
}

export interface IngestionReconcilerClaim {
  token: string;
  ownerId: string;
  claimedAt: string;
  expiresAt: string;
}

export interface ProcessDocumentJobPayload {
  documentId: string;
  workspaceId: string;
  userId: string;
  capability?: 'local' | 'cloud';
  requiresLocal?: boolean;
  dispatchIntentToken?: string;
  routingEpoch?: number;
  _rerouteCount?: number;
  _leaseDeferral?: LeaseDeferralState;
}

export function isValidRoutingEpoch(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isSafeInteger(value) &&
    value >= 1
  );
}

export function isValidDispatchIntentToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    !value.startsWith('aborted_')
  );
}


// ---------------------------------------------------------------------------
// Phase 3: Retrieval Engine, Hybrid Search & Intelligence Schemas & Contracts
// ---------------------------------------------------------------------------

export const RetrievalModeEnum = z.enum(['hybrid', 'semantic', 'keyword', 'graph', 'graphrag']);
export type RetrievalMode = z.infer<typeof RetrievalModeEnum>;

export const RetrievalFiltersSchema = z
  .object({
    documentIds: z.array(z.string().min(1)).optional(),
    fileTypes: z.array(z.string().trim().toLowerCase()).optional(),
    pageStart: z.number().int().min(1).optional(),
    pageEnd: z.number().int().min(1).optional(),
  })
  .refine(
    (data) => {
      if (data.pageStart && data.pageEnd) {
        return data.pageStart <= data.pageEnd;
      }
      return true;
    },
    { message: 'pageStart cannot be greater than pageEnd' },
  );
export type RetrievalFilters = z.infer<typeof RetrievalFiltersSchema>;

export const SearchRequestSchema = z.object({
  query: z
    .string()
    .trim()
    .min(1, { message: 'Query cannot be empty' })
    .max(1000, { message: 'Query length cannot exceed 1000 characters' }),
  mode: RetrievalModeEnum.default('hybrid'),
  topK: z.coerce.number().int().min(1).max(50).default(10),
  includeContext: z.boolean().default(true),
  maxContextTokens: z.coerce.number().int().min(100).max(16000).default(3000),
  filters: RetrievalFiltersSchema.optional(),
  enableReranking: z.boolean().default(false),
  focusEntityHints: z.array(z.string()).max(10).optional(),
});
export type SearchRequest = z.infer<typeof SearchRequestSchema>;

export interface SearchResultItem {
  chunkId: string;
  documentId: string;
  documentName: string;
  content: string;
  chunkIndex: number;
  rank: number;
  score: number;
  retrievalSources: Array<'semantic' | 'keyword' | 'graph'>;
  citationId: string;
  pageStart: number | null;
  pageEnd: number | null;
  tokenCount: number;
  metadata: Record<string, unknown>;
}

export interface ContextSourceItem {
  citationId: string;
  documentId: string;
  documentName: string;
  chunkId: string;
  chunkIndex: number;
  pageNumber: number | null;
  pageRange: string | null;
  section: string | null;
  content: string;
  rank: number;
  score: number;
  retrievalSources: string[];
  supportedRelationIds?: string[];
}

export interface ContextGraphRelationDto {
  relationId: string;
  sourceCanonicalName: string;
  targetCanonicalName: string;
  relationType: string;
  confidence: number;
  depth: number;
  supportingCitationIds: string[];
  formattedProposition: string;
}

export interface SearchContextDto {
  content: string;
  tokenEstimate: number;
  sources: ContextSourceItem[];
  graphRelations?: ContextGraphRelationDto[];
}

export interface SearchTimingMetadata {
  queryProcessingMs: number;
  embeddingGenerationMs?: number;
  semanticSearchMs?: number;
  keywordSearchMs?: number;
  graphSearchMs?: number;
  graphSeedDiscoveryMs?: number;
  fusionMs?: number;
  rerankingMs?: number;
  contextAssemblyMs?: number;
  totalMs: number;
}

export interface SearchMetadataDto {
  semanticSearchUsed: boolean;
  keywordSearchUsed: boolean;
  graphSearchUsed?: boolean;
  graphError?: 'TIMEOUT' | 'FAILED';
  rerankingApplied: boolean;
  totalResults: number;
  query: string;
  normalizedQuery: string;
  timings: SearchTimingMetadata;
}

export interface SearchResponseDto {
  query: string;
  mode: RetrievalMode;
  results: SearchResultItem[];
  context?: SearchContextDto;
  metadata: SearchMetadataDto;
}

// Reranker Contracts
export interface RerankerCandidate {
  chunkId: string;
  content: string;
  score: number;
  initialRank: number;
  metadata?: Record<string, unknown>;
}

export interface RerankerResult {
  chunkId: string;
  score: number;
  rank: number;
}

export interface RerankerProvider {
  readonly providerName: string;
  isAvailable(): Promise<boolean>;
  rerank(
    query: string,
    candidates: RerankerCandidate[],
    limit?: number,
  ): Promise<{ results: RerankerResult[]; applied: boolean }>;
}

// ---------------------------------------------------------------------------
// Phase 4: Generative RAG Engine, Evidence Synthesis & Streaming Schemas
// ---------------------------------------------------------------------------

export const GroundingStatusEnum = z.enum([
  'GROUNDED',
  'PARTIALLY_GROUNDED',
  'INSUFFICIENT_EVIDENCE',
  'CITATION_INVALID',
  'VALIDATION_UNAVAILABLE',
]);
export type GroundingStatus = z.infer<typeof GroundingStatusEnum>;

export interface GroundingValidationResult {
  groundingStatus: GroundingStatus;
  citationIdsValid: boolean;
  unknownCitationIds: string[];
  citationsPresent: boolean;
  referencedCitationIds: string[];
  warnings: string[];
}

export const RAGRetrievalOptionsSchema = z.object({
  mode: RetrievalModeEnum.default('hybrid'),
  topK: z.coerce.number().int().min(1).max(50).default(10),
  filters: RetrievalFiltersSchema.optional(),
  enableReranking: z.boolean().default(false),
  maxContextTokens: z.coerce.number().int().min(100).max(16000).default(3000),
});
export type RAGRetrievalOptions = z.infer<typeof RAGRetrievalOptionsSchema>;

export const RAGGenerationOptionsSchema = z.object({
  temperature: z.coerce.number().min(0).max(2).default(0.2),
  maxOutputTokens: z.coerce.number().int().min(50).max(4096).default(1024),
  model: z.string().optional(),
  thinkingConfig: z
    .object({
      thinkingBudget: z.number().int().min(0).optional(),
      thinkingLevel: z.string().optional(),
    })
    .optional(),
});
export type RAGGenerationOptions = z.infer<typeof RAGGenerationOptionsSchema>;

export const RAGAnswerRequestSchema = z.object({
  query: z
    .string()
    .trim()
    .min(1, { message: 'Query cannot be empty' })
    .max(1000, { message: 'Query cannot exceed 1000 characters' }),
  retrieval: RAGRetrievalOptionsSchema.optional().default({}),
  generation: RAGGenerationOptionsSchema.optional().default({}),
  includeContext: z.boolean().default(false),
});
export type RAGAnswerRequest = z.infer<typeof RAGAnswerRequestSchema>;
export type RAGAnswerRequestInput = z.input<typeof RAGAnswerRequestSchema>;

export interface RAGTimingsDto {
  retrievalMs: number;
  contextAssemblyMs: number;
  promptBuildingMs: number;
  timeToFirstTokenMs?: number;
  generationDurationMs: number;
  validationMs: number;
  totalMs: number;
}

export interface RAGMetadataDto {
  provider: string;
  model: string;
  retrievalMode: RetrievalMode;
  totalSources: number;
  timings: RAGTimingsDto;
}

export interface RAGAnswerResponseDto {
  query: string;
  answer: string;
  sources: ContextSourceItem[];
  grounding: GroundingValidationResult;
  context?: SearchContextDto;
  metadata: RAGMetadataDto;
}

// LLM Provider Interfaces
export interface LLMProviderInfo {
  providerName: string;
  model: string;
  maxContextTokens: number;
}

export interface LLMGenerateOptions {
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  maxRetries?: number;
  systemPrompt?: string;
  stopSequences?: string[];
  thinkingConfig?: {
    thinkingBudget?: number;
    thinkingLevel?: string;
  };
  image?: {
    mimeType: string;
    data: string;
  };
  signal?: AbortSignal;
}

export interface LLMGenerateResult {
  text: string;
  promptTokens?: number;
  outputTokens?: number;
  durationMs: number;
  finishReason?: string;
}

export interface LLMStreamChunk {
  text: string;
  isFinished: boolean;
  finishReason?: string;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    totalTokenCount?: number;
  };
}

export interface LLMProvider {
  readonly providerName: string;
  readonly modelName: string;
  generate(prompt: string, options?: LLMGenerateOptions): Promise<LLMGenerateResult>;
  generateStream(prompt: string, options?: LLMGenerateOptions): AsyncIterable<LLMStreamChunk>;
  getModelInfo(): Promise<LLMProviderInfo>;
  healthCheck(): Promise<{ ok: boolean; message?: string }>;
}

// Server-Sent Events (SSE) Stream Protocol
export type RAGStreamEvent =
  | { type: 'start'; requestId: string }
  | {
      type: 'retrieval_complete';
      totalSources: number;
      retrievalMode: RetrievalMode;
      timings: { retrievalMs: number };
    }
  | { type: 'sources'; sources: ContextSourceItem[] }
  | { type: 'token'; text: string }
  | { type: 'validation'; grounding: GroundingValidationResult }
  | {
      type: 'done';
      finishReason: string;
      metadata: { totalMs: number; generationDurationMs: number };
    }
  | { type: 'error'; message: string; code?: string };

// ==========================================
// Phase 5: Conversational RAG & Memory Types
// ==========================================

export const ChatSessionStatusEnum = z.enum(['ACTIVE', 'ARCHIVED']);
export type ChatSessionStatus = z.infer<typeof ChatSessionStatusEnum>;

export const ChatMessageRoleEnum = z.enum(['USER', 'ASSISTANT', 'SYSTEM']);
export type ChatMessageRole = z.infer<typeof ChatMessageRoleEnum>;

export const ChatMessageStatusEnum = z.enum([
  'PENDING',
  'STREAMING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
]);
export type ChatMessageStatus = z.infer<typeof ChatMessageStatusEnum>;

export interface ChatSessionDto {
  id: string;
  workspaceId: string;
  userId: string;
  title: string;
  status: ChatSessionStatus;
  summary: string | null;
  summaryVersion: number;
  summarizedThroughSeq: number;
  summaryUpdatedAt: string | null;
  messageCount: number;
  lastMessageAt: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface ChatMessageDto {
  id: string;
  sessionId: string;
  workspaceId: string;
  role: ChatMessageRole;
  content: string;
  status: ChatMessageStatus;
  sequenceNumber: number;
  citations: ContextSourceItem[];
  metadata: Record<string, unknown>;
  tokenEstimate: number;
  createdAt: string;
  completedAt: string | null;
}

export const CreateConversationRequestSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  initialMessage: z.string().trim().min(1).max(4000).optional(),
});
export type CreateConversationRequest = z.infer<typeof CreateConversationRequestSchema>;

export const UpdateConversationRequestSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  status: ChatSessionStatusEnum.optional(),
});
export type UpdateConversationRequest = z.infer<typeof UpdateConversationRequestSchema>;

export const ListConversationsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().optional(),
  search: z.string().trim().optional(),
  status: ChatSessionStatusEnum.optional().default('ACTIVE'),
});
export type ListConversationsQuery = z.infer<typeof ListConversationsQuerySchema>;

export const GetMessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  beforeSequence: z.coerce.number().int().optional(),
  afterSequence: z.coerce.number().int().optional(),
});
export type GetMessagesQuery = z.infer<typeof GetMessagesQuerySchema>;

export const SendConversationMessageRequestSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, { message: 'Message content cannot be empty' })
    .max(4000, { message: 'Message content cannot exceed 4000 characters' }),
  provider: z.enum(['gemini', 'mock']).optional(),
  model: z.string().optional(),
  image: z
    .object({
      mimeType: z.string(),
      data: z.string(),
      name: z.string().optional(),
    })
    .optional(),
  retrieval: RAGRetrievalOptionsSchema.optional().default({}),
  generation: RAGGenerationOptionsSchema.optional().default({}),
});
export type SendConversationMessageRequest = z.infer<typeof SendConversationMessageRequestSchema>;
export type SendConversationMessageRequestInput = z.input<
  typeof SendConversationMessageRequestSchema
>;

export type ConversationStreamEvent =
  | {
      type: 'start';
      requestId?: string;
      sessionId: string;
      userMessageId: string;
      assistantMessageId: string;
      sequenceNumber: number;
    }
  | {
      type: 'user_message';
      message: ChatMessageDto;
    }
  | {
      type: 'retrieval_complete';
      totalSources: number;
      retrievalMode: RetrievalMode;
      contextualQuery?: string;
      focusEntities?: string[];
      timings: { retrievalMs: number; contextualizationMs?: number };
    }
  | { type: 'sources'; sources: ContextSourceItem[] }
  | { type: 'token'; text: string }
  | { type: 'validation'; grounding: GroundingValidationResult }
  | {
      type: 'done';
      requestId?: string;
      message: ChatMessageDto;
      finishReason: string;
      metadata?: Record<string, unknown>;
    }
  | { type: 'error'; requestId?: string; message: string; code?: string };

// ---------------------------------------------------------------------------
// Phase 6.7: Conversational Graph Context & Focus Entities
// ---------------------------------------------------------------------------

export interface FocusEntityItem {
  name: string;
  canonicalName: string;
  entityType?: string;
  entityId?: string;
  salience: number; // 0.0 - 1.0 (recency-weighted)
  mentionCount: number;
  lastTurnIndex: number;
  source: 'user_query' | 'graph_evidence' | 'assistant_grounding';
}

export interface EntityContextState {
  primaryEntity?: FocusEntityItem;
  secondaryEntities: FocusEntityItem[];
  activeTopic?: string;
  topicSwitched?: boolean;
  topicReturned?: boolean;
}

// ---------------------------------------------------------------------------
// Phase 6: Knowledge Graph & Entity-Relation Extraction Schemas & Contracts
// ---------------------------------------------------------------------------

export const EntityTypeEnum = z.enum([
  'CONCEPT',
  'TECHNOLOGY',
  'ORGANIZATION',
  'PERSON',
  'LOCATION',
  'EVENT',
  'METRIC',
  'PRODUCT',
  'CUSTOM',
]);
export type EntityType = z.infer<typeof EntityTypeEnum>;

export const ExtractedEntitySchema = z.object({
  name: z.string().trim().min(1).max(255),
  entityType: EntityTypeEnum.default('CONCEPT'),
  description: z.string().trim().max(1000).optional(),
  aliases: z.array(z.string().trim().min(1).max(255)).default([]),
  confidence: z.number().min(0.0).max(1.0).default(0.85),
  sourceText: z.string().trim().max(1000).optional(),
});
export type ExtractedEntity = z.infer<typeof ExtractedEntitySchema>;

export const ExtractedRelationSchema = z.object({
  sourceEntity: z.string().trim().min(1).max(255),
  targetEntity: z.string().trim().min(1).max(255),
  relationType: z.string().trim().min(1).max(64).toUpperCase(),
  description: z.string().trim().max(1000).optional(),
  confidence: z.number().min(0.0).max(1.0).default(0.8),
  evidence: z.string().trim().min(1).max(2000),
});
export type ExtractedRelation = z.infer<typeof ExtractedRelationSchema>;

export const KnowledgeExtractionResponseSchema = z.object({
  version: z.string().default('1.0'),
  entities: z.array(ExtractedEntitySchema).max(50).default([]),
  relations: z.array(ExtractedRelationSchema).max(100).default([]),
});
export type KnowledgeExtractionResponse = z.infer<typeof KnowledgeExtractionResponseSchema>;

export interface GraphExtractionJobPayload {
  documentId: string;
  workspaceId: string;
  extractionRunId?: string;
  chunkManifestHash?: string;
  chunkId?: string;
  forceReextract?: boolean;
  capability?: 'local' | 'cloud';
  requiresLocal?: boolean;
}

export interface ExtractionValidationFailures {
  unresolvedEndpoints: number;
  selfLoops: number;
  unsupportedRelationType: number;
  lowConfidence: number;
  invalidEvidence: number;
}

export interface ExtractionDiagnostics {
  provider: string;
  model?: string;
  validationFailures: ExtractionValidationFailures;
  retryCount?: number;
}

export interface ChunkExtractionResult {
  chunkId: string;
  documentId: string;
  workspaceId: string;
  entitiesExtracted: number;
  entitiesResolved: number;
  mentionsCreated: number;
  relationsExtracted: number;
  relationsPersisted: number;
  evidenceCreated: number;
  durationMs: number;
  diagnostics?: ExtractionDiagnostics;
}

export interface DocumentGraphExtractionResult {
  documentId: string;
  workspaceId: string;
  totalChunks: number;
  processedChunks: number;
  totalEntities: number;
  totalRelations: number;
  totalEvidence: number;
  status: 'COMPLETED' | 'PARTIAL' | 'FAILED';
  durationMs: number;
  errors?: string[];
  diagnostics?: {
    provider: string;
    model?: string;
    totalValidationFailures: ExtractionValidationFailures;
  };
}

// ---------------------------------------------------------------------------
// Phase 6.4: Reliable Background Queue, Run Identity & Manifest Contracts
// ---------------------------------------------------------------------------

export interface PendingDispatch {
  extractionRunId: string; // UUID v4 binding this dispatch to a specific run
  jobId: string; // Deterministic: `graph_${documentId}_${extractionRunId}`
  enqueuedAt: null | string; // null = not yet dispatched; ISO 8601 = confirmed dispatched
  createdAt: string; // ISO 8601 timestamp of intent creation
  attempts: number; // Number of Redis dispatch attempts made
  lastAttemptAt: string | null; // ISO 8601 of most recent dispatch attempt
  lastError: string | null; // Sanitized error from most recent failed dispatch attempt
}

export interface GraphChunkCheckpoint {
  extractionRunId: string; // Binds checkpoint strictly to active run
  chunkManifestHash: string; // SHA-256 of document checksum + ordered chunk content hashes
  lastCompletedChunkIndex: number; // Integer index (0, 1, 2...)
  lastCompletedChunkId: string; // Immutable UUID primary key
  processedChunksCount: number; // processedChunksCount = succeededChunksCount + failedChunksCount
  succeededChunksCount: number; // Successfully extracted chunks
  failedChunksCount: number; // Permanently failed chunks
}

export type GraphTerminalStatus = 'COMPLETED' | 'PARTIAL' | 'FAILED';

export interface GraphFinalizationReceipt {
  terminalStatus: GraphTerminalStatus;
  extractionRunId: string;
  chunkManifestHash: string;
  completedAt: string; // ISO 8601 string
  chunkCount: number;
  processedChunksCount: number;
  succeededChunksCount: number;
  failedChunksCount: number;
}

/**
 * Strengthened Finalization Receipt Validation Invariants (AC-24, §6.4.5)
 */
export function validateFinalizationReceipt(
  receipt: unknown,
  expectedRunId?: string,
  expectedManifestHash?: string,
  expectedChunkCount?: number,
): receipt is GraphFinalizationReceipt {
  if (!receipt || typeof receipt !== 'object') return false;

  const candidate = receipt as Partial<GraphFinalizationReceipt>;
  const {
    terminalStatus,
    extractionRunId,
    chunkManifestHash,
    completedAt,
    chunkCount,
    processedChunksCount,
    succeededChunksCount,
    failedChunksCount,
  } = candidate;

  // 1. Status vocabulary check
  if (!terminalStatus || !['COMPLETED', 'PARTIAL', 'FAILED'].includes(terminalStatus)) return false;

  // 2. Run ID and Manifest Hash verification
  if (typeof extractionRunId !== 'string' || !extractionRunId) return false;
  if (expectedRunId && extractionRunId !== expectedRunId) return false;

  if (typeof chunkManifestHash !== 'string' || !chunkManifestHash) return false;
  if (expectedManifestHash && chunkManifestHash !== expectedManifestHash) return false;

  // 3. Timestamp verification
  if (typeof completedAt !== 'string' || Number.isNaN(Date.parse(completedAt))) return false;

  // 4. Non-negative integer checks
  if (
    typeof chunkCount !== 'number' ||
    !Number.isInteger(chunkCount) ||
    chunkCount < 0 ||
    typeof processedChunksCount !== 'number' ||
    !Number.isInteger(processedChunksCount) ||
    processedChunksCount < 0 ||
    typeof succeededChunksCount !== 'number' ||
    !Number.isInteger(succeededChunksCount) ||
    succeededChunksCount < 0 ||
    typeof failedChunksCount !== 'number' ||
    !Number.isInteger(failedChunksCount) ||
    failedChunksCount < 0
  ) {
    return false;
  }

  // 5. Strict accounting balance
  if (processedChunksCount !== succeededChunksCount + failedChunksCount) return false;
  if (processedChunksCount !== chunkCount) return false;
  if (expectedChunkCount !== undefined && chunkCount !== expectedChunkCount) return false;

  // 6. Status-specific counter consistency
  if (terminalStatus === 'COMPLETED') {
    if (succeededChunksCount !== chunkCount || failedChunksCount !== 0) return false;
  } else if (terminalStatus === 'PARTIAL') {
    if (chunkCount === 0 || succeededChunksCount === 0 || failedChunksCount === 0) return false;
  } else if (terminalStatus === 'FAILED') {
    if (succeededChunksCount !== 0 || failedChunksCount !== chunkCount) return false;
  }

  return true;
}

export type ExtractionErrorType = 'TRANSIENT' | 'PERMANENT' | 'FENCED' | 'DEFERRED';

export interface ManifestChunkInput {
  chunkIndex: number;
  id: string;
  content: string;
}

/**
 * Deterministic chunk manifest hash computation (§6.8.1).
 * chunkManifestHash = sha256(document.checksum + ';' + sum(c.chunkIndex + ':' + c.id + ':' + sha256(c.content)))
 */
export function computeChunkManifestHash(
  documentChecksum: string,
  chunks: ManifestChunkInput[],
): string {
  const sortedChunks = [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex);
  const chunkParts = sortedChunks.map((c) => {
    const contentHash = createHash('sha256').update(c.content, 'utf8').digest('hex');
    return `${c.chunkIndex}:${c.id}:${contentHash}`;
  });
  const serialized = `${documentChecksum};${chunkParts.join(';')}`;
  return createHash('sha256').update(serialized, 'utf8').digest('hex');
}

/**
 * Computes a deterministic 64-bit signed integer advisory lock key (§6.2.4).
 * Matches PostgreSQL trigger: ('x' || substr(md5(workspace_id || ':' || relation_id), 1, 16))::bit(64)::bigint
 */
export function computeRelationLockKey(workspaceId: string, relationId: string): bigint {
  const hex = createHash('md5')
    .update(`${workspaceId}:${relationId}`, 'utf8')
    .digest('hex')
    .slice(0, 16);

  const unsigned = BigInt(`0x${hex}`);
  return unsigned >= 0x8000000000000000n ? unsigned - 0x10000000000000000n : unsigned;
}

/**
 * Sorts relation objects in deterministic ascending numerical signed 64-bit lock order.
 */
export function sortRelationsByLockKey<T extends { lockKey: bigint }>(relations: T[]): T[] {
  return [...relations].sort((a, b) =>
    a.lockKey < b.lockKey ? -1 : a.lockKey > b.lockKey ? 1 : 0,
  );
}

/**
 * Standard deterministic BullMQ Job ID generator for extraction runs (§6.3.3).
 */
export function formatExtractionJobId(documentId: string, extractionRunId: string): string {
  return `graph_${documentId}_${extractionRunId}`;
}

export const DOCUMENT_PROCESSING_QUEUE_NAME = 'document-processing';
export const GRAPH_EXTRACTION_QUEUE_NAME = 'graph-extraction';
export const GRAPH_EXTRACTION_JOB_NAME = 'extract-graph';

export type WorkerCapability = 'local' | 'cloud' | 'all';

/**
 * Resolves workspace-partitioned BullMQ queue name for document ingestion (§ARC-01, §ARC-02).
 * Examples:
 * - 'document-processing:ws-uuid-1234:local'
 * - 'document-processing:ws-uuid-1234:cloud'
 * - 'document-processing:ws-uuid-1234' (fallback/legacy)
 * - 'document-processing' (global fallback)
 */
export function getDocumentQueueName(
  workspaceId?: string | null,
  capability?: 'local' | 'cloud',
): string {
  if (workspaceId && capability) {
    return `${DOCUMENT_PROCESSING_QUEUE_NAME}:${workspaceId}:${capability}`;
  }
  if (workspaceId) {
    return `${DOCUMENT_PROCESSING_QUEUE_NAME}:${workspaceId}`;
  }
  if (capability) {
    return `${DOCUMENT_PROCESSING_QUEUE_NAME}:${capability}`;
  }
  return DOCUMENT_PROCESSING_QUEUE_NAME;
}

/**
 * Resolves workspace-partitioned BullMQ queue name for knowledge graph extraction (§ARC-01, §ARC-02).
 * Examples:
 * - 'graph-extraction:ws-uuid-1234:local'
 * - 'graph-extraction:ws-uuid-1234:cloud'
 * - 'graph-extraction:ws-uuid-1234' (fallback/legacy)
 * - 'graph-extraction' (global fallback)
 */
export function getGraphQueueName(
  workspaceId?: string | null,
  capability?: 'local' | 'cloud',
): string {
  if (workspaceId && capability) {
    return `${GRAPH_EXTRACTION_QUEUE_NAME}:${workspaceId}:${capability}`;
  }
  if (workspaceId) {
    return `${GRAPH_EXTRACTION_QUEUE_NAME}:${workspaceId}`;
  }
  if (capability) {
    return `${GRAPH_EXTRACTION_QUEUE_NAME}:${capability}`;
  }
  return GRAPH_EXTRACTION_QUEUE_NAME;
}

/**
 * Formats a queue name for BullMQ compatibility.
 * BullMQ disallows colons (':') in queue names because colons are reserved Redis key separators.
 * This helper converts ':' to '--' while preserving full queue identity.
 */
export function toBullQueueName(queueName: string): string {
  if (!queueName) return queueName;
  return queueName.replace(/:/g, '--');
}

export const DOCUMENT_QUEUE_DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: {
    type: 'exponential' as const,
    delay: 1000,
  },
  removeOnComplete: true,
  removeOnFail: false,
} as const;

export const GRAPH_QUEUE_DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: {
    type: 'exponential' as const,
    delay: 2000,
  },
  removeOnComplete: {
    count: 500,
    age: 86400,
  },
  removeOnFail: {
    count: 200,
    age: 604800,
  },
};

/**
 * Redis Lua Distributed Lease Scripts (§6.5.2)
 */

// 1. Acquire Lease (NX with EX TTL)
export const LUA_ACQUIRE_LEASE_SCRIPT = `
if redis.call("set", KEYS[1], ARGV[1], "NX", "EX", ARGV[2]) then
  return 1
else
  return 0
end
`.trim();

// 2. Compare-and-Expire (Renew only if token matches)
export const LUA_RENEW_LEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("expire", KEYS[1], ARGV[2])
else
  return 0
end
`.trim();

// 3. Compare-and-Delete (Release only if token matches)
export const LUA_RELEASE_LEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`.trim();

// ---------------------------------------------------------------------------
// Phase 6.5: Bounded Graph Traversal & Path Discovery Contracts
// ---------------------------------------------------------------------------

export type GraphDirection = 'both' | 'outgoing' | 'incoming';
export const GraphDirectionEnum = z.enum(['both', 'outgoing', 'incoming']);

export const GraphNeighborhoodQuerySchema = z.object({
  depth: z.coerce.number().int().min(1).max(3).default(1),
  limit: z.coerce.number().int().min(5).max(100).default(30),
  direction: GraphDirectionEnum.default('both'),
});
export type GraphNeighborhoodQuery = z.infer<typeof GraphNeighborhoodQuerySchema>;

export const PathFinderRequestSchema = z.object({
  sourceEntityId: z.string().uuid(),
  targetEntityId: z.string().uuid(),
  maxDepth: z.coerce.number().int().min(1).max(4).default(3),
  limit: z.coerce.number().int().min(1).max(10).default(5),
});
export type PathFinderRequest = z.infer<typeof PathFinderRequestSchema>;

export interface GraphNeighborhoodNodeDto {
  id: string;
  label: string;
  entityType: EntityType | string;
  description: string | null;
  degree: number;
  depth: number;
}

export interface GraphNeighborhoodEdgeDto {
  id: string;
  source: string;
  target: string;
  label: string;
  description: string | null;
  weight: number;
  confidence: number;
  evidenceCount: number;
}

export interface GraphNeighborhoodDto {
  centerEntityId: string;
  depth: number;
  totalNodes: number;
  totalEdges: number;
  nodes: GraphNeighborhoodNodeDto[];
  edges: GraphNeighborhoodEdgeDto[];
}

export interface GraphPathNodeDto {
  id: string;
  name: string;
}

export interface GraphPathRelationDto {
  id: string;
  type: string;
}

export interface GraphDiscoveredPathDto {
  depth: number;
  weight: number;
  confidence: number;
  pathEntities: GraphPathNodeDto[];
  pathRelations: GraphPathRelationDto[];
}

export interface GraphPathDto {
  sourceEntityId: string;
  targetEntityId: string;
  pathsFound: number;
  paths: GraphDiscoveredPathDto[];
}

export interface RawNeighborhoodRelationRow {
  relation_id: string;
  depth: number;
  source_id: string;
  source_name: string;
  source_type: string;
  source_description: string | null;
  relation_type: string;
  relation_description: string | null;
  target_id: string;
  target_name: string;
  target_type: string;
  target_description: string | null;
  weight: number;
  confidence: number;
  evidence_count: number;
}

export interface RawPathFinderRow {
  relation_id: string;
  entity_path: string[];
  relation_path: string[];
  type_path: string[];
  depth: number;
  weight: number;
  confidence: number;
}

export interface NeighborhoodQueryParams {
  workspaceId: string;
  centerEntityId: string;
  direction?: GraphDirection;
  maxDepth?: number;
  limit?: number;
}

export interface PathFinderQueryParams {
  workspaceId: string;
  sourceEntityId: string;
  targetEntityId: string;
  maxDepth?: number;
  limit?: number;
}

// ==========================================
// Phase 6.6: GraphRAG Retrieval Types
// ==========================================

export interface DiscoveredSeedEntity {
  entityId: string;
  canonicalName: string;
  entityType: string;
  seedScore: number;
  matchStrategy: 'LEXICAL' | 'ALIAS' | 'SEMANTIC';
}

export interface SeedDiscoveryQueryParams {
  workspaceId: string;
  ngrams: string[];
  queryVector?: number[];
  maxSeeds?: number;
}

export interface GraphEvidenceQueryParams {
  workspaceId: string;
  seedEntityIds: string[];
  topK?: number; // default 20, max 50
  minConfidence?: number; // default 0.6
  minWeight?: number; // default 0.5
}

export interface RawGraphChunkRow {
  chunkId: string;
  documentId: string;
  workspaceId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number;
  pageStart: number | null;
  pageEnd: number | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
  docOriginalName: string;
  docExtension: string;
  docStatus: string;
  docPageCount: number | null;
  score: number;
  supportedRelationsCount: number;
  supportedRelationIds: string[];
  relationTypes: string[];
  graphRelations?: RawGraphRelationRow[];
}

export interface RawGraphRelationRow {
  relationId: string;
  sourceEntityId: string;
  sourceCanonicalName: string;
  targetEntityId: string;
  targetCanonicalName: string;
  relationType: string;
  weight: number;
  confidence: number;
  depth: number;
  evidenceChunkIds: string[];
}

export interface GraphEvidenceQueryResult {
  chunks: RawGraphChunkRow[];
  relations: RawGraphRelationRow[];
}

// ==========================================
// Phase 6.8: Graph Explorer & Evaluation Types
// ==========================================

export const GraphEntityListQuerySchema = z.object({
  search: z.string().trim().optional(),
  entityType: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});
export type GraphEntityListQuery = z.input<typeof GraphEntityListQuerySchema>;
export type GraphEntityListQueryOutput = z.output<typeof GraphEntityListQuerySchema>;

export interface GraphEntityListItemDto {
  id: string;
  canonicalName: string;
  entityType: string;
  description: string | null;
  mentionCount: number;
  degree: number;
  aliases: string[];
  createdAt: string;
}

export interface GraphEntityListResponseDto {
  items: GraphEntityListItemDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface GraphEntityDocumentReferenceDto {
  documentId: string;
  documentName: string;
  mentionCount: number;
}

export interface GraphEntityDetailDto {
  id: string;
  canonicalName: string;
  entityType: string;
  description: string | null;
  aliases: string[];
  mentionCount: number;
  inDegree: number;
  outDegree: number;
  totalDegree: number;
  createdAt: string;
  documentReferences: GraphEntityDocumentReferenceDto[];
}

export interface RelationEvidenceChunkDto {
  evidenceId: string;
  chunkId: string;
  documentId: string;
  documentName: string;
  pageStart: number | null;
  pageEnd: number | null;
  snippet: string;
  confidence: number;
}

export interface RelationEvidenceDetailDto {
  relationId: string;
  relationType: string;
  sourceEntity: {
    id: string;
    canonicalName: string;
    entityType: string;
  };
  targetEntity: {
    id: string;
    canonicalName: string;
    entityType: string;
  };
  confidence: number;
  weight: number;
  evidence: RelationEvidenceChunkDto[];
}

export interface GraphOverviewEntityDto {
  id: string;
  canonicalName: string;
  entityType: string;
  degree: number;
}

export interface GraphOverviewDto {
  totalEntities: number;
  totalRelations: number;
  entityTypeBreakdown: Record<string, number>;
  topConnectedEntities: GraphOverviewEntityDto[];
}

export interface GraphEvalBenchmarkItem {
  id: string;
  name: string;
  type:
    | 'entity_resolution'
    | 'multi_hop_traversal'
    | 'cross_document_relation'
    | 'evidence_provenance'
    | 'adversarial_injection';
  scenario: string;
  query: string;
  expectedEntities?: string[];
  expectedRelations?: Array<{ source: string; target: string; type: string }>;
  expectedEvidenceChunkCount?: number;
  minGroundingScore?: number;
}

export interface GraphEvalMetricResult {
  benchmarkCount: number;
  passedCount: number;
  failedCount: number;
  extractionPrecision: number;
  extractionRecall: number;
  entityResolutionAccuracy: number;
  relationshipEvidenceCoverage: number;
  multiHopPathRecall: number;
  durationMs: number;
  details: Array<{ id: string; name: string; passed: boolean; score: number; details: string }>;
}
export interface GraphIntegrityReport {
  orphanedEntities: string[];
  unsupportedRelations: string[];
  danglingEvidence: string[];
  totalCheckedEntities: number;
  totalCheckedRelations: number;
  isHealthy: boolean;
}
