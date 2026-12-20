import {
  BadGatewayException,
  GatewayTimeoutException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/env.validation';
import { PrismaService } from '../database/prisma.service';
import { AiUsageFeature } from '../generated/prisma/enums';
import {
  parseActivitySummary,
  ACTIVITY_SUMMARY_JSON_SCHEMA,
  ACTIVITY_SUMMARY_SCHEMA_NAME,
} from './ai-activity-summary.schema';
import {
  ACTIVITY_SUMMARY_DEFAULT_DAYS,
  ACTIVITY_SUMMARY_INSTRUCTIONS,
  ACTIVITY_SUMMARY_MAX_GROUPS,
  AI_PROVIDER,
} from './ai.constants';
import { requireAiProvider } from './ai.providers';
import { AiUsageService, estimateTokenUsage } from './ai-usage.service';
import { AiProviderError, type AiProvider } from './ai.types';
import { ActivitySummaryResponseDto } from './dto/activity-summary.dto';

const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class AiActivitySummaryService {
  private readonly logger = new Logger(AiActivitySummaryService.name);

  constructor(
    @Inject(AI_PROVIDER) private readonly provider: AiProvider | null,
    private readonly prisma: PrismaService,
    private readonly usageService: AiUsageService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  async summarize(
    organizationId: string,
    userId: string,
    requestedDays: number | undefined,
    clientSignal: AbortSignal,
  ): Promise<ActivitySummaryResponseDto> {
    const provider = requireAiProvider(this.provider);
    const periodDays = requestedDays ?? ACTIVITY_SUMMARY_DEFAULT_DAYS;
    const now = new Date();

    // Only aggregate counts leave the database: no actors, IPs or metadata.
    const groups = await this.prisma.auditLog.groupBy({
      by: ['eventType', 'outcome', 'severity'],
      where: {
        organizationId,
        occurredAt: { gte: new Date(now.getTime() - periodDays * DAY_MS) },
      },
      _count: { _all: true },
      _max: { occurredAt: true },
      orderBy: { _count: { id: 'desc' } },
      take: ACTIVITY_SUMMARY_MAX_GROUPS,
    });
    const eventCount = groups.reduce(
      (sum, group) => sum + group._count._all,
      0,
    );

    if (eventCount === 0) {
      return {
        headline: `No recorded activity in the last ${periodDays} days`,
        highlights: [],
        risks: [],
        periodDays,
        eventCount: 0,
        aiGenerated: false,
        generatedAt: now.toISOString(),
      };
    }

    await this.usageService.assertWithinBudget(organizationId);

    const table = groups
      .map(
        (group) =>
          `${group.eventType} | ${group.outcome} | ${group.severity} | ` +
          `${group._count._all} | ${group._max.occurredAt?.toISOString() ?? ''}`,
      )
      .join('\n');
    const timeoutSignal = AbortSignal.timeout(
      this.config.getOrThrow<number>('AI_REQUEST_TIMEOUT_MS'),
    );

    const model = this.config.getOrThrow<string>('AI_MODEL');
    const userContent =
      `Period: last ${periodDays} days. Columns: event | outcome | ` +
      `severity | count | last seen.\n${table}`;
    let result;
    try {
      result = await provider.generateJson({
        model,
        instructions: ACTIVITY_SUMMARY_INSTRUCTIONS,
        input: [{ role: 'user', content: userContent }],
        maxOutputTokens: this.config.getOrThrow<number>('AI_MAX_OUTPUT_TOKENS'),
        schemaName: ACTIVITY_SUMMARY_SCHEMA_NAME,
        schema: ACTIVITY_SUMMARY_JSON_SCHEMA,
        signal: AbortSignal.any([clientSignal, timeoutSignal]),
      });
    } catch (error) {
      this.logger.warn({
        event: 'ai.summary.provider_failed',
        timedOut: timeoutSignal.aborted,
        errorType: error instanceof Error ? error.name : 'UnknownError',
        providerStatus:
          error instanceof AiProviderError ? error.providerStatus : undefined,
      });
      throw timeoutSignal.aborted
        ? new GatewayTimeoutException('The AI provider timed out')
        : new BadGatewayException('The AI provider request failed');
    }

    // Tokens were spent even if the output turns out to be unusable. Estimate
    // them when the provider reports none.
    await this.usageService.record({
      organizationId,
      userId,
      feature: AiUsageFeature.ACTIVITY_SUMMARY,
      model,
      usage:
        result.usage ??
        estimateTokenUsage(
          ACTIVITY_SUMMARY_INSTRUCTIONS.length + userContent.length,
          result.text.length,
        ),
      ...(result.usage === null && { estimated: true as const }),
    });

    const content = result.truncated ? null : parseActivitySummary(result.text);
    if (!content) {
      this.logger.warn({ event: 'ai.summary.invalid_output' });
      throw new BadGatewayException(
        'The AI provider returned a summary in an unexpected format',
      );
    }

    return {
      ...content,
      periodDays,
      eventCount,
      aiGenerated: true,
      generatedAt: now.toISOString(),
    };
  }
}
