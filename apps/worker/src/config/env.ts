import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import {
  isLocalRedis,
  getSafeRedisEndpoint,
  isLocalDatabase,
  getSafeDatabaseEndpoint,
} from '@mindvault/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load root .env first with override: true in dev, while preserving test values in test mode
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

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test', 'staging']).default('development'),
    REDIS_URL: z.string().optional(),
    DEV_ALLOW_REMOTE_REDIS: z
      .string()
      .default('false')
      .transform((val) => val === 'true'),
    DEV_ALLOW_REMOTE_DB: z
      .string()
      .default('false')
      .transform((val) => val === 'true'),
    WORKER_CONCURRENCY: z
      .string()
      .default('1')
      .transform((v) => parseInt(v, 10))
      .refine((v) => !isNaN(v) && v > 0, {
        message: 'WORKER_CONCURRENCY must be a positive number',
      }),
    WORKER_TYPE: z.enum(['local', 'cloud', 'all']).default('all'),
    AUTHORIZED_WORKSPACE_ID: z.string().optional(),
    DATABASE_URL: z.string().optional(),

    // Ingestion & Graph AI Configuration (Gemini Native)
    EMBEDDING_MODEL: z.string().default('gemini-embedding-2'),
    EMBEDDING_PROVIDER: z.enum(['gemini', 'mock']).default('gemini'),
    LLM_PROVIDER: z.enum(['gemini', 'mock']).default('gemini'),
    GEMINI_API_KEY: z.string().optional(),
    GEMINI_MODEL: z.string().default('gemini-3.8-flash'),
    GEMINI_EMBEDDING_MODEL: z.string().default('gemini-embedding-2'),
    GEMINI_EMBEDDING_RPM_LIMIT: z
      .string()
      .default('300')
      .transform((val) => parseInt(val, 10))
      .refine((val) => !isNaN(val) && val > 0, {
        message: 'GEMINI_EMBEDDING_RPM_LIMIT must be a positive integer',
      }),
    GEMINI_EMBEDDING_TPM_LIMIT: z
      .string()
      .default('1000000')
      .transform((val) => parseInt(val, 10))
      .refine((val) => !isNaN(val) && val > 0, {
        message: 'GEMINI_EMBEDDING_TPM_LIMIT must be a positive integer',
      }),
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
  })
  .superRefine((data, ctx) => {
    const isProd = data.NODE_ENV === 'production';
    const isStaging = data.NODE_ENV === 'staging';
    const isDev = data.NODE_ENV === 'development';

    const effectiveBucket = data.STORAGE_BUCKET || data.S3_BUCKET_NAME;
    const effectiveAccessKey = data.STORAGE_ACCESS_KEY_ID || data.S3_ACCESS_KEY_ID;
    const effectiveSecretKey = data.STORAGE_SECRET_ACCESS_KEY || data.S3_SECRET_ACCESS_KEY;

    // Production safety requirements
    if (isProd) {
      if (!data.REDIS_URL || data.REDIS_URL.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['REDIS_URL'],
          message: 'REDIS_URL is required in production and must start with rediss:// (native TLS)',
        });
      } else if (!data.REDIS_URL.startsWith('rediss://')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['REDIS_URL'],
          message: 'REDIS_URL is required in production and must start with rediss:// (native TLS)',
        });
      }

      if (data.LLM_PROVIDER === 'gemini' || data.EMBEDDING_PROVIDER === 'gemini') {
        if (!data.GEMINI_API_KEY || data.GEMINI_API_KEY.trim().length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['GEMINI_API_KEY'],
            message:
              'GEMINI_API_KEY is required in production for background ingestion and graph extraction',
          });
        }
      }

      // Storage Credential Segregation (§FIND-S37-08)
      if (data.STORAGE_PROVIDER === 's3' || data.STORAGE_PROVIDER === 'r2') {
        if (!effectiveBucket || effectiveBucket.trim().length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['STORAGE_BUCKET'],
            message: 'STORAGE_BUCKET is required in production worker when object storage is enabled',
          });
        } else if (
          effectiveBucket.toLowerCase().includes('staging') ||
          effectiveBucket.toLowerCase().includes('dev') ||
          effectiveBucket.toLowerCase().includes('test')
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['STORAGE_BUCKET'],
            message: `CRITICAL ISOLATION ERROR: Production worker cannot use staging or test storage bucket ("${effectiveBucket}")`,
          });
        }

        if (!effectiveAccessKey || effectiveAccessKey.trim().length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['STORAGE_ACCESS_KEY_ID'],
            message: 'STORAGE_ACCESS_KEY_ID is required in production worker for object storage',
          });
        }
        if (!effectiveSecretKey || effectiveSecretKey.trim().length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['STORAGE_SECRET_ACCESS_KEY'],
            message: 'STORAGE_SECRET_ACCESS_KEY is required in production worker for object storage',
          });
        }
      }

      // Production Database & Redis Segregation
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
            message: 'CRITICAL ISOLATION ERROR: Production worker DATABASE_URL cannot connect to staging or localhost database',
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
            message: 'CRITICAL ISOLATION ERROR: Production worker REDIS_URL cannot connect to staging or localhost Redis',
          });
        }
      }
    } else if (isStaging) {
      if (!data.REDIS_URL || data.REDIS_URL.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['REDIS_URL'],
          message: 'REDIS_URL is required in staging',
        });
      }
      if (data.LLM_PROVIDER === 'gemini' || data.EMBEDDING_PROVIDER === 'gemini') {
        if (!data.GEMINI_API_KEY || data.GEMINI_API_KEY.trim().length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['GEMINI_API_KEY'],
            message:
              'GEMINI_API_KEY is required in staging when Gemini providers are active',
          });
        }
      }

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
            message: `CRITICAL ISOLATION ERROR: Staging worker cannot connect to production storage bucket ("${effectiveBucket}")`,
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
            message: 'CRITICAL ISOLATION ERROR: Staging worker DATABASE_URL cannot connect to production database instance',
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
            message: 'CRITICAL ISOLATION ERROR: Staging worker REDIS_URL cannot connect to production Redis cluster',
          });
        }
      }
    }

    // Local Worker Safety Guard (§P0):
    // When running in development mode, connecting to a remote/cloud Redis (TLS or external host)
    // is strictly prohibited unless explicitly authorized via DEV_ALLOW_REMOTE_REDIS=true.
    if (isDev && data.REDIS_URL && data.REDIS_URL.trim().length > 0) {
      if (!isLocalRedis(data.REDIS_URL) && !data.DEV_ALLOW_REMOTE_REDIS) {
        const safeEndpoint = getSafeRedisEndpoint(data.REDIS_URL);
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['REDIS_URL'],
          message: `CRITICAL SECURITY GUARD: Worker in development mode attempted to connect to remote/cloud Redis (${safeEndpoint.host}:${safeEndpoint.port}). Processing production or cloud queues from a local development environment is prohibited to prevent accidental processing of production jobs. If this is intentional for remote staging testing, you must set DEV_ALLOW_REMOTE_REDIS=true.`,
        });
      }
    }

    // Local Worker Database Safety Guard (§P0):
    // When running in development mode, connecting to a remote/cloud database (e.g. Neon, AWS)
    // is strictly prohibited unless explicitly authorized via DEV_ALLOW_REMOTE_DB=true.
    if (isDev && data.DATABASE_URL && data.DATABASE_URL.trim().length > 0) {
      if (!isLocalDatabase(data.DATABASE_URL) && !data.DEV_ALLOW_REMOTE_DB) {
        const safeEndpoint = getSafeDatabaseEndpoint(data.DATABASE_URL);
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DATABASE_URL'],
          message: `CRITICAL SECURITY GUARD: Worker in development mode attempted to connect to remote database (${safeEndpoint.host}:${safeEndpoint.port}/${safeEndpoint.database}). Local worker development must target the local MindVault Docker database (localhost:5433). If this is intentional for remote staging testing, you must set DEV_ALLOW_REMOTE_DB=true.`,
        });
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
      REDIS_URL:
        data.REDIS_URL && data.REDIS_URL.trim().length > 0
          ? data.REDIS_URL.trim()
          : data.NODE_ENV !== 'production' && data.NODE_ENV !== 'staging'
            ? 'redis://localhost:6379'
            : '',
    };
  });

/**
 * Validates arbitrary worker environment variables without calling process.exit.
 * Used for deterministic testing and configuration verification.
 */
export function validateWorkerEnv(rawEnv: Record<string, any>) {
  return envSchema.safeParse(rawEnv);
}

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('❌ Invalid worker environment configuration:');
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

