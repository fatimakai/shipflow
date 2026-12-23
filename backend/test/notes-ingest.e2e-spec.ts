import './support/notes-indexing-env';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AiUsageService } from '../src/ai/ai-usage.service';
import { AiProviderError } from '../src/ai/ai.types';
import { TokenService } from '../src/auth/token.service';
import { PrismaService } from '../src/database/prisma.service';
import {
  AiUsageFeature,
  MembershipRole,
  NoteIngestStatus,
} from '../src/generated/prisma/enums';
import { noteContentHash } from '../src/notes/note-content';
import { NoteIngestService } from '../src/notes/note-ingest.service';
import { FakeEmbedder } from './support/fake-embedder';
import { startNotesApp } from './support/notes-app';
import {
  createMember,
  createWorkspace,
  removeWorkspaces,
  type TestMember,
} from './support/workspace';

interface NoteBody {
  id: string;
  body: string;
  indexStatus: string;
}

describe('Note indexing (e2e, fake embedder)', () => {
  const marker = randomUUID();
  const embedder = new FakeEmbedder();
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ingest: NoteIngestService;
  let owner: TestMember;
  let member: TestMember;
  let viewer: TestMember;
  let organizationId: string;
  let budgetOrganizationId: string;

  const http = () => request(app.getHttpServer());
  const path = (id = organizationId) => `/api/v1/organizations/${id}/notes`;
  const create = async (
    title: string,
    body: string,
    user = owner,
    id = organizationId,
  ) => {
    const response = await http()
      .post(path(id))
      .auth(user.token, { type: 'bearer' })
      .send({ title, body })
      .expect(201);
    return response.body as NoteBody;
  };
  const edit = (noteId: string, changes: { title?: string; body?: string }) =>
    http()
      .patch(`${path()}/${noteId}`)
      .auth(owner.token, { type: 'bearer' })
      .send(changes)
      .expect(200);
  const read = async (noteId: string, id = organizationId) =>
    (
      await http()
        .get(`${path(id)}/${noteId}`)
        .auth(owner.token, { type: 'bearer' })
        .expect(200)
    ).body as NoteBody;
  const chunksOf = async (noteId: string) =>
    prisma.noteChunk.findMany({
      where: { noteId },
      orderBy: { chunkIndex: 'asc' },
      select: { content: true, chunkIndex: true, embeddingModel: true },
    });
  const jobOf = (noteId: string) =>
    prisma.noteIngestJob.findUniqueOrThrow({ where: { noteId } });

  beforeAll(async () => {
    app = await startNotesApp(embedder);
    prisma = app.get(PrismaService);
    ingest = app.get(NoteIngestService);
    const tokens = app.get(TokenService);
    [owner, member, viewer] = await Promise.all(
      ['owner', 'member', 'viewer'].map((name) =>
        createMember(prisma, tokens, `ingest-${name}-${marker}@example.test`),
      ),
    );
    organizationId = await createWorkspace(prisma, `ingest-${marker}`, owner, [
      [member, MembershipRole.MEMBER],
      [viewer, MembershipRole.VIEWER],
    ]);
    budgetOrganizationId = await createWorkspace(
      prisma,
      `budget-${marker}`,
      owner,
    );
  });

  beforeEach(async () => {
    await ingest.whenIdle();
    embedder.reset();
  });

  afterAll(async () => {
    await ingest.whenIdle();
    await removeWorkspaces(
      prisma,
      [organizationId, budgetOrganizationId],
      [owner, member, viewer],
    );
    await app.close();
  });

  it('indexes a note after saving it and records the usage', async () => {
    const note = await create('Release day', 'We deploy on Tuesdays.');
    expect(note.indexStatus).toBe('indexing');
    await ingest.whenIdle();

    expect((await read(note.id)).indexStatus).toBe('indexed');
    await expect(chunksOf(note.id)).resolves.toEqual([
      {
        content: 'We deploy on Tuesdays.',
        chunkIndex: 0,
        embeddingModel: 'fake-embedder',
      },
    ]);
    expect(embedder.calls).toEqual([['Release day\n\nWe deploy on Tuesdays.']]);
    await expect(jobOf(note.id)).resolves.toMatchObject({
      status: NoteIngestStatus.SUCCEEDED,
      lastError: null,
    });
    const usage = await prisma.aiUsage.findMany({
      where: { organizationId },
      select: { feature: true, model: true, inputTokens: true, userId: true },
    });
    expect(usage).toEqual([
      {
        feature: AiUsageFeature.EMBEDDING_INGEST,
        model: 'fake-embedder',
        inputTokens: expect.any(Number) as number,
        userId: owner.id,
      },
    ]);
    await http()
      .get(`${path()}/status`)
      .auth(owner.token, { type: 'bearer' })
      .expect(200)
      .expect(({ body }: { body: unknown }) => {
        expect(body).toMatchObject({ indexingEnabled: true });
      });
  });

  it('splits a long note into overlapping chunks, embedded in a batch', async () => {
    const body = Array.from({ length: 700 }, (_v, i) => `word${i}`).join(' ');

    const note = await create('Long one', body);
    await ingest.whenIdle();

    const chunks = await chunksOf(note.id);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.map((chunk) => chunk.chunkIndex)).toEqual(
      chunks.map((_chunk, index) => index),
    );
    expect(chunks[1].content.slice(0, 200)).toBe(chunks[0].content.slice(-200));
    expect(embedder.calls).toHaveLength(1);
    expect(embedder.calls[0]).toHaveLength(chunks.length);
  });

  it('drops old text at once on edit and indexes the new text', async () => {
    const note = await create('Policy', 'The old rule about parking.');
    await ingest.whenIdle();

    const held = embedder.holdNext();
    await edit(note.id, { body: 'The new rule about bicycles.' });
    await held.started;
    // Not yet embedded, and the old text is already gone.
    await expect(chunksOf(note.id)).resolves.toEqual([]);
    expect((await read(note.id)).indexStatus).toBe('indexing');
    held.release();
    await ingest.whenIdle();

    const chunks = await chunksOf(note.id);
    expect(chunks.map((chunk) => chunk.content)).toEqual([
      'The new rule about bicycles.',
    ]);

    embedder.reset();
    await edit(note.id, { body: 'The new rule about bicycles.' });
    await ingest.whenIdle();
    expect(embedder.calls).toEqual([]);
  });

  it('discards a result for text that changed while it was embedded', async () => {
    const held = embedder.holdNext();
    const note = await create('Draft', 'First version.');
    await held.started;

    await edit(note.id, { body: 'Second version.' });
    // Wait for the edit's own indexing, so the stale one finishes last.
    while ((await jobOf(note.id)).status !== NoteIngestStatus.SUCCEEDED) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    held.release();
    await ingest.whenIdle();

    const chunks = await chunksOf(note.id);
    expect(chunks.map((chunk) => chunk.content)).toEqual(['Second version.']);
    await expect(jobOf(note.id)).resolves.toMatchObject({
      status: NoteIngestStatus.SUCCEEDED,
    });
  });

  it.each([
    [
      'the provider fails',
      () =>
        (embedder.failWith = new AiProviderError('InternalServerError', 503)),
      'InternalServerError (503)',
    ],
    [
      'something else throws',
      () => (embedder.failWith = new Error('leaks the Secret sentence')),
      'internal_error',
    ],
    [
      'the vectors have the wrong dimension',
      () => (embedder.dimensions = 512),
      'Embedding has 512 dimensions, expected 768',
    ],
  ])(
    'keeps the note and marks it not indexed when %s',
    async (_case, arrange, reason) => {
      arrange();

      const note = await create('Kept', 'Secret sentence.');
      await ingest.whenIdle();

      await expect(read(note.id)).resolves.toMatchObject({
        body: 'Secret sentence.',
        indexStatus: 'not_indexed',
      });
      await expect(chunksOf(note.id)).resolves.toEqual([]);
      await expect(jobOf(note.id)).resolves.toMatchObject({
        status: NoteIngestStatus.FAILED,
        attempts: 1,
        lastError: reason,
      });
    },
  );

  it('re-indexes on request, for those who may edit the note', async () => {
    embedder.failWith = new AiProviderError('InternalServerError', 503);
    const note = await create('Retry me', 'Text to index.');
    await ingest.whenIdle();
    embedder.reset();
    const reindex = (user: TestMember) =>
      http()
        .post(`${path()}/${note.id}/reindex`)
        .auth(user.token, { type: 'bearer' });

    await reindex(viewer).expect(403);
    await reindex(member).expect(403);
    await reindex(owner)
      .expect(202)
      .expect(({ body }: { body: NoteBody }) => {
        expect(body.indexStatus).toBe('indexing');
      });
    await ingest.whenIdle();

    expect((await read(note.id)).indexStatus).toBe('indexed');
    await expect(chunksOf(note.id)).resolves.toHaveLength(1);
  });

  it('stops at the daily indexing allowance without touching the chat budget', async () => {
    await prisma.aiUsage.create({
      data: {
        organizationId: budgetOrganizationId,
        userId: owner.id,
        feature: AiUsageFeature.EMBEDDING_INGEST,
        model: 'fake-embedder',
        inputTokens: 20000,
        outputTokens: 0,
      },
    });

    const note = await create('Over', 'Budget.', owner, budgetOrganizationId);
    await ingest.whenIdle();

    expect(embedder.calls).toEqual([]);
    await expect(jobOf(note.id)).resolves.toMatchObject({
      status: NoteIngestStatus.FAILED,
      lastError: 'daily_limit_reached',
      // Waiting for tomorrow does not use up a retry.
      attempts: 0,
    });
    await http()
      .post(`${path(budgetOrganizationId)}/${note.id}/reindex`)
      .auth(owner.token, { type: 'bearer' })
      .expect(429);
    await expect(
      app.get(AiUsageService).assertWithinBudget(budgetOrganizationId),
    ).resolves.toBeUndefined();
    await prisma.note.delete({ where: { id: note.id } });
  });

  it('removes the chunks with the note', async () => {
    const note = await create('Short-lived', 'Gone soon.');
    await ingest.whenIdle();

    await http()
      .delete(`${path()}/${note.id}`)
      .auth(owner.token, { type: 'bearer' })
      .expect(200);

    await expect(chunksOf(note.id)).resolves.toEqual([]);
    await expect(
      prisma.noteIngestJob.count({ where: { noteId: note.id } }),
    ).resolves.toBe(0);
  });

  it('picks up unfinished work once when the application starts', async () => {
    const leftBehind = async (status: NoteIngestStatus, attempts: number) => {
      const title = `Left ${status} ${attempts}`;
      const note = await prisma.note.create({
        data: {
          organizationId,
          authorId: owner.id,
          title,
          body: 'Unfinished.',
          contentHash: noteContentHash(title, 'Unfinished.'),
          ingestJob: { create: { status, attempts } },
        },
        select: { id: true },
      });
      return note.id;
    };
    const unfinished = await Promise.all([
      leftBehind(NoteIngestStatus.PENDING, 0),
      leftBehind(NoteIngestStatus.PROCESSING, 1),
      leftBehind(NoteIngestStatus.FAILED, 2),
    ]);
    const givenUp = await leftBehind(NoteIngestStatus.FAILED, 3);

    const restarted = await startNotesApp(embedder);
    try {
      await restarted.get(NoteIngestService).whenIdle();
    } finally {
      await restarted.close();
    }

    for (const noteId of unfinished) {
      await expect(jobOf(noteId)).resolves.toMatchObject({
        status: NoteIngestStatus.SUCCEEDED,
      });
      await expect(chunksOf(noteId)).resolves.toHaveLength(1);
    }
    await expect(jobOf(givenUp)).resolves.toMatchObject({
      status: NoteIngestStatus.FAILED,
      attempts: 3,
    });
    await expect(chunksOf(givenUp)).resolves.toEqual([]);
  });
});
