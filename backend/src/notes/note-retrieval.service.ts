import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiUsageService, estimateTokenUsage } from '../ai/ai-usage.service';
import { configuredTemplates } from '../ai/embedding.providers';
import { formatQuery } from '../ai/embedding-text';
import {
  EMBEDDING_PROVIDER,
  type EmbeddingProvider,
} from '../ai/embedding.types';
import type { EnvironmentVariables } from '../config/env.validation';
import { PrismaService } from '../database/prisma.service';
import { Prisma } from '../generated/prisma/client';
import { AiUsageFeature } from '../generated/prisma/enums';
import { NOTE_RETRIEVAL_TOP_K } from './notes.constants';

/** One note that matched a question, with its matching passages. */
export interface NoteSource {
  noteId: string;
  title: string;
  passages: string[];
}

interface ChunkRow {
  note_id: string;
  title: string;
  content: string;
}

export interface NoteSearch {
  /** From the verified request context, never from the request body. */
  organizationId: string;
  userId: string;
  conversationId?: string;
  question: string;
  signal?: AbortSignal;
}

@Injectable()
export class NoteRetrievalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly usage: AiUsageService,
    @Inject(EMBEDDING_PROVIDER)
    private readonly provider: EmbeddingProvider | null,
  ) {}

  /** False when no embedding model is configured. */
  get available(): boolean {
    return this.model !== null;
  }

  private get model(): string | null {
    if (!this.provider) return null;
    return this.config.get<string | undefined>('AI_EMBEDDING_MODEL') || null;
  }

  /**
   * The closest passages of the organization's notes, grouped by note, best
   * first. The caller checks the assistant budget; the question's embedding is
   * counted towards it.
   */
  async search(search: NoteSearch): Promise<NoteSource[]> {
    const model = this.model;
    if (!model) return [];

    const timeout = AbortSignal.timeout(
      this.config.getOrThrow<number>('AI_REQUEST_TIMEOUT_MS'),
    );
    const [vector] = await this.provider!.embed({
      model,
      texts: [
        formatQuery(configuredTemplates(this.config, model), search.question),
      ],
      signal: search.signal
        ? AbortSignal.any([search.signal, timeout])
        : timeout,
      onCall: (call) =>
        this.usage.record({
          organizationId: search.organizationId,
          userId: search.userId,
          conversationId: search.conversationId,
          feature: AiUsageFeature.EMBEDDING_QUERY,
          model,
          usage:
            call.inputTokens === null
              ? estimateTokenUsage(call.inputChars, 0)
              : { inputTokens: call.inputTokens, outputTokens: 0 },
          ...(call.inputTokens === null && { estimated: true }),
        }),
    });

    return this.nearest(search.organizationId, model, vector);
  }

  /**
   * Exact nearest-neighbour search. Both tables are filtered by organization,
   * and the hash join hides any chunk that no longer matches its note.
   */
  private async nearest(
    organizationId: string,
    model: string,
    vector: number[],
  ): Promise<NoteSource[]> {
    const target = `[${vector.join(',')}]`;
    const minimum = this.config.get<number | undefined>(
      'AI_RETRIEVAL_MIN_SIMILARITY',
    );
    // Anything but a number is unset: a blank setting reads back as "".
    const closeEnough =
      typeof minimum !== 'number'
        ? Prisma.empty
        : Prisma.sql`AND 1 - (c."embedding" <=> ${target}::vector) >= ${minimum}::float8`;

    const rows = await this.prisma.$queryRaw<ChunkRow[]>`
      SELECT c."note_id", n."title", c."content"
      FROM "note_chunks" c
      JOIN "notes" n
        ON n."id" = c."note_id"
       AND n."organization_id" = c."organization_id"
       AND n."content_hash" = c."content_hash"
      JOIN "organizations" o
        ON o."id" = c."organization_id" AND o."deleted_at" IS NULL
      WHERE c."organization_id" = ${organizationId}::uuid
        AND n."organization_id" = ${organizationId}::uuid
        AND c."embedding_model" = ${model}
        ${closeEnough}
      ORDER BY c."embedding" <=> ${target}::vector, c."id"
      LIMIT ${NOTE_RETRIEVAL_TOP_K}`;

    const sources = new Map<string, NoteSource>();
    for (const row of rows) {
      const source = sources.get(row.note_id) ?? {
        noteId: row.note_id,
        title: row.title,
        passages: [],
      };
      source.passages.push(row.content);
      sources.set(row.note_id, source);
    }
    return [...sources.values()];
  }
}
