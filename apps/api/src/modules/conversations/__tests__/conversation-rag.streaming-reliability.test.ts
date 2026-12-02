import { describe, it, expect, beforeEach, vi } from 'vitest';
import { InMemoryDatabaseService, setDatabaseService, dbService } from '../../../lib/db.js';
import {
  EmbeddingService,
  MockEmbeddingProvider,
} from '../../retrieval/embeddings/embedding.service.js';
import { LLMProviderFactory } from '../../generation/providers/provider.factory.js';
import { MockLLMProvider } from '../../generation/providers/mock.provider.js';
import { ConversationRAGService } from '../services/conversation-rag.service.js';
import { ConversationRepository } from '../repositories/conversation.repository.js';
import { RetrievalService } from '../../retrieval/services/retrieval.service.js';
import { SendConversationMessageRequestSchema } from '@mindvault/shared';

describe('ConversationRAGService — Latency, Telemetry & Streaming Reliability', () => {
  let memoryDb: InMemoryDatabaseService;
  let mockLLM: MockLLMProvider;
  let user: any;
  let workspace: any;
  let session: any;

  beforeEach(async () => {
    vi.restoreAllMocks();
    memoryDb = new InMemoryDatabaseService();
    setDatabaseService(memoryDb);

    mockLLM = new MockLLMProvider();
    LLMProviderFactory.setProvider(mockLLM);
    EmbeddingService.setProvider(new MockEmbeddingProvider());

    user = await memoryDb.createUser({
      name: 'Perf Analyst',
      email: 'perf@mindvault.local',
      passwordHash: 'dummy_hash',
    });

    const wsResult = await memoryDb.createWorkspace({
      name: 'Perf Workspace',
      slug: 'perf-ws',
      ownerId: user.id,
    });
    workspace = wsResult.workspace;

    session = await ConversationRepository.createSession(
      workspace.id,
      user.id,
      'Perf Session',
    );
  });

  it('correlates requestId across start and done events and logs GENERATION_PERF without secrets or prompts', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    mockLLM.setCustomStreamChunks([
      { text: 'First ', isFinished: false },
      { text: 'answer.', isFinished: false },
      {
        text: '',
        isFinished: true,
        finishReason: 'stop',
        usageMetadata: {
          promptTokenCount: 50,
          candidatesTokenCount: 12,
          thoughtsTokenCount: 4,
          totalTokenCount: 66,
        },
      },
    ]);

    const request = SendConversationMessageRequestSchema.parse({
      content: 'What is in my secret workspace document?',
    });

    const events: any[] = [];
    for await (const event of ConversationRAGService.streamConversationMessage(
      session.id,
      workspace.id,
      user.id,
      request,
      undefined,
      { requestId: 'req-corr-123', preloadedSession: session },
    )) {
      events.push(event);
    }

    const startEvent = events.find((e) => e.type === 'start');
    const doneEvent = events.find((e) => e.type === 'done');

    expect(startEvent?.requestId).toBe('req-corr-123');
    expect(doneEvent?.requestId).toBe('req-corr-123');
    expect(doneEvent?.metadata?.ttftMs).toBeGreaterThanOrEqual(0);

    const perfLogCall = infoSpy.mock.calls.find((call) =>
      String(call[0]).includes('"event":"GENERATION_PERF"'),
    );
    expect(perfLogCall).toBeDefined();

    const parsed = JSON.parse(String(perfLogCall![0]));
    expect(parsed).toMatchObject({
      event: 'GENERATION_PERF',
      requestId: 'req-corr-123',
      sessionId: session.id,
      status: 'COMPLETED',
      outputTokens: 12,
      thoughtsTokenCount: 4,
      finishReason: 'stop',
    });
    expect(parsed.timings).toHaveProperty('historyLoadMs');
    expect(parsed.timings).toHaveProperty('retrievalMs');
    expect(parsed.timings).toHaveProperty('ttftMs');
    expect(parsed.timings).toHaveProperty('streamingDurationMs');
    expect(parsed.timings).toHaveProperty('persistenceMs');
    expect(parsed.timings).toHaveProperty('totalMs');
    expect(parsed).not.toHaveProperty('prompt');
    expect(parsed).not.toHaveProperty('content');
  });

  it('dispatches keyword and vector searches concurrently in hybrid mode and degrades gracefully on vector failure', async () => {
    const kwSpy = vi.spyOn(dbService, 'searchKeywordChunks');
    const vecSpy = vi
      .spyOn(dbService, 'searchVectorChunks')
      .mockRejectedValueOnce(new Error('Simulated pgvector timeout'));

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await RetrievalService.executeSearch(workspace.id, {
      query: 'concurrent hybrid test',
      mode: 'hybrid',
      topK: 5,
    });

    expect(kwSpy).toHaveBeenCalledTimes(1);
    expect(vecSpy).toHaveBeenCalledTimes(1);
    expect(res.metadata.keywordSearchUsed).toBe(true);
    expect(res.metadata.semanticSearchUsed).toBe(false);
    expect(warnSpy).toHaveBeenCalled();
  });
});
