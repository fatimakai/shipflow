import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiUsageService } from '../ai/ai-usage.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { Capability } from '../authorization/capability';
import type { OrganizationContext } from '../authorization/organization-context.service';
import type { EnvironmentVariables } from '../config/env.validation';
import { PrismaService } from '../database/prisma.service';
import type { Prisma } from '../generated/prisma/client';
import { NoteIngestStatus } from '../generated/prisma/enums';
import type { PaginationQueryDto } from '../organizations/dto/organization-request.dto';
import { CreateNoteDto, UpdateNoteDto } from './dto/note-request.dto';
import type {
  NoteIndexStatus,
  NoteListResponseDto,
  NoteResponseDto,
  NotesStatusResponseDto,
  NoteSummaryResponseDto,
} from './dto/note-response.dto';
import { codePointLength, noteContentHash } from './note-content';
import { NoteIngestService } from './note-ingest.service';
import { NOTE_EXCERPT_CHARS } from './notes.constants';

const NOTE_SELECT = {
  id: true,
  authorId: true,
  title: true,
  body: true,
  contentHash: true,
  createdAt: true,
  updatedAt: true,
  author: { select: { id: true, displayName: true } },
  ingestJob: { select: { status: true } },
  chunks: { select: { embeddingModel: true }, take: 1 },
} satisfies Prisma.NoteSelect;

type NoteRow = Prisma.NoteGetPayload<{ select: typeof NOTE_SELECT }>;

interface NoteUsage {
  count: number;
  bodyChars: number;
}

/** `model` is null when indexing is off. */
function indexStatusOf(note: NoteRow, model: string | null): NoteIndexStatus {
  switch (note.ingestJob?.status) {
    case NoteIngestStatus.SUCCEEDED:
      // Chunks from another model are not searched until indexed again.
      return !model || note.chunks[0]?.embeddingModel === model
        ? 'indexed'
        : 'not_indexed';
    case NoteIngestStatus.PENDING:
    case NoteIngestStatus.PROCESSING:
      return model ? 'indexing' : 'not_indexed';
    default:
      return 'not_indexed';
  }
}

