import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../../app.js';
import { InMemoryDatabaseService, setDatabaseService } from '../../../lib/db.js';
import {
  EmbeddingService,
  MockEmbeddingProvider,
} from '../../retrieval/embeddings/embedding.service.js';
import { LLMProviderFactory } from '../../generation/providers/provider.factory.js';
import { MockLLMProvider } from '../../generation/providers/mock.provider.js';
import { generateAccessToken } from '../../auth/auth.security.js';
import { RetrievalService } from '../../retrieval/services/retrieval.service.js';

describe('Persistent Chat History, Continuity & Isolation', () => {
  let app: any;
  let memoryDb: InMemoryDatabaseService;
  let mockLLM: MockLLMProvider;
  let userA: any;
  let userB: any;
  let workspaceA: any;
  let workspaceB: any;
  let tokenA: string;
  let tokenB: string;

  beforeEach(async () => {
    memoryDb = new InMemoryDatabaseService();
    setDatabaseService(memoryDb);

    mockLLM = new MockLLMProvider();
    LLMProviderFactory.setProvider(mockLLM);
    EmbeddingService.setProvider(new MockEmbeddingProvider());

    app = createApp();

    userA = await memoryDb.createUser({
      name: 'Alice',
      email: 'alice@mindvault.local',
      passwordHash: 'hash',
    });
    userB = await memoryDb.createUser({
      name: 'Bob',
      email: 'bob@mindvault.local',
      passwordHash: 'hash',
    });

    const wsA = await memoryDb.createWorkspace({
      name: 'Alice Vault',
      slug: 'alice-vault',
      ownerId: userA.id,
    });
    workspaceA = wsA.workspace;

    const wsB = await memoryDb.createWorkspace({
      name: 'Bob Vault',
      slug: 'bob-vault',
      ownerId: userB.id,
    });
    workspaceB = wsB.workspace;

    tokenA = generateAccessToken({ id: userA.id, email: userA.email, name: userA.name });
    tokenB = generateAccessToken({ id: userB.id, email: userB.email, name: userB.name });

    const doc = await memoryDb.createDocument({
      workspaceId: workspaceA.id,
      uploadedById: userA.id,
      originalName: 'Architecture.md',
      mimeType: 'text/markdown',
      extension: 'md',
      sizeBytes: 256n,
      checksum: 'chk_arch_1',
      storageKey: 'arch.md',
    });

    await memoryDb.updateDocument(doc.id, {
      status: 'COMPLETED',
      chunkCount: 1,
      pageCount: 1,
    });

    await memoryDb.createDocumentChunks([
      {
        id: 'chk_arch_1',
        documentId: doc.id,
        workspaceId: workspaceA.id,
        chunkIndex: 0,
        content: 'MindVault uses PostgreSQL with pgvector for persistent storage.',
        tokenCount: 12,
        pageStart: 1,
        pageEnd: 1,
        embedding: new Array(768).fill(0.1),
      },
    ]);
  });

  it('persists sessions & messages, auto-titles without overwriting manual renames, preserves context across follow-ups, and deletes cleanly', async () => {
    // 1. Create session with default title
    const createRes = await request(app)
      .post('/api/conversations')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-ID', workspaceA.id)
      .send({});

    expect(createRes.status).toBe(201);
    const session1Id = createRes.body.data.id;
    expect(createRes.body.data.title).toBe('New Conversation');

    // 2. Send first message via SSE stream
    const streamSpy = vi.spyOn(mockLLM, 'generateStream');
    const firstStream = await request(app)
      .post(`/api/conversations/${session1Id}/messages/stream`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-ID', workspaceA.id)
      .send({
        content: 'How does MindVault store persistent chat history?',
        provider: 'mock',
        retrieval: { mode: 'hybrid', topK: 5 },
      });

    expect(firstStream.status).toBe(200);
    expect(firstStream.text).toContain('event: done');

    // 3. Verify auto-title + persisted messages array
    const listAfterFirst = await request(app)
      .get('/api/conversations?limit=50&status=ACTIVE')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-ID', workspaceA.id);

    expect(listAfterFirst.status).toBe(200);
    expect(Array.isArray(listAfterFirst.body.data)).toBe(true);
    expect(listAfterFirst.body.data).toHaveLength(1);
    expect(listAfterFirst.body.data[0].title).toBe(
      'How does MindVault store persistent chat',
    );

    const msgsAfterFirst = await request(app)
      .get(`/api/conversations/${session1Id}/messages?limit=100`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-ID', workspaceA.id);

    expect(msgsAfterFirst.status).toBe(200);
    expect(Array.isArray(msgsAfterFirst.body.data)).toBe(true);
    expect(msgsAfterFirst.body.data).toHaveLength(2);
    expect(msgsAfterFirst.body.data[0].role).toBe('USER');
    expect(msgsAfterFirst.body.data[1].role).toBe('ASSISTANT');
    expect(msgsAfterFirst.body.data[1].status).toBe('COMPLETED');
    expect(msgsAfterFirst.body.data[1].citations).toHaveLength(1);

    // 4. Manually rename conversation and ensure follow-up does NOT overwrite it
    const renameRes = await request(app)
      .patch(`/api/conversations/${session1Id}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-ID', workspaceA.id)
      .send({ title: 'Storage Architecture Notes' });

    expect(renameRes.status).toBe(200);
    expect(renameRes.body.data.title).toBe('Storage Architecture Notes');

    // 5. Continue conversation with follow-up and verify prior context is passed to LLM
    const followUp = await request(app)
      .post(`/api/conversations/${session1Id}/messages/stream`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-ID', workspaceA.id)
      .send({
        content: 'Does it also use pgvector?',
        provider: 'mock',
        retrieval: { mode: 'hybrid', topK: 5 },
      });

    expect(followUp.status).toBe(200);
    const secondPrompt = streamSpy.mock.calls[1]?.[0] || '';
    expect(secondPrompt).toContain('How does MindVault store persistent chat history?');

    const sessionAfterFollowUp = await request(app)
      .get(`/api/conversations/${session1Id}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-ID', workspaceA.id);
    expect(sessionAfterFollowUp.body.data.title).toBe('Storage Architecture Notes');

    // 6. Create second conversation and verify isolation + ordering
    const createRes2 = await request(app)
      .post('/api/conversations')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-ID', workspaceA.id)
      .send({ title: 'Second Chat' });
    const session2Id = createRes2.body.data.id;

    const msgsSession2 = await request(app)
      .get(`/api/conversations/${session2Id}/messages`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-ID', workspaceA.id);
    expect(msgsSession2.body.data).toEqual([]);

    // 7. Delete first conversation and verify it stays deleted
    const delRes = await request(app)
      .delete(`/api/conversations/${session1Id}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-ID', workspaceA.id);
    expect(delRes.status).toBe(200);

    const listAfterDelete = await request(app)
      .get('/api/conversations?limit=50&status=ACTIVE')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-ID', workspaceA.id);
    expect(listAfterDelete.body.data.map((s: any) => s.id)).toEqual([session2Id]);

    const getDeletedMsgs = await request(app)
      .get(`/api/conversations/${session1Id}/messages`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-ID', workspaceA.id);
    expect(getDeletedMsgs.status).toBe(404);
  });

  it('enforces authentication, user ownership, and workspace isolation', async () => {
    const createRes = await request(app)
      .post('/api/conversations')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-ID', workspaceA.id)
      .send({ title: 'Private Chat' });
    const sessionId = createRes.body.data.id;

    // Unauthenticated
    const unauth = await request(app)
      .get('/api/conversations')
      .set('X-Workspace-ID', workspaceA.id);
    expect(unauth.status).toBe(401);

    // Different user / workspace cannot access or delete
    const crossList = await request(app)
      .get('/api/conversations')
      .set('Authorization', `Bearer ${tokenB}`)
      .set('X-Workspace-ID', workspaceB.id);
    expect(crossList.status).toBe(200);
    expect(crossList.body.data).toEqual([]);

    const crossGet = await request(app)
      .get(`/api/conversations/${sessionId}/messages`)
      .set('Authorization', `Bearer ${tokenB}`)
      .set('X-Workspace-ID', workspaceB.id);
    expect(crossGet.status).toBe(404);

    const crossDelete = await request(app)
      .delete(`/api/conversations/${sessionId}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .set('X-Workspace-ID', workspaceB.id);
    expect(crossDelete.status).toBe(404);
  });
});
