/**
 * MindVault — Phase 1B.2: Core Gemini Text Generation Provider
 *
 * Implements Google Gemini text generation and streaming using the official @google/genai SDK.
 * Integrates seamlessly with MindVault's RAG, GraphRAG, and conversational memory SSE pipelines.
 *
 * Invariants:
 * 1. Strict contract adherence: implements LLMProvider from @mindvault/shared.
 * 2. Unified SDK usage: powered by official @google/genai SDK (^2.32.0).
 * 3. SSE streaming integrity: preserves 1:1 token chunk delivery, ordering, and clean termination.
 * 4. System prompt isolation: routes system prompt through config.systemInstruction to prevent prompt override.
 * 5. Safe cancellation: links AbortSignal to both SDK config and stream generator loops.
 * 6. Stream interruption protection: NEVER retries a generation after partial output has reached the client.
 * 7. Bounded retries: uses exponential backoff and jitter for transient pre-stream errors (429, 503).
 * 8. Credential hygiene: masks API keys in all logs, health checks, and error envelopes.
 */

import { GoogleGenAI, ThinkingLevel, type PartUnion } from '@google/genai';
import type {
  LLMProvider,
  LLMProviderInfo,
  LLMGenerateOptions,
  LLMGenerateResult,
  LLMStreamChunk,
} from '../types.js';
import {
  GeminiEmbeddingError,
  GeminiAuthenticationError,
  GeminiPermissionError,
  GeminiQuotaExhaustedError,
  GeminiServiceUnavailableError,
  GeminiInvalidRequestError,
  maskGeminiApiKey,
} from './gemini-embedding.provider.js';

export {
  GeminiEmbeddingError,
  GeminiAuthenticationError,
  GeminiPermissionError,
  GeminiQuotaExhaustedError,
  GeminiServiceUnavailableError,
  GeminiInvalidRequestError,
  maskGeminiApiKey,
  ThinkingLevel,
};

export interface GeminiGenerationConfig {
  /**
   * Google Gemini API key. Defaults to process.env.GEMINI_API_KEY.
   */
  apiKey?: string;

  /**
   * Primary Gemini generation model identifier.
   * Defaults to process.env.GEMINI_GENERATION_MODEL || process.env.GEMINI_MODEL || 'gemini-3.8-flash'.
   */
  modelName?: string;

  /**
   * Optional ordered list of fallback model identifiers for retryable capacity errors (e.g. 503/429).
   * Defaults to process.env.GEMINI_FALLBACK_MODELS.
   */
  fallbackModels?: string[];

  /**
   * Request timeout in milliseconds (default 60,000ms).
   */
  timeoutMs?: number;

  /**
   * Maximum retry attempts for transient pre-stream errors (default 3).
   */
  maxRetries?: number;

  /**
   * Initial backoff delay in milliseconds (default 500ms).
   */
  initialRetryDelayMs?: number;

  /**
   * Maximum backoff delay in milliseconds (default 5000ms).
   */
  maxRetryDelayMs?: number;

  /**
   * Default temperature if unspecified in call options (default 0.2).
   */
  defaultTemperature?: number;

  /**
   * Default max output tokens if unspecified in call options (default 1024).
   */
  defaultMaxOutputTokens?: number;

  /**
   * Optional model-specific thinking budget in tokens (Gemini 2.5 family).
   * 0 disables thinking. Defaults to process.env.GEMINI_THINKING_BUDGET.
   */
  thinkingBudget?: number;

  /**
   * Optional model-specific thinking level (Gemini 3 family).
   * Defaults to process.env.GEMINI_THINKING_LEVEL or ThinkingLevel.LOW.
   */
  thinkingLevel?: ThinkingLevel;

  /**
   * Optional custom client instance for dependency injection and mocking in tests.
   */
  client?: GoogleGenAI;
}

export class GeminiGenerationProvider implements LLMProvider {
  public readonly providerName = 'gemini';
  public readonly modelName: string;

  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly initialRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly defaultTemperature: number;
  private readonly defaultMaxOutputTokens: number;
  private readonly configFallbackModels?: string[];
  private readonly configThinkingBudget?: number;
  private readonly configThinkingLevel?: ThinkingLevel;
  private readonly client: GoogleGenAI;

