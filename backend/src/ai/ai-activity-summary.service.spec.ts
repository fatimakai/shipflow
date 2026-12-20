import {
  Logger,
  BadGatewayException,
  GatewayTimeoutException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/env.validation';
import type { PrismaService } from '../database/prisma.service';
import { AiUsageFeature } from '../generated/prisma/enums';
import { AiActivitySummaryService } from './ai-activity-summary.service';
import type { AiUsageService } from './ai-usage.service';
import {
  AiProviderError,
  type AiJsonRequest,
  type AiJsonResult,
  type AiProvider,
} from './ai.types';

const ORG_ID = '0192f3a0-0000-7000-8000-000000000001';
const USER_ID = '0192f3a0-0000-7000-8000-000000000002';

const validSummary = {
  headline: 'Steady week with a few denied requests',
  highlights: ['12 successful sign-ins'],
  risks: ['3 denied organization access attempts'],
};

function group(eventType: string, count: number, outcome = 'SUCCESS') {
  return {
    eventType,
    outcome,
    severity: 'INFO',
    _count: { _all: count },
    _max: { occurredAt: new Date('2026-12-10T10:00:00.000Z') },
  };
}

function build(
  generate: (request: AiJsonRequest) => Promise<AiJsonResult>,
  groups = [group('auth.login', 12)],
  provider: AiProvider | null = null,
  timeoutMs = 5000,
) {
  const aiProvider: AiProvider & { generateJson: jest.Mock } = {
    streamText: jest.fn(),
    generateJson: jest.fn(generate),
  };
  const prisma = {
    auditLog: { groupBy: jest.fn().mockResolvedValue(groups) },
  };
  const usage = {
    assertWithinBudget: jest.fn().mockResolvedValue(undefined),
    record: jest.fn().mockResolvedValue(undefined),
  };
  const values: Record<string, unknown> = {
    AI_MODEL: 'test-model',
    AI_REQUEST_TIMEOUT_MS: timeoutMs,
    AI_MAX_OUTPUT_TOKENS: 300,
  };
  const config = {
    getOrThrow: (key: string) => values[key],
  } as unknown as ConfigService<EnvironmentVariables, true>;
  const service = new AiActivitySummaryService(
    provider ?? aiProvider,
    prisma as unknown as PrismaService,
    usage as unknown as AiUsageService,
    config,
  );
  return { service, aiProvider, prisma, usage };
}

const reply = (text: string, truncated = false): Promise<AiJsonResult> =>
  Promise.resolve({
    text,
    truncated,
    usage: { inputTokens: 40, outputTokens: 20 },
  });

describe('AiActivitySummaryService', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  const signal = () => new AbortController().signal;

  it('returns schema-validated JSON with a server-counted total', async () => {
    const { service, aiProvider, usage } = build(() =>
      reply(JSON.stringify(validSummary)),
    );

    const result = await service.summarize(ORG_ID, USER_ID, 7, signal());

    expect(result).toMatchObject({
      ...validSummary,
      periodDays: 7,
      eventCount: 12,
      aiGenerated: true,
    });
    expect(aiProvider.generateJson).toHaveBeenCalledWith(
      expect.objectContaining({
        schemaName: 'workspace_activity_summary',
        maxOutputTokens: 300,
      }),
    );
    expect(usage.record).toHaveBeenCalledWith(
      expect.objectContaining({
        feature: AiUsageFeature.ACTIVITY_SUMMARY,
        usage: { inputTokens: 40, outputTokens: 20 },
      }),
    );
  });

  it('estimates usage when the provider reports none', async () => {
    const text = JSON.stringify(validSummary);
    const { service, usage } = build(() =>
      Promise.resolve({ text, truncated: false, usage: null }),
    );

    await service.summarize(ORG_ID, USER_ID, 7, signal());

    expect(usage.record).toHaveBeenCalledWith(
      expect.objectContaining({
        feature: AiUsageFeature.ACTIVITY_SUMMARY,
        usage: expect.objectContaining({
          outputTokens: Math.ceil(text.length / 4),
        }) as unknown,
        estimated: true,
      }),
    );
  });

  it('sends only aggregate counts to the provider', async () => {
    const { service, aiProvider } = build(() =>
      reply(JSON.stringify(validSummary)),
    );

    await service.summarize(ORG_ID, USER_ID, 3, signal());

    const request = (
      aiProvider.generateJson.mock.calls as [AiJsonRequest][]
    )[0][0];
    expect(request.input[0].content).toContain(
      'auth.login | SUCCESS | INFO | 12',
    );
    expect(request.input[0].content).not.toMatch(/ip|user-agent|@/i);
  });

  it('skips the provider when there is no activity', async () => {
    const { service, aiProvider, usage } = build(() => reply('{}'), []);

    const result = await service.summarize(
      ORG_ID,
      USER_ID,
      undefined,
      signal(),
    );

    expect(result).toMatchObject({
      eventCount: 0,
      periodDays: 7,
      aiGenerated: false,
      highlights: [],
      risks: [],
    });
    expect(aiProvider.generateJson).not.toHaveBeenCalled();
    expect(usage.record).not.toHaveBeenCalled();
  });

  it.each([
    ['text that is not JSON', 'not json'],
    ['a missing field', JSON.stringify({ headline: 'x', highlights: [] })],
    [
      'an unexpected extra field',
      JSON.stringify({ ...validSummary, secret: 'extra' }),
    ],
    [
      'the wrong field type',
      JSON.stringify({ ...validSummary, highlights: 'one string' }),
    ],
    ['an empty headline', JSON.stringify({ ...validSummary, headline: ' ' })],
    [
      'too many highlights',
      JSON.stringify({ ...validSummary, highlights: Array(7).fill('item') }),
    ],
  ])(
    'rejects %s with 502 but still records the spent tokens',
    async (_name, text) => {
      const { service, usage } = build(() => reply(text));

      await expect(
        service.summarize(ORG_ID, USER_ID, 7, signal()),
      ).rejects.toBeInstanceOf(BadGatewayException);
      expect(usage.record).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects output that was cut off by the token cap', async () => {
    const { service } = build(() => reply(JSON.stringify(validSummary), true));

    await expect(
      service.summarize(ORG_ID, USER_ID, 7, signal()),
    ).rejects.toBeInstanceOf(BadGatewayException);
  });

  it('maps a provider failure to 502', async () => {
    const { service, usage } = build(() =>
      Promise.reject(new AiProviderError('boom', 500)),
    );

    await expect(
      service.summarize(ORG_ID, USER_ID, 7, signal()),
    ).rejects.toBeInstanceOf(BadGatewayException);
    expect(usage.record).not.toHaveBeenCalled();
  });

  it('maps a provider that outlives the deadline to 504', async () => {
    const { service } = build(
      (request) =>
        new Promise((_resolve, reject) => {
          request.signal.addEventListener('abort', () =>
            reject(new AiProviderError('aborted')),
          );
        }),
      undefined,
      null,
      20,
    );

    await expect(
      service.summarize(ORG_ID, USER_ID, 7, signal()),
    ).rejects.toBeInstanceOf(GatewayTimeoutException);
  });

  it('answers 503 when no provider is configured', async () => {
    const built = build(() => reply('{}'));
    const service = new AiActivitySummaryService(
      null,
      built.prisma as unknown as PrismaService,
      built.usage as unknown as AiUsageService,
      { getOrThrow: () => 1 } as unknown as ConfigService<
        EnvironmentVariables,
        true
      >,
    );

    await expect(
      service.summarize(ORG_ID, USER_ID, 7, signal()),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
