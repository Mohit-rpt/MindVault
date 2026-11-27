import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  isLocalDatabase,
  getSafeDatabaseEndpoint,
  isLocalRedis,
  getSafeRedisEndpoint,
  detectDuplicateEnvKeys,
} from '@mindvault/shared';
import { validateApiEnv } from '../apps/api/src/config/env.js';
import { prisma } from '../apps/api/src/lib/prisma.js';

describe('Local Development Database Isolation & Schema Drift Protection Suite', () => {
  const rootEnvPath = path.resolve(__dirname, '../.env');

  describe('1. Database & Redis Endpoint Classification', () => {
    it('correctly identifies local development database endpoints', () => {
      expect(isLocalDatabase('postgresql://user:pass@localhost:5433/mindvault')).toBe(true);
      expect(isLocalDatabase('postgresql://user:pass@127.0.0.1:5433/mindvault')).toBe(true);
      expect(isLocalDatabase('postgresql://user:pass@[::1]:5433/mindvault')).toBe(true);
      expect(isLocalDatabase('postgresql://user:pass@0.0.0.0:5433/mindvault')).toBe(true);
      expect(isLocalDatabase('postgresql://user:pass@mindvault-postgres:5432/mindvault')).toBe(true);
      expect(isLocalDatabase('postgresql://user:pass@postgres:5432/mindvault')).toBe(true);
      expect(isLocalDatabase('postgresql://user:pass@host.docker.internal:5433/mindvault')).toBe(true);
    });

    it('correctly identifies and rejects remote cloud database endpoints', () => {
      expect(
        isLocalDatabase(
          'postgresql://user:pass@ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech/neondb?sslmode=require',
        ),
      ).toBe(false);
      expect(
        isLocalDatabase('postgresql://user:pass@db.oregon-postgres.render.com/mindvault'),
      ).toBe(false);
      expect(
        isLocalDatabase('postgresql://user:pass@mydb.c123456789.us-west-2.rds.amazonaws.com/mindvault'),
      ).toBe(false);
      expect(
        isLocalDatabase('postgresql://user:pass@aws-0-us-west-1.pooler.supabase.com:6543/postgres'),
      ).toBe(false);
    });

    it('safely extracts endpoint details without exposing credentials', () => {
      const safe = getSafeDatabaseEndpoint(
        'postgresql://admin_user:super_secret_password123@ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech:5432/neondb?schema=custom_schema',
      );
      expect(safe.host).toBe('ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech');
      expect(safe.port).toBe(5432);
      expect(safe.database).toBe('neondb');
      expect(safe.schema).toBe('custom_schema');
      expect(safe.isLocal).toBe(false);
      expect(JSON.stringify(safe)).not.toContain('super_secret_password123');
    });
  });

  describe('2. Environment Schema Development Isolation Guards', () => {
    const baseDevEnv = {
      NODE_ENV: 'development',
      PORT: '4000',
      CORS_ORIGIN: 'http://localhost:5173',
      JWT_ACCESS_SECRET: 'dev_jwt_access_secret_replace_in_production_min_32_chars',
      COOKIE_SECRET: 'dev_cookie_signing_secret_replace_in_prod_min_32_chars',
      DATABASE_URL: 'postgresql://mindvault:pass@localhost:5433/mindvault',
      REDIS_URL: 'redis://localhost:6379',
    };

    it('allows valid local Docker PostgreSQL and local Redis in development', () => {
      const result = validateApiEnv(baseDevEnv);
      expect(result.success).toBe(true);
    });

    it('strictly rejects remote database in development without explicit bypass flag', () => {
      const remoteDbEnv = {
        ...baseDevEnv,
        DATABASE_URL:
          'postgresql://user:pass@ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech/neondb?sslmode=require',
      };
      const result = validateApiEnv(remoteDbEnv);
      expect(result.success).toBe(false);
      if (!result.success) {
        const dbIssue = result.error.issues.find((i) => i.path.includes('DATABASE_URL'));
        expect(dbIssue).toBeDefined();
        expect(dbIssue?.message).toContain('CRITICAL SECURITY GUARD: API in development mode attempted to connect to remote database');
        expect(dbIssue?.message).toContain('DEV_ALLOW_REMOTE_DB=true');
      }
    });

    it('allows remote database in development ONLY when DEV_ALLOW_REMOTE_DB=true is explicitly set', () => {
      const authorizedRemoteEnv = {
        ...baseDevEnv,
        DATABASE_URL:
          'postgresql://user:pass@ep-patient-wind-armyo4l4-pooler.c-4.us-west-2.aws.neon.tech/neondb?sslmode=require',
        DEV_ALLOW_REMOTE_DB: 'true',
      };
      const result = validateApiEnv(authorizedRemoteEnv);
      expect(result.success).toBe(true);
    });

    it('strictly rejects remote Redis in development without explicit bypass flag', () => {
      const remoteRedisEnv = {
        ...baseDevEnv,
        REDIS_URL: 'rediss://default:token@bright-fish-115122.upstash.io:6379',
      };
      const result = validateApiEnv(remoteRedisEnv);
      expect(result.success).toBe(false);
      if (!result.success) {
        const redisIssue = result.error.issues.find((i) => i.path.includes('REDIS_URL'));
        expect(redisIssue).toBeDefined();
        expect(redisIssue?.message).toContain('CRITICAL SECURITY GUARD: API in development mode attempted to connect to remote/cloud Redis');
      }
    });
  });

  describe('3. Root .env Hygiene and Active Variable Reconciliation', () => {
    it('verifies that root .env exists and contains no duplicate active DATABASE_URL or DIRECT_URL lines', () => {
      expect(fs.existsSync(rootEnvPath)).toBe(true);
      const content = fs.readFileSync(rootEnvPath, 'utf8');

      const dbDuplicates = detectDuplicateEnvKeys(content, 'DATABASE_URL');
      expect(dbDuplicates.hasDuplicates).toBe(false);
      expect(dbDuplicates.count).toBeLessThanOrEqual(1);

      const directDuplicates = detectDuplicateEnvKeys(content, 'DIRECT_URL');
      expect(directDuplicates.hasDuplicates).toBe(false);
      expect(directDuplicates.count).toBeLessThanOrEqual(1);

      const redisDuplicates = detectDuplicateEnvKeys(content, 'REDIS_URL');
      expect(redisDuplicates.hasDuplicates).toBe(false);
      expect(redisDuplicates.count).toBeLessThanOrEqual(1);
    });

    it('verifies that active DATABASE_URL targets localhost port 5433', () => {
      const content = fs.readFileSync(rootEnvPath, 'utf8');
      const match = content.match(/^\s*DATABASE_URL\s*=\s*(.+)$/m);
      expect(match).not.toBeNull();
      const rawUrl = match![1].trim();

      const safe = getSafeDatabaseEndpoint(rawUrl);
      expect(safe.host).toBe('localhost');
      expect(safe.port).toBe(5433);
      expect(safe.database).toBe('mindvault');
      expect(safe.isLocal).toBe(true);
    });
  });

  describe('4. Confirmed Local Database Schema Integrity', () => {
    it('proves the API Prisma client is connected to local database "mindvault"', async () => {
      const identity = await prisma.$queryRawUnsafe<any[]>(
        'SELECT current_database() AS current_db, current_schema() AS current_schema, current_user AS current_user;',
      );
      expect(identity[0].current_db).toBe('mindvault');
      expect(identity[0].current_schema).toBe('public');
      expect(identity[0].current_user).toBe('mindvault');
    });

    it('proves that users table contains emailVerified and emailVerifiedAt columns', async () => {
      const columns = await prisma.$queryRawUnsafe<any[]>(
        "SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'users';",
      );
      const colMap = new Map(columns.map((c) => [c.column_name, c.data_type]));

      expect(colMap.has('emailVerified')).toBe(true);
      expect(colMap.get('emailVerified')).toBe('boolean');

      expect(colMap.has('emailVerifiedAt')).toBe(true);
      expect(colMap.get('emailVerifiedAt')).toContain('timestamp');
    });

    it('proves that migration 20261124000000_auth_lifecycle_and_verification is applied', async () => {
      const migrations = await prisma.$queryRawUnsafe<any[]>(
        "SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations WHERE migration_name = '20261124000000_auth_lifecycle_and_verification';",
      );
      expect(migrations.length).toBe(1);
      expect(migrations[0].finished_at).not.toBeNull();
      expect(migrations[0].rolled_back_at).toBeNull();
    });
  });
});