  constructor(config?: GeminiGenerationConfig) {
    const rawModel =
      config?.modelName !== undefined
        ? config.modelName
        : process.env.GEMINI_GENERATION_MODEL || process.env.GEMINI_MODEL || 'gemini-3.8-flash';

    if (typeof rawModel !== 'string' || rawModel.trim().length === 0) {
      throw new GeminiInvalidRequestError('Model name must be a non-empty string.');
    }

    this.modelName = rawModel.trim();
    this.configFallbackModels = config?.fallbackModels;

    const rawKey = config?.apiKey || process.env.GEMINI_API_KEY || '';
    this.apiKey = rawKey.trim();

    this.timeoutMs =
      config?.timeoutMs ??
      (process.env.LLM_REQUEST_TIMEOUT ? parseInt(process.env.LLM_REQUEST_TIMEOUT, 10) : 60000);

    this.maxRetries = config?.maxRetries ?? 3;
    this.initialRetryDelayMs = config?.initialRetryDelayMs ?? 500;
    this.maxRetryDelayMs = config?.maxRetryDelayMs ?? 5000;
    this.defaultTemperature =
      config?.defaultTemperature ??
      (process.env.LLM_TEMPERATURE ? parseFloat(process.env.LLM_TEMPERATURE) : 0.2);
    this.defaultMaxOutputTokens =
      config?.defaultMaxOutputTokens ??
      (process.env.LLM_MAX_OUTPUT_TOKENS ? parseInt(process.env.LLM_MAX_OUTPUT_TOKENS, 10) : 1024);

    this.configThinkingBudget =
      config?.thinkingBudget ??
      (process.env.GEMINI_THINKING_BUDGET !== undefined
        ? parseInt(process.env.GEMINI_THINKING_BUDGET, 10)
        : undefined);

    this.configThinkingLevel =
      config?.thinkingLevel ??
      (process.env.GEMINI_THINKING_LEVEL
        ? (ThinkingLevel[process.env.GEMINI_THINKING_LEVEL.toUpperCase() as keyof typeof ThinkingLevel] ||
           (process.env.GEMINI_THINKING_LEVEL as ThinkingLevel))
        : undefined);

    if (config?.client) {
      this.client = config.client;
    } else {
      this.client = new GoogleGenAI({
        apiKey: this.apiKey,
      });
    }
  }

  /**
   * Returns provider metadata and model context capacity
   */
  public async getModelInfo(): Promise<LLMProviderInfo> {
    return {
      providerName: this.providerName,
      model: this.modelName,
      maxContextTokens: 1048576, // 1M tokens context capacity for Gemini 3.5/3.8 Flash
    };
  }

  /**
   * Lightweight configuration and credential check
   */
  public async healthCheck(): Promise<{ ok: boolean; message?: string }> {
    if (!this.apiKey) {
      return {
        ok: false,
        message: 'GEMINI_API_KEY is not configured in environment (.env).',
      };
    }
    return { ok: true };
  }

  /**
   * Builds multimodal contents payload for the SDK
   */
  private buildContents(prompt: string, options?: LLMGenerateOptions): PartUnion[] {
    const parts: PartUnion[] = [];

    // Support multimodal images (inline base64 image interpretation)
    if (options?.image?.data && options?.image?.mimeType) {
      parts.push({
        inlineData: {
          mimeType: options.image.mimeType,
          data: options.image.data,
        },
      });
    }

    parts.push(prompt);
    return parts;
  }

