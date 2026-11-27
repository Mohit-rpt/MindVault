import { describe, it, expect } from 'vitest';
import { validateApiEnv } from '../env.js';

describe('S3.7.4 Staging vs. Production Credential & Resource Segregation Suite (§FIND-S37-08)', () => {
  const validProductionBase = {
    NODE_ENV: 'production',
    PORT: '4000',
    CORS_ORIGIN: 'https://mindvault.app',
    DATABASE_URL: 'postgresql://prod_user:p_w_d_12345@prod-neon.tech/mindvault?sslmode=require',
    REDIS_URL: 'rediss://default:upstash_token_12345@prod-redis.upstash.io:6379',
    JWT_ACCESS_SECRET: 'super_strong_production_jwt_access_secret_64_bytes_entropy_mindvault',
    COOKIE_SECRET: 'super_strong_production_cookie_secret_64_bytes_entropy_mindvault_secure',
    GEMINI_API_KEY: 'AIzaSy_production_secret_key_testing_12345',
    LLM_PROVIDER: 'gemini',
    EMBEDDING_PROVIDER: 'gemini',
  };

  const validStagingBase = {
    NODE_ENV: 'staging',
    PORT: '4000',
    CORS_ORIGIN: 'https://staging.mindvault.app,http://localhost:8080',
    DATABASE_URL: 'postgresql://staging_user:staging_pass@staging-neon.tech/mindvault_staging',
    REDIS_URL: 'redis://default:staging_token@staging-redis.upstash.io:6379',
    JWT_ACCESS_SECRET: 'staging_jwt_access_secret_32_chars_mindvault_secure_xyz',
    COOKIE_SECRET: 'staging_cookie_signing_secret_32_chars_mindvault_secure_xyz',
    GEMINI_API_KEY: 'AIzaSy_staging_secret_key_testing_12345',
    STORAGE_PROVIDER: 's3',
    STORAGE_BUCKET: 'mindvault-staging-documents',
    STORAGE_ACCESS_KEY_ID: 'staging_minio_admin',
    STORAGE_SECRET_ACCESS_KEY: 'staging_minio_secret_key_1234567890',
    LLM_PROVIDER: 'mock',
    EMBEDDING_PROVIDER: 'mock',
  };

  describe('1. Production Storage Object Bucket Isolation', () => {
    it('rejects production configuration when storage bucket contains "staging"', () => {
      const result = validateApiEnv({
        ...validProductionBase,
        STORAGE_PROVIDER: 's3',
        STORAGE_BUCKET: 'mindvault-staging-documents',
        STORAGE_ACCESS_KEY_ID: 'prod_access_key_123',
        STORAGE_SECRET_ACCESS_KEY: 'prod_secret_key_1234567890',
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find((i) => i.path.includes('STORAGE_BUCKET'));
        expect(issue).toBeDefined();
        expect(issue?.message).toContain('Production cannot use staging or test storage bucket');
      }
    });

    it('rejects production configuration when storage bucket contains "test" or "dev"', () => {
      for (const badBucket of ['mindvault-test-bucket', 'dev-vault-documents']) {
        const result = validateApiEnv({
          ...validProductionBase,
          STORAGE_PROVIDER: 's3',
          STORAGE_BUCKET: badBucket,
          STORAGE_ACCESS_KEY_ID: 'prod_access_key_123',
          STORAGE_SECRET_ACCESS_KEY: 'prod_secret_key_1234567890',
        });

        expect(result.success).toBe(false);
        if (!result.success) {
          const issue = result.error.issues.find((i) => i.path.includes('STORAGE_BUCKET'));
          expect(issue?.message).toContain('Production cannot use staging or test storage bucket');
        }
      }
    });

    it('accepts production configuration with dedicated production storage bucket', () => {
      const result = validateApiEnv({
        ...validProductionBase,
        STORAGE_PROVIDER: 's3',
        STORAGE_BUCKET: 'mindvault-production-documents',
        STORAGE_ACCESS_KEY_ID: 'prod_access_key_123',
        STORAGE_SECRET_ACCESS_KEY: 'prod_secret_key_1234567890',
      });

      expect(result.success).toBe(true);
    });
  });

  describe('2. Staging Storage Object Bucket Isolation', () => {
    it('rejects staging configuration when storage bucket points to production bucket', () => {
      for (const prodBucket of ['mindvault-prod-documents', 'mindvault-production']) {
        const result = validateApiEnv({
          ...validStagingBase,
          STORAGE_BUCKET: prodBucket,
        });

        expect(result.success).toBe(false);
        if (!result.success) {
          const issue = result.error.issues.find((i) => i.path.includes('STORAGE_BUCKET'));
          expect(issue).toBeDefined();
          expect(issue?.message).toContain('Staging cannot connect to production storage bucket');
        }
      }
    });

    it('accepts staging configuration with dedicated staging storage bucket', () => {
      const result = validateApiEnv(validStagingBase);
      expect(result.success).toBe(true);
    });
  });

  describe('3. Cross-Environment Database & Redis Protection', () => {
    it('rejects staging configuration attempting to connect to production database instance', () => {
      const result = validateApiEnv({
        ...validStagingBase,
        DATABASE_URL: 'postgresql://prod_user:pass@prod-neon.tech/mindvault?sslmode=require',
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find((i) => i.path.includes('DATABASE_URL'));
        expect(issue).toBeDefined();
        expect(issue?.message).toContain('Staging DATABASE_URL cannot connect to production database');
      }
    });

    it('rejects staging configuration attempting to connect to production Redis cluster', () => {
      const result = validateApiEnv({
        ...validStagingBase,
        REDIS_URL: 'rediss://default:token@prod-redis.upstash.io:6379',
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find((i) => i.path.includes('REDIS_URL'));
        expect(issue).toBeDefined();
        expect(issue?.message).toContain('Staging REDIS_URL cannot connect to production Redis');
      }
    });

    it('rejects production configuration attempting to connect to staging or localhost database', () => {
      for (const badDb of [
        'postgresql://user:pass@staging-db.neon.tech/mindvault',
        'postgresql://user:pass@localhost:5432/mindvault',
        'postgresql://user:pass@127.0.0.1:5432/mindvault',
      ]) {
        const result = validateApiEnv({
          ...validProductionBase,
          DATABASE_URL: badDb,
        });

        expect(result.success).toBe(false);
        if (!result.success) {
          const issue = result.error.issues.find((i) => i.path.includes('DATABASE_URL'));
          expect(issue?.message).toContain('Production DATABASE_URL cannot connect to staging or localhost');
        }
      }
    });

    it('rejects production configuration attempting to connect to staging or localhost Redis', () => {
      for (const badRedis of [
        'rediss://default:pass@staging-redis.upstash.io:6379',
        'redis://localhost:6379',
      ]) {
        const result = validateApiEnv({
          ...validProductionBase,
          REDIS_URL: badRedis,
        });

        expect(result.success).toBe(false);
        if (!result.success) {
          const issue = result.error.issues.find((i) => i.path.includes('REDIS_URL'));
          expect(issue).toBeDefined();
        }
      }
    });
  });

  describe('4. S3 Alias Resolution & Transformation', () => {
    it('seamlessly resolves S3_BUCKET_NAME and S3 credentials from render.yaml convention', () => {
      const result = validateApiEnv({
        ...validProductionBase,
        STORAGE_PROVIDER: 's3',
        S3_BUCKET_NAME: 'mindvault-prod-tigris-bucket',
        S3_ENDPOINT: 'https://fly.storage.tigris.dev',
        S3_ACCESS_KEY_ID: 'tid_production_key_123',
        S3_SECRET_ACCESS_KEY: 'tsec_production_secret_key_456789',
        S3_REGION: 'auto',
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.STORAGE_BUCKET).toBe('mindvault-prod-tigris-bucket');
        expect(result.data.STORAGE_ENDPOINT).toBe('https://fly.storage.tigris.dev');
        expect(result.data.STORAGE_ACCESS_KEY_ID).toBe('tid_production_key_123');
        expect(result.data.STORAGE_SECRET_ACCESS_KEY).toBe('tsec_production_secret_key_456789');
      }
    });
  });
});

