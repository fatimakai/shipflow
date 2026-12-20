import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AI_PROVIDER } from '../src/ai/ai.constants';
import {
  AiProviderError,
  type AiJsonResult,
  type AiStreamEvent,
} from '../src/ai/ai.types';
import { AppModule } from '../src/app.module';
import { configureApplication } from '../src/app.setup';
import { TokenService } from '../src/auth/token.service';
import { EnvironmentVariables } from '../src/config/env.validation';
import { PrismaService } from '../src/database/prisma.service';
import {
  AiMessageRole,
  AiMessageStatus,
  AiUsageFeature,
  AuditSeverity,
  MembershipRole,
} from '../src/generated/prisma/enums';

// A fake provider: these tests never reach the network or a real API key.
const provider = {
  streamText: jest.fn<AsyncIterable<AiStreamEvent>, []>(),
  generateJson: jest.fn<Promise<AiJsonResult>, []>(),
};

const validSummary = {
  headline: 'Quiet week',
  highlights: ['A few sign-ins'],
  risks: [],
};

describe('AI assistant (e2e, provider mocked)', () => {
  const marker = randomUUID();
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let owner: { id: string; email: string };
  let member: { id: string; email: string };
  let viewer: { id: string; email: string };
  let outsider: { id: string; email: string };
  let organizationId: string;
  let budgetOrganizationId: string;
  let ownerToken: string;
  let memberToken: string;
  let viewerToken: string;
  let outsiderToken: string;
  let dailyLimit: number;

  const chatPath = (id = organizationId) =>
    `/api/v1/organizations/${id}/ai/chat`;
  const summaryPath = (id = organizationId) =>
    `/api/v1/organizations/${id}/ai/activity-summary`;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(AI_PROVIDER)
      .useValue(provider)
      .compile();
    app = moduleFixture.createNestApplication({ rawBody: true });
    const config = app.get(ConfigService<EnvironmentVariables, true>);
    configureApplication(app, config);
    await app.init();
    prisma = app.get(PrismaService);
    const tokens = app.get(TokenService);
    dailyLimit = config.getOrThrow<number>('AI_DAILY_TOKEN_LIMIT_PER_ORG');

    [owner, member, viewer, outsider] = await Promise.all(
      ['owner', 'member', 'viewer', 'outsider'].map(createUser),
    );
    const organization = await prisma.organization.create({
      data: {
        name: `AI Tenant ${marker}`,
        slug: `ai-${marker}`,
        ownerId: owner.id,
        memberships: {
          create: [
            { userId: owner.id, role: MembershipRole.OWNER },
            { userId: member.id, role: MembershipRole.MEMBER },
            { userId: viewer.id, role: MembershipRole.VIEWER },
          ],
        },
      },
    });
    organizationId = organization.id;
    const budgetOrganization = await prisma.organization.create({
      data: {
        name: `AI Budget Tenant ${marker}`,
        slug: `ai-budget-${marker}`,
        ownerId: owner.id,
        memberships: {
          create: [{ userId: owner.id, role: MembershipRole.OWNER }],
        },
      },
    });
    budgetOrganizationId = budgetOrganization.id;
    [ownerToken, memberToken, viewerToken, outsiderToken] = await Promise.all(
      [owner, member, viewer, outsider].map((user) =>
        tokens.signAccessToken(user),
      ),
    );
  });

  beforeEach(() => {
    provider.streamText.mockReset();
    provider.generateJson.mockReset();
  });

  afterAll(async () => {
    await prisma.organization.deleteMany({
      where: { id: { in: [organizationId, budgetOrganizationId] } },
    });
    await prisma.user.deleteMany({ where: { email: { contains: marker } } });
    await app.close();
  });

  it('streams a chat answer and records conversation, messages, usage and audit', async () => {
    provider.streamText.mockImplementation(async function* () {
      await Promise.resolve();
      yield { type: 'delta', text: 'Hello' };
      yield { type: 'delta', text: ' world' };
      yield {
        type: 'completed',
        usage: { inputTokens: 11, outputTokens: 5 },
        truncated: false,
      };
    });

    const response = await request(app.getHttpServer())
      .post(chatPath())
      .auth(ownerToken, { type: 'bearer' })
      .send({ message: 'Say hello' })
      .expect(200);

    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.text).toContain('event: delta\ndata: {"text":"Hello"}');
    expect(response.text).toContain('event: done');

    const conversation = await prisma.aiConversation.findFirstOrThrow({
      where: { organizationId, userId: owner.id },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    expect(
      conversation.messages.map((m) => [m.role, m.content, m.status]),
    ).toEqual([
      [AiMessageRole.USER, 'Say hello', AiMessageStatus.COMPLETE],
      [AiMessageRole.ASSISTANT, 'Hello world', AiMessageStatus.COMPLETE],
    ]);
    await expect(
      prisma.aiUsage.findFirstOrThrow({
        where: { organizationId, userId: owner.id },
      }),
    ).resolves.toMatchObject({
      feature: AiUsageFeature.CHAT,
      inputTokens: 11,
      outputTokens: 5,
      conversationId: conversation.id,
    });
    await expect(auditEvents('ai.chat')).resolves.toBeGreaterThanOrEqual(1);
  });

  it('keeps conversations private to the user who started them', async () => {
    const conversation = await prisma.aiConversation.findFirstOrThrow({
      where: { organizationId, userId: owner.id },
    });

    await request(app.getHttpServer())
      .post(chatPath())
      .auth(memberToken, { type: 'bearer' })
      .send({ message: 'Continue', conversationId: conversation.id })
      .expect(404);
    expect(provider.streamText).not.toHaveBeenCalled();
  });

  it('allows members and rejects viewers with 403', async () => {
    provider.streamText.mockImplementation(async function* () {
      await Promise.resolve();
      yield {
        type: 'completed',
        usage: { inputTokens: 1, outputTokens: 1 },
        truncated: false,
      };
    });

    await request(app.getHttpServer())
      .post(chatPath())
      .auth(memberToken, { type: 'bearer' })
      .send({ message: 'Hi' })
      .expect(200);
    await request(app.getHttpServer())
      .post(chatPath())
      .auth(viewerToken, { type: 'bearer' })
      .send({ message: 'Hi' })
      .expect(403);
    await request(app.getHttpServer())
      .post(summaryPath())
      .auth(viewerToken, { type: 'bearer' })
      .send({})
      .expect(403);
    expect(provider.generateJson).not.toHaveBeenCalled();
  });

  it('refuses people who are not organization members', async () => {
    // The existing tenancy guard answers 404 for non-members so that it does
    // not reveal which organizations exist; the AI routes inherit that.
    await request(app.getHttpServer())
      .post(chatPath())
      .auth(outsiderToken, { type: 'bearer' })
      .send({ message: 'Hi' })
      .expect(404);
    await request(app.getHttpServer())
      .post(summaryPath())
      .auth(outsiderToken, { type: 'bearer' })
      .send({})
      .expect(404);
    expect(provider.streamText).not.toHaveBeenCalled();
    expect(provider.generateJson).not.toHaveBeenCalled();
  });

  it('requires authentication', async () => {
    await request(app.getHttpServer())
      .post(chatPath())
      .send({ message: 'Hi' })
      .expect(401);
  });

  it('reports a provider failure mid-stream and keeps the partial answer', async () => {
    provider.streamText.mockImplementation(async function* () {
      await Promise.resolve();
      yield { type: 'delta', text: 'Half an answ' };
      throw new AiProviderError('Provider reported a stream error', 500);
    });

    const response = await request(app.getHttpServer())
      .post(chatPath())
      .auth(ownerToken, { type: 'bearer' })
      .send({ message: 'Fail please' })
      .expect(200);

    expect(response.text).toContain('event: error');
    expect(response.text).toContain('"statusCode":502');
    expect(response.text).not.toContain('event: done');
    await expect(
      prisma.aiMessage.findFirst({
        where: {
          role: AiMessageRole.ASSISTANT,
          status: AiMessageStatus.INCOMPLETE,
          conversation: { organizationId },
        },
      }),
    ).resolves.toMatchObject({ content: 'Half an answ' });
    await expect(failedAuditEvents('ai.chat')).resolves.toBeGreaterThanOrEqual(
      1,
    );
  });

  it('returns a schema-validated activity summary', async () => {
    await prisma.auditLog.create({
      data: {
        eventType: 'auth.login',
        actorType: 'USER',
        actorUserId: owner.id,
        organizationId,
        outcome: 'SUCCESS',
        severity: AuditSeverity.INFO,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });
    provider.generateJson.mockResolvedValue({
      text: JSON.stringify(validSummary),
      usage: { inputTokens: 30, outputTokens: 10 },
      truncated: false,
    });

    const response = await request(app.getHttpServer())
      .post(summaryPath())
      .auth(ownerToken, { type: 'bearer' })
      .send({ days: 7 })
      .expect(200);

    expect(response.body).toMatchObject({
      ...validSummary,
      periodDays: 7,
      aiGenerated: true,
    });
    expect(
      (response.body as { eventCount: number }).eventCount,
    ).toBeGreaterThan(0);
    await expect(
      prisma.aiUsage.count({
        where: { organizationId, feature: AiUsageFeature.ACTIVITY_SUMMARY },
      }),
    ).resolves.toBe(1);
  });

  it('rejects a summary that does not match the schema', async () => {
    provider.generateJson.mockResolvedValue({
      text: JSON.stringify({ headline: 'Only a headline' }),
      usage: { inputTokens: 30, outputTokens: 10 },
      truncated: false,
    });

    await request(app.getHttpServer())
      .post(summaryPath())
      .auth(ownerToken, { type: 'bearer' })
      .send({})
      .expect(502);
  });

  it('stops answering once the organization has used its daily budget', async () => {
    await prisma.aiUsage.create({
      data: {
        organizationId: budgetOrganizationId,
        userId: owner.id,
        feature: AiUsageFeature.CHAT,
        model: 'test-model',
        inputTokens: dailyLimit,
        outputTokens: 0,
      },
    });

    await request(app.getHttpServer())
      .post(chatPath(budgetOrganizationId))
      .auth(ownerToken, { type: 'bearer' })
      .send({ message: 'Hi' })
      .expect(429);
    await request(app.getHttpServer())
      .post(summaryPath(budgetOrganizationId))
      .auth(ownerToken, { type: 'bearer' })
      .send({})
      .expect(429);
    expect(provider.streamText).not.toHaveBeenCalled();
  });

  it('reports the assistant status to members only', async () => {
    const statusPath = `/api/v1/organizations/${organizationId}/ai/status`;

    const response = await request(app.getHttpServer())
      .get(statusPath)
      .auth(memberToken, { type: 'bearer' })
      .expect(200);
    expect(response.body).toEqual({ enabled: true });
    await request(app.getHttpServer())
      .get(statusPath)
      .auth(viewerToken, { type: 'bearer' })
      .expect(403);
    await request(app.getHttpServer())
      .get(statusPath)
      .auth(outsiderToken, { type: 'bearer' })
      .expect(404);
  });

  it('stops every organization once the deployment-wide request cap is reached', async () => {
    const requestLimit = app
      .get(ConfigService<EnvironmentVariables, true>)
      .getOrThrow<number>('AI_GLOBAL_DAILY_REQUEST_LIMIT');
    const used = await prisma.aiUsage.count({
      where: { createdAt: { gte: startOfUtcDay() } },
    });
    // The rows belong to another organization: the cap must be global.
    await prisma.aiUsage.createMany({
      data: Array.from({ length: Math.max(requestLimit - used, 0) }, () => ({
        organizationId: budgetOrganizationId,
        userId: owner.id,
        feature: AiUsageFeature.CHAT,
        model: 'cap-fill',
        inputTokens: 0,
        outputTokens: 0,
      })),
    });

    try {
      const response = await request(app.getHttpServer())
        .post(chatPath())
        .auth(ownerToken, { type: 'bearer' })
        .send({ message: 'Hi' })
        .expect(429);
      expect((response.body as { message: string }).message).toContain(
        'daily request limit',
      );
      expect(provider.streamText).not.toHaveBeenCalled();
    } finally {
      await prisma.aiUsage.deleteMany({ where: { model: 'cap-fill' } });
    }
  });

  function startOfUtcDay(): Date {
    const now = new Date();
    return new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
  }

  async function createUser(label: string) {
    return prisma.user.create({
      data: { email: `ai-${label}-${marker}@example.test` },
      select: { id: true, email: true },
    });
  }

  // Audit rows are written just after the response ends; wait briefly.
  async function auditEvents(eventType: string, outcome?: 'FAILURE') {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const count = await prisma.auditLog.count({
        where: { organizationId, eventType, ...(outcome ? { outcome } : {}) },
      });
      if (count > 0) return count;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return 0;
  }

  const failedAuditEvents = (eventType: string) =>
    auditEvents(eventType, 'FAILURE');
});