  /**
   * Resolves model-aware thinking configuration based on the model family and SDK capabilities.
   * - Gemini 3 family (e.g. gemini-3.5-flash, gemini-3.8-flash): uses thinkingLevel (defaults to LOW for document-chat).
   * - Gemini 2.5 family (excluding flash-lite): uses thinkingBudget (defaults to 0 to prevent thought token starvation).
   * - Flash-lite / Gemini 1.5 / unknown: returns undefined so no unsupported parameters are passed.
   */
  public getThinkingConfigForModel(
    modelName: string,
    callOptions?: LLMGenerateOptions,
  ): { thinkingLevel?: ThinkingLevel; thinkingBudget?: number } | undefined {
    const normalized = modelName.toLowerCase().trim();
    const isGemini3 = normalized.includes('gemini-3');
    const isGemini25WithThinking =
      normalized.includes('gemini-2.5') && !normalized.includes('flash-lite');

    // 1. Explicit caller override via options takes precedence when compatible with target model family
    if (callOptions?.thinkingConfig) {
      const { thinkingBudget, thinkingLevel } = callOptions.thinkingConfig;
      if (thinkingLevel !== undefined && !isGemini25WithThinking) {
        const parsedLevel =
          ThinkingLevel[thinkingLevel.toUpperCase() as keyof typeof ThinkingLevel] ||
          (thinkingLevel as ThinkingLevel);
        return { thinkingLevel: parsedLevel };
      }
      if (thinkingBudget !== undefined && !isGemini3) {
        return { thinkingBudget };
      }
    }

    // 2. Explicit constructor config override (guarded against cross-family leakage e.g. legacy GEMINI_THINKING_BUDGET=0 on Gemini 3)
    if (this.configThinkingLevel !== undefined && !isGemini25WithThinking) {
      return { thinkingLevel: this.configThinkingLevel };
    }
    if (this.configThinkingBudget !== undefined && !isGemini3) {
      return { thinkingBudget: this.configThinkingBudget };
    }

    // 3. Gemini 3 family: supports thinkingLevel (LOW for document-chat)
    if (isGemini3) {
      const envLevel = process.env.GEMINI_THINKING_LEVEL?.toUpperCase();
      const level =
        (envLevel && ThinkingLevel[envLevel as keyof typeof ThinkingLevel]) || ThinkingLevel.LOW;
      return {
        thinkingLevel: level,
      };
    }

    // 4. Gemini 2.5 family: supports thinkingBudget, EXCEPT flash-lite which has no thinking support
    if (isGemini25WithThinking) {
      const envBudget = process.env.GEMINI_THINKING_BUDGET !== undefined
        ? parseInt(process.env.GEMINI_THINKING_BUDGET, 10)
        : 0;
      return {
        thinkingBudget: isNaN(envBudget) ? 0 : envBudget,
      };
    }

    // 5. Models that do not support thinking (e.g. gemini-1.5-flash, gemini-2.5-flash-lite, gemma, custom)
    return undefined;
  }

  /**
   * Returns prioritized list of candidate models for graceful fallback.
   * By default, candidate models contain only the configured primary model.
   * If GEMINI_FALLBACK_MODELS is explicitly configured in the environment
   * (or config.fallbackModels is provided), non-empty valid fallback models
   * are appended (filtering deprecated gemini-2.5* and gemini-3.5-flash models).
   */
  public getCandidateModels(): string[] {
    const rawFallback = process.env.GEMINI_FALLBACK_MODELS;
    const rawList =
      rawFallback !== undefined
        ? rawFallback.split(',').map((m) => m.trim())
        : (this.configFallbackModels ?? []).map((m) => m.trim());
    const fallbackList = rawList.filter(
      (m) => m.length > 0 && !m.startsWith('gemini-2.5') && m !== 'gemini-3.5-flash',
    );
    const list = [this.modelName, ...fallbackList];
    return Array.from(new Set(list));
  }

  /**
   * Extracts Retry-After (seconds or HTTP-date) or Google RetryInfo retryDelay (e.g. "12s") in ms.
   */
  private extractRetryAfterMs(error: unknown): number | null {
    if (!error || typeof error !== 'object') return null;
    const err = error as Record<string, any>;

    // 1. Check standard HTTP Retry-After header (plain object or Headers-like .get())
    const headers = err.headers ?? err.response?.headers;
    let retryAfterRaw: string | null = null;
    if (headers && typeof headers.get === 'function') {
      retryAfterRaw = headers.get('retry-after') ?? headers.get('Retry-After');
    } else if (headers && typeof headers === 'object') {
      retryAfterRaw = headers['retry-after'] ?? headers['Retry-After'] ?? null;
    }

    if (typeof retryAfterRaw === 'string' && retryAfterRaw.trim().length > 0) {
      const trimmed = retryAfterRaw.trim();
      const seconds = Number(trimmed);
      if (!Number.isNaN(seconds) && seconds >= 0) {
        return Math.round(seconds * 1000);
      }
      const targetTime = Date.parse(trimmed);
      if (!Number.isNaN(targetTime)) {
        return Math.max(0, targetTime - Date.now());
      }
    }

    // 2. Check Google RPC RetryInfo details (e.g. details[].retryDelay = "5s")
    const details = err.details ?? err.errorDetails;
    if (Array.isArray(details)) {
      for (const item of details) {
        if (item && typeof item.retryDelay === 'string') {
          const match = item.retryDelay.trim().match(/^(\d+(?:\.\d+)?)s$/i);
          if (match) {
            return Math.round(parseFloat(match[1]) * 1000);
          }
        }
      }
    }

    return null;
  }

