import https from 'node:https';

export interface OutboundIpProbeResult {
  available: boolean;
  ip?: string;
  error?: string;
}

export interface StartupNetworkDiagnostics {
  ipv4: OutboundIpProbeResult;
  ipv6: OutboundIpProbeResult;
}

const DEFAULT_TIMEOUT_MS = 3000;

/**
 * Probes outbound public IP connectivity for a specific IP family (4 or 6).
 * Fails gracefully and never throws or exposes credentials.
 */
export function probeOutboundIp(
  family: 4 | 6,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<OutboundIpProbeResult> {
  const hostname = family === 4 ? 'api.ipify.org' : 'api6.ipify.org';

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: OutboundIpProbeResult) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    try {
      const req = https.get(
        {
          hostname,
          path: '/',
          family,
          timeout: timeoutMs,
        },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            if (body.length < 128) {
              body += chunk;
            }
          });
          res.on('end', () => {
            const trimmed = body.trim();
            if (res.statusCode === 200 && trimmed.length > 0) {
              finish({ available: true, ip: trimmed });
            } else {
              finish({
                available: false,
                error: `HTTP ${res.statusCode ?? 'unknown'}`,
              });
            }
          });
        },
      );

      req.on('timeout', () => {
        req.destroy(new Error(`Timeout after ${timeoutMs}ms`));
      });

      req.on('error', (err: NodeJS.ErrnoException) => {
        const code = err.code ? `${err.code}: ` : '';
        finish({
          available: false,
          error: `${code}${err.message}`.slice(0, 160),
        });
      });
    } catch (err: unknown) {
      finish({
        available: false,
        error: err instanceof Error ? err.message.slice(0, 160) : String(err),
      });
    }
  });
}

/**
 * Temporary startup-only outbound network diagnostic.
 * Logs IPv4 and IPv6 egress availability without blocking server startup.
 */
export async function logStartupOutboundNetworkDiagnostics(
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<StartupNetworkDiagnostics> {
  const [ipv4, ipv6] = await Promise.all([
    probeOutboundIp(4, timeoutMs),
    probeOutboundIp(6, timeoutMs),
  ]);

  console.info(
    JSON.stringify({
      level: 'info',
      event: 'STARTUP_OUTBOUND_NETWORK',
      ipv4,
      ipv6,
    }),
  );

  return { ipv4, ipv6 };
}
