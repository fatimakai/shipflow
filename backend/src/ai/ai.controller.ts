import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  HttpStatus,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Audit } from '../audit/audit-event.decorator';
import { AuditEvent } from '../audit/audit.constants';
import { AccessTokenGuard } from '../auth/access-token.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import {
  CurrentOrganizationContext,
  RequireOrganizationCapabilities,
} from '../authorization/authorization.decorators';
import { Capability } from '../authorization/capability';
import type { OrganizationContext } from '../authorization/organization-context.service';
import { API_VERSION } from '../common/http/api.constants';
import { ApiStandardErrors } from '../common/http/decorators/api-standard-errors.decorator';
import { SkipRequestTimeout } from '../common/http/skip-request-timeout.decorator';
import { AiActivitySummaryService } from './ai-activity-summary.service';
import { AiChatService } from './ai-chat.service';
import { AI_CHAT_RATE_LIMIT, AI_PROVIDER } from './ai.constants';
import type { AiProvider } from './ai.types';
import {
  ActivitySummaryRequestDto,
  ActivitySummaryResponseDto,
} from './dto/activity-summary.dto';
import { AiChatRequestDto } from './dto/chat-request.dto';
import { AiStatusResponseDto } from './dto/ai-status.dto';
import { SseWriter } from './sse-writer';
import { GuestAccess } from '../auth/guest-access.decorator';

@ApiTags('AI')
@ApiBearerAuth('access-token')
@ApiStandardErrors()
@UseGuards(AccessTokenGuard)
@GuestAccess('deny')
@Controller({
  path: 'organizations/:organizationId/ai',
  version: API_VERSION,
})
export class AiController {
  constructor(
    private readonly chat: AiChatService,
    private readonly summaries: AiActivitySummaryService,
    @Inject(AI_PROVIDER) private readonly provider: AiProvider | null,
  ) {}

  @Get('status')
  @RequireOrganizationCapabilities(Capability.AI_USE)
  @ApiOperation({
    summary: 'Report whether the AI assistant is available',
    description:
      '`enabled` is false when AI_ENABLED is off or the provider is not ' +
      'configured; the chat and summary routes answer 503 in that case.',
  })
  @ApiOkResponse({ type: AiStatusResponseDto })
  getStatus(): AiStatusResponseDto {
    return { enabled: this.provider !== null };
  }

  @Post('chat')
  @Audit({
    eventType: AuditEvent.AI_CHAT,
    organization: { source: 'param', key: 'organizationId' },
  })
  @HttpCode(HttpStatus.OK)
  // The handler enforces AI_REQUEST_TIMEOUT_MS itself; the global limit would
  // cut a healthy stream short.
  @SkipRequestTimeout()
  @Throttle({
    default: { limit: AI_CHAT_RATE_LIMIT.limit, ttl: AI_CHAT_RATE_LIMIT.ttlMs },
  })
  @RequireOrganizationCapabilities(Capability.AI_USE)
  @ApiOperation({
    summary: 'Stream an AI assistant answer as server-sent events',
    description:
      'Responds with text/event-stream. Events: `conversation` {conversationId}, ' +
      '`sources` {sources: [{index, noteId, title}]} when `useNotes` is set, ' +
      '`delta` {text}, `done` {conversationId, usage, truncated} and, if the ' +
      'provider fails after the stream starts, `error` {statusCode, message}. ' +
      'Failures before the stream starts are ordinary JSON errors.',
  })
  @ApiProduces('text/event-stream')
  @ApiOkResponse({ description: 'A text/event-stream response' })
  async streamChat(
    @CurrentOrganizationContext() context: OrganizationContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AiChatRequestDto,
    @Res() response: Response,
  ): Promise<void> {
    const abort = new AbortController();
    // Fires on client disconnect; harmless after a normal finish.
    response.on('close', () => {
      if (!response.writableFinished) abort.abort();
    });

    const opened = await this.chat.open(
      context.organization.id,
      user.id,
      dto,
      abort.signal,
      context.role,
    );
    const sse = new SseWriter(response);
    sse.start();
    sse.send('conversation', { conversationId: opened.conversationId });
    if (opened.sources) sse.send('sources', { sources: opened.sources });

    try {
      for await (const event of opened.events) {
        if (abort.signal.aborted) break;
        if (event.type === 'delta') {
          sse.send('delta', { text: event.text });
        } else {
          sse.send('done', {
            conversationId: event.conversationId,
            usage: event.usage,
            truncated: event.truncated,
          });
        }
      }
    } catch (error) {
      sse.sendError(error);
      sse.end();
      throw error;
    }

    sse.end();
  }

  @Post('activity-summary')
  @Audit({
    eventType: AuditEvent.AI_ACTIVITY_SUMMARY,
    organization: { source: 'param', key: 'organizationId' },
  })
  @HttpCode(HttpStatus.OK)
  @SkipRequestTimeout()
  @Throttle({
    default: { limit: AI_CHAT_RATE_LIMIT.limit, ttl: AI_CHAT_RATE_LIMIT.ttlMs },
  })
  @RequireOrganizationCapabilities(Capability.AI_USE)
  @ApiOperation({
    summary: 'Summarise recent workspace activity as validated JSON',
    description:
      'Aggregates the organization audit log and asks the model for a ' +
      'structured summary. The model output is validated against a schema ' +
      'before it is returned; invalid output yields 502.',
  })
  @ApiOkResponse({ type: ActivitySummaryResponseDto })
  async summariseActivity(
    @CurrentOrganizationContext() context: OrganizationContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ActivitySummaryRequestDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ActivitySummaryResponseDto> {
    const abort = new AbortController();
    response.on('close', () => {
      if (!response.writableFinished) abort.abort();
    });

    return this.summaries.summarize(
      context.organization.id,
      user.id,
      dto.days,
      abort.signal,
    );
  }
}
