import { HttpException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/env.validation';
import type { PrismaService } from '../database/prisma.service';
import { AiUsageFeature } from '../generated/prisma/enums';
import { AiUsageService, estimateTokenUsage } from './ai-usage.service';

function build(
  sum: {
    inputTokens: number | null;
    outputTokens: number | null;
  },
  requestsToday = 0,
) {
  const prisma = {
    aiUsage: {
      aggregate: jest.fn().mockResolvedValue({ _sum: sum }),
      count: jest.fn().mockResolvedValue(requestsToday),
      create: jest.fn().mockResolvedValue({}),
    },
  };
  const config = {
    getOrThrow: () => 1000,
  } as unknown as ConfigService<EnvironmentVariables, true>;
  return {
    prisma,
    service: new AiUsageService(prisma as unknown as PrismaService, config),
  };
}

describe('AiUsageService', () => {
  it('allows requests while the organization is under its daily budget', async () => {
    const { service, prisma } = build({ inputTokens: 400, outputTokens: 500 });

    await expect(service.assertWithinBudget('org-1')).resolves.toBeUndefined();
    expect(prisma.aiUsage.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId: 'org-1',
          feature: { not: AiUsageFeature.EMBEDDING_INGEST },
          createdAt: { gte: expect.any(Date) as Date },
        },
      }),
    );
  });

  it('gives note indexing its own allowance, under the same request cap', async () => {
    const { service, prisma } = build({ inputTokens: 1000, outputTokens: 0 });

    await expect(service.assertWithinIngestBudget('org-1')).rejects.toThrow(
      'note indexing allowance',
    );
    expect(prisma.aiUsage.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          feature: AiUsageFeature.EMBEDDING_INGEST,
        }) as unknown,
      }),
    );

    const capped = build({ inputTokens: 0, outputTokens: 0 }, 1000);
    await expect(
      capped.service.assertWithinIngestBudget('org-1'),
    ).rejects.toThrow('daily request limit');
  });

  it('treats an organization with no usage as under budget', async () => {
    const { service } = build({ inputTokens: null, outputTokens: null });

    await expect(service.assertWithinBudget('org-1')).resolves.toBeUndefined();
  });

  it('answers 429 once the daily budget is reached', async () => {
    const { service } = build({ inputTokens: 600, outputTokens: 400 });

    const failure = await service
      .assertWithinBudget('org-1')
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(HttpException);
    expect((failure as HttpException).getStatus()).toBe(429);
  });

  it('answers 429 once the deployment-wide daily request cap is reached', async () => {
    const { service, prisma } = build(
      { inputTokens: 1, outputTokens: 1 },
      1000,
    );

    const failure = await service
      .assertWithinBudget('org-1')
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(HttpException);
    expect((failure as HttpException).getStatus()).toBe(429);
    expect((failure as HttpException).message).toContain('daily request limit');
    // The request cap is global: it must not be scoped to one organization.
    expect(prisma.aiUsage.count).toHaveBeenCalledWith({
      where: { createdAt: { gte: expect.any(Date) as Date } },
    });
    expect(prisma.aiUsage.aggregate).not.toHaveBeenCalled();
  });

  it('allows a request just under the deployment-wide cap', async () => {
    const { service } = build({ inputTokens: 1, outputTokens: 1 }, 999);

    await expect(service.assertWithinBudget('org-1')).resolves.toBeUndefined();
  });

  it('stores the provider-reported counts', async () => {
    const { service, prisma } = build({ inputTokens: 0, outputTokens: 0 });

    await service.record({
      organizationId: 'org-1',
      userId: 'user-1',
      feature: AiUsageFeature.CHAT,
      model: 'm',
      usage: { inputTokens: 5, outputTokens: 9 },
    });

    expect(prisma.aiUsage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        inputTokens: 5,
        outputTokens: 9,
      }) as unknown,
    });
  });

  it('never throws when persisting usage fails', async () => {
    const { service, prisma } = build({ inputTokens: 0, outputTokens: 0 });
    prisma.aiUsage.create.mockRejectedValue(new Error('db down'));

    await expect(
      service.record({
        organizationId: 'org-1',
        userId: 'user-1',
        feature: AiUsageFeature.CHAT,
        model: 'm',
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
    ).resolves.toBeUndefined();
  });
});

describe('estimateTokenUsage', () => {
  it('approximates tokens as characters divided by four, rounding up', () => {
    expect(estimateTokenUsage(400, 40)).toEqual({
      inputTokens: 100,
      outputTokens: 10,
    });
    expect(estimateTokenUsage(5, 1)).toEqual({
      inputTokens: 2,
      outputTokens: 1,
    });
    expect(estimateTokenUsage(0, 0)).toEqual({
      inputTokens: 0,
      outputTokens: 0,
    });
  });
});