  /**
   * Computes bounded exponential backoff with jitter, honoring Retry-After when present.
   */
  private computeRetryDelayMs(attempt: number, rawError?: unknown): number {
    const exponentialDelay = Math.min(
      this.maxRetryDelayMs,
      this.initialRetryDelayMs * Math.pow(2, attempt - 1),
    );
    const jitter = 0.8 + Math.random() * 0.4;
    const jitteredDelay = Math.round(exponentialDelay * jitter);
    const retryAfterMs = this.extractRetryAfterMs(rawError);
    if (retryAfterMs !== null && retryAfterMs > 0) {
      return Math.max(jitteredDelay, Math.min(retryAfterMs, 15_000));
    }
    return jitteredDelay;
  }

  /**
   * Emits a sanitized structured warning for transient retries and model failovers.
   */
  private logRetryOrFailover(
    model: string,
    attempt: number,
    maxAttempts: number,
    classified: GeminiEmbeddingError,
    delayMs: number | null,
    nextModel?: string,
  ): void {
    console.warn(
      JSON.stringify({
        level: 'warn',
        event: nextModel ? 'GEMINI_MODEL_FAILOVER' : 'GEMINI_RETRY_ATTEMPT',
        model,
        attempt,
        maxAttempts,
        statusCode: classified.statusCode ?? null,
        errorCode: classified.code,
        ...(delayMs !== null ? { delayMs } : {}),
        ...(nextModel ? { nextModel } : {}),
        message: classified.message.slice(0, 200),
      }),
    );
  }

  /**
   * Non-streaming text generation with bounded retries and model fallbacks
   */
  public async generate(prompt: string, options?: LLMGenerateOptions): Promise<LLMGenerateResult> {
    if (!this.apiKey && !this.client) {
      throw new GeminiAuthenticationError(
        'GEMINI_API_KEY is missing. Please configure GEMINI_API_KEY in .env.',
      );
    }

    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      throw new GeminiInvalidRequestError('Input prompt must be a non-empty string.');
    }

    if (options?.signal?.aborted) {
      throw new Error('CLIENT_ABORTED');
    }

    const startTime = performance.now();
    const contents = this.buildContents(prompt, options);
    const candidates = this.getCandidateModels();

    let lastError: unknown = null;
    let primaryError: GeminiEmbeddingError | null = null;

    candidateLoop: for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
      const model = candidates[cIdx];
      const isPrimary = cIdx === 0;
      const hasMoreCandidates = cIdx < candidates.length - 1;

      if (options?.signal?.aborted) {
        throw new Error('CLIENT_ABORTED');
      }

