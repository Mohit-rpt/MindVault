import { test, expect } from '@playwright/test';
import path from 'path';
import fs from 'fs';
import { setupMockApi, DEFAULT_WORKSPACE, DEFAULT_DOCUMENTS } from './fixtures/mock-api';

const ASSETS_DIR = path.resolve(process.cwd(), 'docs/s3/assets/s3.3');

test.beforeAll(() => {
  if (!fs.existsSync(ASSETS_DIR)) {
    fs.mkdirSync(ASSETS_DIR, { recursive: true });
  }
});

test.describe('Milestone S3.3: Portfolio Screenshot Capture Suite', () => {
  test('01 — Capture Landing Page Hero (Desktop)', async ({ page }) => {
    await setupMockApi(page, { authenticated: false });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Wait for the hero heading to be visible
    const heading = page.getByRole('heading', { level: 1 });
    await expect(heading).toBeVisible();
    await page.waitForTimeout(500);

    const targetPath = path.join(ASSETS_DIR, '01-mindvault-landing-hero.png');
    await page.screenshot({ path: targetPath, fullPage: false });
    expect(fs.existsSync(targetPath)).toBe(true);
  });

  test('02 — Capture Product Showcase Chat (Desktop)', async ({ page }) => {
    await setupMockApi(page, { authenticated: false });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Scroll to the showcase section
    const showcase = page.locator('#showcase');
    await showcase.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);

    // Verify showcase header and chat tab are visible
    await expect(page.locator('text=showcase-workspace')).toBeVisible();
    await expect(page.locator('text=Interactive Preview • 0 API Calls')).toBeVisible();

    const targetPath = path.join(ASSETS_DIR, '02-mindvault-product-showcase.png');
    await showcase.screenshot({ path: targetPath });
    expect(fs.existsSync(targetPath)).toBe(true);
  });

  test('03 — Capture Product Showcase Sources (Desktop)', async ({ page }) => {
    await setupMockApi(page, { authenticated: false });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const showcase = page.locator('#showcase');
    await showcase.scrollIntoViewIfNeeded();

    // Click "Source Documents" tab
    await page.getByRole('button', { name: 'Source Documents' }).click();
    await page.waitForTimeout(400);

    // Verify document details are displayed
    await expect(page.locator('text=architecture-specification.md').first()).toBeVisible();

    const targetPath = path.join(ASSETS_DIR, '03-mindvault-showcase-sources.png');
    await showcase.screenshot({ path: targetPath });
    expect(fs.existsSync(targetPath)).toBe(true);
  });

  test('04 — Capture Product Showcase Graph (Desktop)', async ({ page }) => {
    await setupMockApi(page, { authenticated: false });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const showcase = page.locator('#showcase');
    await showcase.scrollIntoViewIfNeeded();

    // Click "Knowledge Graph" tab with exact match
    await page.getByRole('button', { name: 'Knowledge Graph', exact: true }).click();
    // Allow canvas physics simulation to stabilize
    await page.waitForTimeout(1000);

    const targetPath = path.join(ASSETS_DIR, '04-mindvault-showcase-graph.png');
    await showcase.screenshot({ path: targetPath });
    expect(fs.existsSync(targetPath)).toBe(true);
  });

  test('05 — Capture Authenticated Document Library Workspace (Desktop)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupMockApi(page, {
      authenticated: true,
      documents: DEFAULT_DOCUMENTS,
    });
    await page.goto('/');

    await expect(page.locator(`text=${DEFAULT_WORKSPACE.name}`)).toBeVisible({ timeout: 10000 });

    // Navigate to Knowledge Documents view
    await page.getByRole('button', { name: 'Knowledge Documents' }).click();
    await page.waitForTimeout(500);

    // Verify Document Library header
    await expect(page.getByRole('heading', { name: 'Document Library' })).toBeVisible();

    const targetPath = path.join(ASSETS_DIR, '05-mindvault-knowledge-workspace.png');
    await page.screenshot({ path: targetPath, fullPage: false });
    expect(fs.existsSync(targetPath)).toBe(true);
  });

  test('06 — Capture Authenticated Grounded Chat Assistant (Desktop)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const session = {
      id: 'session-demo-01',
      title: 'MindVault Architecture Review',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      workspaceId: 'ws-playwright-test-1',
    };
    await setupMockApi(page, {
      authenticated: true,
      conversations: [session],
    });
    await page.goto('/');

    await expect(page.locator(`text=${DEFAULT_WORKSPACE.name}`)).toBeVisible({ timeout: 10000 });

    // Select existing conversation
    await page.locator('text=MindVault Architecture Review').click();

    // Submit a query to trigger grounded streaming response
    const textarea = page.getByPlaceholder(/Ask questions, explore ideas/i);
    await textarea.fill('How does MindVault combine vector and keyword search?');
    await textarea.press('Enter');

    // Wait for streamed assistant response
    await expect(
      page.locator('text=MindVault is an AI-powered personal knowledge operating system'),
    ).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(600);

    const targetPath = path.join(ASSETS_DIR, '06-mindvault-grounded-chat.png');
    await page.screenshot({ path: targetPath, fullPage: false });
    expect(fs.existsSync(targetPath)).toBe(true);
  });

  test('07 — Capture Authenticated Knowledge Graph Explorer (Desktop)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupMockApi(page, {
      authenticated: true,
      graphOverview: {
        totalEntities: 14,
        totalRelations: 16,
        topConnectedEntities: [
          { id: 'ent-1', canonicalName: 'MindVault Core', degree: 5 },
          { id: 'ent-2', canonicalName: 'Gemini 3.5 Flash', degree: 3 },
          { id: 'ent-3', canonicalName: 'pgvector Cosine', degree: 4 },
          { id: 'ent-4', canonicalName: 'BullMQ Worker', degree: 3 },
        ],
        entityTypeDistribution: [
          { entityType: 'CONCEPT', count: 1 },
          { entityType: 'TECHNOLOGY', count: 3 },
        ],
      },
    });
    await page.goto('/');

    await expect(page.locator(`text=${DEFAULT_WORKSPACE.name}`)).toBeVisible({ timeout: 10000 });

    // Navigate to Knowledge Graph view
    await page.getByRole('button', { name: 'Knowledge Graph' }).click();
    await expect(page.getByRole('heading', { name: 'Knowledge Graph Explorer' })).toBeVisible();
    await page.waitForTimeout(1200);

    const targetPath = path.join(ASSETS_DIR, '07-mindvault-knowledge-graph.png');
    await page.screenshot({ path: targetPath, fullPage: false });
    expect(fs.existsSync(targetPath)).toBe(true);
  });

  test('08 — Capture Responsive Mobile Landing View (Mobile Viewport 390x844)', async ({ page }) => {
    await setupMockApi(page, { authenticated: false });
    // iPhone 14 viewport
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForTimeout(500);

    const targetPath = path.join(ASSETS_DIR, '08-mindvault-responsive-mobile.png');
    await page.screenshot({ path: targetPath, fullPage: false });
    expect(fs.existsSync(targetPath)).toBe(true);
  });
});
