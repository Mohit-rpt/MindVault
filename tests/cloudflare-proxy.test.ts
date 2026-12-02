import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRequest } from '../functions/api/[[path]].js';

describe('Cloudflare Pages API Proxy (functions/api/[[path]].ts)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('forwards /api/* requests to Ohio Render default backend without duplicating /api', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ status: 'healthy', service: 'mindvault-api' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const request = new Request('https://mindvault-b2e.pages.dev/api/health?verbose=true', {
      method: 'GET',
      headers: { 'x-request-id': 'req-123' },
    });

    const response = await onRequest({
      request,
      functionPath: '/api/health',
      waitUntil: vi.fn(),
      next: vi.fn(),
      env: {},
      params: { path: ['health'] },
      data: {},
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [targetUrl, init] = fetchSpy.mock.calls[0];
    expect(targetUrl).toBe('https://mindvault-api-ohio.onrender.com/api/health?verbose=true');
    expect((init?.headers as Headers).get('host')).toBe('mindvault-api-ohio.onrender.com');
    expect((init?.headers as Headers).get('x-request-id')).toBe('req-123');
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'healthy', service: 'mindvault-api' });
  });

  it('preserves SSE headers and normalizes BACKEND_API_URL trailing slash or /api suffix', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('data: {"type":"delta"}\n\n', {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    );

    const request = new Request('https://mindvault-b2e.pages.dev/api/conversations/s1/messages/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'hello' }),
    });

    const response = await onRequest({
      request,
      functionPath: '/api/conversations/s1/messages/stream',
      waitUntil: vi.fn(),
      next: vi.fn(),
      env: { BACKEND_API_URL: 'https://mindvault-api-ohio.onrender.com/api/' },
      params: { path: ['conversations', 's1', 'messages', 'stream'] },
      data: {},
    });

    const [targetUrl] = fetchSpy.mock.calls[0];
    expect(targetUrl).toBe(
      'https://mindvault-api-ohio.onrender.com/api/conversations/s1/messages/stream',
    );
    expect(response.headers.get('Cache-Control')).toBe('no-cache, no-transform');
    expect(response.headers.get('X-Accel-Buffering')).toBe('no');
  });
});