      const effectiveMaxRetries = Math.max(1, options?.maxRetries ?? this.maxRetries);
      for (let attempt = 1; attempt <= effectiveMaxRetries; attempt++) {
        if (options?.signal?.aborted) {
          throw new Error('CLIENT_ABORTED');
        }

        const controller = new AbortController();
        const effectiveTimeout = options?.timeoutMs ?? this.timeoutMs;
        const timeoutHandle = setTimeout(() => controller.abort(), effectiveTimeout);

        const onCallerAbort = () => controller.abort();
        if (options?.signal) {
          options.signal.addEventListener('abort', onCallerAbort, { once: true });
        }

        try {
          const thinkingConfig = this.getThinkingConfigForModel(model, options);
          const response = (await this.client.models.generateContent({
            model,
            contents,
            config: {
              systemInstruction: options?.systemPrompt,
              temperature: options?.temperature ?? this.defaultTemperature,
              maxOutputTokens: options?.maxTokens ?? this.defaultMaxOutputTokens,
              stopSequences: options?.stopSequences,
              abortSignal: controller.signal,
              ...(thinkingConfig ? { thinkingConfig } : {}),
            },
          })) as unknown as {
            text?: string;
            usageMetadata?: {
              promptTokenCount?: number;
              candidatesTokenCount?: number;
            };
            candidates?: Array<{ finishReason?: string }>;
            promptFeedback?: { blockReason?: string };
          };

          clearTimeout(timeoutHandle);
          if (options?.signal) {
            options.signal.removeEventListener('abort', onCallerAbort);
          }

          const durationMs = Math.round(performance.now() - startTime);
          const finishReason = (
            response.candidates?.[0]?.finishReason ||
            response.promptFeedback?.blockReason ||
            'stop'
          ).toLowerCase();

          return {
            text: response.text ?? '',
            promptTokens: response.usageMetadata?.promptTokenCount,
            outputTokens: response.usageMetadata?.candidatesTokenCount,
            durationMs,
            finishReason,
          };
        } catch (err: unknown) {
          clearTimeout(timeoutHandle);
          if (options?.signal) {
            options.signal.removeEventListener('abort', onCallerAbort);
          }

          if (options?.signal?.aborted) {
            throw new Error('CLIENT_ABORTED');
          }

          const classified = this.classifyError(err);
          lastError = classified;
          if (isPrimary && !primaryError) {
            primaryError = classified;
          }

          // Non-retryable client errors on primary model (e.g. 401 Auth, 403 Permission, 400 Bad Request):
          // Fail fast immediately without retrying or invoking fallbacks
          if (isPrimary && !classified.isRetryable) {
            throw classified;
          }

          // Non-retryable error on fallback model (e.g. 404 Model Not Found):
          // Failover to next candidate model without masking primary model failure
          if (!isPrimary && !classified.isRetryable) {
            if (hasMoreCandidates) {
              continue candidateLoop;
            }
            break candidateLoop;
          }

          // If retryable and attempts remain, backoff and retry same model
          if (attempt < effectiveMaxRetries) {
            const delayMs = this.computeRetryDelayMs(attempt, err);
            this.logRetryOrFailover(model, attempt, effectiveMaxRetries, classified, delayMs);

            // Cancellable retry delay (FINDING-3)
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, delayMs);
              const onAbortDelay = () => {
                clearTimeout(timer);
                resolve();
              };
              if (options?.signal) {
                options.signal.addEventListener('abort', onAbortDelay, { once: true });
              }
            });

