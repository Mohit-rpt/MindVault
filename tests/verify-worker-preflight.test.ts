import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  validateWorkerProvider,
  VALID_WORKER_PROVIDERS,
  isSensitiveKey,
  maskSecretValue,
  sanitizeDatabaseUrl,
  loadRootEnv,
  verifyDatabaseIdentity,
  EXPECTED_NEON_DATABASE_HOST,
  EXPECTED_DATABASE_NAME,
} from '../scripts/verify-worker-preflight.js';

describe('Local Worker Preflight Verification Suite (Phase 1)', () => {
  describe('1. Provider Schema Validation', () => {
    it('accepts valid LLM_PROVIDER values: gemini, mock, and undefined (default)', () => {
      expect(validateWorkerProvider('gemini', 'LLM_PROVIDER')).toEqual({ valid: true });
      expect(validateWorkerProvider('mock', 'LLM_PROVIDER')).toEqual({ valid: true });
      expect(validateWorkerProvider(undefined, 'LLM_PROVIDER')).toEqual({ valid: true });
    });

    it('rejects unsupported LLM_PROVIDER (e.g. ollama, openai)', () => {
      const ollamaResult = validateWorkerProvider('ollama', 'LLM_PROVIDER');
      expect(ollamaResult.valid).toBe(false);
      expect(ollamaResult.error).toContain('Unsupported LLM_PROVIDER: "ollama"');
      expect(ollamaResult.error).toContain('Must be one of: gemini, mock');

      const openaiResult = validateWorkerProvider('openai', 'LLM_PROVIDER');
      expect(openaiResult.valid).toBe(false);
      expect(openaiResult.error).toContain('Unsupported LLM_PROVIDER: "openai"');
    });

    it('accepts valid EMBEDDING_PROVIDER values: gemini, mock, and undefined (default)', () => {
      expect(validateWorkerProvider('gemini', 'EMBEDDING_PROVIDER')).toEqual({ valid: true });
      expect(validateWorkerProvider('mock', 'EMBEDDING_PROVIDER')).toEqual({ valid: true });
      expect(validateWorkerProvider(undefined, 'EMBEDDING_PROVIDER')).toEqual({ valid: true });
    });

    it('rejects unsupported EMBEDDING_PROVIDER (e.g. huggingface, fastembed)', () => {
      const result = validateWorkerProvider('huggingface', 'EMBEDDING_PROVIDER');
      expect(result.valid).toBe(false);
      expect(result.error).toContain('Unsupported EMBEDDING_PROVIDER: "huggingface"');
      expect(result.error).toContain('Must be one of: gemini, mock');
    });
  });

  describe('2. Secret Masking & Sensitive Key Detection', () => {
    it('identifies sensitive keys matching key, secret, token, password, or url', () => {
      expect(isSensitiveKey('GEMINI_API_KEY')).toBe(true);
      expect(isSensitiveKey('JWT_SECRET')).toBe(true);
      expect(isSensitiveKey('REFRESH_TOKEN')).toBe(true);
      expect(isSensitiveKey('DATABASE_PASSWORD')).toBe(true);
      expect(isSensitiveKey('DATABASE_URL')).toBe(true);
      expect(isSensitiveKey('REDIS_URL')).toBe(true);
    });

    it('does not classify non-sensitive configuration keys as sensitive', () => {
      expect(isSensitiveKey('PORT')).toBe(false);
      expect(isSensitiveKey('NODE_ENV')).toBe(false);
      expect(isSensitiveKey('WORKER_TYPE')).toBe(false);
      expect(isSensitiveKey('WORKER_CONCURRENCY')).toBe(false);
      expect(isSensitiveKey('LOG_LEVEL')).toBe(false);
    });

    it('masks secrets while preserving prefix and suffix for long values', () => {
      const masked = maskSecretValue('AIzaSyDUMMYKEY123456789XYZ');
      expect(masked).toBe('AIza...[REDACTED]...9XYZ');
      expect(masked).not.toContain('DUMMYKEY');
    });

    it('masks short secrets entirely with asterisks', () => {
      expect(maskSecretValue('secret')).toBe('********');
      expect(maskSecretValue('12345678')).toBe('********');
    });

    it('handles empty string safely', () => {
      expect(maskSecretValue('')).toBe('');
    });
  });

  describe('3. Database URL Sanitization', () => {
    it('redacts credentials and preserves protocol, host, path, and sslmode', () => {
      const raw = 'postgresql://admin:super_secret_pw@ep-patient-wind.aws.neon.tech:5432/neondb?sslmode=require';
      const sanitized = sanitizeDatabaseUrl(raw);

      expect(sanitized).not.toContain('super_secret_pw');
      expect(sanitized).not.toContain('admin');
      expect(sanitized).toContain('postgresql://[REDACTED]@ep-patient-wind.aws.neon.tech:5432/neondb');
      expect(sanitized).toContain('(SSL: require)');
    });

    it('returns NOT_SET for undefined or empty input', () => {
      expect(sanitizeDatabaseUrl(undefined)).toBe('NOT_SET');
      expect(sanitizeDatabaseUrl('')).toBe('NOT_SET');
    });

    it('returns [INVALID_URL] for malformed input', () => {
      expect(sanitizeDatabaseUrl('not a valid url')).toBe('[INVALID_URL]');
    });
  });

  describe('4. Environment Loading & Override Detection', () => {
    const tempEnvPath = path.resolve(os.tmpdir(), `test-worker-preflight-${Date.now()}.env`);

    beforeEach(() => {
      const content = [
        '# Sample comment line',
        'PLAIN_VAR=plain_value',
        'DOUBLE_QUOTED="quoted_value"',
        'SINGLE_QUOTED=\'single_value\'',
        'OVERRIDDEN_MODE=file_mode',
        'OVERRIDDEN_SECRET_KEY=file_secret_12345678',
      ].join('\n');
      fs.writeFileSync(tempEnvPath, content, 'utf-8');
    });

    afterEach(() => {
      try {
        fs.unlinkSync(tempEnvPath);
      } catch {
        // ignore
      }
      delete process.env.PLAIN_VAR;
      delete process.env.DOUBLE_QUOTED;
      delete process.env.SINGLE_QUOTED;
      delete process.env.OVERRIDDEN_MODE;
      delete process.env.OVERRIDDEN_SECRET_KEY;
    });

    it('loads unquoted and quoted values into process.env when not already set', () => {
      loadRootEnv(tempEnvPath);

      expect(process.env.PLAIN_VAR).toBe('plain_value');
      expect(process.env.DOUBLE_QUOTED).toBe('quoted_value');
      expect(process.env.SINGLE_QUOTED).toBe('single_value');
    });

    it('detects and reports process overrides with masked secret values', () => {
      process.env.OVERRIDDEN_MODE = 'process_mode';
      process.env.OVERRIDDEN_SECRET_KEY = 'process_secret_99999999';

      const result = loadRootEnv(tempEnvPath);

      expect(result.overrides).toHaveLength(2);

      const nonSecret = result.overrides.find((o) => o.key === 'OVERRIDDEN_MODE');
      expect(nonSecret).toBeDefined();
      expect(nonSecret?.processValueMasked).toBe('process_mode');
      expect(nonSecret?.fileValueMasked).toBe('file_mode');

      const secret = result.overrides.find((o) => o.key === 'OVERRIDDEN_SECRET_KEY');
      expect(secret).toBeDefined();
      expect(secret?.processValueMasked).toContain('[REDACTED]');
      expect(secret?.fileValueMasked).toContain('[REDACTED]');
      expect(secret?.processValueMasked).not.toContain('99999999');
      expect(secret?.fileValueMasked).not.toContain('12345678');
    });
  });

  describe('5. Database Identity Verification Protocol (Phase 4B.3)', () => {
    const validNeonUrl = `postgresql://user_test:super_secret_pw@${EXPECTED_NEON_DATABASE_HOST}:5432/${EXPECTED_DATABASE_NAME}?sslmode=require`;

    it('accepts correct expected host, database, and sslmode=require', () => {
      const result = verifyDatabaseIdentity(validNeonUrl, validNeonUrl);
      expect(result.valid).toBe(true);
      expect(result.isProductionNeon).toBe(true);
      expect(result.normalizedHost).toBe(EXPECTED_NEON_DATABASE_HOST);
      expect(result.databaseName).toBe(EXPECTED_DATABASE_NAME);
      expect(result.sslMode).toBe('require');
      expect(result.shellOverrideDetected).toBe(false);
      expect(result.errors).toHaveLength(0);
    });

    it('rejects unexpected database hostname', () => {
      const wrongHostUrl = 'postgresql://user:pw@other-host.neon.tech:5432/neondb?sslmode=require';
      const result = verifyDatabaseIdentity(wrongHostUrl, wrongHostUrl);
      expect(result.valid).toBe(false);
      expect(result.isProductionNeon).toBe(false);
      expect(result.errors.some((e) => e.includes('does not match expected Neon host'))).toBe(true);
    });

    it('rejects hostname suffix spoofing (e.g. host.attacker.com)', () => {
      const spoofedSuffixUrl = `postgresql://user:pw@${EXPECTED_NEON_DATABASE_HOST}.attacker.com:5432/neondb?sslmode=require`;
      const result = verifyDatabaseIdentity(spoofedSuffixUrl, spoofedSuffixUrl);
      expect(result.valid).toBe(false);
      expect(result.isProductionNeon).toBe(false);
      expect(result.errors.some((e) => e.includes('does not match expected Neon host'))).toBe(true);
    });

    it('rejects hostname prefix spoofing (e.g. fake-host)', () => {
      const spoofedPrefixUrl = `postgresql://user:pw@fake-${EXPECTED_NEON_DATABASE_HOST}:5432/neondb?sslmode=require`;
      const result = verifyDatabaseIdentity(spoofedPrefixUrl, spoofedPrefixUrl);
      expect(result.valid).toBe(false);
      expect(result.isProductionNeon).toBe(false);
      expect(result.errors.some((e) => e.includes('does not match expected Neon host'))).toBe(true);
    });

    it('rejects wrong database name', () => {
      const wrongDbUrl = `postgresql://user:pw@${EXPECTED_NEON_DATABASE_HOST}:5432/devdb?sslmode=require`;
      const result = verifyDatabaseIdentity(wrongDbUrl, wrongDbUrl);
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.includes(`Target database name 'devdb' does not match expected`))).toBe(true);
    });

    it('rejects missing or non-require SSL requirement', () => {
      const noSslUrl = `postgresql://user:pw@${EXPECTED_NEON_DATABASE_HOST}:5432/neondb`;
      const resultNoSsl = verifyDatabaseIdentity(noSslUrl, noSslUrl);
      expect(resultNoSsl.valid).toBe(false);
      expect(resultNoSsl.errors.some((e) => e.includes('does not meet required \'require\''))).toBe(true);

      const disableSslUrl = `postgresql://user:pw@${EXPECTED_NEON_DATABASE_HOST}:5432/neondb?sslmode=disable`;
      const resultDisableSsl = verifyDatabaseIdentity(disableSslUrl, disableSslUrl);
      expect(resultDisableSsl.valid).toBe(false);
      expect(resultDisableSsl.errors.some((e) => e.includes('does not meet required \'require\''))).toBe(true);
    });

    it('rejects malformed database URL safely without crashing', () => {
      const result = verifyDatabaseIdentity('not_a_valid_url', undefined);
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.includes('Invalid DATABASE_URL format'))).toBe(true);
    });

    it('rejects missing or undefined database URL safely', () => {
      const resultUndefined = verifyDatabaseIdentity(undefined, undefined);
      expect(resultUndefined.valid).toBe(false);
      expect(resultUndefined.errors).toContain('DATABASE_URL is not set');

      const resultEmpty = verifyDatabaseIdentity('', undefined);
      expect(resultEmpty.valid).toBe(false);
      expect(resultEmpty.errors).toContain('DATABASE_URL is not set');
    });

    it('detects inherited shell environment override when effectiveUrl differs from envFileUrl', () => {
      const envFileUrl = validNeonUrl;
      const overriddenUrl = `postgresql://user_test:different_pw@${EXPECTED_NEON_DATABASE_HOST}:5432/${EXPECTED_DATABASE_NAME}?sslmode=require`;

      const result = verifyDatabaseIdentity(overriddenUrl, envFileUrl);
      expect(result.valid).toBe(true);
      expect(result.shellOverrideDetected).toBe(true);
    });

    it('strictly redacts and prevents leakage of credentials or secrets in output and errors', () => {
      const secretPassword = 'SUPER_SECRET_COMPLEX_PASSWORD_12345';
      const secretUsername = 'SUPER_SECRET_USER_NAME';
      const secretUrl = `postgresql://${secretUsername}:${secretPassword}@${EXPECTED_NEON_DATABASE_HOST}:5432/${EXPECTED_DATABASE_NAME}?sslmode=require`;

      const result = verifyDatabaseIdentity(secretUrl, secretUrl);

      // Verify no fields expose secrets
      const jsonStr = JSON.stringify(result);
      expect(jsonStr).not.toContain(secretPassword);
      expect(jsonStr).not.toContain(secretUsername);
    });
  });

  describe('6. Duplicate-Key & Inherited Override Regression Suite', () => {
    let tempEnvPath: string;
    let savedEnv: NodeJS.ProcessEnv;

    const localDbUrl = 'postgresql://localhost:5432/mindvault_dev';
    const neonDbUrl = `postgresql://cloud_user:secret_pw_1234@${EXPECTED_NEON_DATABASE_HOST}:5432/${EXPECTED_DATABASE_NAME}?sslmode=require`;
    const localDirectUrl = 'postgresql://localhost:5432/mindvault_direct';
    const neonDirectUrl = `postgresql://cloud_user:secret_pw_1234@ep-patient-wind-armyo4l4.c-4.us-west-2.aws.neon.tech:5432/${EXPECTED_DATABASE_NAME}?sslmode=require`;

    beforeEach(() => {
      savedEnv = { ...process.env };
      tempEnvPath = path.resolve(os.tmpdir(), `test-duplicate-keys-${Date.now()}-${Math.random().toString(36).slice(2)}.env`);
      delete process.env.DATABASE_URL;
      delete process.env.DIRECT_URL;
      delete process.env.UNRELATED_EXISTING_VAR;
      delete process.env.TEST_APP_PORT;
    });

    afterEach(() => {
      try {
        if (fs.existsSync(tempEnvPath)) {
          fs.unlinkSync(tempEnvPath);
        }
      } catch {
        // ignore
      }
      process.env = { ...savedEnv };
    });

    it('1. Duplicate DATABASE_URL declarations with no inherited env -> final declaration wins, 0 overrides', () => {
      const fileContent = [
        `DATABASE_URL="${localDbUrl}"`,
        'OTHER_VAR=some_val',
        `DATABASE_URL="${neonDbUrl}"`,
      ].join('\n');
      fs.writeFileSync(tempEnvPath, fileContent, 'utf-8');

      const result = loadRootEnv(tempEnvPath);

      expect(result.overrides).toHaveLength(0);
      expect(result.fileEnv.DATABASE_URL).toBe(neonDbUrl);
      expect(process.env.DATABASE_URL).toBe(neonDbUrl);
    });

    it('2. Duplicate DIRECT_URL declarations with no inherited env -> final declaration wins, 0 overrides', () => {
      const fileContent = [
        `DIRECT_URL="${localDirectUrl}"`,
        'OTHER_VAR=some_val',
        `DIRECT_URL="${neonDirectUrl}"`,
      ].join('\n');
      fs.writeFileSync(tempEnvPath, fileContent, 'utf-8');

      const result = loadRootEnv(tempEnvPath);

      expect(result.overrides).toHaveLength(0);
      expect(result.fileEnv.DIRECT_URL).toBe(neonDirectUrl);
      expect(process.env.DIRECT_URL).toBe(neonDirectUrl);
    });

    it('3. Genuine inherited DATABASE_URL differing from final .env -> detected as override', () => {
      const inheritedUrl = 'postgresql://custom_shell:pw_9999@custom.db.host:5432/neondb?sslmode=require';
      process.env.DATABASE_URL = inheritedUrl;

      const fileContent = [
        `DATABASE_URL="${localDbUrl}"`,
        `DATABASE_URL="${neonDbUrl}"`,
      ].join('\n');
      fs.writeFileSync(tempEnvPath, fileContent, 'utf-8');

      const result = loadRootEnv(tempEnvPath);

      expect(result.overrides).toHaveLength(1);
      const override = result.overrides.find((o) => o.key === 'DATABASE_URL');
      expect(override).toBeDefined();
      expect(process.env.DATABASE_URL).toBe(inheritedUrl);
      expect(result.fileEnv.DATABASE_URL).toBe(neonDbUrl);
    });

    it('4. Genuine inherited DIRECT_URL differing from final .env -> detected as override', () => {
      const inheritedUrl = 'postgresql://custom_shell:pw_9999@custom-direct.db.host:5432/neondb?sslmode=require';
      process.env.DIRECT_URL = inheritedUrl;

      const fileContent = [
        `DIRECT_URL="${localDirectUrl}"`,
        `DIRECT_URL="${neonDirectUrl}"`,
      ].join('\n');
      fs.writeFileSync(tempEnvPath, fileContent, 'utf-8');

      const result = loadRootEnv(tempEnvPath);

      expect(result.overrides).toHaveLength(1);
      const override = result.overrides.find((o) => o.key === 'DIRECT_URL');
      expect(override).toBeDefined();
      expect(process.env.DIRECT_URL).toBe(inheritedUrl);
      expect(result.fileEnv.DIRECT_URL).toBe(neonDirectUrl);
    });

    it('5. Inherited values matching final .env -> 0 overrides', () => {
      process.env.DATABASE_URL = neonDbUrl;
      process.env.DIRECT_URL = neonDirectUrl;

      const fileContent = [
        `DATABASE_URL="${localDbUrl}"`,
        `DIRECT_URL="${localDirectUrl}"`,
        `DATABASE_URL="${neonDbUrl}"`,
        `DIRECT_URL="${neonDirectUrl}"`,
      ].join('\n');
      fs.writeFileSync(tempEnvPath, fileContent, 'utf-8');

      const result = loadRootEnv(tempEnvPath);

      expect(result.overrides).toHaveLength(0);
      expect(process.env.DATABASE_URL).toBe(neonDbUrl);
      expect(process.env.DIRECT_URL).toBe(neonDirectUrl);
    });

    it('6. Duplicate declarations with inherited override -> comparison uses final .env value', () => {
      const inheritedUrl = 'postgresql://custom_shell:pw_9999@custom.db.host:5432/neondb?sslmode=require';
      process.env.DATABASE_URL = inheritedUrl;

      const fileContent = [
        `DATABASE_URL="${localDbUrl}"`,
        `DATABASE_URL="${neonDbUrl}"`,
      ].join('\n');
      fs.writeFileSync(tempEnvPath, fileContent, 'utf-8');

      const result = loadRootEnv(tempEnvPath);

      const override = result.overrides.find((o) => o.key === 'DATABASE_URL');
      expect(override).toBeDefined();
      expect(override?.fileValueMasked).toBe(maskSecretValue(neonDbUrl));
      expect(override?.fileValueMasked).not.toBe(maskSecretValue(localDbUrl));
    });

    it('7. Masking preserved for sensitive keys and unmasked for non-sensitive keys', () => {
      process.env.DATABASE_URL = 'postgresql://shell_user:super_secret_pw@shell.host:5432/db';
      process.env.TEST_APP_PORT = '8080';

      const fileContent = [
        `DATABASE_URL="${neonDbUrl}"`,
        'TEST_APP_PORT=3000',
      ].join('\n');
      fs.writeFileSync(tempEnvPath, fileContent, 'utf-8');

      const result = loadRootEnv(tempEnvPath);

      const dbOverride = result.overrides.find((o) => o.key === 'DATABASE_URL');
      expect(dbOverride).toBeDefined();
      expect(dbOverride?.processValueMasked).toContain('[REDACTED]');
      expect(dbOverride?.fileValueMasked).toContain('[REDACTED]');
      expect(dbOverride?.processValueMasked).not.toContain('super_secret_pw');
      expect(dbOverride?.fileValueMasked).not.toContain('secret_pw_1234');

      const portOverride = result.overrides.find((o) => o.key === 'TEST_APP_PORT');
      expect(portOverride).toBeDefined();
      expect(portOverride?.processValueMasked).toBe('8080');
      expect(portOverride?.fileValueMasked).toBe('3000');
    });

    it('8. No unintended mutation of unrelated environment variables', () => {
      process.env.UNRELATED_EXISTING_VAR = 'do_not_touch_this_value';

      const fileContent = [
        'NEW_LOADED_KEY=loaded_successfully',
        `DATABASE_URL="${neonDbUrl}"`,
      ].join('\n');
      fs.writeFileSync(tempEnvPath, fileContent, 'utf-8');

      loadRootEnv(tempEnvPath);

      expect(process.env.UNRELATED_EXISTING_VAR).toBe('do_not_touch_this_value');
      expect(process.env.NEW_LOADED_KEY).toBe('loaded_successfully');
      delete process.env.NEW_LOADED_KEY;
    });

    it('9. Correct restoration of process.env in afterEach', () => {
      process.env.SOME_TEMPORARY_TEST_VAR = 'temp_value_xyz';
      expect(process.env.SOME_TEMPORARY_TEST_VAR).toBe('temp_value_xyz');
      expect(savedEnv.SOME_TEMPORARY_TEST_VAR).toBeUndefined();
    });
  });
});
