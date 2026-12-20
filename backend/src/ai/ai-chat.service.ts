import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/env.validation';
import { PrismaService } from '../database/prisma.service';
import {
  AiMessageRole,
  AiMessageStatus,
  AiUsageFeature,
} from '../generated/prisma/enums';
import {
  AI_CHAT_INSTRUCTIONS,
  AI_CONVERSATION_TITLE_MAX_CHARS,
  AI_HISTORY_MESSAGE_LIMIT,
  AI_PROVIDER,
} from './ai.constants';
import { requireAiProvider } from './ai.providers';
import { AiUsageService, estimateTokenUsage } from './ai-usage.service';
import { AiChatRequestDto } from './dto/chat-request.dto';
import {
  AiProviderError,
  type AiInputMessage,
  type AiProvider,
  type AiTokenUsage,
  type ChatStreamEvent,
} from './ai.types';

export interface OpenedChat {
  conversationId: string;
  events: AsyncGenerator<ChatStreamEvent>;
}

@Injectable()
export class AiChatService {
  private readonly logger = new Logger(AiChatService.name);

  constructor(
    @Inject(AI_PROVIDER) private readonly provider: AiProvider | null,
    private readonly prisma: PrismaService,
    private readonly usageService: AiUsageService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  /**
   * Validates the request and stores the user's message. Everything that can be
   * rejected with a normal HTTP error happens here, before streaming starts.
   */
  async open(
    organizationId: string,
    userId: string,
    dto: AiChatRequestDto,
    signal: AbortSignal,
  ): Promise<OpenedChat> {
    const provider = requireAiProvider(this.provider);
    const maxInputChars = this.config.getOrThrow<number>('AI_MAX_INPUT_CHARS');

    if (dto.message.length > maxInputChars) {
      throw new BadRequestException(
        `Message must be at most ${maxInputChars} characters`,
      );
    }

    await this.usageService.assertWithinBudget(organizationId);

    const conversation = dto.conversationId
      ? await this.findConversation(organizationId, userId, dto.conversationId)
      : await this.prisma.aiConversation.create({
          data: {
            organizationId,
            userId,
            title: dto.message.slice(0, AI_CONVERSATION_TITLE_MAX_CHARS).trim(),
          },
          select: { id: true },
        });

    const history = await this.loadHistory(conversation.id);
    await this.prisma.aiMessage.create({
      data: {
        conversationId: conversation.id,
        role: AiMessageRole.USER,
        content: dto.message,
      },
    });

    return {
      conversationId: conversation.id,
      events: this.stream(
        provider,
        organizationId,
        userId,
        conversation.id,
        history,
        dto.message,
        signal,
      ),
    };
  }

  private async findConversation(
    organizationId: string,
    userId: string,
    conversationId: string,
  ): Promise<{ id: string }> {
    const conversation = await this.prisma.aiConversation.findFirst({
      where: { id: conversationId, organizationId, userId },
      select: { id: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    return conversation;
  }

  private async loadHistory(conversationId: string): Promise<AiInputMessage[]> {
    const rows = await this.prisma.aiMessage.findMany({
      where: { conversationId, status: AiMessageStatus.COMPLETE },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: AI_HISTORY_MESSAGE_LIMIT,
      select: { role: true, content: true },
    });

    return rows.reverse().map((row) => ({
      role: row.role === AiMessageRole.USER ? 'user' : 'assistant',
      content: row.content,
    }));
  }

  private async *stream(
    provider: AiProvider,
    organizationId: string,
    userId: string,
    conversationId: string,
    history: AiInputMessage[],
    message: string,
    clientSignal: AbortSignal,
  ): AsyncGenerator<ChatStreamEvent> {
    const timeoutSignal = AbortSignal.timeout(
      this.config.getOrThrow<number>('AI_REQUEST_TIMEOUT_MS'),
    );
    const signal = AbortSignal.any([clientSignal, timeoutSignal]);
    let text = '';
    let usage: AiTokenUsage | null = null;
    let truncated = false;
    let completed = false;
    let failure: unknown;
    const model = this.config.getOrThrow<string>('AI_MODEL');
    const inputChars =
      AI_CHAT_INSTRUCTIONS.length +
      message.length +
      history.reduce((sum, entry) => sum + entry.content.length, 0);

    try {
      for await (const event of provider.streamText({
        model,
        instructions: AI_CHAT_INSTRUCTIONS,
        input: [...history, { role: 'user', content: message }],
        maxOutputTokens: this.config.getOrThrow<number>('AI_MAX_OUTPUT_TOKENS'),
        signal,
      })) {
        if (event.type === 'delta') {
          text += event.text;
          yield { type: 'delta', text: event.text };
        } else {
          usage = event.usage;
          truncated = event.truncated;
          completed = true;
        }
      }
      if (!completed) {
        throw new AiProviderError('Provider stream ended before completion');
      }
    } catch (error) {
      failure = error;
    } finally {
      // Also runs when the consumer stops early (client disconnect).
      await this.saveAssistantMessage(conversationId, text, completed);
      // Some providers report no usage; estimate it so the budgets still
      // count the call. A call that produced nothing is not counted.
      const hadOutput = completed || text.length > 0;
      const recorded =
        usage ??
        (hadOutput ? estimateTokenUsage(inputChars, text.length) : null);
      if (recorded) {
        await this.usageService.record({
          organizationId,
          userId,
          conversationId,
          feature: AiUsageFeature.CHAT,
          model,
          usage: recorded,
          ...(usage === null && { estimated: true as const }),
        });
      }
    }

    if (failure !== undefined) {
      if (clientSignal.aborted) return;
      this.logFailure(failure, timeoutSignal.aborted);
      throw timeoutSignal.aborted
        ? new GatewayTimeoutException('The AI provider timed out')
        : new BadGatewayException('The AI provider request failed');
    }

    yield { type: 'done', conversationId, usage, truncated };
  }

  private async saveAssistantMessage(
    conversationId: string,
    content: string,
    completed: boolean,
  ): Promise<void> {
    if (!content.trim()) return;
    try {
      await this.prisma.aiMessage.create({
        data: {
          conversationId,
          role: AiMessageRole.ASSISTANT,
          content,
          status: completed
            ? AiMessageStatus.COMPLETE
            : AiMessageStatus.INCOMPLETE,
        },
      });
      await this.prisma.aiConversation.update({
        where: { id: conversationId },
        data: { updatedAt: new Date() },
      });
    } catch {
      this.logger.error('Failed to persist an AI assistant message');
    }
  }

  private logFailure(error: unknown, timedOut: boolean): void {
    this.logger.warn({
      event: 'ai.chat.provider_failed',
      timedOut,
      errorType: error instanceof Error ? error.name : 'UnknownError',
      providerStatus:
        error instanceof AiProviderError ? error.providerStatus : undefined,
    });
  }
}
