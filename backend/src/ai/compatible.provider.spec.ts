import type OpenAI from 'openai';
import { AiProviderError, type AiStreamEvent } from './ai.types';
import { CompatibleProvider } from './compatible.provider';

type Chunk = Record<string, unknown>;

async function* chunksOf(chunks: Chunk[]): AsyncGenerator<Chunk> {
  await Promise.resolve();
  for (const chunk of chunks) yield chunk;
}

function delta(content: string): Chunk {
  return { choices: [{ delta: { content }, finish_reason: null }] };
}

function finish(reason: string): Chunk {
  return { choices: [{ delta: {}, finish_reason: reason }] };
}

function providerWith(create: jest.Mock): CompatibleProvider {
  return new CompatibleProvider({
    chat: { completions: { create } },
  } as unknown as OpenAI);
}

async function collect(
  iterable: AsyncIterable<AiStreamEvent>,
): Promise<AiStreamEvent[]> {
  const events: AiStreamEvent[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

const streamRequest = {
  model: 'free-model',
  instructions: 'Be brief.',
  input: [{ role: 'user' as const, content: 'Hello' }],
  maxOutputTokens: 100,
  signal: new AbortController().signal,
};

describe('CompatibleProvider streaming', () => {
  it('sends chat-completions options and reads usage from the final chunk', async () => {
    const create = jest.fn().mockResolvedValue(
      chunksOf([
        delta('Hel'),
        delta('lo'),
        finish('stop'),
        // The usage chunk has no choices and arrives after the finish reason.
        { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } },
      ]),
    );

    const events = await collect(
      providerWith(create).streamText(streamRequest),
    );

    expect(events).toEqual([
      { type: 'delta', text: 'Hel' },
      { type: 'delta', text: 'lo' },
      {
        type: 'completed',
        usage: { inputTokens: 12, outputTokens: 3 },
        truncated: false,
      },
    ]);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'free-model',
        stream: true,
        max_tokens: 100,
        stream_options: { include_usage: true },
        messages: [
          { role: 'system', content: 'Be brief.' },
          { role: 'user', content: 'Hello' },
        ],
      }),
      { signal: streamRequest.signal },
    );
  });

  it('completes with null usage when the provider reports none', async () => {
    const create = jest
      .fn()
      .mockResolvedValue(chunksOf([delta('Hi'), finish('stop')]));

    const events = await collect(
      providerWith(create).streamText(streamRequest),
    );

    expect(events.at(-1)).toEqual({
      type: 'completed',
      usage: null,
      truncated: false,
    });
  });

  it('treats zero usage as not reported', async () => {
    const create = jest
      .fn()
      .mockResolvedValue(
        chunksOf([
          delta('Hi'),
          finish('stop'),
          { choices: [], usage: { prompt_tokens: 0, completion_tokens: 0 } },
        ]),
      );

    const events = await collect(
      providerWith(create).streamText(streamRequest),
    );

    expect(events.at(-1)).toMatchObject({ usage: null });
  });

  it('marks a length finish reason as truncated', async () => {
    const create = jest
      .fn()
      .mockResolvedValue(chunksOf([delta('Hi'), finish('length')]));

    const events = await collect(
      providerWith(create).streamText(streamRequest),
    );

    expect(events.at(-1)).toMatchObject({ truncated: true });
  });

  it('fails when the stream ends without a finish reason', async () => {
    const create = jest.fn().mockResolvedValue(chunksOf([delta('Hi')]));

    await expect(
      collect(providerWith(create).streamText(streamRequest)),
    ).rejects.toBeInstanceOf(AiProviderError);
  });

  it('wraps SDK errors without leaking their message', async () => {
    const create = jest.fn().mockRejectedValue(new Error('secret detail'));

    const failure: unknown = await collect(
      providerWith(create).streamText(streamRequest),
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AiProviderError);
    expect((failure as AiProviderError).message).not.toContain('secret');
  });
});