@Injectable()
export class NotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly ingest: NoteIngestService,
    private readonly aiUsage: AiUsageService,
  ) {}

  async status(organizationId: string): Promise<NotesStatusResponseDto> {
    const usage = await this.usage(this.prisma, organizationId);
    return {
      indexingEnabled: this.ingest.model !== null,
      noteCount: usage.count,
      maxNotes: this.maxNotes,
      totalBodyChars: usage.bodyChars,
      maxTotalBodyChars: this.maxTotalBodyChars,
    };
  }

  async list(
    context: OrganizationContext,
    userId: string,
    query: PaginationQueryDto,
  ): Promise<NoteListResponseDto> {
    const where = { organizationId: context.organization.id };
    const [rows, total] = await Promise.all([
      this.prisma.note.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        select: NOTE_SELECT,
      }),
      this.prisma.note.count({ where }),
    ]);

    return {
      items: rows.map((note) => this.toSummary(note, context, userId)),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    };
  }

  async get(
    context: OrganizationContext,
    userId: string,
    noteId: string,
  ): Promise<NoteResponseDto> {
    const note = await this.find(this.prisma, context.organization.id, noteId);
    return this.toDetail(note, context, userId);
  }

  async create(
    context: OrganizationContext,
    userId: string,
    dto: CreateNoteDto,
  ): Promise<NoteResponseDto> {
    const organizationId = context.organization.id;
    const note = await this.prisma.$transaction(async (transaction) => {
      await this.lockNotes(transaction, organizationId);
      const usage = await this.usage(transaction, organizationId);
      if (usage.count >= this.maxNotes) {
        throw new ConflictException(
          `This workspace has reached its limit of ${this.maxNotes} notes; delete one to add another`,
        );
      }
      this.assertTotalSize(usage.bodyChars + codePointLength(dto.body));

      return transaction.note.create({
        data: {
          organizationId,
          authorId: userId,
          title: dto.title,
          body: dto.body,
          contentHash: noteContentHash(dto.title, dto.body),
          ingestJob: { create: {} },
        },
        select: NOTE_SELECT,
      });
    });

    this.ingest.schedule({ noteId: note.id, organizationId, userId });
    return this.toDetail(note, context, userId);
  }

  async update(
    context: OrganizationContext,
    userId: string,
    noteId: string,
    dto: UpdateNoteDto,
  ): Promise<NoteResponseDto> {
    if (dto.title === undefined && dto.body === undefined) {
      throw new BadRequestException('Send a title, a body or both');
    }
    const organizationId = context.organization.id;

    const note = await this.prisma.$transaction(async (transaction) => {
      await this.lockNotes(transaction, organizationId);
      const existing = await this.find(transaction, organizationId, noteId);
      this.assertCanEdit(existing, context, userId);

      const title = dto.title ?? existing.title;
      const body = dto.body ?? existing.body;
      const contentHash = noteContentHash(title, body);
      // Nothing to re-embed, and nothing to change.
      if (contentHash === existing.contentHash) return existing;

      // A shorter body is always allowed, even if a lowered limit is exceeded.
      const growth = codePointLength(body) - codePointLength(existing.body);
      if (growth > 0) {
        const usage = await this.usage(transaction, organizationId);
        this.assertTotalSize(usage.bodyChars + growth);
      }

      // The note row is written first, so this and the indexer lock in the
      // same order.
      const updated = await transaction.note.update({
        where: { id: noteId, organizationId },
        data: {
          title,
          body,
          contentHash,
          ingestJob: {
            upsert: {
              create: {},
              update: {
                status: NoteIngestStatus.PENDING,
                attempts: 0,
                lastError: null,
              },
            },
          },
        },
        select: NOTE_SELECT,
      });
      // Old text stops being retrievable in the same transaction as the edit.
      await transaction.noteChunk.deleteMany({
        where: { noteId, organizationId },
      });
      return updated;
    });

    this.ingest.schedule({ noteId, organizationId, userId });
    return this.toDetail(note, context, userId);
  }

  /** Indexes a note again: after a failure, or a change of embedding model. */
  async reindex(
    context: OrganizationContext,
    userId: string,
    noteId: string,
  ): Promise<NoteResponseDto> {
    if (!this.ingest.model) {
      throw new ServiceUnavailableException(
        'Note indexing is not enabled on this deployment',
      );
    }
    const organizationId = context.organization.id;
    const existing = await this.find(this.prisma, organizationId, noteId);
    this.assertCanEdit(existing, context, userId);
    // Answer 429 now rather than fail silently in the background.
    await this.aiUsage.assertWithinIngestBudget(organizationId);

    const pending = {
      status: NoteIngestStatus.PENDING,
      attempts: 0,
      lastError: null,
    };
    await this.prisma.noteIngestJob.upsert({
      where: { noteId, organizationId },
      create: { noteId, organizationId },
      update: pending,
    });
    const note = await this.find(this.prisma, organizationId, noteId);

    this.ingest.schedule({ noteId, organizationId, userId });
    return this.toDetail(note, context, userId);
  }

  async remove(
    context: OrganizationContext,
    userId: string,
    noteId: string,
  ): Promise<void> {
    const organizationId = context.organization.id;
    await this.prisma.$transaction(async (transaction) => {
      await this.lockNotes(transaction, organizationId);
      const existing = await this.find(transaction, organizationId, noteId);
      this.assertCanEdit(existing, context, userId);
      // Chunks and the ingest job go with it (ON DELETE CASCADE).
      await transaction.note.delete({ where: { id: noteId, organizationId } });
    });
  }

  private get maxNotes(): number {
    return this.config.getOrThrow<number>('NOTES_MAX_PER_ORG');
  }

  private get maxTotalBodyChars(): number {
    return this.config.getOrThrow<number>('NOTES_MAX_TOTAL_BODY_CHARS_PER_ORG');
  }

  private assertTotalSize(bodyChars: number): void {
    if (bodyChars > this.maxTotalBodyChars) {
      throw new ConflictException(
        `This would take the workspace's notes over ${this.maxTotalBodyChars} characters in total`,
      );
    }
  }

  /** Serialises writes per organization so the limits cannot be raced past. */
  private async lockNotes(
    transaction: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<void> {
    await transaction.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`notes:${organizationId}`}, 0))::text`;
  }

  private async usage(
    client: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<NoteUsage> {
    const [row] = await client.$queryRaw<
      { count: number; body_chars: number }[]
    >`SELECT COUNT(*)::int AS count,
             COALESCE(SUM(char_length("body")), 0)::int AS body_chars
      FROM "notes"
      WHERE "organization_id" = ${organizationId}::uuid`;
    return { count: row.count, bodyChars: row.body_chars };
  }

  private async find(
    client: Prisma.TransactionClient,
    organizationId: string,
    noteId: string,
  ): Promise<NoteRow> {
    const note = await client.note.findFirst({
      where: { id: noteId, organizationId },
      select: NOTE_SELECT,
    });
    if (!note) throw new NotFoundException('Note not found');
    return note;
  }

  private canEdit(
    note: NoteRow,
    context: OrganizationContext,
    userId: string,
  ): boolean {
    return (
      this.authorization.hasCapability(context.role, Capability.NOTE_MANAGE) ||
      (note.authorId === userId &&
        this.authorization.hasCapability(context.role, Capability.NOTE_WRITE))
    );
  }

  private assertCanEdit(
    note: NoteRow,
    context: OrganizationContext,
    userId: string,
  ): void {
    if (!this.canEdit(note, context, userId)) {
      throw new ForbiddenException('You can only change your own notes');
    }
  }

  private toSummary(
    note: NoteRow,
    context: OrganizationContext,
    userId: string,
  ): NoteSummaryResponseDto {
    return {
      id: note.id,
      title: note.title,
      excerpt: [...note.body].slice(0, NOTE_EXCERPT_CHARS).join(''),
      author: note.author,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      indexStatus: indexStatusOf(note, this.ingest.model),
      canEdit: this.canEdit(note, context, userId),
    };
  }

  private toDetail(
    note: NoteRow,
    context: OrganizationContext,
    userId: string,
  ): NoteResponseDto {
    return { ...this.toSummary(note, context, userId), body: note.body };
  }
}
