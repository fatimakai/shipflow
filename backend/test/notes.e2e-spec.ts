import './support/notes-env';
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApplication } from '../src/app.setup';
import { TokenService } from '../src/auth/token.service';
import { EnvironmentVariables } from '../src/config/env.validation';
import { PrismaService } from '../src/database/prisma.service';
import { MembershipRole } from '../src/generated/prisma/enums';
import {
  createMember,
  createWorkspace,
  removeWorkspaces,
  type TestMember,
} from './support/workspace';

interface NoteBody {
  id: string;
  title: string;
  body: string;
  canEdit: boolean;
  indexStatus: string;
  author: { id: string } | null;
}

describe('Workspace notes (e2e, standard profile, AI off)', () => {
  const marker = randomUUID();
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let owner: TestMember;
  let admin: TestMember;
  let member: TestMember;
  let viewer: TestMember;
  let outsider: TestMember;
  let organizationId: string;
  let outsiderOrganizationId: string;
  let limitOrganizationId: string;

  const http = () => request(app.getHttpServer());
  const notesPath = (id = organizationId) =>
    `/api/v1/organizations/${id}/notes`;
  const create = (
    user: TestMember,
    title: string,
    body = 'Body text',
    id = organizationId,
  ) =>
    http()
      .post(notesPath(id))
      .auth(user.token, { type: 'bearer' })
      .send({ title, body });
  const as = (user: TestMember) => ({
    get: (path: string) =>
      http().get(path).auth(user.token, { type: 'bearer' }),
    patch: (path: string) =>
      http().patch(path).auth(user.token, { type: 'bearer' }),
    delete: (path: string) =>
      http().delete(path).auth(user.token, { type: 'bearer' }),
  });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication({ rawBody: true });
    configureApplication(
      app,
      app.get(ConfigService<EnvironmentVariables, true>),
    );
    await app.init();
    prisma = app.get(PrismaService);
    const tokens = app.get(TokenService);

    [owner, admin, member, viewer, outsider] = await Promise.all(
      ['owner', 'admin', 'member', 'viewer', 'outsider'].map((name) =>
        createMember(prisma, tokens, `notes-${name}-${marker}@example.test`),
      ),
    );
    organizationId = await createWorkspace(prisma, `notes-${marker}`, owner, [
      [admin, MembershipRole.ADMIN],
      [member, MembershipRole.MEMBER],
      [viewer, MembershipRole.VIEWER],
    ]);
    outsiderOrganizationId = await createWorkspace(
      prisma,
      `notes-other-${marker}`,
      outsider,
    );
    limitOrganizationId = await createWorkspace(
      prisma,
      `notes-limit-${marker}`,
      owner,
    );
  });

  afterAll(async () => {
    await removeWorkspaces(
      prisma,
      [organizationId, outsiderOrganizationId, limitOrganizationId],
      [owner, admin, member, viewer, outsider],
    );
    await app.close();
  });

  it('applies the role matrix to reads and writes, and audits them', async () => {
    const own = (await create(member, 'Member note').expect(201))
      .body as NoteBody;
    const admins = (await create(admin, 'Admin note').expect(201))
      .body as NoteBody;
    expect(own).toMatchObject({
      title: 'Member note',
      canEdit: true,
      indexStatus: 'not_indexed',
      author: { id: member.id },
    });

    // Viewers read but never write.
    await as(viewer)
      .get(notesPath())
      .expect(200)
      .expect(({ body }: { body: { items: NoteBody[] } }) => {
        expect(body.items).toHaveLength(2);
        expect(body.items.every((note) => !note.canEdit)).toBe(true);
      });
    await as(viewer).get(`${notesPath()}/${own.id}`).expect(200);
    await create(viewer, 'Nope').expect(403);
    await as(viewer)
      .patch(`${notesPath()}/${own.id}`)
      .send({ title: 'Nope' })
      .expect(403);
    await as(viewer).delete(`${notesPath()}/${own.id}`).expect(403);

    // Members change their own notes only.
    await as(member)
      .patch(`${notesPath()}/${admins.id}`)
      .send({ title: 'Nope' })
      .expect(403);
    await as(member).delete(`${notesPath()}/${admins.id}`).expect(403);
    // With indexing off there is nothing to run again.
    await http()
      .post(`${notesPath()}/${own.id}/reindex`)
      .auth(member.token, { type: 'bearer' })
      .expect(503);
    await as(member)
      .patch(`${notesPath()}/${own.id}`)
      .send({ body: 'Edited by its author' })
      .expect(200);

    // Admins and Owners manage any note.
    await as(admin)
      .patch(`${notesPath()}/${own.id}`)
      .send({ title: 'Edited by an admin' })
      .expect(200);
    await as(owner).delete(`${notesPath()}/${own.id}`).expect(200);
    await as(owner).get(`${notesPath()}/${own.id}`).expect(404);
    await as(admin).delete(`${notesPath()}/${admins.id}`).expect(200);

    // The ingest job went with the note.
    await expect(
      prisma.noteIngestJob.count({ where: { organizationId } }),
    ).resolves.toBe(0);

    const events = await prisma.auditLog.findMany({
      where: { organizationId, targetId: own.id },
      select: { eventType: true, outcome: true },
    });
    expect(new Set(events.map((event) => event.eventType))).toEqual(
      new Set(['note.created', 'note.updated', 'note.deleted']),
    );
  });

  it('answers 404 to non-members and hides notes of other organizations', async () => {
    const note = (await create(owner, 'Private plan').expect(201))
      .body as NoteBody;

    await as(outsider).get(notesPath()).expect(404);
    await as(outsider).get(`${notesPath()}/status`).expect(404);
    await as(outsider).get(`${notesPath()}/${note.id}`).expect(404);
    await create(outsider, 'Intrusion').expect(404);
    // A real note id under the caller's own organization is still not theirs.
    const elsewhere = `${notesPath(outsiderOrganizationId)}/${note.id}`;
    await as(outsider).get(elsewhere).expect(404);
    await as(outsider).patch(elsewhere).send({ title: 'x' }).expect(404);
    await as(outsider).delete(elsewhere).expect(404);
    await http().get(notesPath()).expect(401);

    await as(owner).delete(`${notesPath()}/${note.id}`).expect(200);
  });

  it('rejects empty, oversized and unstorable input', async () => {
    await create(owner, '   ').expect(400);
    await create(owner, 'Title', '  ').expect(400);
    await create(owner, 'x'.repeat(201)).expect(400);
    await create(owner, 'Title', 'x'.repeat(20001)).expect(400);
    await create(owner, 'Title', 'null\u0000byte').expect(400);
    await http()
      .post(notesPath())
      .auth(owner.token, { type: 'bearer' })
      .send({ title: 'Title', body: 'Body', organizationId: randomUUID() })
      .expect(400);
    // Length is counted in characters, not UTF-16 units.
    const emoji = (await create(owner, '🚀'.repeat(200)).expect(201))
      .body as NoteBody;
    await as(owner).patch(`${notesPath()}/${emoji.id}`).send({}).expect(400);
    await as(owner)
      .patch(`${notesPath()}/${emoji.id}`)
      .send({ title: null })
      .expect(400);
    await as(owner).delete(`${notesPath()}/${emoji.id}`).expect(200);
  });

  it('limits the number of notes per organization', async () => {
    // Sent together: the lock must not let a fifth note slip through.
    const responses = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((number) =>
        create(owner, `Note ${number}`, 'Body', limitOrganizationId),
      ),
    );
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses).toEqual([201, 201, 201, 201, 409, 409]);

    const refused = responses.find((response) => response.status === 409);
    expect((refused?.body as { message: string }).message).toContain(
      'limit of 4 notes',
    );
    await as(owner)
      .get(`${notesPath(limitOrganizationId)}/status`)
      .expect(200)
      .expect(({ body }: { body: unknown }) => {
        expect(body).toMatchObject({
          noteCount: 4,
          maxNotes: 4,
          maxTotalBodyChars: 40000,
          indexingEnabled: false,
        });
      });
    await prisma.note.deleteMany({
      where: { organizationId: limitOrganizationId },
    });
  });

  it('limits the total size of an organization’s notes', async () => {
    const first = (
      await create(
        owner,
        'Big one',
        'a'.repeat(20000),
        limitOrganizationId,
      ).expect(201)
    ).body as NoteBody;
    await create(
      owner,
      'Big two',
      'b'.repeat(19990),
      limitOrganizationId,
    ).expect(201);

    await create(owner, 'Too much', 'c'.repeat(11), limitOrganizationId)
      .expect(409)
      .expect(({ body }: { body: { message: string } }) => {
        expect(body.message).toContain('40000 characters in total');
      });
    const small = (
      await create(owner, 'Fits', 'd'.repeat(10), limitOrganizationId).expect(
        201,
      )
    ).body as NoteBody;

    // Growing past the limit is refused; shrinking is always allowed.
    const path = notesPath(limitOrganizationId);
    await as(owner)
      .patch(`${path}/${small.id}`)
      .send({ body: 'd'.repeat(11) })
      .expect(409);
    await as(owner)
      .patch(`${path}/${first.id}`)
      .send({ body: 'shorter' })
      .expect(200);
  });

  it('refuses a chunk filed under a different organization than its note', async () => {
    const note = (await create(owner, 'Anchor').expect(201)).body as NoteBody;
    const vector = `[${Array.from({ length: 768 }, () => 0.1).join(',')}]`;
    const insert = (chunkOrganizationId: string) => prisma.$executeRaw`
      INSERT INTO "note_chunks" ("organization_id", "note_id", "chunk_index",
        "content", "embedding", "embedding_model", "content_hash")
      VALUES (${chunkOrganizationId}::uuid, ${note.id}::uuid, 0, 'text',
        ${vector}::vector, 'test', ${'0'.repeat(64)})`;

    await expect(insert(outsiderOrganizationId)).rejects.toThrow();
    await expect(insert(organizationId)).resolves.toBe(1);
    await as(owner).delete(`${notesPath()}/${note.id}`).expect(200);
    await expect(
      prisma.noteChunk.count({ where: { organizationId } }),
    ).resolves.toBe(0);
  });
});
