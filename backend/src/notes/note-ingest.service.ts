import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiUsageService, estimateTokenUsage } from '../ai/ai-usage.service';
import { AiProviderError } from '../ai/ai.types';
import { embeddingTemplates, formatDocument } from '../ai/embedding-text';
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_PROVIDER,
  type EmbeddingProvider,
} from '../ai/embedding.types';
import type { EnvironmentVariables } from '../config/env.validation';
import { PrismaService } from '../database/prisma.service';
import type { Prisma } from '../generated/prisma/client';
import { AiUsageFeature, NoteIngestStatus } from '../generated/prisma/enums';
import { chunkText } from './note-chunking';
import {
  NOTE_EMBED_BATCH_SIZE,
  NOTE_INGEST_MAX_ATTEMPTS,
  NOTE_INGEST_SWEEP_LIMIT,
} from './notes.constants';

interface IngestTarget {
  noteId: string;
  organizationId: string;
  /** Who caused the work; absent for the startup sweep. */
  userId?: string | null;
}

interface EmbeddedChunk {
  content: string;
  vector: number[];
}

/** A short label for the job row and logs; never note or provider text. */
function failureReason(error: unknown): string {
  if (error instanceof AiProviderError) {
    const status = error.providerStatus ? ` (${error.providerStatus})` : '';
    return `${error.message}${status}`.slice(0, 200);
  }
  return 'internal_error';
}

/**
 * Turns saved notes into searchable chunks. It runs in this process after the
 * save, with one sweep at startup for unfinished work: no queue and no timer,
 * so an idle database can sleep. A failure leaves the note saved and marked
 * as not indexed.
 */
