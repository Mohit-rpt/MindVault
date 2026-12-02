import { describe, it, expect, vi } from 'vitest';
import { parseSSEBlock, consumeSSEStream } from '../sse.js';

function streamFromChunks(chunks: string[], delayMs = 0): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) {
        if (delayMs > 0) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe('Frontend SSE Parser & Stream Consumer', () => {
  it('parses standard SSE blocks, CRLF, multi-line data, and heartbeats', () => {
    expect(parseSSEBlock(': keep-alive')).toEqual({ event: ':heartbeat', data: null });
    expect(parseSSEBlock('event: token\r\ndata: {"text":"hi"}\r\n')).toEqual({
      event: 'token',
      data: { text: 'hi' },
    });
    expect(parseSSEBlock('event:token\ndata:{"text":"a"}\n')).toEqual({
      event: 'token',
      data: { text: 'a' },
    });
    expect(parseSSEBlock('event: token\ndata: {bad json')).toBeNull();
  });

  it('handles chunk boundaries splitting SSE messages and multiple events in one chunk', async () => {
    const body = streamFromChunks([
      ': keep-alive\n\nevent: start\ndata: {"assistantMessageId":"a1"}\n\nevent: tok',
      'en\ndata: {"text":"Hello "}\n\nevent: token\ndata: {"text":"world"}\n\n',
      'event: done\ndata: {"finishReason":"stop"}\n\n',
    ]);

    const events: Array<{ event: string; data: any }> = [];
    const onHeartbeat = vi.fn();

    const result = await consumeSSEStream(body, {
      onHeartbeat,
      onEvent: (event, data) => events.push({ event, data }),
    });

    expect(onHeartbeat).toHaveBeenCalledTimes(1);
    expect(result.receivedTerminalEvent).toBe(true);
    expect(events.map((e) => e.event)).toEqual(['start', 'token', 'token', 'done']);
    expect(events[1].data.text + events[2].data.text).toBe('Hello world');
  });

  it('flushes trailing buffered event on EOF without trailing double newline', async () => {
    const body = streamFromChunks([
      'event: token\ndata: {"text":"Partial"}\n\n',
      'event: done\ndata: {"finishReason":"stop"}',
    ]);

    const events: Array<{ event: string; data: any }> = [];
    const result = await consumeSSEStream(body, {
      onEvent: (event, data) => events.push({ event, data }),
    });

    expect(result.receivedTerminalEvent).toBe(true);
    expect(events.map((e) => e.event)).toEqual(['token', 'done']);
  });

  it('reports receivedTerminalEvent=false when stream closes without done or error', async () => {
    const body = streamFromChunks([
      'event: start\ndata: {"assistantMessageId":"a1"}\n\n',
      'event: token\ndata: {"text":"Cut off"}\n\n',
    ]);

    const events: Array<{ event: string; data: any }> = [];
    const result = await consumeSSEStream(body, {
      onEvent: (event, data) => events.push({ event, data }),
    });

    expect(result.receivedTerminalEvent).toBe(false);
    expect(events.map((e) => e.event)).toEqual(['start', 'token']);
  });

  it('ignores malformed JSON events without aborting valid subsequent events', async () => {
    const body = streamFromChunks([
      'event: token\ndata: {broken\n\n',
      'event: token\ndata: {"text":"Recovered"}\n\n',
      'event: done\ndata: {"finishReason":"stop"}\n\n',
    ]);

    const events: Array<{ event: string; data: any }> = [];
    const result = await consumeSSEStream(body, {
      onEvent: (event, data) => events.push({ event, data }),
    });

    expect(result.receivedTerminalEvent).toBe(true);
    expect(events).toEqual([
      { event: 'token', data: { text: 'Recovered' } },
      { event: 'done', data: { finishReason: 'stop' } },
    ]);
  });

  it('rejects with inactivity timeout when stream stalls', async () => {
    const stalledStream = new ReadableStream<Uint8Array>({
      start() {
        // Never enqueue or close
      },
    });

    await expect(
      consumeSSEStream(stalledStream, {
        inactivityTimeoutMs: 50,
        onEvent: () => {},
      }),
    ).rejects.toThrow(/timed out/i);
  });

  it('stops reading cleanly when AbortSignal aborts', async () => {
    const controller = new AbortController();
    const slowStream = streamFromChunks(
      ['event: token\ndata: {"text":"one"}\n\n', 'event: token\ndata: {"text":"two"}\n\n'],
      30,
    );

    const events: string[] = [];
    setTimeout(() => controller.abort(), 15);

    const result = await consumeSSEStream(slowStream, {
      signal: controller.signal,
      onEvent: (event) => events.push(event),
    });

    expect(result.receivedTerminalEvent).toBe(false);
  });
});
