export interface ParsedSSEEvent {
  event: string;
  data: unknown;
}

export interface ConsumeSSEOptions {
  signal?: AbortSignal;
  inactivityTimeoutMs?: number;
  onEvent: (event: string, data: any) => void;
  onHeartbeat?: () => void;
}

/**
 * Parses a single SSE event block (delimited by blank lines).
 * Handles CRLF/LF, optional space after colon, multi-line data fields,
 * and comment/heartbeat lines (prefixed with ':').
 */
export function parseSSEBlock(rawBlock: string): ParsedSSEEvent | null {
  const normalized = rawBlock.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  let eventType = 'message';
  const dataLines: string[] = [];
  let hasCommentOnly = false;

  for (const line of lines) {
    if (!line) continue;

    if (line.startsWith(':')) {
      hasCommentOnly = true;
      continue;
    }

    if (line.startsWith('event:')) {
      eventType = line.slice('event:'.length).trim() || 'message';
    } else if (line.startsWith('data:')) {
      const value = line.slice('data:'.length);
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
    }
  }

  if (dataLines.length === 0) {
    return hasCommentOnly ? { event: ':heartbeat', data: null } : null;
  }

  const rawData = dataLines.join('\n').trim();
  if (!rawData) return null;

  try {
    return {
      event: eventType,
      data: JSON.parse(rawData),
    };
  } catch {
    // Ignore malformed JSON payloads rather than crashing the stream reader
    return null;
  }
}

/**
 * Consumes a ReadableStream of SSE events with chunk-boundary buffering,
 * trailing-buffer flush on EOF, and an explicit inactivity timeout so
 * hung connections never leave the UI stuck indefinitely.
 */
export async function consumeSSEStream(
  body: ReadableStream<Uint8Array>,
  options: ConsumeSSEOptions,
): Promise<{ receivedTerminalEvent: boolean }> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  const inactivityTimeoutMs = options.inactivityTimeoutMs ?? 45_000;

  let buffer = '';
  let receivedTerminalEvent = false;
  let timedOut = false;

  const readWithTimeout = async (): Promise<ReadableStreamReadResult<Uint8Array>> => {
    if (inactivityTimeoutMs <= 0) {
      return reader.read();
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(new Error('Response stream timed out waiting for server activity.'));
          }, inactivityTimeoutMs);
        }),
      ]);
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  };

  const dispatchBlock = (rawBlock: string) => {
    const parsed = parseSSEBlock(rawBlock);
    if (!parsed) return;

    if (parsed.event === ':heartbeat') {
      options.onHeartbeat?.();
      return;
    }

    if (parsed.event === 'done' || parsed.event === 'error') {
      receivedTerminalEvent = true;
    }

    options.onEvent(parsed.event, parsed.data);
  };

  try {
    while (true) {
      if (options.signal?.aborted) {
        break;
      }

      const { done, value } = await readWithTimeout();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        dispatchBlock(block);
        if (receivedTerminalEvent) {
          return { receivedTerminalEvent };
        }
      }
    }

    // Flush any remaining decoder bytes and trailing buffered SSE block on clean EOF
    buffer += decoder.decode().replace(/\r\n/g, '\n');
    if (buffer.trim().length > 0 && !receivedTerminalEvent) {
      const trailingBlocks = buffer.split('\n\n');
      for (const block of trailingBlocks) {
        if (block.trim().length > 0) {
          dispatchBlock(block);
        }
      }
    }

    return { receivedTerminalEvent };
  } finally {
    if (timedOut || options.signal?.aborted) {
      await reader.cancel().catch(() => {});
    } else {
      reader.releaseLock();
    }
  }
}
