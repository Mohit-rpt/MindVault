/**
 * MindVault — Phase 1B.2: GeminiGenerationProvider Unit & Integration Tests
 *
 * Exhaustive test coverage verifying all 21 mandatory test categories:
 * 1. Successful non-streaming generation.
 * 2. Successful streaming generation.
 * 3. Correct incremental token delivery.
 * 4. Correct chunk ordering.
 * 5. System instruction preservation.
 * 6. Conversation message mapping.
 * 7. RAG context preservation.
 * 8. GraphRAG context preservation.
 * 9. Maximum output token configuration.
 * 10. Context overflow / max tokens handling.
 * 11. Empty response handling.
 * 12. Authentication failures (401).
 * 13. HTTP 429 quota exhaustion and retry recovery.
 * 14. Transient 5xx behavior.
 * 15. Request timeout handling.
 * 16. Client cancellation (AbortSignal).
 * 17. Stream interruption.
 * 18. Prevention of duplicate completion events.
 * 19. Prevention of retries after partial output.
 * 20. API key and sensitive content masking.
 * 21. Ollama regression compatibility.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  GeminiGenerationProvider,
  GeminiAuthenticationError,
  GeminiPermissionError,
  GeminiQuotaExhaustedError,
  GeminiServiceUnavailableError,
  GeminiInvalidRequestError,
  ThinkingLevel,
} from '../gemini-generation.provider.js';
import type { LLMProvider } from '../../types.js';

describe('GeminiGenerationProvider (Phase 1B.2)', () => {
  const dummyApiKey = 'AIzaSyD-1234567890abcdef1234567890abcdef12';

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Successful non-streaming generation', () => {
    it('generates a complete evidence-grounded response with usage metadata', async () => {
      const mockGenerateContent = vi.fn().mockResolvedValue({
        text: 'Supervised learning inference grounded in document [S1].',
        usageMetadata: {
          promptTokenCount: 120,
          candidatesTokenCount: 18,
        },
        candidates: [{ finishReason: 'STOP' }],
      });

      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const result = await provider.generate('What is supervised learning?');

      expect(mockGenerateContent).toHaveBeenCalledTimes(1);
      expect(result.text).toBe('Supervised learning inference grounded in document [S1].');
      expect(result.promptTokens).toBe(120);
      expect(result.outputTokens).toBe(18);
      expect(result.finishReason).toBe('stop');
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });
  });

  describe('2. Successful streaming generation', () => {
    it('streams tokens through AsyncIterable and yields finish chunk', async () => {
      const streamChunks = [
        { text: 'Supervised ' },
        { text: 'learning ' },
        { text: 'inference [S1].' },
      ];

      async function* mockStream() {
        for (const c of streamChunks) {
          yield c;
        }
      }

      const mockClient: any = {
        models: {
          generateContentStream: vi.fn().mockResolvedValue(mockStream()),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const chunks: string[] = [];
      let completionEncountered = false;

      for await (const chunk of provider.generateStream('Explain RAG')) {
        if (!chunk.isFinished) {
          chunks.push(chunk.text);
        } else {
          completionEncountered = true;
          expect(chunk.finishReason).toBe('stop');
        }
      }

      expect(chunks.join('')).toBe('Supervised learning inference [S1].');
      expect(completionEncountered).toBe(true);
    });
  });

  describe('3. Correct incremental token delivery', () => {
    it('yields each token chunk incrementally as it arrives from the SDK', async () => {
      const tokens = ['MindVault ', 'is ', 'an ', 'AI-powered ', 'knowledge ', 'engine.'];

      async function* mockStream() {
        for (const t of tokens) {
          yield { text: t };
        }
      }

      const mockClient: any = {
        models: {
          generateContentStream: vi.fn().mockResolvedValue(mockStream()),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const received: string[] = [];
      for await (const chunk of provider.generateStream('Query')) {
        if (!chunk.isFinished) {
          received.push(chunk.text);
        }
      }

      expect(received).toEqual(tokens);
      expect(received).toHaveLength(6);
    });
  });

  describe('4. Correct chunk ordering', () => {
    it('strictly preserves the sequence of chunks from the upstream model', async () => {
      const sequence = ['1', '2', '3', '4', '5'];
      async function* mockStream() {
        for (const num of sequence) {
          yield { text: num };
        }
      }

      const mockClient: any = {
        models: {
          generateContentStream: vi.fn().mockResolvedValue(mockStream()),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const outputSequence: string[] = [];
      for await (const chunk of provider.generateStream('Count')) {
        if (chunk.text) {
          outputSequence.push(chunk.text);
        }
      }

      expect(outputSequence).toEqual(sequence);
    });
  });

  describe('5. System instruction preservation', () => {
    it('passes systemPrompt to config.systemInstruction without mixing into contents', async () => {
      const mockGenerateContent = vi.fn().mockResolvedValue({
        text: 'Answer with pirate tone [S1].',
        candidates: [{ finishReason: 'STOP' }],
      });

      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const systemPrompt = 'You are a pirate AI assistant.';
      const userPrompt = 'Summarize quantum mechanics.';

      await provider.generate(userPrompt, { systemPrompt });

      expect(mockGenerateContent).toHaveBeenCalledWith(
        expect.objectContaining({
          contents: [userPrompt],
          config: expect.objectContaining({
            systemInstruction: systemPrompt,
          }),
        }),
      );
    });
  });

  describe('6. Conversation message mapping', () => {
    it('handles multi-turn conversational prompts and history context safely', async () => {
      const multiTurnPrompt = [
        '<conversation_history>',
        'User: Hello',
        'Assistant: Hi! How can I help?',
        '</conversation_history>',
        'User: What did I just say?',
      ].join('\n');

      const mockGenerateContent = vi.fn().mockResolvedValue({
        text: 'You just asked what you said.',
        candidates: [{ finishReason: 'STOP' }],
      });

      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const result = await provider.generate(multiTurnPrompt);
      expect(result.text).toBe('You just asked what you said.');
      expect(mockGenerateContent).toHaveBeenCalledWith(
        expect.objectContaining({
          contents: [multiTurnPrompt],
        }),
      );
    });
  });

  describe('7. RAG context preservation', () => {
    it('preserves evidence XML blocks and source tags without mutation', async () => {
      const ragPrompt = [
        'QUESTION: How does neural backpropagation work?',
        '<evidence>',
        '--- SOURCE [S1] (Title: Deep Learning.pdf, Page: 42) ---',
        'Backpropagation calculates gradients of loss with respect to weights using the chain rule.',
        '</evidence>',
      ].join('\n');

      const mockGenerateContent = vi.fn().mockResolvedValue({
        text: 'Backpropagation computes loss gradients via chain rule [S1].',
        candidates: [{ finishReason: 'STOP' }],
      });

      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      await provider.generate(ragPrompt);

      expect(mockGenerateContent).toHaveBeenCalledWith(
        expect.objectContaining({
          contents: [ragPrompt],
        }),
      );
    });
  });

  describe('8. GraphRAG context preservation', () => {
    it('preserves knowledge graph relationships and entity facts in prompt', async () => {
      const graphRAGPrompt = [
        'QUESTION: Who founded MindVault?',
        '<knowledge_graph>',
        'Entity: Alice -> FOUNDED -> MindVault [G1]',
        'Entity: Alice -> ROLE -> Chief Architect [G2]',
        '</knowledge_graph>',
        '<evidence>',
        '--- SOURCE [S1] ---',
        'Alice founded MindVault in 2026.',
        '</evidence>',
      ].join('\n');

      const mockGenerateContent = vi.fn().mockResolvedValue({
        text: 'Alice founded MindVault and acts as Chief Architect [G1, S1].',
        candidates: [{ finishReason: 'STOP' }],
      });

      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      await provider.generate(graphRAGPrompt);
      expect(mockGenerateContent).toHaveBeenCalledWith(
        expect.objectContaining({
          contents: [graphRAGPrompt],
        }),
      );
    });
  });

  describe('9. Maximum output token configuration', () => {
    it('correctly passes maxTokens and temperature to config', async () => {
      const mockGenerateContent = vi.fn().mockResolvedValue({
        text: 'Short answer.',
        candidates: [{ finishReason: 'STOP' }],
      });

      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      await provider.generate('Prompt', {
        maxTokens: 512,
        temperature: 0.7,
      });

      expect(mockGenerateContent).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({
            maxOutputTokens: 512,
            temperature: 0.7,
          }),
        }),
      );
    });
  });

  describe('10. Context overflow / finishReason handling', () => {
    it('captures MAX_TOKENS finishReason accurately in non-streaming result', async () => {
      const mockGenerateContent = vi.fn().mockResolvedValue({
        text: 'Truncated response due to output token limit...',
        candidates: [{ finishReason: 'MAX_TOKENS' }],
      });

      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const res = await provider.generate('Generate very long essay');
      expect(res.finishReason).toBe('max_tokens');
    });

    it('captures finishReason in final streaming chunk', async () => {
      async function* mockStream() {
        yield { text: 'Some text', candidates: [{ finishReason: 'MAX_TOKENS' }] };
      }

      const mockClient: any = {
        models: {
          generateContentStream: vi.fn().mockResolvedValue(mockStream()),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      let finalReason = '';
      for await (const chunk of provider.generateStream('Generate')) {
        if (chunk.isFinished) {
          finalReason = chunk.finishReason || '';
        }
      }

      expect(finalReason).toBe('max_tokens');
    });
  });

  describe('11. Empty response handling', () => {
    it('handles empty response text without crashing', async () => {
      const mockGenerateContent = vi.fn().mockResolvedValue({
        text: '',
        candidates: [{ finishReason: 'STOP' }],
      });

      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const res = await provider.generate('Empty query');
      expect(res.text).toBe('');
      expect(res.finishReason).toBe('stop');
    });

    it('rejects empty string prompt before sending network request', async () => {
      const mockClient: any = { models: { generateContent: vi.fn() } };
      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      await expect(provider.generate('')).rejects.toThrow(GeminiInvalidRequestError);
      await expect(provider.generate('   ')).rejects.toThrow(GeminiInvalidRequestError);
      expect(mockClient.models.generateContent).not.toHaveBeenCalled();
    });
  });

  describe('12. Authentication failures (401)', () => {
    it('fails fast on 401 without retrying or switching models', async () => {
      const authError = {
        status: 401,
        message: 'API_KEY_INVALID: API key not valid.',
      };

      const mockGenerateContent = vi.fn().mockRejectedValue(authError);
      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 3,
      });

      await expect(provider.generate('Test auth')).rejects.toThrow(GeminiAuthenticationError);
      expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    });

    it('fails fast on 403 Permission Denied without retrying', async () => {
      const permError = {
        status: 403,
        message: 'PERMISSION_DENIED: Generative Language API is not enabled.',
      };

      const mockGenerateContent = vi.fn().mockRejectedValue(permError);
      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 3,
      });

      await expect(provider.generate('Test perm')).rejects.toThrow(GeminiPermissionError);
      expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    });
  });

  describe('13. HTTP 429 quota exhaustion and retry recovery', () => {
    it('retries on 429 and recovers when subsequent attempt succeeds', async () => {
      const rateLimitError = {
        status: 429,
        message: 'RESOURCE_EXHAUSTED: Rate limit exceeded.',
      };

      const mockGenerateContent = vi
        .fn()
        .mockRejectedValueOnce(rateLimitError)
        .mockResolvedValueOnce({
          text: 'Success after retry [S1].',
          candidates: [{ finishReason: 'STOP' }],
        });

      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        initialRetryDelayMs: 5,
        maxRetryDelayMs: 15,
      });

      const result = await provider.generate('Retry test');
      expect(result.text).toBe('Success after retry [S1].');
      expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    });

    it('throws GeminiQuotaExhaustedError when 429 persists through retries and candidates', async () => {
      const rateLimitError = {
        status: 429,
        message: 'RESOURCE_EXHAUSTED: Rate limit exceeded.',
      };

      const mockGenerateContent = vi.fn().mockRejectedValue(rateLimitError);
      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 2,
        initialRetryDelayMs: 2,
        maxRetryDelayMs: 5,
      });

      await expect(provider.generate('Exhaustion')).rejects.toThrow(GeminiQuotaExhaustedError);
    });

    it('interrupts retry backoff delay immediately when caller signal aborts during delay', async () => {
      const controller = new AbortController();
      let callCount = 0;
      const mockGenerateContent = vi.fn().mockImplementation(async () => {
        callCount++;
        throw { status: 429, message: 'RESOURCE_EXHAUSTED: Rate limit exceeded' };
      });

      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 3,
        initialRetryDelayMs: 4000, // 4-second delay
        maxRetryDelayMs: 8000,
      });

      const startTime = Date.now();
      // Abort after 20ms while in the middle of backoff delay
      setTimeout(() => controller.abort(), 20);

      await expect(
        provider.generate('Test retry abort', { signal: controller.signal }),
      ).rejects.toThrow('CLIENT_ABORTED');

      const elapsed = Date.now() - startTime;
      expect(elapsed).toBeLessThan(1000); // Must resolve immediately, not wait 4000ms
      expect(callCount).toBe(1);
    });

    it('strictly limits retries to maxRetries attempts for primary model when no fallbacks configured', async () => {
      const mockGenerateContent = vi.fn().mockRejectedValue({
        status: 429,
        message: 'Rate limit exceeded',
      });

      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 2,
        initialRetryDelayMs: 1,
        maxRetryDelayMs: 3,
      });

      // 1 primary model * 2 attempts = 2 total calls
      await expect(provider.generate('Rate limited')).rejects.toThrow(GeminiQuotaExhaustedError);
      expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    });

    it('strictly limits retries across candidate models when fallbacks are configured', async () => {
      process.env.GEMINI_FALLBACK_MODELS = 'gemini-3.5-flash-lite';
      try {
        const mockGenerateContent = vi.fn().mockRejectedValue({
          status: 429,
          message: 'Rate limit exceeded',
        });

        const mockClient: any = {
          models: { generateContent: mockGenerateContent },
        };

        const provider = new GeminiGenerationProvider({
          apiKey: dummyApiKey,
          client: mockClient,
          maxRetries: 2,
          initialRetryDelayMs: 1,
          maxRetryDelayMs: 3,
        });

        // 2 candidate models * 2 attempts = 4 total calls
        await expect(provider.generate('Rate limited')).rejects.toThrow(GeminiQuotaExhaustedError);
        expect(mockGenerateContent).toHaveBeenCalledTimes(4);
      } finally {
        delete process.env.GEMINI_FALLBACK_MODELS;
      }
    });
  });

  describe('14. Transient 5xx behavior', () => {
    it('retries on 503 and succeeds on subsequent attempt', async () => {
      const serverError = {
        status: 503,
        message: 'The model is overloaded. Please try again later.',
      };

      const mockGenerateContent = vi
        .fn()
        .mockRejectedValueOnce(serverError)
        .mockResolvedValueOnce({
          text: 'Overload recovered [S1].',
          candidates: [{ finishReason: 'STOP' }],
        });

      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        initialRetryDelayMs: 5,
        maxRetryDelayMs: 15,
      });

      const result = await provider.generate('503 check');
      expect(result.text).toBe('Overload recovered [S1].');
      expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    });
  });

  describe('15. Request timeout handling', () => {
    it('classifies AbortError as 504 timeout error in non-streaming generation', async () => {
      const abortError = new Error('The operation was aborted');
      abortError.name = 'AbortError';

      const mockGenerateContent = vi.fn().mockRejectedValue(abortError);
      const mockClient: any = {
        models: { generateContent: mockGenerateContent },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        timeoutMs: 500,
        maxRetries: 1,
      });

      await expect(provider.generate('Timeout')).rejects.toThrow(GeminiServiceUnavailableError);
    });
  });

  describe('16. Client cancellation (AbortSignal)', () => {
    it('immediately throws CLIENT_ABORTED when signal is pre-aborted in generate()', async () => {
      const mockClient: any = { models: { generateContent: vi.fn() } };
      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const controller = new AbortController();
      controller.abort();

      await expect(provider.generate('Pre-aborted', { signal: controller.signal })).rejects.toThrow(
        'CLIENT_ABORTED',
      );
      expect(mockClient.models.generateContent).not.toHaveBeenCalled();
    });

    it('immediately returns empty generator when signal is pre-aborted in generateStream()', async () => {
      const mockClient: any = { models: { generateContentStream: vi.fn() } };
      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const controller = new AbortController();
      controller.abort();

      const stream = provider.generateStream('Pre-aborted stream', { signal: controller.signal });
      const chunks: any[] = [];
      for await (const chunk of stream) {
        chunks.push(chunk);
      }

      expect(chunks).toHaveLength(0);
      expect(mockClient.models.generateContentStream).not.toHaveBeenCalled();
    });

    it('stops emitting tokens mid-stream when AbortSignal triggers', async () => {
      const controller = new AbortController();

      async function* mockStream() {
        yield { text: 'Chunk 1 ' };
        controller.abort(); // Abort after chunk 1
        yield { text: 'Chunk 2 ' };
        yield { text: 'Chunk 3 ' };
      }

      const mockClient: any = {
        models: {
          generateContentStream: vi.fn().mockResolvedValue(mockStream()),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const received: string[] = [];
      for await (const chunk of provider.generateStream('Prompt', { signal: controller.signal })) {
        if (chunk.text) {
          received.push(chunk.text);
        }
      }

      expect(received).toEqual(['Chunk 1 ']);
    });

    it('propagates caller abort to internal SDK abortSignal during token streaming', async () => {
      const callerController = new AbortController();
      let capturedSdkAbortSignal: AbortSignal | undefined;

      const mockGenerateContentStream = vi.fn().mockImplementation(async (args: any) => {
        capturedSdkAbortSignal = args.config?.abortSignal;
        async function* mockStream() {
          yield { text: 'Chunk 1 ' };
          callerController.abort(); // Caller cancels after first chunk
          yield { text: 'Chunk 2 ' };
        }
        return mockStream();
      });

      const mockClient: any = {
        models: { generateContentStream: mockGenerateContentStream },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const received: string[] = [];
      for await (const chunk of provider.generateStream('Test internal abort propagation', {
        signal: callerController.signal,
      })) {
        if (chunk.text) received.push(chunk.text);
      }

      expect(received).toEqual(['Chunk 1 ']);
      expect(capturedSdkAbortSignal).toBeDefined();
      expect(capturedSdkAbortSignal?.aborted).toBe(true);
    });

    it('handles caller cancellation after stream completion without throwing spurious errors', async () => {
      const callerController = new AbortController();

      async function* mockStream() {
        yield { text: 'Complete text ' };
      }

      const mockClient: any = {
        models: {
          generateContentStream: vi.fn().mockResolvedValue(mockStream()),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const chunks: any[] = [];
      for await (const chunk of provider.generateStream('Finished stream', {
        signal: callerController.signal,
      })) {
        chunks.push(chunk);
      }

      expect(chunks.length).toBeGreaterThan(0);
      expect(chunks.some((c) => c.isFinished)).toBe(true);

      // Caller cancels AFTER stream has finished cleanly
      expect(() => callerController.abort()).not.toThrow();
    });

    it('cleans up abort listener on caller signal after normal stream completion', async () => {
      const callerController = new AbortController();
      const addSpy = vi.spyOn(callerController.signal, 'addEventListener');
      const removeSpy = vi.spyOn(callerController.signal, 'removeEventListener');

      async function* mockStream() {
        yield { text: 'Normal text ' };
      }

      const mockClient: any = {
        models: {
          generateContentStream: vi.fn().mockResolvedValue(mockStream()),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      for await (const _ of provider.generateStream('Normal query', {
        signal: callerController.signal,
      })) {
        // consume
      }

      expect(addSpy).toHaveBeenCalledWith('abort', expect.any(Function), { once: true });
      expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
    });

    it('cleans up abort listener on caller signal after stream error', async () => {
      const callerController = new AbortController();
      const removeSpy = vi.spyOn(callerController.signal, 'removeEventListener');

      const mockClient: any = {
        models: {
          generateContentStream: vi.fn().mockRejectedValue(new Error('Pre-stream failure')),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 1,
      });

      try {
        for await (const _ of provider.generateStream('Failing stream', {
          signal: callerController.signal,
        })) {
          // consume
        }
      } catch {
        // Expected error
      }

      expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
    });

    it('does not leak event listeners across repeated streams on the same signal', async () => {
      const callerController = new AbortController();
      const removeSpy = vi.spyOn(callerController.signal, 'removeEventListener');

      async function* mockStream() {
        yield { text: 'Token ' };
      }

      const mockClient: any = {
        models: {
          generateContentStream: vi.fn().mockResolvedValue(mockStream()),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      for (let i = 0; i < 5; i++) {
        for await (const _ of provider.generateStream(`Query ${i}`, {
          signal: callerController.signal,
        })) {
          // consume
        }
      }

      expect(removeSpy).toHaveBeenCalledTimes(5);
    });
  });

  describe('17. Stream interruption', () => {
    it('throws stream interrupted error when SDK stream breaks mid-generation', async () => {
      async function* mockBrokenStream() {
        yield { text: 'Starting text... ' };
        throw new Error('Socket closed abruptly by upstream proxy');
      }

      const mockClient: any = {
        models: {
          generateContentStream: vi.fn().mockResolvedValue(mockBrokenStream()),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const received: string[] = [];
      let thrownError: any = null;

      try {
        for await (const chunk of provider.generateStream('Stream query')) {
          if (chunk.text) {
            received.push(chunk.text);
          }
        }
      } catch (err: any) {
        thrownError = err;
      }

      expect(received).toEqual(['Starting text... ']);
      expect(thrownError).toBeDefined();
      expect(thrownError.message).toContain('Gemini stream interrupted mid-generation');
      expect(thrownError.message).toContain('partial output delivered');
    });
  });

  describe('18. Prevention of duplicate completion events', () => {
    it('yields isFinished: true exactly once across entire stream lifetime', async () => {
      async function* mockStream() {
        yield { text: 'Token 1 ' };
        yield { text: 'Token 2 ' };
      }

      const mockClient: any = {
        models: {
          generateContentStream: vi.fn().mockResolvedValue(mockStream()),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      let finishEventCount = 0;
      for await (const chunk of provider.generateStream('Test duplicate done')) {
        if (chunk.isFinished) {
          finishEventCount++;
        }
      }

      expect(finishEventCount).toBe(1);
    });
  });

  describe('19. Prevention of retries after partial output', () => {
    it('strictly does NOT retry after partial output has been yielded to caller', async () => {
      let invocationCount = 0;
      const mockGenerateContentStream = vi.fn().mockImplementation(async () => {
        invocationCount++;
        async function* stream() {
          yield { text: 'First partial token delivered. ' };
          throw new Error('503 Service Unavailable');
        }
        return stream();
      });

      const mockClient: any = {
        models: { generateContentStream: mockGenerateContentStream },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 3,
      });

      const chunks: string[] = [];
      let caughtError: any = null;

      try {
        for await (const chunk of provider.generateStream('Prompt')) {
          if (chunk.text) chunks.push(chunk.text);
        }
      } catch (err: any) {
        caughtError = err;
      }

      expect(chunks).toEqual(['First partial token delivered. ']);
      expect(caughtError).toBeDefined();
      // Crucial invariant: Must NOT have retried, must be called exactly 1 time!
      expect(invocationCount).toBe(1);
      expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
    });
  });

  describe('20. API key and sensitive content masking', () => {
    it('masks API key in error messages without leaking secret tokens', async () => {
      const authError = { status: 401, message: 'API_KEY_INVALID' };
      const mockClient: any = {
        models: { generateContent: vi.fn().mockRejectedValue(authError) },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 1,
      });

      try {
        await provider.generate('Test secret leakage');
        expect.unreachable('Should have thrown');
      } catch (err: any) {
        expect(err.message).toContain('AIza...ef12 (length 42)');
        expect(err.message).not.toContain('1234567890abcdef');
      }
    });

    it('redacts Google API keys, query parameter credentials, and Bearer tokens in error messages', async () => {
      const leakyError = {
        status: 502,
        message:
          'Proxy gateway failed: https://proxy.gemini.internal/v1?key=AIzaSyD-1234567890abcdef1234567890abcdef12&token=sec_abc1234567890 with Authorization: Bearer secret-auth-token-12345678',
      };

      const mockClient: any = {
        models: { generateContent: vi.fn().mockRejectedValue(leakyError) },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 1,
      });

      try {
        await provider.generate('Test secret sanitization');
        expect.unreachable('Should have thrown');
      } catch (err: any) {
        expect(err.message).not.toContain(dummyApiKey);
        expect(err.message).not.toContain('sec_abc1234567890');
        expect(err.message).not.toContain('secret-auth-token-12345678');
        expect(err.message).toContain('[REDACTED]');
      }
    });

    it('healthCheck returns masked warning when API key is missing', async () => {
      const provider = new GeminiGenerationProvider({ apiKey: '' });
      const health = await provider.healthCheck();
      expect(health.ok).toBe(false);
      expect(health.message).toContain('GEMINI_API_KEY is not configured');
    });
  });

  describe('20b. Model configuration integrity (FINDING-2)', () => {
    it('preserves explicit gemini-2.5-flash configuration without regex alteration', () => {
      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        modelName: 'gemini-2.5-flash',
      });
      expect(provider.modelName).toBe('gemini-2.5-flash');
    });

    it('preserves explicit gemini-2.0-flash configuration without regex alteration', () => {
      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        modelName: 'gemini-2.0-flash',
      });
      expect(provider.modelName).toBe('gemini-2.0-flash');
    });

    it('defaults to gemini-3.8-flash when modelName is undefined', () => {
      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
      });
      expect(provider.modelName).toBe('gemini-3.8-flash');
    });

    it('throws GeminiInvalidRequestError when modelName is empty string or whitespace', () => {
      expect(
        () =>
          new GeminiGenerationProvider({
            apiKey: dummyApiKey,
            modelName: '',
          }),
      ).toThrow(GeminiInvalidRequestError);

      expect(
        () =>
          new GeminiGenerationProvider({
            apiKey: dummyApiKey,
            modelName: '   ',
          }),
      ).toThrow(GeminiInvalidRequestError);
    });
  });

  describe('21. Ollama regression compatibility', () => {
    it('confirms GeminiGenerationProvider satisfies the exact LLMProvider interface contract', async () => {
      const provider: LLMProvider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
      });

      expect(provider.providerName).toBe('gemini');
      expect(provider.modelName).toBe('gemini-3.8-flash');
      expect(typeof provider.generate).toBe('function');
      expect(typeof provider.generateStream).toBe('function');
      expect(typeof provider.getModelInfo).toBe('function');
      expect(typeof provider.healthCheck).toBe('function');

      const info = await provider.getModelInfo();
      expect(info.providerName).toBe('gemini');
      expect(info.model).toBe('gemini-3.8-flash');
      expect(info.maxContextTokens).toBe(1048576);
    });
  });

  describe('22. Model-specific thinking configuration', () => {
    it('defaults to ThinkingLevel.LOW for Gemini 3 family models', () => {
      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        modelName: 'gemini-3.5-flash',
      });
      const config = provider.getThinkingConfigForModel('gemini-3.5-flash');
      expect(config).toEqual({ thinkingLevel: ThinkingLevel.LOW });

      const config38 = provider.getThinkingConfigForModel('gemini-3.8-flash');
      expect(config38).toEqual({ thinkingLevel: ThinkingLevel.LOW });
    });

    it('defaults to thinkingBudget: 0 for Gemini 2.5 family models (excluding flash-lite)', () => {
      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        modelName: 'gemini-2.5-flash',
      });
      const config = provider.getThinkingConfigForModel('gemini-2.5-flash');
      expect(config).toEqual({ thinkingBudget: 0 });

      const configPro = provider.getThinkingConfigForModel('gemini-2.5-pro');
      expect(configPro).toEqual({ thinkingBudget: 0 });
    });

    it('returns undefined thinking configuration for flash-lite and older models', () => {
      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        modelName: 'gemini-2.5-flash-lite',
      });
      expect(provider.getThinkingConfigForModel('gemini-2.5-flash-lite')).toBeUndefined();
      expect(provider.getThinkingConfigForModel('gemini-1.5-flash')).toBeUndefined();
      expect(provider.getThinkingConfigForModel('gemini-1.5-pro')).toBeUndefined();
    });

    it('allows caller options to override thinking config', () => {
      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        modelName: 'gemini-3.5-flash',
      });
      const overridden = provider.getThinkingConfigForModel('gemini-3.5-flash', {
        thinkingConfig: { thinkingLevel: 'high' },
      });
      expect(overridden).toEqual({ thinkingLevel: ThinkingLevel.HIGH });

      const budgetOverridden = provider.getThinkingConfigForModel('gemini-2.5-flash', {
        thinkingConfig: { thinkingBudget: 512 },
      });
      expect(budgetOverridden).toEqual({ thinkingBudget: 512 });
    });

    it('passes thinkingConfig to generateContent and generateContentStream', async () => {
      const mockGenerateContent = vi.fn().mockResolvedValue({
        text: 'Answer text',
        candidates: [{ finishReason: 'STOP' }],
      });
      const mockGenerateContentStream = vi.fn().mockResolvedValue(
        (async function* () {
          yield { text: 'Answer chunk', candidates: [{ finishReason: 'STOP' }] };
        })(),
      );

      const mockClient: any = {
        models: {
          generateContent: mockGenerateContent,
          generateContentStream: mockGenerateContentStream,
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        modelName: 'gemini-3.5-flash',
        client: mockClient,
      });

      await provider.generate('Test prompt');
      expect(mockGenerateContent).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          }),
        }),
      );

      const stream = provider.generateStream('Test prompt');
      for await (const _ of stream) {
        // consume
      }
      expect(mockGenerateContentStream).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          }),
        }),
      );
    });

    it('ignores legacy GEMINI_THINKING_BUDGET env var on Gemini 3 models', () => {
      const prevBudget = process.env.GEMINI_THINKING_BUDGET;
      process.env.GEMINI_THINKING_BUDGET = '0';
      try {
        const provider = new GeminiGenerationProvider({
          apiKey: dummyApiKey,
          modelName: 'gemini-3.8-flash',
        });
        const config = provider.getThinkingConfigForModel('gemini-3.8-flash');
        expect(config).toEqual({ thinkingLevel: ThinkingLevel.LOW });
        expect(config).not.toHaveProperty('thinkingBudget');
      } finally {
        if (prevBudget === undefined) {
          delete process.env.GEMINI_THINKING_BUDGET;
        } else {
          process.env.GEMINI_THINKING_BUDGET = prevBudget;
        }
      }
    });
  });

  describe('23. Terminal chunk finishReason and usageMetadata propagation', () => {
    it('preserves finishReason and usageMetadata in terminal chunk when stream ends cleanly', async () => {
      async function* mockStream() {
        yield {
          text: 'Hello world',
          candidates: [{ finishReason: 'STOP' }],
          usageMetadata: {
            promptTokenCount: 50,
            candidatesTokenCount: 10,
            totalTokenCount: 60,
          },
        };
      }

      const mockClient: any = {
        models: {
          generateContentStream: vi.fn().mockResolvedValue(mockStream()),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const chunks: any[] = [];
      for await (const chunk of provider.generateStream('Hello')) {
        chunks.push(chunk);
      }

      expect(chunks).toHaveLength(2);
      expect(chunks[0]).toMatchObject({ text: 'Hello world', isFinished: false });
      expect(chunks[1]).toMatchObject({
        text: '',
        isFinished: true,
        finishReason: 'stop',
        usageMetadata: {
          promptTokenCount: 50,
          candidatesTokenCount: 10,
          totalTokenCount: 60,
        },
      });
    });

    it('propagates max_tokens finishReason and usageMetadata even when no text was generated', async () => {
      async function* mockEmptyMaxTokensStream() {
        yield {
          candidates: [{ finishReason: 'MAX_TOKENS' }],
          usageMetadata: {
            promptTokenCount: 100,
            candidatesTokenCount: 512,
            thoughtsTokenCount: 512,
            totalTokenCount: 612,
          },
        };
      }

      const mockClient: any = {
        models: {
          generateContentStream: vi.fn().mockResolvedValue(mockEmptyMaxTokensStream()),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const chunks: any[] = [];
      for await (const chunk of provider.generateStream('Long thinking query')) {
        chunks.push(chunk);
      }

      expect(chunks).toHaveLength(1);
      expect(chunks[0]).toMatchObject({
        text: '',
        isFinished: true,
        finishReason: 'max_tokens',
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 512,
          thoughtsTokenCount: 512,
          totalTokenCount: 612,
        },
      });
    });

    it('propagates safety block finishReason from promptFeedback', async () => {
      async function* mockSafetyStream() {
        yield {
          promptFeedback: { blockReason: 'SAFETY' },
        };
      }

      const mockClient: any = {
        models: {
          generateContentStream: vi.fn().mockResolvedValue(mockSafetyStream()),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const chunks: any[] = [];
      for await (const chunk of provider.generateStream('Unsafe query')) {
        chunks.push(chunk);
      }

      expect(chunks).toHaveLength(1);
      expect(chunks[0]).toMatchObject({
        text: '',
        isFinished: true,
        finishReason: 'safety',
      });
    });
  });

  // -------------------------------------------------------------------------
  // 23. Phase 7 Targeted Gemini Generation Reliability & Fallback Tests
  // -------------------------------------------------------------------------
  describe('23. Fallback reliability and error preservation (Phase 7)', () => {
    afterEach(() => {
      delete process.env.GEMINI_FALLBACK_MODELS;
      delete process.env.GEMINI_MODEL;
    });

    it('primary model succeeds without invoking fallback', async () => {
      process.env.GEMINI_FALLBACK_MODELS = 'gemini-3.5-flash-lite';
      const requestedModels: string[] = [];
      const mockClient: any = {
        models: {
          generateContent: vi.fn().mockImplementation(async (params) => {
            requestedModels.push(params.model);
            return {
              text: 'Primary model response',
              candidates: [{ finishReason: 'STOP' }],
            };
          }),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
      });

      const res = await provider.generate('Hello');
      expect(res.text).toBe('Primary model response');
      expect(requestedModels).toEqual(['gemini-3.8-flash']);
    });

    it('primary 503 triggers retry behavior on primary model', async () => {
      const requestedModels: string[] = [];
      const mockClient: any = {
        models: {
          generateContent: vi.fn().mockImplementation(async (params) => {
            requestedModels.push(params.model);
            if (requestedModels.length === 1) {
              const err: any = new Error('Model overloaded');
              err.status = 503;
              throw err;
            }
            return {
              text: 'Recovered after 503',
              candidates: [{ finishReason: 'STOP' }],
            };
          }),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 3,
        initialRetryDelayMs: 1,
        maxRetryDelayMs: 2,
      });

      const res = await provider.generate('Retry test');
      expect(res.text).toBe('Recovered after 503');
      expect(requestedModels).toEqual(['gemini-3.8-flash', 'gemini-3.8-flash']);
    });

    it('a verified fallback is attempted when configured and primary fails', async () => {
      process.env.GEMINI_FALLBACK_MODELS = 'gemini-3.5-flash-lite';
      const requestedModels: string[] = [];
      const mockClient: any = {
        models: {
          generateContent: vi.fn().mockImplementation(async (params) => {
            requestedModels.push(params.model);
            if (params.model === 'gemini-3.8-flash') {
              const err: any = new Error('503 Service Unavailable');
              err.status = 503;
              throw err;
            }
            return {
              text: 'Fallback success response',
              candidates: [{ finishReason: 'STOP' }],
            };
          }),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 2,
        initialRetryDelayMs: 1,
        maxRetryDelayMs: 2,
      });

      const res = await provider.generate('Fallback test');
      expect(res.text).toBe('Fallback success response');
      expect(requestedModels).toEqual([
        'gemini-3.8-flash',
        'gemini-3.8-flash',
        'gemini-3.5-flash-lite',
      ]);
    });

    it('filters out invalid and obsolete 2.5 models from GEMINI_FALLBACK_MODELS', () => {
      process.env.GEMINI_FALLBACK_MODELS = '  gemini-2.5-flash, , gemini-3.5-flash-lite , gemini-2.5-flash-lite, ';
      const provider = new GeminiGenerationProvider({ apiKey: dummyApiKey });
      const candidates = provider.getCandidateModels();
      expect(candidates).toEqual(['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
    });

    it('never uses obsolete 2.5 models by default', () => {
      const provider = new GeminiGenerationProvider({ apiKey: dummyApiKey });
      const candidates = provider.getCandidateModels();
      expect(candidates).toEqual(['gemini-3.8-flash']);
      expect(candidates.some((m) => m.includes('2.5'))).toBe(false);
    });

    it('a fallback 404 does not mask the original primary 503 failure', async () => {
      process.env.GEMINI_FALLBACK_MODELS = 'gemini-deprecated-fallback';
      const requestedModels: string[] = [];
      const mockClient: any = {
        models: {
          generateContent: vi.fn().mockImplementation(async (params) => {
            requestedModels.push(params.model);
            if (params.model === 'gemini-3.8-flash') {
              const err: any = new Error('Primary high demand overload');
              err.status = 503;
              throw err;
            }
            const err404: any = new Error('Model models/gemini-deprecated-fallback is no longer available');
            err404.status = 404;
            throw err404;
          }),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 2,
        initialRetryDelayMs: 1,
        maxRetryDelayMs: 2,
      });

      // The error thrown must be GeminiServiceUnavailableError (status 503) from primary model, NOT 404!
      await expect(provider.generate('Failover test')).rejects.toThrow(GeminiServiceUnavailableError);
      expect(requestedModels).toEqual([
        'gemini-3.8-flash',
        'gemini-3.8-flash',
        'gemini-deprecated-fallback',
      ]);
    });

    it('fallback 404 does not mask primary failure in streaming mode', async () => {
      process.env.GEMINI_FALLBACK_MODELS = 'gemini-deprecated-fallback';
      const requestedModels: string[] = [];
      const mockClient: any = {
        models: {
          generateContentStream: vi.fn().mockImplementation(async (params) => {
            requestedModels.push(params.model);
            if (params.model === 'gemini-3.8-flash') {
              const err: any = new Error('Primary high demand overload');
              err.status = 503;
              throw err;
            }
            const err404: any = new Error('Model models/gemini-deprecated-fallback not found');
            err404.status = 404;
            throw err404;
          }),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 2,
        initialRetryDelayMs: 1,
        maxRetryDelayMs: 2,
      });

      async function consumeStream() {
        for await (const chunk of provider.generateStream('Streaming failover test')) {
          // no-op
        }
      }

      await expect(consumeStream()).rejects.toThrow(GeminiServiceUnavailableError);
      expect(requestedModels).toEqual([
        'gemini-3.8-flash',
        'gemini-3.8-flash',
        'gemini-deprecated-fallback',
      ]);
    });

    it('should fail fast on 400 FAILED_PRECONDITION (location unsupported) without triggering fallback in generate() or generateStream()', async () => {
      process.env.GEMINI_FALLBACK_MODELS = 'gemini-3.5-flash-lite';
      const requestedModels: string[] = [];
      const locationErr: any = new Error(
        '400 FAILED_PRECONDITION: User location is not supported for the API use.',
      );
      locationErr.status = 400;

      const mockClient: any = {
        models: {
          generateContent: vi.fn().mockImplementation(async (params) => {
            requestedModels.push(params.model);
            throw locationErr;
          }),
          generateContentStream: vi.fn().mockImplementation(async (params) => {
            requestedModels.push(params.model);
            throw locationErr;
          }),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 2,
        initialRetryDelayMs: 1,
        maxRetryDelayMs: 2,
      });

      await expect(provider.generate('Location test')).rejects.toThrow(GeminiInvalidRequestError);
      expect(requestedModels).toEqual(['gemini-3.8-flash']);

      requestedModels.length = 0;
      async function consumeStream() {
        for await (const _chunk of provider.generateStream('Location stream test')) {
          // no-op
        }
      }

      await expect(consumeStream()).rejects.toThrow(GeminiInvalidRequestError);
      expect(requestedModels).toEqual(['gemini-3.8-flash']);
    });

    it('should filter deprecated gemini-3.5-flash and gemini-2.5* while preserving gemini-3.5-flash-lite and config fallbackModels', () => {
      process.env.GEMINI_FALLBACK_MODELS =
        'gemini-2.5-flash, gemini-3.5-flash, gemini-3.5-flash-lite, gemini-3.6-flash';

      const providerFromEnv = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: {} as any,
      });
      expect(providerFromEnv.getCandidateModels()).toEqual([
        'gemini-3.8-flash',
        'gemini-3.5-flash-lite',
        'gemini-3.6-flash',
      ]);

      delete process.env.GEMINI_FALLBACK_MODELS;
      const providerFromConfig = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: {} as any,
        fallbackModels: ['gemini-3.5-flash', 'gemini-3.5-flash-lite'],
      });
      expect(providerFromConfig.getCandidateModels()).toEqual([
        'gemini-3.8-flash',
        'gemini-3.5-flash-lite',
      ]);
    });

    it('should honor Retry-After header on 429 and log sanitized GEMINI_RETRY_ATTEMPT and GEMINI_MODEL_FAILOVER events', async () => {
      process.env.GEMINI_FALLBACK_MODELS = 'gemini-3.5-flash-lite';
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const err429: any = new Error('RESOURCE_EXHAUSTED: rate limit');
      err429.status = 429;
      err429.headers = { 'retry-after': '0.05' };

      const err503: any = new Error('503 high demand');
      err503.status = 503;

      const mockClient: any = {
        models: {
          generateContent: vi
            .fn()
            .mockRejectedValueOnce(err429)
            .mockRejectedValueOnce(err503)
            .mockResolvedValueOnce({
              text: 'Fallback succeeded',
              candidates: [{ finishReason: 'STOP' }],
              usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
            }),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 2,
        initialRetryDelayMs: 1,
        maxRetryDelayMs: 5,
      });

      const result = await provider.generate('Retry-After test');
      expect(result.text).toBe('Fallback succeeded');
      expect(mockClient.models.generateContent).toHaveBeenLastCalledWith(
        expect.objectContaining({ model: 'gemini-3.5-flash-lite' }),
      );

      const events = warnSpy.mock.calls.map((c) => JSON.parse(String(c[0])));
      const retryEvent = events.find((e) => e.event === 'GEMINI_RETRY_ATTEMPT');
      const failoverEvent = events.find((e) => e.event === 'GEMINI_MODEL_FAILOVER');

      expect(retryEvent).toBeDefined();
      expect(retryEvent.statusCode).toBe(429);
      expect(retryEvent.delayMs).toBeGreaterThanOrEqual(50);

      expect(failoverEvent).toBeDefined();
      expect(failoverEvent.model).toBe('gemini-3.8-flash');
      expect(failoverEvent.nextModel).toBe('gemini-3.5-flash-lite');
      expect(failoverEvent.statusCode).toBe(503);

      warnSpy.mockRestore();
    });

    it('should abort promptly during retry backoff when caller signal cancels', async () => {
      const controller = new AbortController();
      const err503: any = new Error('503 high demand');
      err503.status = 503;

      const mockClient: any = {
        models: {
          generateContent: vi.fn().mockRejectedValue(err503),
        },
      };

      const provider = new GeminiGenerationProvider({
        apiKey: dummyApiKey,
        client: mockClient,
        maxRetries: 3,
        initialRetryDelayMs: 5000,
        maxRetryDelayMs: 5000,
      });

      setTimeout(() => controller.abort(), 30);

      await expect(
        provider.generate('Cancel during retry', { signal: controller.signal }),
      ).rejects.toThrow('CLIENT_ABORTED');
      expect(mockClient.models.generateContent).toHaveBeenCalledTimes(1);
    });
  });
});
