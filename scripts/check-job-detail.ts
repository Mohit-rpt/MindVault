import fs from 'node:fs';
import path from 'node:path';
import { Queue } from 'bullmq';
import { PrismaClient } from '@prisma/client';
import { parseRedisUrl } from '@mindvault/shared';

function loadEnv(): void {
  const envPath = path.resolve('.env');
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
  const queue = new Queue('graph-extraction--374f2a69-0192-451a-868f-ad5bd1afd978--cloud', {
    connection: parseRedisUrl(process.env.REDIS_URL!, 'producer') as any,
  });

  const job = await queue.getJob('graph_5d738b3c-cd31-4edb-b59d-3d6d4b0c9421_0a7f66fd-2b71-40a1-a034-f1692981bb53');
  const jobState = await job?.getState();
  const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
  await queue.close();

  const prisma = new PrismaClient();
  const doc = await prisma.document.findUnique({
    where: { id: '5d738b3c-cd31-4edb-b59d-3d6d4b0c9421' },
    select: { id: true, status: true, metadata: true },
  });

  const entitiesCount = await prisma.graphEntity.count({ where: { workspaceId: '374f2a69-0192-451a-868f-ad5bd1afd978' } });
  const aliasesCount = await prisma.graphEntityAlias.count({ where: { workspaceId: '374f2a69-0192-451a-868f-ad5bd1afd978' } });
  const mentionsCount = await prisma.chunkEntityMention.count({ where: { workspaceId: '374f2a69-0192-451a-868f-ad5bd1afd978' } });
  const relationsCount = await prisma.graphRelation.count({ where: { workspaceId: '374f2a69-0192-451a-868f-ad5bd1afd978' } });
  const evidenceCount = await prisma.relationEvidence.count({ where: { workspaceId: '374f2a69-0192-451a-868f-ad5bd1afd978' } });

  await prisma.$disconnect();

  console.log(JSON.stringify({
    job: {
      id: job?.id,
      state: jobState,
      attemptsMade: job?.attemptsMade,
      delay: (job as any)?.delay,
      data: job?.data,
    },
    queueCounts: counts,
    document: {
      id: doc?.id,
      status: doc?.status,
      metadata: doc?.metadata,
    },
    graphBaseline: {
      entitiesCount,
      aliasesCount,
      mentionsCount,
      relationsCount,
      evidenceCount,
    }
  }, null, 2));
}

main().catch(console.error);
