import type OpenAI from 'openai';
import { AiProviderError } from './ai.types';
import { toProviderError } from './compatible.provider';
import {
  EMBEDDING_DIMENSIONS,
  type EmbeddingProvider,
  type EmbeddingRequest,
} from './embedding.types';

/**
 * Cuts a longer vector to the column width and scales it to unit length, which
 * is valid for the Matryoshka-style models this is meant for. A shorter or
 * unusable vector is an error: nothing of the wrong size is ever returned.
 */
export function toUnitVector(vector: unknown): number[] {
  if (!Array.isArray(vector) || vector.length < EMBEDDING_DIMENSIONS) {
    const size = Array.isArray(vector) ? vector.length : 0;
    throw new AiProviderError(
      `Embedding has ${size} dimensions, expected ${EMBEDDING_DIMENSIONS}`,
    );
  }
  const values = vector.slice(0, EMBEDDING_DIMENSIONS) as number[];
  const norm = Math.hypot(...values);
  if (!Number.isFinite(norm) || norm === 0) {
    throw new AiProviderError('Embedding is not a usable vector');
  }
  return values.map((value) => value / norm);
}

/**
 * Embeddings over the OpenAI `/embeddings` API, used for OpenAI and for
 * compatible servers. It adapts once to a server that rejects `dimensions`, or
 * that does not return one vector per text in a batch, and remembers that.
 */
export class OpenAiEmbeddingProvider implements EmbeddingProvider {
  private batchSupported = true;
  private dimensionsSupported = true;
  private returnedDimensions: number | null = null;

  constructor(private readonly client: OpenAI) {}

  /** What this server has been found to do; read by `ai:smoke`. */
  get capabilities(): {
    batching: 'used' | 'one text per request';
    dimensionsOption: 'sent' | 'rejected';
    returnedDimensions: number | null;
  } {
    return {
      batching: this.batchSupported ? 'used' : 'one text per request',
      dimensionsOption: this.dimensionsSupported ? 'sent' : 'rejected',
      returnedDimensions: this.returnedDimensions,
    };
  }

  async embed(request: EmbeddingRequest): Promise<number[][]> {
    const { texts } = request;
    if (texts.length === 0) return [];

    if (this.batchSupported && texts.length > 1) {
      const vectors = await this.send(request, texts);
      if (vectors.length === texts.length) return vectors.map(toUnitVector);
      this.batchSupported = false;
    }

    const results: number[][] = [];
    for (const text of texts) {
      const vectors = await this.send(request, [text]);
      if (vectors.length !== 1) {
        throw new AiProviderError(
          `Server returned ${vectors.length} embeddings for one text`,
        );
      }
      results.push(toUnitVector(vectors[0]));
    }
    return results;
  }

  private async send(
    request: EmbeddingRequest,
    texts: string[],
  ): Promise<unknown[]> {
    const create = (withDimensions: boolean) =>
      this.client.embeddings.create(
        {
          model: request.model,
          input: texts,
          // The SDK would otherwise ask for base64, which not every server has.
          encoding_format: 'float',
          ...(withDimensions && { dimensions: EMBEDDING_DIMENSIONS }),
        },
        { signal: request.signal },
      );

    let response;
    try {
      try {
        response = await create(this.dimensionsSupported);
      } catch (error) {
        const status = toProviderError(error).providerStatus;
        if (!this.dimensionsSupported || (status !== 400 && status !== 422)) {
          throw error;
        }
        response = await create(false);
        this.dimensionsSupported = false;
      }
    } catch (error) {
      throw toProviderError(error);
    }

    await request.onCall?.({
      inputTokens: response.usage?.prompt_tokens || null,
      inputChars: texts.reduce((total, text) => total + text.length, 0),
    });

    const data = [...(response.data ?? [])].sort(
      (left, right) => (left.index ?? 0) - (right.index ?? 0),
    );
    const vectors = data.map((item) => item.embedding as unknown);
    const first = vectors[0];
    if (Array.isArray(first)) this.returnedDimensions = first.length;
    return vectors;
  }
}
