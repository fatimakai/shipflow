import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/env.validation';
import { PrismaService } from '../database/prisma.service';
import type { AiUsageFeature } from '../generated/prisma/enums';
import type { AiTokenUsage } from './ai.types';

export interface AiUsageRecord {
  organizationId: string;
  userId: string;
  conversationId?: string;
  feature: AiUsageFeature;
  model: string;
  usage: AiTokenUsage;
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
   * Rejects the request once the organization has used its daily token budget.
   * The check runs before the call, so one response may overshoot the budget.
   */
  async assertWithinBudget(organizationId: string): Promise<void> {
    const limit = this.config.getOrThrow<number>(
      'AI_DAILY_TOKEN_LIMIT_PER_ORG',
    );
    const total = await this.prisma.aiUsage.aggregate({
      where: {
        organizationId,
        createdAt: { gte: startOfUtcDay(new Date()) },
      },
      _sum: { inputTokens: true, outputTokens: true },
    });
    const used = (total._sum.inputTokens ?? 0) + (total._sum.outputTokens ?? 0);

    if (used >= limit) {
      throw new HttpException(
        'This organization has used its daily AI token budget',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** Stores the token counts the provider reported; never throws. */
  async record(input: AiUsageRecord): Promise<void> {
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
