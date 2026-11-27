/**
 * MindVault — Shared Database Utilities & Target Validation
 *
 * Provides connection URL parsing, zero-leak credential sanitization,
 * local vs. remote endpoint detection, and development environment guards.
 */

export interface SafeDatabaseEndpoint {
  host: string;
  port: number;
  database: string;
  schema?: string;
  isLocal: boolean;
}

/**
 * Redacts credentials from a PostgreSQL connection URL for safe logging and telemetry.
 * E.g. postgresql://user:secret@localhost:5433/mindvault -> postgresql://user:[REDACTED]@localhost:5433/mindvault
 */
export function sanitizeDatabaseUrl(url?: string): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.password) {
      parsed.password = '[REDACTED]';
    }
    return parsed.toString().replace(/%5BREDACTED%5D/g, '[REDACTED]');
  } catch {
    return url
      .replace(/:\/\/([^:]+):([^@]+)@/g, '://$1:[REDACTED]@')
      .replace(/:\/\/(:)([^@]+)@/g, '://[REDACTED]@');
  }
}

/**
 * Returns safe endpoint host, port, database name, and local status without leaking credentials.
 */
export function getSafeDatabaseEndpoint(url?: string): SafeDatabaseEndpoint {
  if (!url) {
    return { host: 'localhost', port: 5433, database: 'mindvault', schema: 'public', isLocal: true };
  }

  try {
    const parsed = new URL(url);
    const rawHost = parsed.hostname ? parsed.hostname.trim() : 'localhost';
    const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
    const port = parsed.port ? parseInt(parsed.port, 10) : 5432;
    const rawPath = parsed.pathname.startsWith('/') ? parsed.pathname.slice(1) : parsed.pathname;
    const database = rawPath.split('/')[0] || 'mindvault';
    const schema = parsed.searchParams.get('schema') || undefined;

    return {
      host: host || 'localhost',
      port,
      database,
      schema,
      isLocal: isLocalDatabase(url),
    };
  } catch {
    return { host: 'unknown', port: 5432, database: 'unknown', isLocal: false };
  }
}

/**
 * Determines whether a PostgreSQL database URL points to a local instance
 * (e.g. localhost, 127.0.0.1, ::1, 0.0.0.0, or Docker container hostnames).
 * Returns false for remote cloud databases (Neon, AWS RDS, Supabase, Render, etc.).
 */
export function isLocalDatabase(url?: string): boolean {
  if (!url || !url.trim()) return true;
  try {
    const parsed = new URL(url.trim());
    const rawHost = parsed.hostname ? parsed.hostname.toLowerCase().trim() : '';
    const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;

    if (!host) return true;

    // Check loopback / localhost IPs
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host === 'host.docker.internal'
    ) {
      return true;
    }

    // Check docker service aliases commonly used in docker-compose
    if (
      host === 'postgres' ||
      host === 'mindvault-postgres' ||
      host === 'db'
    ) {
      return true;
    }

    // Any cloud hostnames (*.neon.tech, *.aws.neon.tech, *.rds.amazonaws.com, etc.)
    return false;
  } catch {
    return false;
  }
}
