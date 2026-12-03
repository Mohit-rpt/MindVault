import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import {
  isLocalDatabase,
  getSafeDatabaseEndpoint,
  isLocalRedis,
  getSafeRedisEndpoint,
} from '@mindvault/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load root .env first. When running in development, use override: true so that explicit repository
// configuration in .env takes precedence over stale shell session variables (e.g. inherited staging DATABASE_URL).
// When running in test mode (NODE_ENV === 'test'), preserve test environment and setup values.
const isRunningTests = process.env.NODE_ENV === 'test';
const rootEnvPath = path.resolve(__dirname, '../../../../.env');
if (!isRunningTests) {
  dotenv.config({ path: rootEnvPath, override: true });
  dotenv.config({ override: true });
} else {
  dotenv.config({ path: rootEnvPath });
  dotenv.config();
  process.env.NODE_ENV = 'test';
}

// Phase 1: Authentication & Security Constants
export const KNOWN_INSECURE_SECRETS = new Set([
  'dev_jwt_access_secret_replace_in_production_min_32_chars',
  'dev_cookie_signing_secret_replace_in_prod_min_32_chars',
  'test_jwt_access_secret_deterministic_32_chars',
  'test_cookie_signing_secret_deterministic_32_chars',
  '12345678901234567890123456789012',
  'secret',
  'changeme',
  'password123456789012345678901234',
]);

