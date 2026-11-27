import { describe, it, expect } from 'vitest';
import { validateWorkerEnv } from '../env.js';

describe('S3.7.4 Worker Staging vs. Production Credential & Resource Segregation (§FIND-S37-08)', () => {
  const validWorkerProdBase = {
    NODE_ENV: 'production',
    WORKER_TYPE: 'cloud',
    DATABASE_URL: 'postgresql://prod_user:pass@prod-neon.tech/mindvault?sslmode=require',
    REDIS_URL: 'rediss://default:token@prod-redis.upstash.io:6379',
    GEMINI_API_KEY: 'AIzaSy_worker_key_123',
    STORAGE_PROVIDER: 's3',
    STORAGE_BUCKET: 'mindvault-prod-documents',
    STORAGE_ACCESS_KEY_ID: 'prod_key_123',
    STORAGE_SECRET_ACCESS_KEY: 'prod_secret_1234567890',
  };

  it('worker rejects staging bucket in production mode', () => {
    const result = validateWorkerEnv({
      ...validWorkerProdBase,
      STORAGE_BUCKET: 'mindvault-staging-documents',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues.find((i) => i.path.includes('STORAGE_BUCKET'));
      expect(issue?.message).toContain('Production worker cannot use staging or test storage bucket');
    }
  });

  it('worker rejects production database in staging mode', () => {
    const result = validateWorkerEnv({
      NODE_ENV: 'staging',
      REDIS_URL: 'redis://staging-redis:6379',
      DATABASE_URL: 'postgresql://prod_user:pass@prod-neon.tech/mindvault',
      GEMINI_API_KEY: 'AIzaSy_staging_key',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues.find((i) => i.path.includes('DATABASE_URL'));
      expect(issue?.message).toContain('Staging worker DATABASE_URL cannot connect to production database');
    }
  });

  it('worker rejects production Redis in staging mode', () => {
    const result = validateWorkerEnv({
      NODE_ENV: 'staging',
      REDIS_URL: 'rediss://default:pass@prod-redis.upstash.io:6379',
      DATABASE_URL: 'postgresql://staging_user:pass@staging-neon.tech/mindvault_staging',
      GEMINI_API_KEY: 'AIzaSy_staging_key',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues.find((i) => i.path.includes('REDIS_URL'));
      expect(issue?.message).toContain('Staging worker REDIS_URL cannot connect to production Redis');
    }
  });

  it('worker accepts valid production environment with dedicated S3 storage', () => {
    const result = validateWorkerEnv(validWorkerProdBase);
    expect(result.success).toBe(true);
  });
});
