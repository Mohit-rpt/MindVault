/**
 * MindVault — Conversation Engine: Conversational RAG Service
 *
 * Coordinates the full conversational RAG lifecycle:
 * 1. Session & Workspace Verification
 * 2. Message Persistence (User turn & Pending Assistant turn)
 * 3. Query Contextualization for Follow-ups
 * 4. Fresh Hybrid Retrieval via Phase 3 RetrievalEngine
 * 5. Conversational Prompt Construction
 * 6. Real-Time Token Streaming via Active LLMProvider
 * 7. Citation Validation & Grounding Status Assessment
 * 8. Assistant Message Finalization & Rolling Summary Scheduling
 * 9. Fail-Safe Disconnection & Error Cleanup (No orphaned STREAMING records)
 */

import { randomUUID } from 'crypto';
import { ConversationRepository } from '../repositories/conversation.repository.js';
import { QueryContextService } from './query-context.service.js';
import { SummaryService } from './summary.service.js';
import { ConversationalPromptBuilder } from '../prompts/conversational.prompt.js';
import { RetrievalService } from '../../retrieval/services/retrieval.service.js';
import { GroundingService } from '../../generation/services/grounding.service.js';
import {
  resolveEffectiveMaxOutputTokens,
  formatEmptyGenerationMessage,
} from '../../generation/services/rag.service.js';
import { LLMProviderFactory } from '../../generation/providers/provider.factory.js';
import { ContextAssembler } from '../../retrieval/context/context.assembler.js';
import { env } from '../../../config/env.js';
import type {
  SendConversationMessageRequest,
  ConversationStreamEvent,
  SearchContextDto,
  ChatMessageDto,
  ChatSessionDto,
} from '@mindvault/shared';

