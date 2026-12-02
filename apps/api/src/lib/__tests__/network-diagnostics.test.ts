import { EventEmitter } from 'node:events';
import https from 'node:https';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  logStartupOutboundNetworkDiagnostics,
  probeOutboundIp,
} from '../network-diagnostics.js';

describe('Startup Outbound Network Diagnostics', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('probes IPv4 and IPv6 separately and logs structured results without throwing when IPv6 is unavailable', async () => {
    vi.spyOn(https, 'get').mockImplementation((options: any, callback?: any) => {
      const req = new EventEmitter() as any;
      req.destroy = vi.fn();

      queueMicrotask(() => {
        if (options.family === 4) {
          const res = new EventEmitter() as any;
          res.statusCode = 200;
          res.setEncoding = vi.fn();
          callback(res);
          res.emit('data', '203.0.113.10\n');
          res.emit('end');
        } else {
          const err: NodeJS.ErrnoException = new Error('connect ENETUNREACH');
          err.code = 'ENETUNREACH';
          req.emit('error', err);
        }
      });

      return req;
    });

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const result = await logStartupOutboundNetworkDiagnostics(1000);

    expect(result).toEqual({
      ipv4: { available: true, ip: '203.0.113.10' },
      ipv6: { available: false, error: 'ENETUNREACH: connect ENETUNREACH' },
    });

    expect(infoSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.parse(String(infoSpy.mock.calls[0][0]));
    expect(logged).toEqual({
      level: 'info',
      event: 'STARTUP_OUTBOUND_NETWORK',
      ipv4: { available: true, ip: '203.0.113.10' },
      ipv6: { available: false, error: 'ENETUNREACH: connect ENETUNREACH' },
    });
  });

  it('fails gracefully on timeout and non-200 responses', async () => {
    vi.spyOn(https, 'get').mockImplementation((options: any, callback?: any) => {
      const req = new EventEmitter() as any;
      req.destroy = vi.fn((err?: Error) => {
        if (err) req.emit('error', err);
      });

      queueMicrotask(() => {
        if (options.family === 4) {
          req.emit('timeout');
        } else {
          const res = new EventEmitter() as any;
          res.statusCode = 503;
          res.setEncoding = vi.fn();
          callback(res);
          res.emit('end');
        }
      });

      return req;
    });

    const ipv4 = await probeOutboundIp(4, 50);
    const ipv6 = await probeOutboundIp(6, 50);

    expect(ipv4).toEqual({ available: false, error: 'Timeout after 50ms' });
    expect(ipv6).toEqual({ available: false, error: 'HTTP 503' });
  });
});