// Perimeter & Domain Security Constants & Helpers (FIND-S37-06)
export function parseCorsOrigins(raw: string | undefined): string[] {
  if (!raw || raw.trim().length === 0) {
    return ['http://localhost:5173'];
  }
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function isOriginAllowed(origin: string | undefined, allowedOrigins: string[]): boolean {
  if (!origin) return false;
  try {
    const parsedOrigin = new URL(origin).origin;
    return allowedOrigins.some((allowed) => {
      if (allowed === '*') return true;
      try {
        return new URL(allowed).origin === parsedOrigin;
      } catch {
        return allowed === parsedOrigin || allowed === origin;
      }
    });
  } catch {
    return false;
  }
}

export function parseTrustProxy(val: string | undefined): boolean | number | string {
  if (!val) return 1;
  const trimmed = val.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  const num = parseInt(trimmed, 10);
  if (!isNaN(num) && num.toString() === trimmed) {
    return num;
  }
  return trimmed;
}

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test', 'staging']).default('development'),
    PORT: z
      .string()
      .default('4000')
      .transform((val) => parseInt(val, 10))
      .refine((val) => !isNaN(val) && val > 0 && val < 65536, {
        message: 'PORT must be a valid port number (1-65535)',
      }),
    CORS_ORIGIN: z.string().default('http://localhost:5173'),

    // Network & Perimeter Hardening (S3.7.3 / FIND-S37-06)
    TRUST_PROXY: z.string().default('true'),
    COOKIE_DOMAIN: z
      .string()
      .optional()
      .refine(
        (val) => {
          if (!val) return true;
          return !val.startsWith('http://') && !val.startsWith('https://');
        },
        {
          message:
            'COOKIE_DOMAIN must not include protocol (e.g., use .mindvault.com or mindvault.com)',
        },
      ),
    COOKIE_SECURE: z
      .string()
      .optional()
      .transform((val) => {
        if (val === undefined) return undefined;
        return val === 'true';
      }),
    COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),

    DATABASE_URL: z.string().optional(),
    DEV_ALLOW_REMOTE_DB: z
      .string()
      .default('false')
      .transform((val) => val === 'true'),
    DEV_ALLOW_REMOTE_REDIS: z
      .string()
      .default('false')
      .transform((val) => val === 'true'),
    REDIS_URL: z
      .string()
      .optional()
      .transform((val) => {
        if (!val && process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'staging') {
          return 'redis://localhost:6379';
        }
        return val || '';
      })
      .refine(
        (val) => {
          if (process.env.NODE_ENV === 'production') {
            return !!val && val.startsWith('rediss://');
          }
          if (process.env.NODE_ENV === 'staging') {
            return !!val && (val.startsWith('rediss://') || val.startsWith('redis://'));
          }
          return true;
        },
        {
          message: 'REDIS_URL is required in production (rediss://) and staging',
        },
      ),

    // Phase 1: Authentication & Security
    JWT_ACCESS_SECRET: z.string().optional(),
    JWT_ACCESS_EXPIRY: z.string().default('15m'),
    COOKIE_SECRET: z.string().optional(),
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    GOOGLE_REDIRECT_URI: z.string().optional(),
    APP_BASE_URL: z.string().optional(),
    REFRESH_TOKEN_EXPIRY_DAYS: z
      .string()
      .default('7')
      .transform((val) => parseInt(val, 10))
      .refine((val) => !isNaN(val) && val > 0, {
        message: 'REFRESH_TOKEN_EXPIRY_DAYS must be a positive integer',
      }),

    // Optional internal diagnostics token for accessing unsanitized worker telemetry
    INTERNAL_DIAGNOSTICS_TOKEN: z.string().optional(),

    // Authenticated Cloudflare Pages proxy secret for end-to-end client IP propagation
    PAGES_PROXY_SECRET: z.string().optional(),

    // Phase 4: Generative RAG & LLM Provider Configuration (Gemini Native)
    LLM_PROVIDER: z.enum(['gemini', 'mock']).default('gemini'),
    EMBEDDING_PROVIDER: z.enum(['gemini', 'mock']).default('gemini'),
    GEMINI_API_KEY: z.string().optional(),
    GEMINI_MODEL: z.string().default('gemini-3.8-flash'),
    GEMINI_FALLBACK_MODELS: z.string().optional(),
    GEMINI_EMBEDDING_MODEL: z.string().default('gemini-embedding-2'),
    GEMINI_THINKING_LEVEL: z.string().optional(),
    GEMINI_THINKING_BUDGET: z.string().optional(),
    DISABLE_VECTOR_SEARCH: z
      .string()
      .default('false')
      .transform((val) => val === 'true'),
    LLM_REQUEST_TIMEOUT: z
      .string()
      .default('60000')
      .transform((val) => parseInt(val, 10))
      .refine((val) => !isNaN(val) && val > 0, {
        message: 'LLM_REQUEST_TIMEOUT must be a positive integer',
      }),
    LLM_MAX_OUTPUT_TOKENS: z
      .string()
      .default('1024')
      .transform((val) => parseInt(val, 10))
      .refine((val) => !isNaN(val) && val > 0, {
        message: 'LLM_MAX_OUTPUT_TOKENS must be a positive integer',
      }),
    LLM_TEMPERATURE: z
      .string()
      .default('0.2')
      .transform((val) => parseFloat(val))
      .refine((val) => !isNaN(val) && val >= 0 && val <= 2, {
        message: 'LLM_TEMPERATURE must be a number between 0 and 2',
      }),

    // Storage Configuration (Phase 1 & S3.7.4 FIND-S37-08)
    STORAGE_PROVIDER: z.enum(['local', 's3', 'r2']).default('local'),
    STORAGE_DIR: z.string().optional(),
    STORAGE_ENDPOINT: z.string().optional(),
    STORAGE_BUCKET: z.string().optional(),
    STORAGE_REGION: z.string().default('auto'),
    STORAGE_ACCESS_KEY_ID: z.string().optional(),
    STORAGE_SECRET_ACCESS_KEY: z.string().optional(),
    STORAGE_FORCE_PATH_STYLE: z
      .string()
      .optional()
      .transform((val) => val === 'true'),

    // S3 environment aliases used by render.yaml and standard S3 SDK conventions
    S3_ENDPOINT: z.string().optional(),
    S3_BUCKET_NAME: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    S3_REGION: z.string().optional(),

    // Rate Limiting & Resource Governance (Phase 3 & 4)
    RATE_LIMIT_FAIL_CLOSED: z
      .string()
      .optional()
      .transform((val) => val === 'true')
      .default('true'),
    WORKSPACE_MAX_DOCUMENTS: z
      .string()
      .default('100')
      .transform((val) => parseInt(val, 10)),
    WORKSPACE_MAX_STORAGE_BYTES: z
      .string()
      .default('104857600') // 100MB
      .transform((val) => parseInt(val, 10)),
    USER_MAX_CHAT_MESSAGES_PER_DAY: z
      .string()
      .default('500')
      .transform((val) => parseInt(val, 10)),
  })
  .superRefine((data, ctx) => {
    const isProd = data.NODE_ENV === 'production';
    const isStaging = data.NODE_ENV === 'staging';
    const isDev = data.NODE_ENV === 'development';
    const isRestrictedEnv = isProd || isStaging;

    // Strict Production & Staging Secret Enforcement
    if (isRestrictedEnv) {
      const envLabel = isProd ? 'production' : 'staging';

      if (!data.JWT_ACCESS_SECRET || data.JWT_ACCESS_SECRET.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_ACCESS_SECRET'],
          message:
            `JWT_ACCESS_SECRET is required in ${envLabel} and must be at least 32 characters long`,
        });
      } else if (KNOWN_INSECURE_SECRETS.has(data.JWT_ACCESS_SECRET)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_ACCESS_SECRET'],
          message:
            `JWT_ACCESS_SECRET cannot use an insecure development/test default secret in ${envLabel}`,
        });
      } else if (data.JWT_ACCESS_SECRET.length < 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_ACCESS_SECRET'],
          message:
            `JWT_ACCESS_SECRET is required in ${envLabel} and must be at least 32 characters long`,
        });
      }

      if (!data.COOKIE_SECRET || data.COOKIE_SECRET.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['COOKIE_SECRET'],
          message:
            `COOKIE_SECRET is required in ${envLabel} and must be at least 32 characters long`,
        });
      } else if (KNOWN_INSECURE_SECRETS.has(data.COOKIE_SECRET)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['COOKIE_SECRET'],
          message:
            `COOKIE_SECRET cannot use an insecure development/test default secret in ${envLabel}`,
        });
      } else if (data.COOKIE_SECRET.length < 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['COOKIE_SECRET'],
          message:
            `COOKIE_SECRET is required in ${envLabel} and must be at least 32 characters long`,
        });
      }

      if (!data.DATABASE_URL || data.DATABASE_URL.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DATABASE_URL'],
          message: `DATABASE_URL is required in ${envLabel} environment`,
        });
      }

      if (data.LLM_PROVIDER === 'gemini' || data.EMBEDDING_PROVIDER === 'gemini') {
        if (!data.GEMINI_API_KEY || data.GEMINI_API_KEY.trim().length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['GEMINI_API_KEY'],
            message: `GEMINI_API_KEY is required in ${envLabel} when Gemini providers are active`,
          });
        }
      }

        // Perimeter & CORS Hardening (§FIND-S37-06)
        const allowedOrigins = parseCorsOrigins(data.CORS_ORIGIN);
        if (allowedOrigins.includes('*')) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['CORS_ORIGIN'],
            message: `CORS_ORIGIN cannot be wildcard (*) with credentials in ${envLabel}`,
          });
        }

        // =========================================================================
        // Staging vs. Production Credential & Resource Segregation (§FIND-S37-08)
        // =========================================================================
        const effectiveBucket = data.STORAGE_BUCKET || data.S3_BUCKET_NAME;
        const effectiveAccessKey = data.STORAGE_ACCESS_KEY_ID || data.S3_ACCESS_KEY_ID;
        const effectiveSecretKey = data.STORAGE_SECRET_ACCESS_KEY || data.S3_SECRET_ACCESS_KEY;

        if (isProd) {
          // 1. Production Storage Object Protection
          if (data.STORAGE_PROVIDER === 's3' || data.STORAGE_PROVIDER === 'r2') {
            if (!effectiveBucket || effectiveBucket.trim().length === 0) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['STORAGE_BUCKET'],
                message: 'STORAGE_BUCKET is required in production when object storage (s3/r2) is enabled',
              });
            } else if (
              effectiveBucket.toLowerCase().includes('staging') ||
              effectiveBucket.toLowerCase().includes('dev') ||
              effectiveBucket.toLowerCase().includes('test')
            ) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['STORAGE_BUCKET'],
                message: `CRITICAL ISOLATION ERROR: Production cannot use staging or test storage bucket ("${effectiveBucket}"). Must point to dedicated production bucket.`,
              });
            }

            if (!effectiveAccessKey || effectiveAccessKey.trim().length === 0) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['STORAGE_ACCESS_KEY_ID'],
                message: 'STORAGE_ACCESS_KEY_ID is required in production for object storage',
              });
            }
            if (!effectiveSecretKey || effectiveSecretKey.trim().length === 0) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['STORAGE_SECRET_ACCESS_KEY'],
                message: 'STORAGE_SECRET_ACCESS_KEY is required in production for object storage',
              });
            }
          }

          // 2. Production Database & Redis Segregation
          if (data.DATABASE_URL) {
            const dbLower = data.DATABASE_URL.toLowerCase();
            if (
              dbLower.includes('staging') ||
              dbLower.includes('localhost') ||
              dbLower.includes('127.0.0.1')
            ) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['DATABASE_URL'],
                message: 'CRITICAL ISOLATION ERROR: Production DATABASE_URL cannot connect to staging or localhost database',
              });
            }
          }

          if (data.REDIS_URL) {
            const redisLower = data.REDIS_URL.toLowerCase();
            if (
              redisLower.includes('staging') ||
              redisLower.includes('localhost') ||
              redisLower.includes('127.0.0.1')
            ) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['REDIS_URL'],
                message: 'CRITICAL ISOLATION ERROR: Production REDIS_URL cannot connect to staging or localhost Redis',
              });
            }
          }
        } else if (isStaging) {
          // Staging isolation protections
          if (effectiveBucket) {
            const bucketLower = effectiveBucket.toLowerCase();
            if (
              bucketLower.includes('-prod') ||
              bucketLower.includes('prod-') ||
              bucketLower === 'mindvault-production' ||
              bucketLower === 'mindvault-prod'
            ) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['STORAGE_BUCKET'],
                message: `CRITICAL ISOLATION ERROR: Staging cannot connect to production storage bucket ("${effectiveBucket}"). Must use isolated staging bucket.`,
              });
            }
          }

          if (data.DATABASE_URL) {
            const dbLower = data.DATABASE_URL.toLowerCase();
            if (
              dbLower.includes('prod-neon') ||
              dbLower.includes('production') ||
              dbLower.includes('prod_')
            ) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['DATABASE_URL'],
                message: 'CRITICAL ISOLATION ERROR: Staging DATABASE_URL cannot connect to production database instance',
              });
            }
          }

          if (data.REDIS_URL) {
            const redisLower = data.REDIS_URL.toLowerCase();
            if (
              redisLower.includes('prod-redis') ||
              redisLower.includes('production')
            ) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['REDIS_URL'],
                message: 'CRITICAL ISOLATION ERROR: Staging REDIS_URL cannot connect to production Redis cluster',
              });
            }
          }
        }
      } else {
        // Development / Test validation: if supplied, must meet length minimum
        if (data.JWT_ACCESS_SECRET && data.JWT_ACCESS_SECRET.length < 32) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['JWT_ACCESS_SECRET'],
            message: 'JWT_ACCESS_SECRET must be at least 32 characters long',
          });
        }
        if (data.COOKIE_SECRET && data.COOKIE_SECRET.length < 32) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['COOKIE_SECRET'],
            message: 'COOKIE_SECRET must be at least 32 characters long',
          });
        }
      }

      // Local Development Safety Guards (§P0 / Local Isolation)
      // When running in development mode, connecting to a remote/cloud database (e.g. Neon, AWS)
      // or remote Redis is strictly prohibited unless explicitly authorized via DEV_ALLOW_REMOTE_DB=true
      // or DEV_ALLOW_REMOTE_REDIS=true.
      if (isDev) {
        if (data.DATABASE_URL && data.DATABASE_URL.trim().length > 0) {
          if (!isLocalDatabase(data.DATABASE_URL) && !data.DEV_ALLOW_REMOTE_DB) {
            const safeEndpoint = getSafeDatabaseEndpoint(data.DATABASE_URL);
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['DATABASE_URL'],
              message: `CRITICAL SECURITY GUARD: API in development mode attempted to connect to remote database (${safeEndpoint.host}:${safeEndpoint.port}/${safeEndpoint.database}). Local development must target the local MindVault Docker database (localhost:5433). Connecting to a remote database in local dev causes schema drift, missing columns (P2022), and risks accidental corruption of remote data. If this is intentional for remote staging testing, set DEV_ALLOW_REMOTE_DB=true.`,
            });
          }
        }

        if (data.REDIS_URL && data.REDIS_URL.trim().length > 0) {
          if (!isLocalRedis(data.REDIS_URL) && !data.DEV_ALLOW_REMOTE_REDIS) {
            const safeEndpoint = getSafeRedisEndpoint(data.REDIS_URL);
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['REDIS_URL'],
              message: `CRITICAL SECURITY GUARD: API in development mode attempted to connect to remote/cloud Redis (${safeEndpoint.host}:${safeEndpoint.port}). Local development must target the local MindVault Redis container. If this is intentional for remote staging testing, set DEV_ALLOW_REMOTE_REDIS=true.`,
            });
          }
        }
      }
    })
    .transform((data) => {
      return {
        ...data,
        STORAGE_BUCKET: data.STORAGE_BUCKET || data.S3_BUCKET_NAME || undefined,
        STORAGE_ENDPOINT: data.STORAGE_ENDPOINT || data.S3_ENDPOINT || undefined,
        STORAGE_ACCESS_KEY_ID: data.STORAGE_ACCESS_KEY_ID || data.S3_ACCESS_KEY_ID || undefined,
        STORAGE_SECRET_ACCESS_KEY: data.STORAGE_SECRET_ACCESS_KEY || data.S3_SECRET_ACCESS_KEY || undefined,
        STORAGE_REGION: data.STORAGE_REGION !== 'auto' ? data.STORAGE_REGION : (data.S3_REGION || 'auto'),
        CORS_ORIGINS: parseCorsOrigins(data.CORS_ORIGIN),
        JWT_ACCESS_SECRET:
          data.JWT_ACCESS_SECRET && data.JWT_ACCESS_SECRET.trim().length > 0
            ? data.JWT_ACCESS_SECRET.trim()
            : data.NODE_ENV === 'test'
              ? 'test_jwt_access_secret_deterministic_32_chars'
              : data.NODE_ENV === 'production' || data.NODE_ENV === 'staging'
                ? ''
                : 'dev_jwt_access_secret_replace_in_production_min_32_chars',
        COOKIE_SECRET:
          data.COOKIE_SECRET && data.COOKIE_SECRET.trim().length > 0
            ? data.COOKIE_SECRET.trim()
            : data.NODE_ENV === 'test'
              ? 'test_cookie_signing_secret_deterministic_32_chars'
              : data.NODE_ENV === 'production' || data.NODE_ENV === 'staging'
                ? ''
                : 'dev_cookie_signing_secret_replace_in_prod_min_32_chars',
      };
    });

/**
 * Validates arbitrary environment variables without calling process.exit.
 * Used for deterministic testing and configuration verification.
 */
export function validateApiEnv(rawEnv: Record<string, any>) {
  return envSchema.safeParse(rawEnv);
}

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('❌ Invalid environment configuration:');
  parsed.error.issues.forEach((issue) => {
    console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
  });
  if (process.env.NODE_ENV !== 'test') {
    process.exit(1);
  }
}

export const env = parsed.success
  ? parsed.data
  : ({} as z.infer<typeof envSchema>);