export class ConversationRAGService {
  /**
   * Streams a conversational RAG answer, persisting messages and updating session state.
   */
  public static async *streamConversationMessage(
    sessionId: string,
    workspaceId: string,
    userId: string,
    request: SendConversationMessageRequest,
    abortSignal?: AbortSignal,
    options?: { requestId?: string; preloadedSession?: ChatSessionDto },
  ): AsyncIterable<ConversationStreamEvent> {
    const totalStart = performance.now();
    const requestId = options?.requestId || randomUUID();

    // 1. Verify session exists and belongs to workspace and user (reuse preloaded session if available)
    const session =
      options?.preloadedSession ??
      (await ConversationRepository.findSessionById(sessionId, workspaceId));
    if (!session) {
      yield {
        type: 'error',
        requestId,
        code: 'NOT_FOUND',
        message: 'Chat session not found or access denied',
      };
      return;
    }

    if (session.userId !== userId) {
      yield {
        type: 'error',
        requestId,
        code: 'FORBIDDEN',
        message: 'Access to this conversation is unauthorized',
      };
      return;
    }

    // 2. Persist incoming USER message and pending ASSISTANT message
    const userMessage = await ConversationRepository.createMessage({
      sessionId,
      workspaceId,
      role: 'USER',
      content: request.content,
      status: 'COMPLETED',
      tokenEstimate: ContextAssembler.estimateTokens(request.content),
      metadata: request.image
        ? {
            image: {
              mimeType: request.image.mimeType,
              name: request.image.name || 'image',
              data: request.image.data,
            },
          }
        : {},
    });

    const assistantMessage = await ConversationRepository.createMessage({
      sessionId,
      workspaceId,
      role: 'ASSISTANT',
      content: '',
      status: 'STREAMING',
    });

    // Emit initial lifecycle events immediately
    yield {
      type: 'start',
      requestId,
      sessionId,
      userMessageId: userMessage.id,
      assistantMessageId: assistantMessage.id,
      sequenceNumber: assistantMessage.sequenceNumber,
    };

    yield {
      type: 'user_message',
      message: userMessage,
    };

    let accumulatedText = '';
    let completedAssistantMessage: ChatMessageDto | null = null;
    let terminalFinishReason: string | undefined;
    let terminalUsageMetadata:
      | {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          thoughtsTokenCount?: number;
          totalTokenCount?: number;
        }
      | undefined;

    let historyLoadMs = 0;
    let contextualizationMs = 0;
    let retrievalMs = 0;
    let ttftMs: number | null = null;
    let streamingDurationMs = 0;
    let persistenceMs = 0;
    let activeProviderName: string | undefined;
    let activeModelName: string | undefined;
    let activeRetrievalMode: string = request.retrieval?.mode || 'hybrid';
    let retrievalTimings: Record<string, number | undefined> | undefined;

    try {
      // 4. Fetch bounded recent history for context (excluding the current turn)
      const historyStart = performance.now();
      const recentHistory: ChatMessageDto[] = await ConversationRepository.getRecentContextMessages(
        sessionId,
        workspaceId,
        6,
      );
      historyLoadMs = Math.round((performance.now() - historyStart) * 100) / 100;

      // Exclude the current user message from history array to avoid duplicate turn
      const historyContext = recentHistory.filter((m) => m.id !== userMessage.id);

      // 5. Contextualize query for follow-up reference resolution
      if (abortSignal?.aborted) {
        throw new Error('CLIENT_ABORTED');
      }

      const ctxStart = performance.now();
      const queryContext = await QueryContextService.contextualizeQuery(
        request.content,
        historyContext,
        session.summary,
        { useLLM: false },
      );
      contextualizationMs = Math.round((performance.now() - ctxStart) * 100) / 100;

      if (abortSignal?.aborted) {
        throw new Error('CLIENT_ABORTED');
      }

      // 6. Execute fresh hybrid retrieval in workspace with focus entity hints
      const focusEntityHints = queryContext.focusEntities?.map((e) => e.canonicalName);
      const retrievalStart = performance.now();
      const retrievalResponse = await RetrievalService.executeSearch(
        workspaceId,
        {
          query: queryContext.contextualQuery,
          mode: request.retrieval?.mode || 'hybrid',
          topK: request.retrieval?.topK || 5,
          filters: request.retrieval?.filters,
          enableReranking: request.retrieval?.enableReranking || false,
          includeContext: true,
          maxContextTokens: request.retrieval?.maxContextTokens || 3000,
          focusEntityHints,
        },
        abortSignal,
      );
      retrievalMs = Math.round((performance.now() - retrievalStart) * 100) / 100;
      activeRetrievalMode = retrievalResponse.mode;
      retrievalTimings = retrievalResponse.metadata?.timings as unknown as Record<
        string,
        number | undefined
      >;

      const context: SearchContextDto = retrievalResponse.context || {
        content: '',
        tokenEstimate: 0,
        sources: [],
      };

      // Emit retrieval completion & sources
      yield {
        type: 'retrieval_complete',
        totalSources: context.sources.length,
        retrievalMode: retrievalResponse.mode,
        contextualQuery: queryContext.contextualQuery,
        focusEntities: focusEntityHints,
        timings: { retrievalMs, contextualizationMs },
      };

      yield {
        type: 'sources',
        sources: context.sources,
      };

      // 7. Check for client cancellation before generation
      if (abortSignal?.aborted) {
        throw new Error('CLIENT_ABORTED');
      }

      // 8. Build Conversational Prompt
      const systemPrompt = ConversationalPromptBuilder.getSystemPrompt();
      const userPrompt = ConversationalPromptBuilder.buildPrompt({
        userQuery: request.content,
        contextualQuery: queryContext.contextualQuery,
        context,
        history: historyContext,
        summary: session.summary,
      });

      // 9. Stream tokens from LLM Provider (dynamically selected: 'gemini' | 'mock')
      const provider = LLMProviderFactory.getProvider(request.provider);
      activeProviderName = provider.providerName;
      activeModelName = provider.modelName;
      const genStart = performance.now();
      let firstTokenPerfAt: number | null = null;

      // Targeted token capacity allocation: ensure summary requests have sufficient output capacity
      // for reasoning thoughts + comprehensive multi-source synthesis, while keeping normal budget for standard chat
      const effectiveMaxTokens = resolveEffectiveMaxOutputTokens(
        request.content,
        request.generation?.maxOutputTokens,
        env.LLM_MAX_OUTPUT_TOKENS,
      );

      const stream = provider.generateStream(userPrompt, {
        systemPrompt,
        temperature: request.generation?.temperature ?? env.LLM_TEMPERATURE ?? 0.2,
        maxTokens: effectiveMaxTokens,
        image: request.image,
        thinkingConfig: request.generation?.thinkingConfig,
        signal: abortSignal,
      });

      for await (const chunk of stream) {
        if (abortSignal?.aborted) {
          throw new Error('CLIENT_ABORTED');
        }

        if (chunk.finishReason) {
          terminalFinishReason = chunk.finishReason;
        }
        if (chunk.usageMetadata) {
          terminalUsageMetadata = chunk.usageMetadata;
        }

        if (chunk.text) {
          if (firstTokenPerfAt === null) {
            firstTokenPerfAt = performance.now();
            ttftMs = Math.round((firstTokenPerfAt - genStart) * 100) / 100;
          }
          accumulatedText += chunk.text;
          yield { type: 'token', text: chunk.text };
        }
      }

      if (abortSignal?.aborted) {
        throw new Error('CLIENT_ABORTED');
      }

      if (firstTokenPerfAt !== null) {
        streamingDurationMs = Math.round((performance.now() - firstTokenPerfAt) * 100) / 100;
      }

      // FINDING-5: Prevent empty assistant messages from becoming successful COMPLETED responses
      if (accumulatedText.trim().length === 0) {
        // Structured, user-safe diagnostic log (NO prompts, NO private document content)
        console.warn(
          JSON.stringify({
            level: 'warn',
            event: 'GENERATION_FAILURE',
            requestId,
            provider: provider.providerName,
            model: provider.modelName,
            finishReason: terminalFinishReason ?? 'UNKNOWN',
            visibleTextLength: 0,
            usageMetadata: terminalUsageMetadata,
            sessionId,
            assistantMessageId: assistantMessage.id,
          }),
        );

        const message = formatEmptyGenerationMessage(
          terminalFinishReason,
          terminalUsageMetadata,
        );

        const emptyError = new Error(message);
        (emptyError as any).finishReason = terminalFinishReason;
        (emptyError as any).usageMetadata = terminalUsageMetadata;
        throw emptyError;
      }

      const generationDurationMs = Math.round((performance.now() - genStart) * 100) / 100;

      // 10. Citation & Grounding Validation
      const grounding = GroundingService.evaluateGrounding(accumulatedText, context.sources);
      yield { type: 'validation', grounding };

      // 11. Finalize and persist completed assistant message (and auto-title concurrently if needed)
      const persistStart = performance.now();
      const shouldAutoTitle =
        session.messageCount <= 1 || session.title === 'New Conversation';
      const generatedTitle = shouldAutoTitle
        ? request.content.slice(0, 40).replace(/[?.\n]/g, '').trim()
        : '';

      const updateMessagePromise = ConversationRepository.updateMessage(
        assistantMessage.id,
        sessionId,
        {
          content: accumulatedText,
          status: 'COMPLETED',
          citations: context.sources.filter((s) =>
            grounding.referencedCitationIds.includes(s.citationId),
          ),
          metadata: {
            provider: provider.providerName,
            model: provider.modelName,
            grounding,
            retrievalMode: retrievalResponse.mode,
            contextualQuery: queryContext.contextualQuery,
            wasRewritten: queryContext.wasRewritten,
            focusEntities: queryContext.focusEntities ?? [],
            ...(terminalFinishReason ? { finishReason: terminalFinishReason } : {}),
            ...(terminalUsageMetadata ? { usageMetadata: terminalUsageMetadata } : {}),
            ...(context.graphRelations
              ? { graphRelationsCount: context.graphRelations.length }
              : {}),
            timings: {
              historyLoadMs,
              contextualizationMs,
              retrievalMs,
              ttftMs,
              streamingDurationMs,
              generationDurationMs,
              totalMs: Math.round((performance.now() - totalStart) * 100) / 100,
            },
          },
          tokenEstimate: ContextAssembler.estimateTokens(accumulatedText),
          completedAt: new Date(),
        },
      );

      const updateTitlePromise =
        shouldAutoTitle && generatedTitle.length > 2
          ? ConversationRepository.updateSession(sessionId, workspaceId, {
              title: generatedTitle,
            }).catch(() => {})
          : Promise.resolve();

      [completedAssistantMessage] = await Promise.all([
        updateMessagePromise,
        updateTitlePromise,
      ]);
      persistenceMs = Math.round((performance.now() - persistStart) * 100) / 100;

      const totalMs = Math.round((performance.now() - totalStart) * 100) / 100;

      console.info(
        JSON.stringify({
          level: 'info',
          event: 'GENERATION_PERF',
          requestId,
          sessionId,
          assistantMessageId: assistantMessage.id,
          provider: activeProviderName,
          model: activeModelName,
          retrievalMode: activeRetrievalMode,
          contextualizationStrategy: queryContext.strategy,
          status: 'COMPLETED',
          timings: {
            historyLoadMs,
            contextualizationMs,
            retrievalMs,
            embeddingMs: retrievalTimings?.embeddingGenerationMs,
            semanticSearchMs: retrievalTimings?.semanticSearchMs,
            keywordSearchMs: retrievalTimings?.keywordSearchMs,
            graphSearchMs: retrievalTimings?.graphSearchMs,
            fusionMs: retrievalTimings?.fusionMs,
            contextAssemblyMs: retrievalTimings?.contextAssemblyMs,
            ttftMs,
            streamingDurationMs,
            generationDurationMs,
            persistenceMs,
            totalMs,
          },
          outputTokens: terminalUsageMetadata?.candidatesTokenCount,
          thoughtsTokenCount: terminalUsageMetadata?.thoughtsTokenCount,
          finishReason: terminalFinishReason ?? 'stop',
        }),
      );

      yield {
        type: 'done',
        requestId,
        message: completedAssistantMessage,
        finishReason: terminalFinishReason ?? 'stop',
        metadata: {
          totalMs,
          generationDurationMs,
          ttftMs,
        },
      };

      // 12. Evaluate and schedule background rolling summary update
      const updatedSession = await ConversationRepository.findSessionById(sessionId, workspaceId);
      if (updatedSession) {
        SummaryService.evaluateAndTriggerSummaryUpdate(updatedSession, workspaceId);
      }
    } catch (err: unknown) {
      const isAbortError =
        err instanceof Error && (err.message === 'CLIENT_ABORTED' || err.name === 'AbortError');
      const isAbort = isAbortError || Boolean(abortSignal?.aborted);

      const status = isAbort ? 'CANCELLED' : 'FAILED';
      const errorMessage = isAbort
        ? 'Generation cancelled by user'
        : err instanceof Error
          ? err.message
          : 'Generation error';

      const finishReason = (err as any)?.finishReason ?? terminalFinishReason;
      const usageMetadata = (err as any)?.usageMetadata ?? terminalUsageMetadata;

      // Ensure assistant message is NEVER left as STREAMING
      const persistStart = performance.now();
      await ConversationRepository.updateMessage(assistantMessage.id, sessionId, {
        content: accumulatedText.length > 0 ? accumulatedText : errorMessage,
        status,
        metadata: {
          error: errorMessage,
          cancelled: isAbort,
          ...(finishReason ? { finishReason } : {}),
          ...(usageMetadata ? { usageMetadata } : {}),
        },
        completedAt: new Date(),
      }).catch((dbErr) => {
        console.error(
          '[ConversationRAGService] Failed to clean up assistant message status:',
          dbErr,
        );
      });
      persistenceMs = Math.round((performance.now() - persistStart) * 100) / 100;

      const providerErrorCode =
        (err as { code?: string })?.code ?? (isAbort ? 'CLIENT_ABORTED' : 'GENERATION_ERROR');
      const providerStatusCode = (err as { statusCode?: number })?.statusCode ?? null;
      const isRetryable = (err as { isRetryable?: boolean })?.isRetryable ?? null;

      console.info(
        JSON.stringify({
          level: isAbort ? 'info' : 'warn',
          event: 'GENERATION_PERF',
          requestId,
          sessionId,
          assistantMessageId: assistantMessage.id,
          provider: activeProviderName,
          model: activeModelName,
          retrievalMode: activeRetrievalMode,
          status,
          aiSuccess: false,
          errorCode: providerErrorCode,
          providerStatusCode,
          isRetryable,
          errorMessage: errorMessage.slice(0, 250),
          timings: {
            historyLoadMs,
            contextualizationMs,
            retrievalMs,
            ttftMs,
            streamingDurationMs,
            persistenceMs,
            totalMs: Math.round((performance.now() - totalStart) * 100) / 100,
          },
          finishReason: finishReason ?? (isAbort ? 'cancelled' : 'error'),
        }),
      );

      yield {
        type: 'error',
        requestId,
        code: isAbort ? 'CLIENT_ABORTED' : 'GENERATION_ERROR',
        message: errorMessage,
      };
    }
  }
}
