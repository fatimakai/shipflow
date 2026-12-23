import type { AddressInfo } from 'node:net';
import * as http from 'node:http';
import {
  BadGatewayException,
  type ExecutionContext,
  type INestApplication,
  ServiceUnavailableException,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { REQUIRED_CAPABILITIES_KEY } from '../authorization/authorization.constants';
import { Capability } from '../authorization/capability';
import { OrganizationAuthorizationGuard } from '../authorization/organization-authorization.guard';
import { AllExceptionsFilter } from '../common/http/all-exceptions.filter';
import { PUBLIC_DEMO_UNAVAILABLE } from '../config/public-demo.decorator';
import { AiActivitySummaryService } from './ai-activity-summary.service';
import { AiChatService } from './ai-chat.service';
import { AiController } from './ai.controller';
import { AI_PROVIDER } from './ai.constants';
import type { AiProvider, ChatStreamEvent } from './ai.types';

const ORG_ID = '0192f3a0-0000-7000-8000-000000000001';
const USER = { id: '0192f3a0-0000-7000-8000-000000000002' };

describe('AiController', () => {
  let app: INestApplication;
  const chat = { open: jest.fn() };
  const summaries = { summarize: jest.fn() };
  const provider = {} as AiProvider;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AiController],
      providers: [
        { provide: AiChatService, useValue: chat },
        { provide: AiActivitySummaryService, useValue: summaries },
        { provide: AI_PROVIDER, useValue: provider },
      ],
    })
      .overrideGuard(AccessTokenGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest<{ user: unknown }>().user = USER;
          return true;
        },
      })
      .overrideGuard(OrganizationAuthorizationGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest<{
            organizationContext: unknown;
          }>().organizationContext = { organization: { id: ORG_ID } };
          return true;
        },
      })
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalPipes(
      new ValidationPipe({
        forbidNonWhitelisted: true,
        transform: true,
        whitelist: true,
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
  });

  const server = () => app.getHttpServer() as http.Server;
  const chatUrl = `/api/v1/organizations/${ORG_ID}/ai/chat`;

  function opened(events: () => AsyncGenerator<ChatStreamEvent>): Promise<{
    conversationId: string;
    events: AsyncGenerator<ChatStreamEvent>;
  }> {
    return Promise.resolve({ conversationId: 'conv-1', events: events() });
  }

  it('streams the answer as server-sent events', async () => {
    chat.open.mockImplementation(() =>
      opened(async function* () {
        await Promise.resolve();
        yield { type: 'delta', text: 'Hel' };
        yield { type: 'delta', text: 'lo' };
        yield {
          type: 'done',
          conversationId: 'conv-1',
          usage: { inputTokens: 3, outputTokens: 2 },
          truncated: false,
        };
      }),
    );

    const response = await request(server())
      .post(chatUrl)
      .send({ message: 'Hi' })
      .expect(200);

    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.headers['cache-control']).toContain('no-cache');
    expect(response.text).toBe(
      'event: conversation\ndata: {"conversationId":"conv-1"}\n\n' +
        'event: delta\ndata: {"text":"Hel"}\n\n' +
        'event: delta\ndata: {"text":"lo"}\n\n' +
        'event: done\ndata: {"conversationId":"conv-1","usage":{"inputTokens":3,"outputTokens":2},"truncated":false}\n\n',
    );
    expect(chat.open).toHaveBeenCalledWith(
      ORG_ID,
      USER.id,
      { message: 'Hi' },
      expect.any(AbortSignal),
      // The role comes from the request context, which this stub omits.
      undefined,
    );
  });

  it('reports a failure after the stream started as an error event', async () => {
    chat.open.mockImplementation(() =>
      opened(async function* () {
        await Promise.resolve();
        yield { type: 'delta', text: 'Partial' };
        throw new BadGatewayException('The AI provider request failed');
      }),
    );

    const response = await request(server())
      .post(chatUrl)
      .send({ message: 'Hi' })
      .expect(200);

    expect(response.text).toContain('event: delta\ndata: {"text":"Partial"}');
    expect(response.text).toContain(
      'event: error\ndata: {"statusCode":502,"message":"The AI provider request failed"}',
    );
    expect(response.text).not.toContain('event: done');
  });

  it('returns an ordinary JSON error when the stream cannot start', async () => {
    chat.open.mockRejectedValue(
      new ServiceUnavailableException('The AI assistant is not configured'),
    );

    const response = await request(server())
      .post(chatUrl)
      .send({ message: 'Hi' })
      .expect(503);

    expect(response.headers['content-type']).toContain('application/json');
    expect(response.body).toMatchObject({ statusCode: 503 });
  });

  it('aborts the upstream call when the client disconnects mid-stream', async () => {
    let markAborted: () => void = () => undefined;
    const aborted = new Promise<void>((resolve) => {
      markAborted = resolve;
    });
    chat.open.mockImplementation(
      (_org: string, _user: string, _dto: unknown, signal: AbortSignal) => {
        signal.addEventListener('abort', markAborted, { once: true });
        return opened(async function* () {
          yield await Promise.resolve({
            type: 'delta',
            text: 'first',
          } as const);
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
        });
      },
    );
    const { port } = server().address() as AddressInfo;

    await new Promise<void>((resolve, reject) => {
      const clientRequest = http.request(
        {
          port,
          method: 'POST',
          path: chatUrl,
          headers: { 'content-type': 'application/json' },
        },
        (response) => {
          response.once('data', () => {
            // First bytes arrived; drop the connection like a closed tab.
            clientRequest.destroy();
            resolve();
          });
        },
      );
      clientRequest.on('error', () => undefined);
      clientRequest.setTimeout(3000, () => reject(new Error('no response')));
      clientRequest.end(JSON.stringify({ message: 'Hi' }));
    });

    await expect(
      Promise.race([
        aborted.then(() => 'aborted'),
        new Promise((resolve) => setTimeout(() => resolve('still open'), 2000)),
      ]),
    ).resolves.toBe('aborted');
  });

  it.each([
    ['an empty message', { message: '   ' }],
    ['a missing message', {}],
    ['an unknown field', { message: 'Hi', model: 'gpt-expensive' }],
    ['a malformed conversation id', { message: 'Hi', conversationId: 'nope' }],
    ['an over-long message', { message: 'x'.repeat(20001) }],
  ])('rejects %s with 400 before calling the service', async (_name, body) => {
    await request(server()).post(chatUrl).send(body).expect(400);
    expect(chat.open).not.toHaveBeenCalled();
  });

  it('returns the validated activity summary as JSON', async () => {
    const summary = {
      headline: 'Quiet',
      highlights: [],
      risks: [],
      periodDays: 3,
      eventCount: 0,
      aiGenerated: false,
      generatedAt: '2026-12-13T00:00:00.000Z',
    };
    summaries.summarize.mockResolvedValue(summary);

    const response = await request(server())
      .post(`/api/v1/organizations/${ORG_ID}/ai/activity-summary`)
      .send({ days: 3 })
      .expect(200);

    expect(response.body).toEqual(summary);
    expect(summaries.summarize).toHaveBeenCalledWith(
      ORG_ID,
      USER.id,
      3,
      expect.any(AbortSignal),
    );
  });

  it.each([0, 31, 1.5, 'abc'])('rejects days=%s', async (days) => {
    await request(server())
      .post(`/api/v1/organizations/${ORG_ID}/ai/activity-summary`)
      .send({ days })
      .expect(400);
  });

  describe('status', () => {
    it('reports the assistant as enabled when a provider is configured', async () => {
      const response = await request(server())
        .get(`/api/v1/organizations/${ORG_ID}/ai/status`)
        .expect(200);

      expect(response.body).toEqual({ enabled: true });
    });

    it('reports it as disabled when there is no provider', () => {
      const controller = new AiController(
        chat as unknown as AiChatService,
        summaries as unknown as AiActivitySummaryService,
        null,
      );

      expect(controller.getStatus()).toEqual({ enabled: false });
    });
  });

  describe('route policy', () => {
    it.each(['streamChat', 'summariseActivity', 'getStatus'] as const)(
      'requires the ai:use capability on %s',
      (method) => {
        expect(
          Reflect.getMetadata(
            REQUIRED_CAPABILITIES_KEY,
            Reflect.get(AiController.prototype, method) as unknown,
          ),
        ).toEqual([Capability.AI_USE]);
      },
    );

    it('stays available in the public demo (an explicit product decision)', () => {
      expect(
        Reflect.getMetadata(PUBLIC_DEMO_UNAVAILABLE, AiController),
      ).toBeUndefined();
    });
  });
});
