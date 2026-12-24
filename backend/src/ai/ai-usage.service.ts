import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/env.validation';
import { PrismaService } from '../database/prisma.service';
import { AiUsageFeature } from '../generated/prisma/enums';
import { AI_ESTIMATED_CHARS_PER_TOKEN } from './ai.constants';
import type { AiTokenUsage } from './ai.types';

export interface AiUsageRecord {
  organizationId: string;
  /** Absent for background work on a note whose author is gone. */
  userId?: string;
  conversationId?: string;
  feature: AiUsageFeature;
  model: string;
  usage: AiTokenUsage;
  /** True when the counts are an estimate because the provider sent none. */
  estimated?: true;
}

/**
 * Approximates usage as characters / 4. Only used when the provider reports
 * nothing, so free or self-hosted providers still count towards the budgets.
 */
export function estimateTokenUsage(
  inputChars: number,
  outputChars: number,
): AiTokenUsage {
  return {
    inputTokens: Math.ceil(inputChars / AI_ESTIMATED_CHARS_PER_TOKEN),
    outputTokens: Math.ceil(outputChars / AI_ESTIMATED_CHARS_PER_TOKEN),
  };
}

function startOfUtcDay(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}

@Injectable()
export class AiUsageService {
  private readonly logger = new Logger(AiUsageService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  /**
   * Rejects the request once the whole deployment has made its daily request
   * quota, or the organization has used its daily token budget. The checks run
   * before the call, so one response may overshoot a limit. Only calls that
   * recorded usage count towards the request quota.
   */
  async assertWithinBudget(organizationId: string): Promise<void> {
    await this.assertWithinGlobalRequestCap();
    await this.assertWithinOrganizationBudget(organizationId);
  }

  /**
   * The same for indexing notes, which has its own small daily allowance per
   * organization so that editing notes cannot use up the assistant's budget.
   * Indexing requests still count towards the deployment-wide request quota.
   */
  async assertWithinIngestBudget(organizationId: string): Promise<void> {
    await this.assertWithinGlobalRequestCap();
    const used = await this.tokensToday(
      organizationId,
      AiUsageFeature.EMBEDDING_INGEST,
    );
    if (
      used >=
      this.config.getOrThrow<number>('AI_EMBEDDING_DAILY_TOKEN_LIMIT_PER_ORG')
    ) {
      throw new HttpException(
        'This organization has used its daily note indexing allowance',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async assertWithinGlobalRequestCap(): Promise<void> {
    const limit = this.config.getOrThrow<number>(
      'AI_GLOBAL_DAILY_REQUEST_LIMIT',
    );
    const requests = await this.prisma.aiUsage.count({
      where: { createdAt: { gte: startOfUtcDay(new Date()) } },
    });

    if (requests >= limit) {
      throw new HttpException(
        'The AI assistant has reached its daily request limit; try again tomorrow',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async assertWithinOrganizationBudget(
    organizationId: string,
  ): Promise<void> {
    const limit = this.config.getOrThrow<number>(
      'AI_DAILY_TOKEN_LIMIT_PER_ORG',
    );
    const used = await this.tokensToday(organizationId, {
      not: AiUsageFeature.EMBEDDING_INGEST,
    });

    if (used >= limit) {
      throw new HttpException(
        'This organization has used its daily AI token budget',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async tokensToday(
    organizationId: string,
    feature: AiUsageFeature | { not: AiUsageFeature },
  ): Promise<number> {
    const total = await this.prisma.aiUsage.aggregate({
      where: {
        organizationId,
        feature,
        createdAt: { gte: startOfUtcDay(new Date()) },
      },
      _sum: { inputTokens: true, outputTokens: true },
    });
    return (total._sum.inputTokens ?? 0) + (total._sum.outputTokens ?? 0);
  }

  /** Stores the token counts (reported or estimated); never throws. */
  async record(input: AiUsageRecord): Promise<void> {
    if (input.estimated) {
      this.logger.log({
        event: 'ai.usage.estimated',
        feature: input.feature,
        model: input.model,
      });
    }
    try {
      await this.prisma.aiUsage.create({
        data: {
          organizationId: input.organizationId,
          userId: input.userId,
          conversationId: input.conversationId,
          feature: input.feature,
          model: input.model,
          inputTokens: input.usage.inputTokens,
          outputTokens: input.usage.outputTokens,
        },
      });
    } catch {
      this.logger.error('Failed to persist AI token usage');
    }
  }
}