@Injectable()
export class NoteIngestService implements OnApplicationBootstrap {
  private readonly logger = new Logger(NoteIngestService.name);
  private readonly running = new Set<Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly usage: AiUsageService,
    @Inject(EMBEDDING_PROVIDER)
    private readonly provider: EmbeddingProvider | null,
  ) {}

  /** The model notes are indexed with, or null when indexing is off. */
  get model(): string | null {
    if (!this.provider) return null;
    return this.config.get<string | undefined>('AI_EMBEDDING_MODEL') ?? null;
  }

  onApplicationBootstrap(): void {
    if (this.model) this.track(this.sweep());
  }

  /** Starts indexing a note whose job is pending, without waiting for it. */
  schedule(target: IngestTarget): void {
    if (this.model) {
      this.track(this.ingest(target, { status: NoteIngestStatus.PENDING }));
    }
  }

  /** Resolves once nothing is being indexed. */
  async whenIdle(): Promise<void> {
    while (this.running.size > 0) await Promise.all(this.running);
  }

  private track(task: Promise<void>): void {
    const tracked: Promise<void> = task
      .catch(() => this.logger.error('Note indexing stopped unexpectedly'))
      .then(() => {
        this.running.delete(tracked);
      });
    this.running.add(tracked);
  }

  /**
   * Picks up work a previous run left behind, one note at a time. A job still
   * marked as processing belongs to a process that has gone; if it has not (an
   * overlapping deploy), indexing twice gives the same result.
   */
  private async sweep(): Promise<void> {
    const unfinished: Prisma.NoteIngestJobWhereInput = {
      OR: [
        { status: NoteIngestStatus.PENDING },
        {
          status: {
            in: [NoteIngestStatus.PROCESSING, NoteIngestStatus.FAILED],
          },
          attempts: { lt: NOTE_INGEST_MAX_ATTEMPTS },
        },
      ],
    };
    const jobs = await this.prisma.noteIngestJob.findMany({
      where: { ...unfinished, note: { organization: { deletedAt: null } } },
      orderBy: { createdAt: 'asc' },
      take: NOTE_INGEST_SWEEP_LIMIT,
      select: { noteId: true, organizationId: true },
    });
    for (const job of jobs) await this.ingest(job, unfinished);
  }

  private async ingest(
    { noteId, organizationId, userId }: IngestTarget,
    claimable: Prisma.NoteIngestJobWhereInput,
  ): Promise<void> {
    const model = this.model;
    if (!model) return;

    const claimed = await this.prisma.noteIngestJob.updateMany({
      where: { AND: [{ noteId, organizationId }, claimable] },
      data: {
        status: NoteIngestStatus.PROCESSING,
        attempts: { increment: 1 },
      },
    });
    if (claimed.count === 0) return;

    const note = await this.prisma.note.findFirst({
      where: { id: noteId, organizationId },
      select: { authorId: true, title: true, body: true, contentHash: true },
    });
    if (!note) return;

    try {
      const chunks = await this.embed(
        { noteId, organizationId, userId: userId ?? note.authorId },
        model,
        note.title,
        chunkText(note.body),
      );
      await this.store(
        { noteId, organizationId },
        model,
        note.contentHash,
        chunks,
      );
    } catch (error) {
      const overLimit =
        error instanceof HttpException &&
        error.getStatus() === Number(HttpStatus.TOO_MANY_REQUESTS);
      const reason = overLimit ? 'daily_limit_reached' : failureReason(error);
      this.logger.warn({ event: 'notes.ingest.failed', noteId, reason });
      // Only if the note is still the text that failed; an edit starts over.
      await this.prisma.noteIngestJob.updateMany({
        where: {
          noteId,
          organizationId,
          status: NoteIngestStatus.PROCESSING,
          note: { contentHash: note.contentHash },
        },
        data: {
          status: NoteIngestStatus.FAILED,
          lastError: reason,
          // Waiting for tomorrow's allowance does not use up a retry.
          ...(overLimit && { attempts: { decrement: 1 } }),
        },
      });
    }
  }

  private async embed(
    { organizationId, userId }: IngestTarget,
    model: string,
    title: string,
    contents: string[],
  ): Promise<EmbeddedChunk[]> {
    const templates = embeddingTemplates(model, {
      query: this.config.get<string | undefined>('AI_EMBEDDING_QUERY_TEMPLATE'),
      document: this.config.get<string | undefined>(
        'AI_EMBEDDING_DOCUMENT_TEMPLATE',
      ),
    });
    const timeoutMs = this.config.getOrThrow<number>('AI_REQUEST_TIMEOUT_MS');
    const chunks: EmbeddedChunk[] = [];

    for (let at = 0; at < contents.length; at += NOTE_EMBED_BATCH_SIZE) {
      const batch = contents.slice(at, at + NOTE_EMBED_BATCH_SIZE);
      await this.usage.assertWithinIngestBudget(organizationId);
      const vectors = await this.provider!.embed({
        model,
        texts: batch.map((text) => formatDocument(templates, title, text)),
        signal: AbortSignal.timeout(timeoutMs),
        onCall: (call) =>
          this.usage.record({
            organizationId,
            userId: userId ?? undefined,
            feature: AiUsageFeature.EMBEDDING_INGEST,
            model,
            usage:
              call.inputTokens === null
                ? estimateTokenUsage(call.inputChars, 0)
                : { inputTokens: call.inputTokens, outputTokens: 0 },
            ...(call.inputTokens === null && { estimated: true }),
          }),
      });

      if (vectors.length !== batch.length) {
        throw new AiProviderError(
          `Got ${vectors.length} embeddings for ${batch.length} texts`,
        );
      }
      for (const [index, vector] of vectors.entries()) {
        if (vector.length !== EMBEDDING_DIMENSIONS) {
          throw new AiProviderError(
            `Embedding has ${vector.length} dimensions, expected ${EMBEDDING_DIMENSIONS}`,
          );
        }
        chunks.push({ content: batch[index], vector });
      }
    }
    return chunks;
  }

  /** Replaces a note's chunks, unless the note changed while being embedded. */
  private async store(
    { noteId, organizationId }: IngestTarget,
    model: string,
    contentHash: string,
    chunks: EmbeddedChunk[],
  ): Promise<void> {
    await this.prisma.$transaction(async (transaction) => {
      // The lock makes a concurrent edit or delete wait, or be seen here.
      const [current] = await transaction.$queryRaw<
        { content_hash: string }[]
      >`SELECT "content_hash" FROM "notes"
        WHERE "id" = ${noteId}::uuid
          AND "organization_id" = ${organizationId}::uuid
        FOR UPDATE`;
      if (current?.content_hash !== contentHash) return;

      await transaction.noteChunk.deleteMany({
        where: { noteId, organizationId },
      });
      for (const [index, chunk] of chunks.entries()) {
        await transaction.$executeRaw`
          INSERT INTO "note_chunks" ("organization_id", "note_id",
            "chunk_index", "content", "embedding", "embedding_model",
            "content_hash")
          VALUES (${organizationId}::uuid, ${noteId}::uuid, ${index},
            ${chunk.content}, ${`[${chunk.vector.join(',')}]`}::vector,
            ${model}, ${contentHash})`;
      }
      await transaction.noteIngestJob.update({
        where: { noteId, organizationId },
        data: { status: NoteIngestStatus.SUCCEEDED, lastError: null },
      });
    });
  }
}
