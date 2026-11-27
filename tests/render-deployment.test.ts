import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('MindVault — S3.7.1 Render Production Blueprint & Deployment Configuration Suite', () => {
  const rootDir = process.cwd();
  const renderYamlPath = path.join(rootDir, 'render.yaml');
  const apiDockerfilePath = path.join(rootDir, 'Dockerfile.api');
  const workerDockerfilePath = path.join(rootDir, 'Dockerfile.worker');

  it('render.yaml exists and is accessible at the repository root', () => {
    expect(fs.existsSync(renderYamlPath)).toBe(true);
    const content = fs.readFileSync(renderYamlPath, 'utf8');
    expect(content.length).toBeGreaterThan(100);
  });

  it('Dockerfile.api and Dockerfile.worker exist at the repository root', () => {
    expect(fs.existsSync(apiDockerfilePath)).toBe(true);
    expect(fs.existsSync(workerDockerfilePath)).toBe(true);
  });

  it('render.yaml defines both mindvault-api and mindvault-worker services', () => {
    const content = fs.readFileSync(renderYamlPath, 'utf8');
    expect(content).toContain('name: mindvault-api');
    expect(content).toContain('name: mindvault-worker');
  });

  it('mindvault-api is configured for persistent compute (plan: starter) to eliminate cold starts', () => {
    const content = fs.readFileSync(renderYamlPath, 'utf8');
    // Extract mindvault-api block
    const apiBlockMatch = content.match(/-\s*type:\s*web[\s\S]*?name:\s*mindvault-api[\s\S]*?(?=-\s*type:\s*worker|$)/);
    expect(apiBlockMatch).toBeDefined();
    const apiBlock = apiBlockMatch![0];

    expect(apiBlock).toContain('type: web');
    expect(apiBlock).toContain('plan: starter');
    expect(apiBlock).toContain('runtime: docker');
    expect(apiBlock).toContain('dockerfilePath: ./Dockerfile.api');
    expect(apiBlock).toContain('healthCheckPath: /api/health');
    expect(apiBlock).not.toContain('plan: free');
  });

  it('mindvault-worker is configured as a dedicated background worker (plan: starter)', () => {
    const content = fs.readFileSync(renderYamlPath, 'utf8');
    // Extract mindvault-worker block
    const workerBlockMatch = content.match(/-\s*type:\s*worker[\s\S]*?name:\s*mindvault-worker[\s\S]*$/);
    expect(workerBlockMatch).toBeDefined();
    const workerBlock = workerBlockMatch![0];

    expect(workerBlock).toContain('type: worker');
    expect(workerBlock).toContain('plan: starter');
    expect(workerBlock).toContain('runtime: docker');
    expect(workerBlock).toContain('dockerfilePath: ./Dockerfile.worker');
    expect(workerBlock).toContain('key: WORKER_TYPE');
    expect(workerBlock).toContain('value: cloud');
    expect(workerBlock).toContain('key: WORKER_CONCURRENCY');
    expect(workerBlock).toContain('value: 1');
  });

  it('enforces secret hygiene: sensitive credentials use sync: false without hardcoded secrets', () => {
    const content = fs.readFileSync(renderYamlPath, 'utf8');
    const sensitiveKeys = [
      'DATABASE_URL',
      'REDIS_URL',
      'JWT_ACCESS_SECRET',
      'COOKIE_SECRET',
      'INTERNAL_DIAGNOSTICS_TOKEN',
      'GEMINI_API_KEY',
      'S3_ACCESS_KEY_ID',
      'S3_SECRET_ACCESS_KEY',
    ];

    for (const key of sensitiveKeys) {
      const pattern = new RegExp(`key:\\s*${key}[\\s\\S]*?sync:\\s*false`);
      expect(content).toMatch(pattern);
    }

    // Verify no secret patterns are embedded
    expect(content).not.toMatch(/postgres:\/\/.*?:.*?@/);
    expect(content).not.toMatch(/rediss:\/\/.*?:.*?@/);
    expect(content).not.toMatch(/AIza[0-9A-Za-z-_]{35}/);
  });

  it('Dockerfile.api conforms to container security best practices', () => {
    const apiDockerfile = fs.readFileSync(apiDockerfilePath, 'utf8');
    expect(apiDockerfile).toContain('FROM node:22-alpine');
    expect(apiDockerfile).toContain('dumb-init');
    expect(apiDockerfile).toContain('USER node');
    expect(apiDockerfile).toContain('HEALTHCHECK');
    expect(apiDockerfile).toContain('apps/api/dist/index.js');
  });

  it('Dockerfile.worker conforms to container security best practices', () => {
    const workerDockerfile = fs.readFileSync(workerDockerfilePath, 'utf8');
    expect(workerDockerfile).toContain('FROM node:22-alpine');
    expect(workerDockerfile).toContain('dumb-init');
    expect(workerDockerfile).toContain('USER node');
    expect(workerDockerfile).toContain('ENV WORKER_TYPE=cloud');
    expect(workerDockerfile).toContain('apps/worker/dist/index.js');
  });
});
