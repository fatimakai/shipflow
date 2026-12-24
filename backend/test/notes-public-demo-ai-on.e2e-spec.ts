import './support/public-demo-ai-on-env';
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
import {
  createMember,
  createWorkspace,
  removeWorkspaces,
  type TestMember,
} from './support/workspace';

describe('Workspace notes (e2e, public demo, AI on)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let owner: TestMember;
  let organizationId: string;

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
    const marker = randomUUID();
    owner = await createMember(
      prisma,
      app.get(TokenService),
      `demo-notes-on-${marker}@example.test`,
    );
    organizationId = await createWorkspace(prisma, `on-${marker}`, owner);
  });

  afterAll(async () => {
    await removeWorkspaces(prisma, [organizationId], [owner]);
    await app.close();
  });

  it('serves notes to members and refuses the guest every notes route', async () => {
    const base = `/api/v1/organizations/${organizationId}/notes`;
    const server = app.getHttpServer();

    await request(server)
      .post(base)
      .auth(owner.token, { type: 'bearer' })
      .send({ title: 'Demo note', body: 'Body' })
      .expect(201);
    await request(server)
      .get(base)
      .auth(owner.token, { type: 'bearer' })
      .expect(200);

    const session = await request(server)
      .post('/api/v1/auth/guest')
      .expect(200);
    const { accessToken } = session.body as { accessToken: string };
    const demo = await prisma.organization.findFirstOrThrow({
      where: { slug: 'demo-workspace' },
      select: { id: true },
    });
    // Both the guest's own organization and someone else's.
    for (const id of [demo.id, organizationId]) {
      const path = `/api/v1/organizations/${id}/notes`;
      const noteId = randomUUID();
      const calls = [
        () => request(server).get(path),
        () => request(server).get(`${path}/status`),
        () => request(server).get(`${path}/${noteId}`),
        () => request(server).post(path).send({ title: 'a', body: 'b' }),
        () => request(server).patch(`${path}/${noteId}`).send({ title: 'a' }),
        () => request(server).delete(`${path}/${noteId}`),
      ];
      for (const call of calls) {
        await call().auth(accessToken, { type: 'bearer' }).expect(403);
      }
    }
  });
});
