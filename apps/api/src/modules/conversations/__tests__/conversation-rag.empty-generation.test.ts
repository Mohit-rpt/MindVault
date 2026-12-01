/**
 * MindVault — Conversation Engine: Empty Generation & Finish Reason Handling Tests
 *
 * Verifies:
 * 1. Handling empty streams with finishReason: 'MAX_TOKENS' (token limit starvation during reasoning)
 * 2. Handling empty streams with finishReason: 'SAFETY' (safety policy filter)
 * 3. Handling empty streams with finishReason: 'RECITATION' (recitation check)
 * 4. Handling empty streams with unknown/unspecified finish reason
 * 5. Guarantee that assistant message NEVER remains STREAMING or becomes COMPLETED on empty output
 * 6. Structured diagnostic logging with safe fields (NO secrets, prompts, or doc content)
 * 7. Non-empty streaming completes successfully with COMPLETED status
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { InMemoryDatabaseService, setDatabaseService } from '../../../lib/db.js';
import {
  EmbeddingService,
  MockEmbeddingProvider,
} from '../../retrieval/embeddings/embedding.service.js';
import { LLMProviderFactory } from '../../generation/providers/provider.factory.js';
import { MockLLMProvider } from '../../generation/providers/mock.provider.js';
import { ConversationRAGService } from '../services/conversation-rag.service.js';
import { ConversationRepository } from '../repositories/conversation.repository.js';
import { SendConversationMessageRequestSchema } from '@mindvault/shared';

describe('ConversationRAGService — Empty Generation & Finish Reason Handling', () => {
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
      name: 'Test Analyst',
      email: 'analyst@mindvault.local',
      passwordHash: 'dummy_hash',
    });

    const wsResult = await memoryDb.createWorkspace({
      name: 'Test Workspace',
      slug: 'test-ws',
      ownerId: user.id,
    });
    workspace = wsResult.workspace;

    session = await ConversationRepository.createSession(
      workspace.id,
      user.id,
      'Test Chat Session',
    );
  });

  it('handles empty stream with MAX_TOKENS finish reason and transitions status to FAILED', async () => {
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Configure mock LLM to yield an empty stream with MAX_TOKENS
    mockLLM.setCustomStreamChunks([
      {
        text: '',
        isFinished: true,
        finishReason: 'MAX_TOKENS',
        usageMetadata: {
          promptTokenCount: 150,
          candidatesTokenCount: 512,
          thoughtsTokenCount: 512,
          totalTokenCount: 662,
        },
      },
    ]);

    const request = SendConversationMessageRequestSchema.parse({
      content: 'What is internship report about?',
    });

    const events: any[] = [];
    for await (const event of ConversationRAGService.streamConversationMessage(
      session.id,
      workspace.id,
      user.id,
      request,
    )) {
      events.push(event);
    }

    // Verify error event yielded to SSE stream
    const errorEvent = events.find((e) => e.type === 'error');
    expect(errorEvent).toBeDefined();
    expect(errorEvent?.code).toBe('GENERATION_ERROR');
    expect(errorEvent?.message).toBe(
      'Generation reached maximum output token limit before producing an answer. (Reason: MAX_TOKENS)',
    );

    // Verify database record: assistant message must be FAILED, NEVER COMPLETED or STREAMING
    const messages = await ConversationRepository.listMessages(session.id, workspace.id);
    const assistantMsg = messages.find((m) => m.role === 'ASSISTANT');
    expect(assistantMsg).toBeDefined();
    expect(assistantMsg?.status).toBe('FAILED');
    expect(assistantMsg?.metadata).toMatchObject({
      error: expect.stringContaining('MAX_TOKENS'),
      finishReason: 'MAX_TOKENS',
      usageMetadata: {
        candidatesTokenCount: 512,
        thoughtsTokenCount: 512,
      },
    });

    // Verify structured safe diagnostic log
    expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
    const logCall = consoleWarnSpy.mock.calls[0][0];
    const parsedLog = JSON.parse(logCall);
    expect(parsedLog).toMatchObject({
      level: 'warn',
      event: 'GENERATION_FAILURE',
      finishReason: 'MAX_TOKENS',
      visibleTextLength: 0,
      sessionId: session.id,
    });
    // Ensure no sensitive prompts or documents are leaked
    expect(parsedLog).not.toHaveProperty('prompt');
    expect(parsedLog).not.toHaveProperty('content');
  });

  it('handles empty stream with SAFETY block reason and transitions status to FAILED', async () => {
    mockLLM.setCustomStreamChunks([
      {
        text: '',
        isFinished: true,
        finishReason: 'SAFETY',
      },
    ]);

    const request = SendConversationMessageRequestSchema.parse({
      content: 'Explain a restricted procedure.',
    });

    const events: any[] = [];
    for await (const event of ConversationRAGService.streamConversationMessage(
      session.id,
      workspace.id,
      user.id,
      request,
    )) {
      events.push(event);
    }

    const errorEvent = events.find((e) => e.type === 'error');
    expect(errorEvent).toBeDefined();
    expect(errorEvent?.message).toBe(
      'Generation was blocked by content safety filters. (Reason: SAFETY)',
    );

    const messages = await ConversationRepository.listMessages(session.id, workspace.id);
    const assistantMsg = messages.find((m) => m.role === 'ASSISTANT');
    expect(assistantMsg?.status).toBe('FAILED');
    expect(assistantMsg?.metadata).toMatchObject({
      finishReason: 'SAFETY',
    });
  });

  it('handles empty stream with RECITATION reason and transitions status to FAILED', async () => {
    mockLLM.setCustomStreamChunks([
      {
        text: '',
        isFinished: true,
        finishReason: 'RECITATION',
      },
    ]);

    const request = SendConversationMessageRequestSchema.parse({
      content: 'Recite copyrighted text verbatim.',
    });

    const events: any[] = [];
    for await (const event of ConversationRAGService.streamConversationMessage(
      session.id,
      workspace.id,
      user.id,
      request,
    )) {
      events.push(event);
    }

    const errorEvent = events.find((e) => e.type === 'error');
    expect(errorEvent).toBeDefined();
    expect(errorEvent?.message).toBe(
      'Generation was blocked by recitation policy. (Reason: RECITATION)',
    );

    const messages = await ConversationRepository.listMessages(session.id, workspace.id);
    const assistantMsg = messages.find((m) => m.role === 'ASSISTANT');
    expect(assistantMsg?.status).toBe('FAILED');
    expect(assistantMsg?.metadata).toMatchObject({
      finishReason: 'RECITATION',
    });
  });

  it('handles empty stream with unknown/unspecified finish reason gracefully', async () => {
    mockLLM.setCustomStreamChunks([
      {
        text: '',
        isFinished: true,
      },
    ]);

    const request = SendConversationMessageRequestSchema.parse({
      content: 'Hello empty stream.',
    });

    const events: any[] = [];
    for await (const event of ConversationRAGService.streamConversationMessage(
      session.id,
      workspace.id,
      user.id,
      request,
    )) {
      events.push(event);
    }

    const errorEvent = events.find((e) => e.type === 'error');
    expect(errorEvent).toBeDefined();
    expect(errorEvent?.message).toBe('Model produced an empty generation response.');

    const messages = await ConversationRepository.listMessages(session.id, workspace.id);
    const assistantMsg = messages.find((m) => m.role === 'ASSISTANT');
    expect(assistantMsg?.status).toBe('FAILED');
  });

  it('completes normally with COMPLETED status and finishReason when generation produces text', async () => {
    mockLLM.setCustomStreamChunks([
      { text: 'Internship ', isFinished: false },
      { text: 'report summary.', isFinished: false },
      {
        text: '',
        isFinished: true,
        finishReason: 'stop',
        usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 15, totalTokenCount: 55 },
      },
    ]);

    const request = SendConversationMessageRequestSchema.parse({
      content: 'What is internship report about?',
    });

    const events: any[] = [];
    for await (const event of ConversationRAGService.streamConversationMessage(
      session.id,
      workspace.id,
      user.id,
      request,
    )) {
      events.push(event);
    }

    const doneEvent = events.find((e) => e.type === 'done');
    expect(doneEvent).toBeDefined();
    expect(doneEvent?.finishReason).toBe('stop');

    const messages = await ConversationRepository.listMessages(session.id, workspace.id);
    const assistantMsg = messages.find((m) => m.role === 'ASSISTANT');
    expect(assistantMsg?.status).toBe('COMPLETED');
    expect(assistantMsg?.content).toBe('Internship report summary.');
    expect(assistantMsg?.metadata).toMatchObject({
      finishReason: 'stop',
      usageMetadata: {
        totalTokenCount: 55,
      },
    });
  });

  it('handles empty stream where thought tokens were produced without visible text and reports reasoning failure', async () => {
    mockLLM.setCustomStreamChunks([
      {
        text: '',
        isFinished: true,
        finishReason: 'stop',
        usageMetadata: {
          promptTokenCount: 150,
          candidatesTokenCount: 800,
          thoughtsTokenCount: 800,
          totalTokenCount: 950,
        },
      },
    ]);

    const request = SendConversationMessageRequestSchema.parse({
      content: 'Summarize the whole project',
    });

    const events: any[] = [];
    for await (const event of ConversationRAGService.streamConversationMessage(
      session.id,
      workspace.id,
      user.id,
      request,
    )) {
      events.push(event);
    }

    const errorEvent = events.find((e) => e.type === 'error');
    expect(errorEvent).toBeDefined();
    expect(errorEvent?.message).toBe(
      'Model produced reasoning thoughts but no visible response text. Please try refining your query.',
    );

    const messages = await ConversationRepository.listMessages(session.id, workspace.id);
    const assistantMsg = messages.find((m) => m.role === 'ASSISTANT');
    expect(assistantMsg?.status).toBe('FAILED');
    expect(assistantMsg?.metadata).toMatchObject({
      finishReason: 'stop',
      usageMetadata: {
        thoughtsTokenCount: 800,
      },
    });
  });

  it('allocates 4096 tokens for summary queries to avoid token exhaustion', async () => {
    let capturedOptions: any = null;
    const originalStream = mockLLM.generateStream.bind(mockLLM);
    vi.spyOn(mockLLM, 'generateStream').mockImplementation(async function* (prompt, options) {
      capturedOptions = options;
      yield* originalStream(prompt, options);
    });

    mockLLM.setCustomStreamChunks([
      { text: 'Summary of the document.', isFinished: false },
      { text: '', isFinished: true, finishReason: 'stop' },
    ]);

    const request = SendConversationMessageRequestSchema.parse({
      content: 'Please summarize the entire document and key findings',
    });

    const events: any[] = [];
    for await (const event of ConversationRAGService.streamConversationMessage(
      session.id,
      workspace.id,
      user.id,
      request,
    )) {
      events.push(event);
    }

    expect(capturedOptions).toBeDefined();
    expect(capturedOptions?.maxTokens).toBe(4096);
  });
});
