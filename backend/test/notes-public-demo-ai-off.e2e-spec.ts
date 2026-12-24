import './support/public-demo-env';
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

describe('Workspace notes (e2e, public demo, AI off)', () => {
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
      `demo-notes-off-${marker}@example.test`,
    );
    organizationId = await createWorkspace(prisma, `off-${marker}`, owner);
  });

  afterAll(async () => {
    await removeWorkspaces(prisma, [organizationId], [owner]);
    await app.close();
  });

  it('has no notes routes, even for an owner', async () => {
    const base = `/api/v1/organizations/${organizationId}/notes`;
    const id = randomUUID();
    const server = app.getHttpServer();
    const calls = [
      () => request(server).get(base),
      () => request(server).get(`${base}/status`),
      () => request(server).get(`${base}/${id}`),
      () => request(server).post(base).send({ title: 'a', body: 'b' }),
      () => request(server).patch(`${base}/${id}`).send({ title: 'a' }),
      () => request(server).delete(`${base}/${id}`),
    ];

    for (const call of calls) {
      await call().auth(owner.token, { type: 'bearer' }).expect(404);
    }
    await request(server).get(base).expect(404);
    await expect(
      prisma.note.count({ where: { organizationId } }),
    ).resolves.toBe(0);
  });
});
