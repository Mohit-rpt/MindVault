/**
 * MindVault — Phase 4C.10C: Read-Only Investigation Script
 *
 * Gathers exact database records for entities, aliases, mentions, relations,
 * and chunk 2 content in workspace 374f2a69-0192-451a-868f-ad5bd1afd978.
 *
 * STRICTLY READ-ONLY: ZERO writes, ZERO mutations.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { Queue } from 'bullmq';
import { parseRedisUrl } from '@mindvault/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const TARGET_DOC_ID = '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421';
const TARGET_WS_ID = '374f2a69-0192-451a-868f-ad5bd1afd978';
const TARGET_QUEUE_NAME = 'graph-extraction--374f2a69-0192-451a-868f-ad5bd1afd978--cloud';
const TARGET_JOB_ID = 'graph_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0a7f66fd-2b71-40a1-a034-f1692981bb53';

function loadEnv(): void {
  const envPath = path.join(rootDir, '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf-8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

async function main() {
  loadEnv();
  const prisma = new PrismaClient();

  // Warm up connection
  for (let i = 0; i < 3; i++) {
    try {
      await prisma.$queryRaw`SELECT 1;`;
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  try {
    // 1. Entities in workspace
    const entities = await prisma.graphEntity.findMany({
      where: { workspaceId: TARGET_WS_ID },
      select: {
        id: true,
        canonicalName: true,
        normalizedName: true,
        entityType: true,
        description: true,
        metadata: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    // 2. Aliases in workspace
    const aliases = await prisma.graphEntityAlias.findMany({
      where: { workspaceId: TARGET_WS_ID },
      select: {
        id: true,
        entityId: true,
        alias: true,
        normalizedAlias: true,
        aliasType: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    // 3. Mentions in workspace
    const mentions = await prisma.chunkEntityMention.findMany({
      where: { workspaceId: TARGET_WS_ID },
      select: {
        id: true,
        chunkId: true,
        entityId: true,
        mentionText: true,
        startOffset: true,
        endOffset: true,
        confidence: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    // 4. Relations in workspace
    const relations = await prisma.graphRelation.findMany({
      where: { workspaceId: TARGET_WS_ID },
      select: {
        id: true,
        sourceEntityId: true,
        targetEntityId: true,
        relationType: true,
        description: true,
        weight: true,
        confidence: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    // 5. Relation evidence in workspace
    const evidence = await prisma.relationEvidence.findMany({
      where: { workspaceId: TARGET_WS_ID },
      select: {
        id: true,
        relationId: true,
        chunkId: true,
        documentId: true,
        evidenceText: true,
        confidence: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    // 6. Target document details & metadata
    const doc = await prisma.document.findUnique({
      where: { id: TARGET_DOC_ID },
      select: {
        id: true,
        workspaceId: true,
        originalName: true,
        status: true,
        chunkCount: true,
        metadata: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    // 7. All 5 chunks of the document
    const chunks = await prisma.documentChunk.findMany({
      where: { documentId: TARGET_DOC_ID },
      select: {
        id: true,
        chunkIndex: true,
        pageStart: true,
        pageEnd: true,
        metadata: true,
        content: true,
      },
      orderBy: { chunkIndex: 'asc' },
    });

    // 8. Redis BullMQ Queue state
    const redisUrl = process.env.REDIS_URL;
    let jobInfo: any = null;
    let queueCounts: any = null;
    if (redisUrl) {
      const conn = parseRedisUrl(redisUrl, 'producer');
      const queue = new Queue(TARGET_QUEUE_NAME, { connection: conn as any });
      try {
        const job = await queue.getJob(TARGET_JOB_ID);
        if (job) {
          const state = await job.getState();
          jobInfo = {
            id: job.id,
            name: job.name,
            state,
            attemptsMade: job.attemptsMade,
            delay: (job as any).delay,
            failedReason: job.failedReason,
            timestamp: job.timestamp,
            processedOn: job.processedOn,
            finishedOn: job.finishedOn,
            opts: job.opts,
          };
        }
        queueCounts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
      } finally {
        await queue.close();
      }
    }

    console.log(
      JSON.stringify(
        {
          targetDoc: doc,
          jobInfo,
          queueCounts,
          entitiesCount: entities.length,
          entities,
          aliasesCount: aliases.length,
          aliases,
          mentionsCount: mentions.length,
          mentions,
          relationsCount: relations.length,
          relations,
          evidenceCount: evidence.length,
          evidence,
          chunks: chunks.map((c) => ({
            id: c.id,
            chunkIndex: c.chunkIndex,
            pageStart: c.pageStart,
            contentLength: c.content.length,
            contentPreview: c.content.slice(0, 300),
          })),
        },
        null,
        2,
      ),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch(console.error);
