import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Audit } from '../audit/audit-event.decorator';
import { AuditEvent } from '../audit/audit.constants';
import { AccessTokenGuard } from '../auth/access-token.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { GuestAccess } from '../auth/guest-access.decorator';
import {
  CurrentOrganizationContext,
  RequireOrganizationCapabilities,
} from '../authorization/authorization.decorators';
import { Capability } from '../authorization/capability';
import type { OrganizationContext } from '../authorization/organization-context.service';
import { API_VERSION } from '../common/http/api.constants';
import { ApiStandardErrors } from '../common/http/decorators/api-standard-errors.decorator';
import { ApiErrorResponseDto } from '../common/http/dto/api-error-response.dto';
import { PaginationQueryDto } from '../organizations/dto/organization-request.dto';
import { CreateNoteDto, UpdateNoteDto } from './dto/note-request.dto';
import {
  NoteListResponseDto,
  NoteMessageResponseDto,
  NoteResponseDto,
  NotesStatusResponseDto,
} from './dto/note-response.dto';
import { NotesAvailabilityGuard } from './notes-availability';
import { NOTE_REINDEX_RATE_LIMIT } from './notes.constants';
import { NotesService } from './notes.service';

@ApiTags('Notes')
@ApiBearerAuth('access-token')
@ApiStandardErrors()
// Availability first: where notes are off, these routes do not exist.
@UseGuards(NotesAvailabilityGuard, AccessTokenGuard)
@GuestAccess('deny')
@Controller({
  path: 'organizations/:organizationId/notes',
  version: API_VERSION,
})
export class NotesController {
  constructor(private readonly notes: NotesService) {}

  // Declared before ':noteId' so "status" is not read as a note id.
  @Get('status')
  @RequireOrganizationCapabilities(Capability.NOTE_READ)
  @ApiOperation({
    summary: 'Report note usage, limits and whether notes are indexed',
    description: 'Answers 404 where workspace notes are unavailable.',
  })
  @ApiOkResponse({ type: NotesStatusResponseDto })
  getStatus(
    @CurrentOrganizationContext() context: OrganizationContext,
  ): Promise<NotesStatusResponseDto> {
    return this.notes.status(context.organization.id);
  }

  @Get()
  @RequireOrganizationCapabilities(Capability.NOTE_READ)
  @ApiOperation({ summary: 'List workspace notes, most recently edited first' })
  @ApiOkResponse({ type: NoteListResponseDto })
  listNotes(
    @CurrentOrganizationContext() context: OrganizationContext,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PaginationQueryDto,
  ): Promise<NoteListResponseDto> {
    return this.notes.list(context, user.id, query);
  }

  @Get(':noteId')
  @RequireOrganizationCapabilities(Capability.NOTE_READ)
  @ApiOperation({ summary: 'Get one workspace note' })
  @ApiOkResponse({ type: NoteResponseDto })
  getNote(
    @CurrentOrganizationContext() context: OrganizationContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('noteId', ParseUUIDPipe) noteId: string,
  ): Promise<NoteResponseDto> {
    return this.notes.get(context, user.id, noteId);
  }

  @Post()
  @Audit({
    eventType: AuditEvent.NOTE_CREATED,
    organization: { source: 'param', key: 'organizationId' },
    target: { type: 'note', source: 'response', key: 'id' },
  })
  @RequireOrganizationCapabilities(Capability.NOTE_WRITE)
  @ApiOperation({ summary: 'Create a workspace note' })
  @ApiCreatedResponse({ type: NoteResponseDto })
  @ApiConflictResponse({
    type: ApiErrorResponseDto,
    description: 'The workspace note count or total size limit is reached',
  })
  createNote(
    @CurrentOrganizationContext() context: OrganizationContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateNoteDto,
  ): Promise<NoteResponseDto> {
    return this.notes.create(context, user.id, dto);
  }

  @Patch(':noteId')
  @Audit({
    eventType: AuditEvent.NOTE_UPDATED,
    organization: { source: 'param', key: 'organizationId' },
    target: { type: 'note', source: 'param', key: 'noteId' },
  })
  @RequireOrganizationCapabilities(Capability.NOTE_WRITE)
  @ApiOperation({
    summary: 'Edit a note (your own, or any with note:manage)',
  })
  @ApiOkResponse({ type: NoteResponseDto })
  @ApiConflictResponse({ type: ApiErrorResponseDto })
  updateNote(
    @CurrentOrganizationContext() context: OrganizationContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('noteId', ParseUUIDPipe) noteId: string,
    @Body() dto: UpdateNoteDto,
  ): Promise<NoteResponseDto> {
    return this.notes.update(context, user.id, noteId, dto);
  }

  @Post(':noteId/reindex')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({
    default: {
      limit: NOTE_REINDEX_RATE_LIMIT.limit,
      ttl: NOTE_REINDEX_RATE_LIMIT.ttlMs,
    },
  })
  @RequireOrganizationCapabilities(Capability.NOTE_WRITE)
  @ApiOperation({
    summary:
      'Index a note for search again (your own, or any with note:manage)',
  })
  @ApiAcceptedResponse({ type: NoteResponseDto })
  @ApiTooManyRequestsResponse({
    type: ApiErrorResponseDto,
    description: 'Too many requests, or the daily indexing allowance is used',
  })
  @ApiServiceUnavailableResponse({
    type: ApiErrorResponseDto,
    description: 'Note indexing is not enabled',
  })
  reindexNote(
    @CurrentOrganizationContext() context: OrganizationContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('noteId', ParseUUIDPipe) noteId: string,
  ): Promise<NoteResponseDto> {
    return this.notes.reindex(context, user.id, noteId);
  }

  @Delete(':noteId')
  @Audit({
    eventType: AuditEvent.NOTE_DELETED,
    organization: { source: 'param', key: 'organizationId' },
    target: { type: 'note', source: 'param', key: 'noteId' },
  })
  @RequireOrganizationCapabilities(Capability.NOTE_WRITE)
  @ApiOperation({
    summary: 'Delete a note (your own, or any with note:manage)',
  })
  @ApiOkResponse({ type: NoteMessageResponseDto })
  async deleteNote(
    @CurrentOrganizationContext() context: OrganizationContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('noteId', ParseUUIDPipe) noteId: string,
  ): Promise<NoteMessageResponseDto> {
    await this.notes.remove(context, user.id, noteId);
    return { message: 'Note deleted' };
  }
}
