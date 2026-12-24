import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  GatewayTimeoutException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthorizationService } from '../authorization/authorization.service';
import { Capability } from '../authorization/capability';
import type { EnvironmentVariables } from '../config/env.validation';
import { PrismaService } from '../database/prisma.service';
import {
  AiMessageRole,
  AiMessageStatus,
  AiUsageFeature,
  type MembershipRole,
} from '../generated/prisma/enums';
import {
  NoteRetrievalService,
  type NoteSource,
} from '../notes/note-retrieval.service';
import {
  AI_CHAT_INSTRUCTIONS,
  AI_CONVERSATION_TITLE_MAX_CHARS,
  AI_HISTORY_MESSAGE_LIMIT,
  AI_PROVIDER,
} from './ai.constants';
import { requireAiProvider } from './ai.providers';
import { AiUsageService, estimateTokenUsage } from './ai-usage.service';
import { CitationFilter } from './citation-filter';
import {
  AI_NOTES_INSTRUCTIONS,
  NOTES_HISTORY_PLACEHOLDER,
  NOTES_NOT_FOUND_REPLY,
  notesQuestion,
} from './notes-prompt';
import { AiChatRequestDto } from './dto/chat-request.dto';
import {
  AiProviderError,
  type AiInputMessage,
  type AiProvider,
  type AiTokenUsage,
  type ChatStreamEvent,
  type NoteCitation,
} from './ai.types';

export interface OpenedChat {
  conversationId: string;
  /** The notes given to the model; absent unless notes were asked for. */
  sources?: NoteCitation[];
  events: AsyncGenerator<ChatStreamEvent>;
}

interface Turn {
  organizationId: string;
  userId: string;
  conversationId: string;
  history: AiInputMessage[];
  message: string;
  /** Null for an ordinary answer. */
  sources: NoteSource[] | null;
  signal: AbortSignal;
}

@Injectable()
export class AiChatService {
  private readonly logger = new Logger(AiChatService.name);

  constructor(
    @Inject(AI_PROVIDER) private readonly provider: AiProvider | null,
    private readonly prisma: PrismaService,
    private readonly usageService: AiUsageService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly retrieval: NoteRetrievalService,
    private readonly authorization: AuthorizationService,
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
    role?: MembershipRole,
  ): Promise<OpenedChat> {
    const provider = requireAiProvider(this.provider);
    const maxInputChars = this.config.getOrThrow<number>('AI_MAX_INPUT_CHARS');

    if (dto.message.length > maxInputChars) {
      throw new BadRequestException(
        `Message must be at most ${maxInputChars} characters`,
      );
    }

    if (dto.useNotes) this.assertMayUseNotes(role);
    await this.usageService.assertWithinBudget(organizationId);

    const existing = dto.conversationId
      ? await this.findConversation(organizationId, userId, dto.conversationId)
      : null;
    // Before anything is stored, so a failed search leaves no trace.
    const sources = dto.useNotes
      ? await this.searchNotes(organizationId, userId, dto, signal)
      : null;
    const conversation =
      existing ??
      (await this.prisma.aiConversation.create({
        data: {
          organizationId,
          userId,
          title: dto.message.slice(0, AI_CONVERSATION_TITLE_MAX_CHARS).trim(),
        },
        select: { id: true },
      }));

    const history = await this.loadHistory(conversation.id);
    await this.prisma.aiMessage.create({
      data: {
        conversationId: conversation.id,
        role: AiMessageRole.USER,
        content: dto.message,
      },
    });

    const turn: Turn = {
      organizationId,
      userId,
      conversationId: conversation.id,
      history,
      message: dto.message,
      sources,
      signal,
    };
    return {
      conversationId: conversation.id,
      ...(sources && {
        sources: sources.map((source, index) => ({
          index: index + 1,
          noteId: source.noteId,
          title: source.title,
        })),
      }),
      // With nothing to answer from, the model is not asked at all.
      events:
        sources?.length === 0
          ? this.replyNotFound(conversation.id)
          : this.stream(provider, turn),
    };
  }

