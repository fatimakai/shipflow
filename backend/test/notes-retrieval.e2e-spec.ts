import './support/notes-indexing-env';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import request from 'supertest';
import { App } from 'supertest/types';
import { TokenService } from '../src/auth/token.service';
import { PrismaService } from '../src/database/prisma.service';
import { AiUsageFeature } from '../src/generated/prisma/enums';
import { NoteIngestService } from '../src/notes/note-ingest.service';
import { NoteRetrievalService } from '../src/notes/note-retrieval.service';
import { FakeEmbedder } from './support/fake-embedder';
import { startNotesApp } from './support/notes-app';
import {
  createMember,
  createWorkspace,
  removeWorkspaces,
  type TestMember,
} from './support/workspace';

const QUESTION = 'When is the production deployment window?';
const SHARED_TEXT = 'The production deployment window is Tuesday morning.';

describe('Note retrieval and tenant isolation (e2e, fake embedder)', () => {
  const marker = randomUUID();
  const embedder = new FakeEmbedder();
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ingest: NoteIngestService;
  let retrieval: NoteRetrievalService;
  let alice: TestMember;
  let bob: TestMember;
  let alpha: string;
  let beta: string;

  const path = (organizationId: string) =>
    `/api/v1/organizations/${organizationId}/notes`;
  const create = async (
    user: TestMember,
    organizationId: string,
    title: string,
    body: string,
  ) => {
    const response = await request(app.getHttpServer())
      .post(path(organizationId))
      .auth(user.token, { type: 'bearer' })
      .send({ title, body })
      .expect(201);
    await ingest.whenIdle();
    return (response.body as { id: string }).id;
  };
  const search = (organizationId: string, question = QUESTION) =>
    retrieval.search({ organizationId, userId: alice.id, question });
  const found = async (organizationId: string, question = QUESTION) =>
    (await search(organizationId, question)).map((source) => source.noteId);

  beforeAll(async () => {
    app = await startNotesApp(embedder);
    prisma = app.get(PrismaService);
    ingest = app.get(NoteIngestService);
    retrieval = app.get(NoteRetrievalService);
    const tokens = app.get(TokenService);
    [alice, bob] = await Promise.all(
      ['alice', 'bob'].map((name) =>
        createMember(prisma, tokens, `search-${name}-${marker}@example.test`),
      ),
    );
    alpha = await createWorkspace(prisma, `alpha-${marker}`, alice);
    beta = await createWorkspace(prisma, `beta-${marker}`, bob);
  });

  beforeEach(async () => {
    await prisma.note.deleteMany({
      where: { organizationId: { in: [alpha, beta] } },
    });
    embedder.reset();
  });

  afterAll(async () => {
    await removeWorkspaces(prisma, [alpha, beta], [alice, bob]);
    await app.close();
  });

  it('never returns another organization’s chunks, even for identical text', async () => {
    const ours = await create(alice, alpha, 'Deploys', SHARED_TEXT);
    const theirs = await create(bob, beta, 'Deploys', SHARED_TEXT);
    const secret = await create(
      bob,
      beta,
      'Beta only',
      'Production deployment window password is kept by Bob.',
    );

    expect(await found(alpha)).toEqual([ours]);
    expect((await found(beta)).sort()).toEqual([theirs, secret].sort());
    expect(await found(randomUUID())).toEqual([]);
    // An organization with no notes gets nothing, not someone else's.
    await prisma.note.deleteMany({ where: { organizationId: alpha } });
    expect(await found(alpha)).toEqual([]);
  });

  it('returns the best passages grouped by note, five at most', async () => {
    const match = await create(alice, alpha, 'Deploys', SHARED_TEXT);
    for (let number = 0; number < 6; number += 1) {
      await create(alice, alpha, `Other ${number}`, `Lunch menu ${number}.`);
    }

    const sources = await search(alpha);

    expect(sources[0]).toEqual({
      noteId: match,
      title: 'Deploys',
      passages: [SHARED_TEXT],
    });
    expect(sources.flatMap((source) => source.passages)).toHaveLength(5);
  });

  it('stops returning deleted notes and the old text of edited ones', async () => {
    const kept = await create(alice, alpha, 'Edited', SHARED_TEXT);
    const gone = await create(alice, alpha, 'Deleted', SHARED_TEXT);
    const as = () => request(app.getHttpServer());

    await as()
      .delete(`${path(alpha)}/${gone}`)
      .auth(alice.token, { type: 'bearer' })
      .expect(200);
    expect(await found(alpha)).toEqual([kept]);

    // Before the new text is indexed, the old one is already gone.
    const held = embedder.holdNext();
    await as()
      .patch(`${path(alpha)}/${kept}`)
      .auth(alice.token, { type: 'bearer' })
      .send({ body: 'Releases now happen on Friday afternoon.' })
      .expect(200);
    await held.started;
    expect(await found(alpha)).toEqual([]);
    held.release();
    await ingest.whenIdle();

    const [source] = await search(alpha);
    expect(source.passages).toEqual([
      'Releases now happen on Friday afternoon.',
    ]);
  });

  it('ignores chunks that are stale or from another embedding model', async () => {
    const stale = await create(alice, alpha, 'Stale', SHARED_TEXT);
    const otherModel = await create(alice, alpha, 'Old model', SHARED_TEXT);
    await prisma.noteChunk.updateMany({
      where: { noteId: stale },
      data: { contentHash: '0'.repeat(64) },
    });
    await prisma.noteChunk.updateMany({
      where: { noteId: otherModel },
      data: { embeddingModel: 'retired-model' },
    });

    expect(await found(alpha)).toEqual([]);
    await request(app.getHttpServer())
      .get(`${path(alpha)}/${otherModel}`)
      .auth(alice.token, { type: 'bearer' })
      .expect(200)
      .expect(({ body }: { body: unknown }) => {
        expect(body).toMatchObject({ indexStatus: 'not_indexed' });
      });
  });

  it('hides the notes of a deleted organization', async () => {
    await create(alice, alpha, 'Deploys', SHARED_TEXT);
    await prisma.organization.update({
      where: { id: alpha },
      data: { deletedAt: new Date() },
    });

    expect(await found(alpha)).toEqual([]);
    await prisma.organization.update({
      where: { id: alpha },
      data: { deletedAt: null },
    });
    expect(await found(alpha)).toHaveLength(1);
  });

  it('applies the minimum similarity only when one is set', async () => {
    const match = await create(alice, alpha, 'Deploys', SHARED_TEXT);
    const unrelated = await create(alice, alpha, 'Menu', 'Soup on Fridays.');
    expect(await found(alpha)).toEqual([match, unrelated]);

    const config = app.get(ConfigService);
    const get = config.get.bind(config);
    const spy = jest
      .spyOn(config, 'get')
      .mockImplementation((key: string) =>
        key === 'AI_RETRIEVAL_MIN_SIMILARITY' ? 0.3 : get(key),
      );
    try {
      expect(await found(alpha)).toEqual([match]);
    } finally {
      spy.mockRestore();
    }
  });

  it('counts the question’s embedding towards the assistant budget', async () => {
    await search(alpha);

    await expect(
      prisma.aiUsage.count({
        where: {
          organizationId: alpha,
          userId: alice.id,
          feature: AiUsageFeature.EMBEDDING_QUERY,
        },
      }),
    ).resolves.toBeGreaterThan(0);
  });
});