            if (options?.signal?.aborted) {
              throw new Error('CLIENT_ABORTED');
            }
          } else if (hasMoreCandidates) {
            this.logRetryOrFailover(
              model,
              attempt,
              effectiveMaxRetries,
              classified,
              null,
              candidates[cIdx + 1],
            );
          }
        }
      }
    }

    if (primaryError) {
      if (candidates.length > 1) {
        const chainedMsg = `Gemini generation failed on primary model '${this.modelName}': ${primaryError.message}. Fallbacks also failed: ${(lastError as Error)?.message || 'unavailable'}.`;
        const err = Object.assign(
          new (primaryError.constructor as new (msg: string, ...args: any[]) => GeminiEmbeddingError)(
            chainedMsg,
            primaryError.statusCode,
            primaryError,
          ),
          { code: primaryError.code, isRetryable: primaryError.isRetryable, cause: primaryError },
        );
        throw err;
      }
      throw primaryError;
    }

    throw lastError ?? new Error(`Gemini generation failed on model '${this.modelName}'.`);
  }

  /**
   * Incremental Server-Sent Events (SSE) compatible streaming generation
   */
  public async *generateStream(
    prompt: string,
    options?: LLMGenerateOptions,
  ): AsyncIterable<LLMStreamChunk> {
    if (!this.apiKey && !this.client) {
      throw new GeminiAuthenticationError(
        'GEMINI_API_KEY is missing. Please configure GEMINI_API_KEY in .env.',
      );
    }

    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      throw new GeminiInvalidRequestError('Input prompt must be a non-empty string.');
    }

    // 1. Immediate pre-flight cancellation check
    if (options?.signal?.aborted) {
      return;
    }

    // 2. Master stream controller and state tracking
    const controller = new AbortController();
    let isStreamActive = true;

    // Caller cancellation listener: propagates caller abort to internal SDK controller (FINDING-1)
    const onCallerAbort = () => {
      if (isStreamActive) {
        controller.abort();
      }
    };

    if (options?.signal) {
      options.signal.addEventListener('abort', onCallerAbort, { once: true });
    }

    // Connection timeout handle
    const effectiveTimeout = options?.timeoutMs ?? this.timeoutMs;
    let timeoutHandle: NodeJS.Timeout | null = setTimeout(() => {
      if (isStreamActive) {
        controller.abort();
      }
    }, effectiveTimeout);

    let hasYieldedAnyChunk = false;
    let selectedModel = this.modelName;

    try {
      const contents = this.buildContents(prompt, options);
      const candidates = this.getCandidateModels();

      let stream: AsyncIterable<{
        text?: string;
        candidates?: Array<{ finishReason?: string }>;
        promptFeedback?: { blockReason?: string };
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          thoughtsTokenCount?: number;
          totalTokenCount?: number;
        };
      }> | null = null;
      let lastError: unknown = null;
      let primaryError: GeminiEmbeddingError | null = null;

      // Phase 1: Establish stream connection with model fallback & bounded pre-stream retries
      candidateLoop: for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
        const model = candidates[cIdx];
        const isPrimary = cIdx === 0;
        const hasMoreCandidates = cIdx < candidates.length - 1;

        if (controller.signal.aborted || options?.signal?.aborted) {
          return;
        }

        for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
          if (controller.signal.aborted || options?.signal?.aborted) {
            return;
          }

          try {
            const thinkingConfig = this.getThinkingConfigForModel(model, options);
            const responseStream = (await this.client.models.generateContentStream({
              model,
              contents,
              config: {
                systemInstruction: options?.systemPrompt,
                temperature: options?.temperature ?? this.defaultTemperature,
                maxOutputTokens: options?.maxTokens ?? this.defaultMaxOutputTokens,
                stopSequences: options?.stopSequences,
                abortSignal: controller.signal,
                ...(thinkingConfig ? { thinkingConfig } : {}),
              },
            })) as unknown as AsyncIterable<{
              text?: string;
              candidates?: Array<{ finishReason?: string }>;
              promptFeedback?: { blockReason?: string };
              usageMetadata?: {
                promptTokenCount?: number;
                candidatesTokenCount?: number;
                thoughtsTokenCount?: number;
                totalTokenCount?: number;
              };
            }>;

            // Connection established: clear pre-stream connection timeout
            if (timeoutHandle) {
              clearTimeout(timeoutHandle);
              timeoutHandle = null;
            }

            stream = responseStream;
            selectedModel = model;
            break candidateLoop;
          } catch (err: unknown) {
            if (controller.signal.aborted || options?.signal?.aborted) {
              return;
            }

            const classified = this.classifyError(err);
            lastError = classified;
            if (isPrimary && !primaryError) {
              primaryError = classified;
            }

            // Non-retryable error on primary model: fail immediately without invoking fallbacks
            if (isPrimary && !classified.isRetryable) {
              throw classified;
            }

            // Non-retryable error on fallback model (e.g. 404 Model Not Found):
            // Failover to next candidate model without masking primary model failure
            if (!isPrimary && !classified.isRetryable) {
              if (hasMoreCandidates) {
                continue candidateLoop;
              }
              break candidateLoop;
            }

            if (attempt < this.maxRetries) {
              const delayMs = this.computeRetryDelayMs(attempt, err);
              this.logRetryOrFailover(model, attempt, this.maxRetries, classified, delayMs);

              // Cancellable retry delay (FINDING-3)
              await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, delayMs);
                const onAbortDelay = () => {
                  clearTimeout(timer);
                  resolve();
                };
                if (options?.signal) {
                  options.signal.addEventListener('abort', onAbortDelay, { once: true });
                }
                controller.signal.addEventListener('abort', onAbortDelay, { once: true });
              });

              if (controller.signal.aborted || options?.signal?.aborted) {
                return;
              }
            } else if (hasMoreCandidates) {
              this.logRetryOrFailover(
                model,
                attempt,
                this.maxRetries,
                classified,
                null,
                candidates[cIdx + 1],
              );
            }
          }
        }
      }

      if (controller.signal.aborted || options?.signal?.aborted) {
        return;
      }

      if (!stream) {
        if (primaryError) {
          if (candidates.length > 1) {
            const chainedMsg = `Gemini generation stream failed on primary model '${this.modelName}': ${primaryError.message}. Fallbacks also failed: ${(lastError as Error)?.message || 'unavailable'}.`;
            const err = Object.assign(
              new (primaryError.constructor as new (msg: string, ...args: any[]) => GeminiEmbeddingError)(
                chainedMsg,
                primaryError.statusCode,
                primaryError,
              ),
              { code: primaryError.code, isRetryable: primaryError.isRetryable, cause: primaryError },
            );
            throw err;
          }
          throw primaryError;
        }
        throw lastError ?? new Error(`All Gemini candidate models were unavailable for streaming.`);
      }

      // Phase 2: Stream consumption with strict non-retry on partial emission
      // NOTICE: onCallerAbort remains actively attached so controller.abort() triggers
      // on the underlying SDK request if client cancels during token streaming!
      let finishReason = 'stop';
      let lastUsageMetadata: LLMStreamChunk['usageMetadata'] | undefined;

      for await (const chunk of stream) {
        if (controller.signal.aborted || options?.signal?.aborted) {
          return;
        }

        if (chunk.candidates?.[0]?.finishReason) {
          finishReason = chunk.candidates[0].finishReason.toLowerCase();
        } else if (chunk.promptFeedback?.blockReason) {
          finishReason = chunk.promptFeedback.blockReason.toLowerCase();
        }

        if (chunk.usageMetadata) {
          lastUsageMetadata = {
            promptTokenCount: chunk.usageMetadata.promptTokenCount,
            candidatesTokenCount: chunk.usageMetadata.candidatesTokenCount,
            thoughtsTokenCount: chunk.usageMetadata.thoughtsTokenCount,
            totalTokenCount: chunk.usageMetadata.totalTokenCount,
          };
        }

        if (chunk.text && chunk.text.length > 0) {
          hasYieldedAnyChunk = true;
          yield {
            text: chunk.text,
            isFinished: false,
          };
        }
      }

      if (controller.signal.aborted || options?.signal?.aborted) {
        return;
      }

      // Mark stream as cleanly completed before yielding final completion chunk
      isStreamActive = false;

      // Exactly one completion event emitted upon clean termination
      yield {
        text: '',
        isFinished: true,
        finishReason,
        ...(lastUsageMetadata ? { usageMetadata: lastUsageMetadata } : {}),
      };
    } catch (err: unknown) {
      if (controller.signal.aborted || options?.signal?.aborted) {
        return;
      }

      // Stream interruption safety invariant:
      // If chunks have already reached the caller, DO NOT retry. Throw immediately to prevent
      // duplicate partial text delivery and race conditions in SSE stream state.
      const classified = this.classifyError(err);
      if (hasYieldedAnyChunk) {
        throw new Error(
          `Gemini stream interrupted mid-generation on ${selectedModel} (partial output delivered): ${classified.message}`,
        );
      }
      throw classified;
    } finally {
      // Generator-scoped finally block:
      // Guarantees cleanup regardless of normal completion, break, return, or uncaught exception
      isStreamActive = false;
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      if (options?.signal) {
        options.signal.removeEventListener('abort', onCallerAbort);
      }
    }
  }

  /**
   * Proactively sanitizes error messages to prevent leakage of credentials, tokens, or headers (FINDING-4)
   */
  private sanitizeErrorMessage(rawMessage: string): string {
    let sanitized = String(rawMessage || 'Unknown error');

    if (this.apiKey && this.apiKey.length > 0) {
      sanitized = sanitized.replaceAll(this.apiKey, maskGeminiApiKey(this.apiKey));
    }

    // Redact standard Google API key patterns: AIza...
    sanitized = sanitized.replace(/AIza[0-9A-Za-z-_]{35}/g, 'AIza...[REDACTED]');

    // Redact query parameter credentials: ?key=..., &api_key=..., &token=...
    sanitized = sanitized.replace(
      /([?&](?:key|api_key|token|access_token|secret)=)[^&\s]+/gi,
      '$1[REDACTED]',
    );

    // Redact authorization headers
    sanitized = sanitized.replace(
      /((?:Bearer|Basic)\s+|key=)[A-Za-z0-9_.-]{10,}/gi,
      '$1[REDACTED]',
    );

    return sanitized;
  }

  /**
   * Translates arbitrary upstream exceptions into typed, sanitized GeminiEmbeddingError hierarchy
   */
  private classifyError(error: unknown): GeminiEmbeddingError {
    if (error instanceof GeminiEmbeddingError) {
      return error;
    }

    const err = error as Record<string, unknown> | null | undefined;
    const rawMsg = String(err?.message || error || 'Unknown error');
    const msg = this.sanitizeErrorMessage(rawMsg);
    const status = Number(err?.status || err?.statusCode || err?.code || 0);

    // Timeout
    if (err?.name === 'AbortError' || msg.includes('aborted') || msg.includes('timeout')) {
      return new GeminiServiceUnavailableError(
        `Gemini API request timed out after ${this.timeoutMs}ms.`,
        504,
        error,
      );
    }

    // 401 / Authentication
    if (
      status === 401 ||
      msg.includes('API_KEY_INVALID') ||
      msg.includes('API key not valid') ||
      msg.includes('unauthenticated')
    ) {
      return new GeminiAuthenticationError(
        `Gemini API authentication failed: API key is invalid or revoked. (Key: ${maskGeminiApiKey(this.apiKey)})`,
        error,
      );
    }

    // 403 / Permission
    if (
      status === 403 ||
      msg.includes('PERMISSION_DENIED') ||
      msg.includes('permission') ||
      msg.includes('access not configured')
    ) {
      return new GeminiPermissionError(
        'Gemini API permission denied: Generative Language API is not enabled for this project.',
        error,
      );
    }

    // 429 / Rate limit / Quota
    if (
      status === 429 ||
      msg.includes('RESOURCE_EXHAUSTED') ||
      msg.includes('rate limit') ||
      msg.includes('quota')
    ) {
      return new GeminiQuotaExhaustedError(
        `Gemini API rate limit or quota exceeded for model '${this.modelName}'.`,
        error,
      );
    }

    // 400 / Bad request or FAILED_PRECONDITION (e.g. location unsupported)
    if (
      status === 400 ||
      msg.includes('INVALID_ARGUMENT') ||
      msg.includes('FAILED_PRECONDITION')
    ) {
      if (msg.includes('FAILED_PRECONDITION') || msg.toLowerCase().includes('location is not supported')) {
        return new GeminiInvalidRequestError(
          `Gemini API precondition failed (non-retryable): ${msg.slice(0, 200)}`,
          error,
        );
      }
      return new GeminiInvalidRequestError(
        `Gemini API rejected request with invalid argument: ${msg.slice(0, 200)}`,
        error,
      );
    }

    // 5xx / Transient Server Errors
    if (status >= 500 && status < 600) {
      return new GeminiServiceUnavailableError(
        `Gemini API upstream service error (HTTP ${status}): ${msg.slice(0, 200)}`,
        status,
        error,
      );
    }

    // General network / fetch failure
    if (msg.includes('fetch failed') || msg.includes('ECONNREFUSED') || msg.includes('ENOTFOUND')) {
      return new GeminiServiceUnavailableError(
        `Gemini API network connectivity failure: ${msg.slice(0, 200)}`,
        503,
        error,
      );
    }

    return new GeminiEmbeddingError(`Gemini generation failed: ${msg.slice(0, 250)}`, {
      code: 'UNEXPECTED_ERROR',
      isRetryable: false,
      cause: error,
    });
  }
}
