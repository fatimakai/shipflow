import OpenAI from 'openai';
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

describe('CompatibleProvider stream_options fallback', () => {
  function rejection(status: number): Error {
    return OpenAI.APIError.generate(
      status,
      { error: 'rejected' },
      'rejected',
      new Headers(),
    );
  }

  function hasStreamOptions(create: jest.Mock, call: number): boolean {
    const body = (create.mock.calls[call] as [Record<string, unknown>])[0];
    return 'stream_options' in body;
  }

  it.each([400, 422])(
    'retries once without stream_options after a %s and remembers it',
    async (status) => {
      const create = jest
        .fn()
        .mockRejectedValueOnce(rejection(status))
        .mockImplementation(() =>
          Promise.resolve(chunksOf([delta('Hi'), finish('stop')])),
        );
      const provider = providerWith(create);

      const first = await collect(provider.streamText(streamRequest));
      const second = await collect(provider.streamText(streamRequest));

      expect(first.at(-1)).toEqual({
        type: 'completed',
        usage: null,
        truncated: false,
      });
      expect(second.at(-1)).toMatchObject({ type: 'completed', usage: null });
      // Rejected with the option, retried without, then no option at all.
      expect(create).toHaveBeenCalledTimes(3);
      expect([0, 1, 2].map((call) => hasStreamOptions(create, call))).toEqual([
        true,
        false,
        false,
      ]);
    },
  );

  it('does not retry on other failures', async () => {
    const create = jest.fn().mockRejectedValue(rejection(429));

    await expect(
      collect(providerWith(create).streamText(streamRequest)),
    ).rejects.toMatchObject({ providerStatus: 429 });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('keeps asking for usage when the retry fails too', async () => {
    const create = jest
      .fn()
      .mockRejectedValueOnce(rejection(400))
      .mockRejectedValueOnce(rejection(400))
      .mockImplementation(() =>
        Promise.resolve(chunksOf([delta('Hi'), finish('stop')])),
      );
    const provider = providerWith(create);

    await expect(
      collect(provider.streamText(streamRequest)),
    ).rejects.toMatchObject({ providerStatus: 400 });
    await collect(provider.streamText(streamRequest));

    // The option was not blamed for a failure that happened without it.
    expect(hasStreamOptions(create, 2)).toBe(true);
  });
});

interface SentBody {
  response_format?: { type: string };
  messages: { content: string }[];
}

function sentBody(create: jest.Mock, call: number): SentBody {
  return (create.mock.calls[call] as [SentBody])[0];
}

describe('CompatibleProvider structured output', () => {
  const jsonRequest = {
    ...streamRequest,
    schemaName: 'summary',
    schema: { type: 'object' },
  };

  function reply(content: string, extra: Record<string, unknown> = {}) {
    return {
      choices: [{ message: { content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 2 },
      ...extra,
    };
  }

  function rejection(status: number): Error {
    return OpenAI.APIError.generate(
      status,
      { error: 'rejected' },
      'rejected',
      new Headers(),
    );
  }

  it('uses strict json_schema when the server accepts it', async () => {
    const create = jest.fn().mockResolvedValue(reply('{"a":1}'));

    const result = await providerWith(create).generateJson(jsonRequest);

    expect(result).toEqual({
      text: '{"a":1}',
      usage: { inputTokens: 5, outputTokens: 2 },
      truncated: false,
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(sentBody(create, 0).response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { name: 'summary', strict: true },
    });
  });

  it('falls back to json_object, then to a plain prompt, and remembers the mode', async () => {
    const create = jest
      .fn()
      .mockRejectedValueOnce(rejection(400))
      .mockRejectedValueOnce(rejection(400))
      .mockResolvedValue(reply('```json\n{"a":1}\n```'));
    const provider = providerWith(create);

    const first = await provider.generateJson(jsonRequest);
    const second = await provider.generateJson(jsonRequest);

    expect(first.text).toBe('{"a":1}');
    expect(second.text).toBe('{"a":1}');
    // Two rejected attempts, one success, then a direct call in "prompt" mode.
    expect(create).toHaveBeenCalledTimes(4);
    const modes = [0, 1, 2, 3].map(
      (call) => sentBody(create, call).response_format?.type,
    );
    expect(modes).toEqual(['json_schema', 'json_object', undefined, undefined]);
    expect(sentBody(create, 2).messages[0].content).toContain('JSON Schema');
  });

  it('does not fall back on rate limits or server errors', async () => {
    const create = jest.fn().mockRejectedValue(rejection(429));

    await expect(
      providerWith(create).generateJson(jsonRequest),
    ).rejects.toMatchObject({ providerStatus: 429 });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('reports truncation and missing usage', async () => {
    const create = jest.fn().mockResolvedValue({
      choices: [{ message: { content: '{"a"' }, finish_reason: 'length' }],
    });

    const result = await providerWith(create).generateJson(jsonRequest);

    expect(result).toEqual({ text: '{"a"', usage: null, truncated: true });
  });
});

describe('CompatibleProvider error reporting', () => {
  async function failure(error: Error): Promise<AiProviderError> {
    const create = jest.fn().mockRejectedValue(error);
    return (await collect(providerWith(create).streamText(streamRequest)).catch(
      (caught: unknown) => caught,
    )) as AiProviderError;
  }

  it('reports the SDK error class instead of the generic name "Error"', async () => {
    const result = await failure(
      OpenAI.APIError.generate(503, { error: 'x' }, 'x', new Headers()),
    );

    expect(result.message).toBe('InternalServerError');
    expect(result.providerStatus).toBe(503);
  });

  it('keeps the status label from the error body', async () => {
    const body = {
      error: { code: 503, message: 'very long text', status: 'UNAVAILABLE' },
    };

    const result = await failure(
      OpenAI.APIError.generate(503, body, undefined, new Headers()),
    );

    expect(result.providerCode).toBe('UNAVAILABLE');
    expect(result.message).not.toContain('very long text');
  });

  it('drops error text that does not look like a short label', async () => {
    const body = {
      error: {
        message: 'Incorrect API key provided: sk-abc***xyz',
        code: 'Incorrect API key provided: sk-abc***xyz',
        type: 'invalid_request_error',
      },
    };

    const result = await failure(
      OpenAI.APIError.generate(401, body, undefined, new Headers()),
    );

    expect(result.providerCode).toBe('invalid_request_error');
    expect(JSON.stringify(result)).not.toContain('sk-abc');
  });
});
