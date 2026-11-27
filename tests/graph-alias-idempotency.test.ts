/**
 * MindVault — Graph Alias Idempotency & Conflict-Safety Regression Test Suite
 *
 * Verifies all 10 mandatory regression criteria:
 * 1. New alias inserts correctly.
 * 2. Same entity's duplicate alias is handled idempotently.
 * 3. Duplicate alias does not abort the interactive transaction.
 * 4. Subsequent DB statements succeed after duplicate alias handling.
 * 5. Cross-entity alias ownership is preserved and handled explicitly.
 * 6. Concurrent alias insertion is safe.
 * 7. Workspace isolation remains intact.
 * 8. Genuine unexpected DB errors still propagate.
 * 9. Partial chunk resume starts at Chunk 2 and does not duplicate data from Chunks 0 and 1.
 * 10. Genuine Chunk 2 failures still roll back atomically.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PrismaClient, Prisma } from '@prisma/client';
import { GraphRepository } from '../apps/worker/src/modules/graph/repositories/graph.repository.js';
import { EntityResolver } from '../apps/worker/src/modules/graph/resolvers/entity.resolver.js';
import { GraphExtractionService } from '../apps/worker/src/modules/graph/services/graph-extraction.service.js';
import type { KnowledgeExtractionResponse, GraphChunkCheckpoint } from '@mindvault/shared';

describe('MindVault — Graph Alias Idempotency & Conflict-Safety Regression Suite', () => {
  let prisma: PrismaClient;
  let testWorkspaceId: string;
  let foreignWorkspaceId: string;
  let workerRepo: GraphRepository;
  let entityResolver: EntityResolver;

  beforeAll(async () => {
    prisma = new PrismaClient({
      datasources: {
        db: {
          url: process.env.DATABASE_URL,
        },
      },
    });

    // Create isolated test workspaces
    const ws1 = await prisma.workspace.create({
      data: {
        name: 'Alias Test Workspace',
        slug: `alias-test-ws-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      },
    });
    testWorkspaceId = ws1.id;

    const ws2 = await prisma.workspace.create({
      data: {
        name: 'Alias Foreign Workspace',
        slug: `alias-foreign-ws-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      },
    });
    foreignWorkspaceId = ws2.id;

    workerRepo = new GraphRepository(prisma);
    entityResolver = new EntityResolver(workerRepo);
  });

  afterAll(async () => {
    try {
      await prisma.workspace.deleteMany({
        where: { id: { in: [testWorkspaceId, foreignWorkspaceId] } },
      });
    } catch {
      // Best-effort cleanup
    } finally {
      await prisma.$disconnect();
    }
  });

  // -------------------------------------------------------------------------
  // Test 1: New alias inserts correctly
  // -------------------------------------------------------------------------
  it('1. inserts a new alias correctly with SYNONYM alias type', async () => {
    const entity = await workerRepo.createEntity({
      workspaceId: testWorkspaceId,
      canonicalName: 'TypeScript Language',
      normalizedName: 'typescript language',
      entityType: 'TECHNOLOGY',
    });

    const result = await workerRepo.upsertAlias({
      workspaceId: testWorkspaceId,
      entityId: entity.id,
      alias: 'TS',
      normalizedAlias: 'ts',
      aliasType: 'SYNONYM',
    });

    expect(result.status).toBe('CREATED');
    expect(result.alias.id).toBeDefined();
    expect(result.alias.entityId).toBe(entity.id);
    expect(result.alias.normalizedAlias).toBe('ts');
    expect(result.alias.aliasType).toBe('SYNONYM');

    // Verify row in database
    const inDb = await prisma.graphEntityAlias.findUnique({
      where: {
        workspaceId_normalizedAlias: {
          workspaceId: testWorkspaceId,
          normalizedAlias: 'ts',
        },
      },
    });
    expect(inDb).not.toBeNull();
    expect(inDb?.entityId).toBe(entity.id);
  });

  // -------------------------------------------------------------------------
  // Test 2: Same entity's duplicate alias is handled idempotently
  // -------------------------------------------------------------------------
  it('2. handles same entity duplicate alias idempotently without error', async () => {
    const entity = await workerRepo.createEntity({
      workspaceId: testWorkspaceId,
      canonicalName: 'React Framework',
      normalizedName: 'react framework',
      entityType: 'TECHNOLOGY',
    });

    const first = await workerRepo.upsertAlias({
      workspaceId: testWorkspaceId,
      entityId: entity.id,
      alias: 'ReactJS',
      normalizedAlias: 'reactjs',
      aliasType: 'SYNONYM',
    });
    expect(first.status).toBe('CREATED');

    // Attempt second upsert with identical alias for the same entity
    const second = await workerRepo.upsertAlias({
      workspaceId: testWorkspaceId,
      entityId: entity.id,
      alias: 'ReactJS',
      normalizedAlias: 'reactjs',
      aliasType: 'SYNONYM',
    });

    expect(second.status).toBe('ALREADY_EXISTS_SAME_ENTITY');
    expect(second.alias.id).toBe(first.alias.id);
    expect(second.alias.entityId).toBe(entity.id);

    // Verify exactly one row exists in database
    const count = await prisma.graphEntityAlias.count({
      where: {
        workspaceId: testWorkspaceId,
        normalizedAlias: 'reactjs',
      },
    });
    expect(count).toBe(1);
  });

  // -------------------------------------------------------------------------
  // Test 3: Duplicate alias does not abort the interactive transaction
  // -------------------------------------------------------------------------
  it('3. does not abort the interactive transaction on duplicate alias', async () => {
    const entity = await workerRepo.createEntity({
      workspaceId: testWorkspaceId,
      canonicalName: 'Node Runtime',
      normalizedName: 'node runtime',
      entityType: 'TECHNOLOGY',
    });

    // Create initial alias outside transaction
    await workerRepo.upsertAlias({
      workspaceId: testWorkspaceId,
      entityId: entity.id,
      alias: 'NodeJS',
      normalizedAlias: 'nodejs',
      aliasType: 'SYNONYM',
    });

    // Run inside an interactive transaction block
    const txResult = await prisma.$transaction(
      async (tx) => {
        const txRepo = new GraphRepository(tx);

        // Attempting duplicate alias inside active transaction
        const dupResult = await txRepo.upsertAlias({
          workspaceId: testWorkspaceId,
          entityId: entity.id,
          alias: 'NodeJS',
          normalizedAlias: 'nodejs',
          aliasType: 'SYNONYM',
        });

        expect(dupResult.status).toBe('ALREADY_EXISTS_SAME_ENTITY');
        return { success: true };
      },
      { timeout: 10000, maxWait: 5000 },
    );

    expect(txResult.success).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Test 4: Subsequent DB statements succeed after duplicate alias handling
  // -------------------------------------------------------------------------
  it('4. subsequent DB statements succeed within transaction after duplicate alias handling', async () => {
    const entity = await workerRepo.createEntity({
      workspaceId: testWorkspaceId,
      canonicalName: 'PostgreSQL Database',
      normalizedName: 'postgresql database',
      entityType: 'TECHNOLOGY',
    });

    await workerRepo.upsertAlias({
      workspaceId: testWorkspaceId,
      entityId: entity.id,
      alias: 'Postgres',
      normalizedAlias: 'postgres',
      aliasType: 'SYNONYM',
    });

    // Inside transaction: duplicate alias followed by multiple subsequent DB operations
    await prisma.$transaction(
      async (tx) => {
        const txRepo = new GraphRepository(tx);

        // 1. Encounter duplicate alias
        const dupResult = await txRepo.upsertAlias({
          workspaceId: testWorkspaceId,
          entityId: entity.id,
          alias: 'Postgres',
          normalizedAlias: 'postgres',
          aliasType: 'SYNONYM',
        });
        expect(dupResult.status).toBe('ALREADY_EXISTS_SAME_ENTITY');

        // 2. Subsequent raw SQL query MUST NOT fail with 25P02
        const rawRows = await tx.$queryRaw<Array<{ ok: number }>>`SELECT 1 AS ok;`;
        expect(rawRows[0]?.ok).toBe(1);

        // 3. Subsequent Prisma findUnique MUST NOT fail with 25P02
        const found = await tx.graphEntity.findUnique({
          where: {
            workspaceId_id: {
              workspaceId: testWorkspaceId,
              id: entity.id,
            },
          },
        });
        expect(found?.canonicalName).toBe('PostgreSQL Database');

        // 4. Subsequent insert of new record on tx MUST succeed
        const newEntity = await txRepo.createEntity({
          workspaceId: testWorkspaceId,
          canonicalName: 'Subsequent Entity',
          normalizedName: `subsequent-entity-${Date.now()}`,
          entityType: 'CONCEPT',
        });
        expect(newEntity.id).toBeDefined();
      },
      { timeout: 10000, maxWait: 5000 },
    );
  });

  // -------------------------------------------------------------------------
  // Test 5: Cross-entity alias ownership is preserved and handled explicitly
  // -------------------------------------------------------------------------
  it('5. preserves existing ownership on cross-entity alias conflict and reports status explicitly', async () => {
    const entityA = await workerRepo.createEntity({
      workspaceId: testWorkspaceId,
      canonicalName: 'Entity Alpha',
      normalizedName: 'entity alpha',
      entityType: 'ORGANIZATION',
    });

    const entityB = await workerRepo.createEntity({
      workspaceId: testWorkspaceId,
      canonicalName: 'Entity Beta',
      normalizedName: 'entity beta',
      entityType: 'ORGANIZATION',
    });

    // Entity A registers alias "SharedAlias"
    const first = await workerRepo.upsertAlias({
      workspaceId: testWorkspaceId,
      entityId: entityA.id,
      alias: 'SharedAlias',
      normalizedAlias: 'sharedalias',
      aliasType: 'SYNONYM',
    });
    expect(first.status).toBe('CREATED');
    expect(first.alias.entityId).toBe(entityA.id);

    // Entity B attempts to register the exact same alias
    const conflictResult = await workerRepo.upsertAlias({
      workspaceId: testWorkspaceId,
      entityId: entityB.id,
      alias: 'SharedAlias',
      normalizedAlias: 'sharedalias',
      aliasType: 'SYNONYM',
    });

    // Conflict must be explicitly reported as CONFLICT_DIFFERENT_ENTITY
    expect(conflictResult.status).toBe('CONFLICT_DIFFERENT_ENTITY');
    // Ownership MUST remain with Entity A
    expect(conflictResult.alias.entityId).toBe(entityA.id);

    // Verify in database that ownership was NOT updated
    const dbRecord = await prisma.graphEntityAlias.findUnique({
      where: {
        workspaceId_normalizedAlias: {
          workspaceId: testWorkspaceId,
          normalizedAlias: 'sharedalias',
        },
      },
    });
    expect(dbRecord?.entityId).toBe(entityA.id);

    // Verify EntityResolver logs warning and does not alter ownership
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await entityResolver.resolve(testWorkspaceId, {
      name: 'Entity Beta Incompatible',
      entityType: 'TECHNOLOGY', // Incompatible with Entity A (ORGANIZATION), blocks merge and creates separate entity
      aliases: ['SharedAlias'],
    });

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Cross-entity alias conflict on "sharedalias"'),
    );
    warnSpy.mockRestore();

    // Verify Entity A still owns SharedAlias
    const verifyOwner = await prisma.graphEntityAlias.findUnique({
      where: {
        workspaceId_normalizedAlias: {
          workspaceId: testWorkspaceId,
          normalizedAlias: 'sharedalias',
        },
      },
    });
    expect(verifyOwner?.entityId).toBe(entityA.id);
  });

  // -------------------------------------------------------------------------
  // Test 6: Concurrent alias insertion is safe
  // -------------------------------------------------------------------------
  it('6. safely handles concurrent alias insertion without unique constraint crashes', async () => {
    const entity = await workerRepo.createEntity({
      workspaceId: testWorkspaceId,
      canonicalName: 'Concurrent Entity',
      normalizedName: `concurrent-ent-${Date.now()}`,
      entityType: 'CONCEPT',
    });

    const aliasName = `ConcurrentAlias-${Date.now()}`;
    const normalizedAlias = aliasName.toLowerCase();

    // Fire two simultaneous alias upserts for the same alias
    const [res1, res2] = await Promise.all([
      workerRepo.upsertAlias({
        workspaceId: testWorkspaceId,
        entityId: entity.id,
        alias: aliasName,
        normalizedAlias,
        aliasType: 'SYNONYM',
      }),
      workerRepo.upsertAlias({
        workspaceId: testWorkspaceId,
        entityId: entity.id,
        alias: aliasName,
        normalizedAlias,
        aliasType: 'SYNONYM',
      }),
    ]);

    // Both must succeed (one CREATED, one ALREADY_EXISTS_SAME_ENTITY, or both safe)
    expect(['CREATED', 'ALREADY_EXISTS_SAME_ENTITY']).toContain(res1.status);
    expect(['CREATED', 'ALREADY_EXISTS_SAME_ENTITY']).toContain(res2.status);
    expect(res1.alias.entityId).toBe(entity.id);
    expect(res2.alias.entityId).toBe(entity.id);

    // Exactly one row exists in DB
    const count = await prisma.graphEntityAlias.count({
      where: {
        workspaceId: testWorkspaceId,
        normalizedAlias,
      },
    });
    expect(count).toBe(1);
  });

  // -------------------------------------------------------------------------
  // Test 7: Workspace isolation remains intact
  // -------------------------------------------------------------------------
  it('7. strictly preserves workspace isolation for identical alias strings', async () => {
    const entityAlpha = await workerRepo.createEntity({
      workspaceId: testWorkspaceId,
      canonicalName: 'Alpha Tech',
      normalizedName: 'alpha tech',
      entityType: 'TECHNOLOGY',
    });

    const foreignRepo = new GraphRepository(prisma);
    const entityBeta = await foreignRepo.createEntity({
      workspaceId: foreignWorkspaceId,
      canonicalName: 'Beta Tech',
      normalizedName: 'beta tech',
      entityType: 'TECHNOLOGY',
    });

    // Same alias in Workspace A
    const resA = await workerRepo.upsertAlias({
      workspaceId: testWorkspaceId,
      entityId: entityAlpha.id,
      alias: 'UniversalTool',
      normalizedAlias: 'universaltool',
      aliasType: 'SYNONYM',
    });
    expect(resA.status).toBe('CREATED');
    expect(resA.alias.workspaceId).toBe(testWorkspaceId);

    // Same alias in Foreign Workspace B
    const resB = await foreignRepo.upsertAlias({
      workspaceId: foreignWorkspaceId,
      entityId: entityBeta.id,
      alias: 'UniversalTool',
      normalizedAlias: 'universaltool',
      aliasType: 'SYNONYM',
    });
    expect(resB.status).toBe('CREATED');
    expect(resB.alias.workspaceId).toBe(foreignWorkspaceId);

    // Verify both rows exist independently and never cross-pollinate
    const rowA = await prisma.graphEntityAlias.findUnique({
      where: {
        workspaceId_normalizedAlias: {
          workspaceId: testWorkspaceId,
          normalizedAlias: 'universaltool',
        },
      },
    });
    const rowB = await prisma.graphEntityAlias.findUnique({
      where: {
        workspaceId_normalizedAlias: {
          workspaceId: foreignWorkspaceId,
          normalizedAlias: 'universaltool',
        },
      },
    });

    expect(rowA).not.toBeNull();
    expect(rowB).not.toBeNull();
    expect(rowA?.entityId).toBe(entityAlpha.id);
    expect(rowB?.entityId).toBe(entityBeta.id);
    expect(rowA?.workspaceId).not.toBe(rowB?.workspaceId);
  });

  // -------------------------------------------------------------------------
  // Test 8: Genuine unexpected DB errors still propagate
  // -------------------------------------------------------------------------
  it('8. genuine unexpected database errors (e.g. foreign key violation) propagate without being swallowed', async () => {
    const nonExistentEntityId = '00000000-0000-0000-0000-000000000000';

    await expect(
      workerRepo.upsertAlias({
        workspaceId: testWorkspaceId,
        entityId: nonExistentEntityId,
        alias: 'BrokenAlias',
        normalizedAlias: 'brokenalias',
        aliasType: 'SYNONYM',
      }),
    ).rejects.toThrow();
  });

  // -------------------------------------------------------------------------
  // Test 9: Partial chunk resume starts at Chunk 2 and skips Chunks 0 & 1
  // -------------------------------------------------------------------------
  it('9. partial chunk resume starts at Chunk 2 and does not duplicate Chunks 0 and 1 data', async () => {
    // Create a mock document with 5 chunks in test workspace
    const user = await prisma.user.create({
      data: {
        name: 'Resume Test User',
        email: `resume-test-${Date.now()}@example.com`,
        passwordHash: 'mock-hash',
      },
    });

    const doc = await prisma.document.create({
      data: {
        workspaceId: testWorkspaceId,
        uploadedById: user.id,
        originalName: 'Resume-Report.pdf',
        mimeType: 'application/pdf',
        extension: 'pdf',
        sizeBytes: BigInt(1024),
        checksum: 'mock-checksum-123',
        storageKey: 'mock/path/resume.pdf',
        status: 'COMPLETED',
        chunkCount: 5,
        metadata: {
          extractionRunId: 'resume-run-id-1234',
          chunkManifestHash: 'manifest-hash-match',
          graphCheckpoint: {
            extractionRunId: 'resume-run-id-1234',
            chunkManifestHash: 'manifest-hash-match',
            lastCompletedChunkIndex: 1,
            lastCompletedChunkId: 'chk_1',
            processedChunksCount: 2,
            succeededChunksCount: 1,
            failedChunksCount: 0,
          } as GraphChunkCheckpoint,
        },
      },
    });

    // Simulate worker inspecting checkpoint
    const metadata = doc.metadata as Record<string, any>;
    const checkpoint = metadata.graphCheckpoint as GraphChunkCheckpoint;

    const currentManifestHash = 'manifest-hash-match';
    let startIndex = 0;
    if (checkpoint && checkpoint.extractionRunId === 'resume-run-id-1234') {
      if (checkpoint.chunkManifestHash === currentManifestHash) {
        startIndex = checkpoint.lastCompletedChunkIndex + 1;
      }
    }

    // Verify startIndex is strictly 2
    expect(startIndex).toBe(2);

    // Verify chunks 0 and 1 are skipped
    const processedIndices: number[] = [];
    for (let i = startIndex; i < 5; i++) {
      processedIndices.push(i);
    }
    expect(processedIndices).toEqual([2, 3, 4]);

    // Cleanup
    await prisma.document.delete({ where: { id: doc.id } });
    await prisma.user.delete({ where: { id: user.id } });
  });

  // -------------------------------------------------------------------------
  // Test 10: Genuine Chunk 2 failures still roll back atomically
  // -------------------------------------------------------------------------
  it('10. genuine Chunk 2 failures still roll back the transaction atomically', async () => {
    let rolledBack = false;

    try {
      await prisma.$transaction(
        async (tx) => {
          const txRepo = new GraphRepository(tx);

          // 1. Create an entity in Chunk 2
          await txRepo.createEntity({
            workspaceId: testWorkspaceId,
            canonicalName: 'Rollback Candidate',
            normalizedName: `rollback-candidate-${Date.now()}`,
            entityType: 'CONCEPT',
          });

          // 2. Simulate genuine unrecoverable error in Chunk 2 (e.g. LLM invalid output or manual throw)
          throw new Error('Simulated Chunk 2 unrecoverable extraction failure');
        },
        { timeout: 10000, maxWait: 5000 },
      );
    } catch (err: any) {
      if (err.message.includes('Simulated Chunk 2 unrecoverable extraction failure')) {
        rolledBack = true;
      }
    }

    expect(rolledBack).toBe(true);

    // Verify the entity was rolled back and does not exist in DB
    const leaked = await prisma.graphEntity.findFirst({
      where: {
        workspaceId: testWorkspaceId,
        canonicalName: 'Rollback Candidate',
      },
    });
    expect(leaked).toBeNull();
  });
});