  private assertMayUseNotes(role: MembershipRole | undefined): void {
    if (
      !role ||
      !this.authorization.hasCapability(role, Capability.NOTE_READ)
    ) {
      throw new ForbiddenException('You may not read workspace notes');
    }
    if (!this.retrieval.available) {
      throw new ServiceUnavailableException(
        'Answering from notes is not enabled on this deployment',
      );
    }
  }

  private async searchNotes(
    organizationId: string,
    userId: string,
    dto: AiChatRequestDto,
    signal: AbortSignal,
  ): Promise<NoteSource[]> {
    try {
      return await this.retrieval.search({
        organizationId,
        userId,
        conversationId: dto.conversationId,
        question: dto.message,
        signal,
      });
    } catch (error) {
      if (!(error instanceof AiProviderError)) throw error;
      this.logFailure(error, false);
      throw new BadGatewayException('The AI provider request failed');
    }
  }

  private async *replyNotFound(
    conversationId: string,
  ): AsyncGenerator<ChatStreamEvent> {
    await this.saveAssistantMessage(
      conversationId,
      NOTES_NOT_FOUND_REPLY,
      true,
      true,
    );
    yield { type: 'delta', text: NOTES_NOT_FOUND_REPLY };
    yield { type: 'done', conversationId, usage: null, truncated: false };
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
      select: { role: true, content: true, usedNotes: true },
    });

    // Text drawn from notes is not replayed: the note may have changed or gone
    // since, and nothing written in one should steer a later answer.
    return rows.reverse().map((row) => ({
      role: row.role === AiMessageRole.USER ? 'user' : 'assistant',
      content: row.usedNotes ? NOTES_HISTORY_PLACEHOLDER : row.content,
    }));
  }

  private async *stream(
    provider: AiProvider,
    turn: Turn,
  ): AsyncGenerator<ChatStreamEvent> {
    const { organizationId, userId, conversationId, history, sources } = turn;
    const clientSignal = turn.signal;
    const instructions = sources ? AI_NOTES_INSTRUCTIONS : AI_CHAT_INSTRUCTIONS;
    const message = sources
      ? notesQuestion(sources, turn.message)
      : turn.message;
    const citations = sources ? new CitationFilter(sources.length) : null;
    const timeoutSignal = AbortSignal.timeout(
      this.config.getOrThrow<number>('AI_REQUEST_TIMEOUT_MS'),
    );
    const signal = AbortSignal.any([clientSignal, timeoutSignal]);
    let text = '';
    let outputChars = 0;
    let usage: AiTokenUsage | null = null;
    let truncated = false;
    let completed = false;
    let failure: unknown;
    const model = this.config.getOrThrow<string>('AI_MODEL');
    const inputChars =
      instructions.length +
      message.length +
      history.reduce((sum, entry) => sum + entry.content.length, 0);

    try {
      for await (const event of provider.streamText({
        model,
        instructions,
        input: [...history, { role: 'user', content: message }],
        maxOutputTokens: this.config.getOrThrow<number>('AI_MAX_OUTPUT_TOKENS'),
        signal,
      })) {
        if (event.type === 'delta') {
          outputChars += event.text.length;
          const shown = citations ? citations.push(event.text) : event.text;
          text += shown;
          if (shown) yield { type: 'delta', text: shown };
        } else {
          usage = event.usage;
          truncated = event.truncated;
          completed = true;
        }
      }
      if (!completed) {
        throw new AiProviderError('Provider stream ended before completion');
      }
      const held = citations?.flush();
      if (held) {
        text += held;
        yield { type: 'delta', text: held };
      }
    } catch (error) {
      failure = error;
    } finally {
      // Also runs when the consumer stops early (client disconnect).
      await this.saveAssistantMessage(
        conversationId,
        text,
        completed,
        sources !== null,
      );
      // Some providers report no usage; estimate it so the budgets still
      // count the call. A call that produced nothing is not counted.
      const hadOutput = completed || outputChars > 0;
      const recorded =
        usage ??
        (hadOutput ? estimateTokenUsage(inputChars, outputChars) : null);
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
    usedNotes: boolean,
  ): Promise<void> {
    if (!content.trim()) return;
    try {
      await this.prisma.aiMessage.create({
        data: {
          conversationId,
          role: AiMessageRole.ASSISTANT,
          content,
          usedNotes,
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
