import OpenAI from 'openai';
import { AiProviderError } from './ai.types';
import { EMBEDDING_DIMENSIONS, type EmbeddingCall } from './embedding.types';
import {
  OpenAiEmbeddingProvider,
  toUnitVector,
} from './openai-embedding.provider';

/** A vector of `size` ones, so truncation and scaling are easy to check. */
const ones = (size: number): number[] => Array.from({ length: size }, () => 1);

interface Params {
  input: string[];
  dimensions?: number;
  encoding_format?: string;
}

function providerWith(respond: (params: Params) => unknown) {
  const create = jest.fn((params: Params) =>
    Promise.resolve().then(() => respond(params)),
  );
  const client = { embeddings: { create } } as unknown as OpenAI;
  return { create, provider: new OpenAiEmbeddingProvider(client) };
}

const vectorsFor = (params: Params, size = EMBEDDING_DIMENSIONS) => ({
  data: params.input.map((_text, index) => ({ index, embedding: ones(size) })),
  usage: { prompt_tokens: 7, total_tokens: 7 },
});

const embed = (provider: OpenAiEmbeddingProvider, texts: string[]) =>
  provider.embed({
    model: 'embedding-model',
    texts,
    signal: new AbortController().signal,
  });

const length = (vector: number[]) => Math.hypot(...vector);

describe('OpenAiEmbeddingProvider', () => {
  it('asks for float vectors of the column width, in one batch', async () => {
    const { create, provider } = providerWith((params) => vectorsFor(params));

    const vectors = await embed(provider, ['a', 'b']);

    expect(vectors).toHaveLength(2);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toMatchObject({
      input: ['a', 'b'],
      dimensions: EMBEDDING_DIMENSIONS,
      encoding_format: 'float',
    });
  });

  it('truncates longer vectors to the column width and normalizes them', async () => {
    const { provider } = providerWith((params) => vectorsFor(params, 3072));

    const [vector] = await embed(provider, ['a']);

    expect(vector).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(length(vector)).toBeCloseTo(1, 10);
    expect(vector[0]).toBeCloseTo(1 / Math.sqrt(EMBEDDING_DIMENSIONS), 10);
    expect(provider.capabilities.returnedDimensions).toBe(3072);
  });

  it.each([
    ['shorter', ones(512)],
    ['empty', []],
    ['all zero', ones(EMBEDDING_DIMENSIONS).map(() => 0)],
    ['not a number', ones(EMBEDDING_DIMENSIONS).map(() => Number.NaN)],
    ['not a list', 'AAAA'],
  ])('refuses a %s vector', async (_name, embedding) => {
    const { provider } = providerWith(() => ({
      data: [{ index: 0, embedding }],
    }));

    await expect(embed(provider, ['a'])).rejects.toBeInstanceOf(
      AiProviderError,
    );
    expect(() => toUnitVector(embedding)).toThrow(AiProviderError);
  });

  it('retries one text per request when a batch returns too few', async () => {
    // Like a server that merges a list into one vector.
    const { create, provider } = providerWith((params) =>
      vectorsFor({ input: [params.input[0]] }),
    );
    const calls: EmbeddingCall[] = [];
    const request = {
      model: 'm',
      texts: ['one', 'two', 'three'],
      signal: new AbortController().signal,
      onCall: (call: EmbeddingCall) => void calls.push(call),
    };

    await expect(provider.embed(request)).resolves.toHaveLength(3);
    expect(create.mock.calls.map(([params]) => params.input)).toEqual([
      ['one', 'two', 'three'],
      ['one'],
      ['two'],
      ['three'],
    ]);
    // Every answered request is counted, including the unusable batch.
    expect(calls).toHaveLength(4);
    expect(provider.capabilities.batching).toBe('one text per request');

    await provider.embed(request);
    expect(create).toHaveBeenCalledTimes(7);
  });

  it('fails when a single text does not get exactly one vector', async () => {
    const { provider } = providerWith(() => ({ data: [] }));

    await expect(embed(provider, ['a'])).rejects.toThrow(
      '0 embeddings for one text',
    );
  });

  it('keeps the order given by the response indexes', async () => {
    const first = ones(EMBEDDING_DIMENSIONS).map((_v, i) => (i === 0 ? 1 : 0));
    const second = ones(EMBEDDING_DIMENSIONS).map((_v, i) => (i === 1 ? 1 : 0));
    const { provider } = providerWith(() => ({
      data: [
        { index: 1, embedding: second },
        { index: 0, embedding: first },
      ],
    }));

    await expect(embed(provider, ['a', 'b'])).resolves.toEqual([first, second]);
  });

  it('drops the dimensions option for a server that rejects it', async () => {
    const { create, provider } = providerWith((params) => {
      if (params.dimensions !== undefined) {
        throw new OpenAI.BadRequestError(400, {}, 'bad', new Headers());
      }
      return vectorsFor(params, 1536);
    });

    const [vector] = await embed(provider, ['a']);
    await embed(provider, ['b']);

    expect(vector).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(create).toHaveBeenCalledTimes(3);
    expect(provider.capabilities.dimensionsOption).toBe('rejected');
  });

  it('reports a provider failure with its status only', async () => {
    const { provider } = providerWith(() => {
      throw new OpenAI.RateLimitError(429, {}, 'secret text', new Headers());
    });

    await expect(embed(provider, ['a'])).rejects.toMatchObject({
      name: 'AiProviderError',
      message: 'RateLimitError',
      providerStatus: 429,
    });
  });

  it('reports missing usage as null', async () => {
    const { provider } = providerWith((params) => ({
      data: vectorsFor(params).data,
    }));
    const onCall = jest.fn();

    await provider.embed({
      model: 'm',
      texts: ['four'],
      signal: new AbortController().signal,
      onCall,
    });

    expect(onCall).toHaveBeenCalledWith({ inputTokens: null, inputChars: 4 });
  });
});
