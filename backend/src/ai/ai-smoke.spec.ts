import OpenAI from 'openai';
import {
  AiProviderError,
  type AiJsonResult,
  type AiProvider,
  type AiStreamEvent,
} from './ai.types';
import { aiSmokeMain, runAiSmoke, runEmbeddingSmoke } from './ai-smoke';
import { CompatibleProvider } from './compatible.provider';

const SECRET = 'sk-test-secret-value-1234567890';

function fakeProvider(overrides: Partial<AiProvider> = {}): AiProvider {
  return {
    generateJson: jest.fn().mockResolvedValue({
      text: '{"reply":"ok"}',
      usage: { inputTokens: 9, outputTokens: 4 },
      truncated: false,
    } satisfies AiJsonResult),
    streamText: jest
      .fn()
      .mockImplementation(async function* (): AsyncGenerator<AiStreamEvent> {
        await Promise.resolve();
        yield { type: 'delta', text: 'Hello ' };
        yield { type: 'delta', text: 'there' };
        yield { type: 'completed', usage: null, truncated: false };
      }),
    ...overrides,
  };
}

describe('runAiSmoke', () => {
  it('passes when both requests succeed and shows usage, model and reply', async () => {
    const report = await runAiSmoke(fakeProvider(), 'free-model');
    const text = report.lines.join('\n');

    expect(report.ok).toBe(true);
    expect(text).toContain('PASS  non-streaming JSON');
    expect(text).toContain('PASS  streaming');
    expect(text).toContain('model: free-model');
    expect(text).toContain('usage: reported (in 9, out 4)');
    expect(text).toContain('usage: not reported');
    expect(text).toContain('"Hello there"');
  });

  it('shows how long each request took', async () => {
    const report = await runAiSmoke(fakeProvider(), 'm');

    expect(report.lines.join('\n')).toMatch(/time: \d+\.\ds/);
  });

  it('enforces the deadline it is given on both requests', async () => {
    const hangUntilAborted = (signal: AbortSignal): Promise<never> =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () =>
          reject(new AiProviderError('APIUserAbortError')),
        );
      });
    const provider = fakeProvider({
      generateJson: jest
        .fn()
        .mockImplementation((request: { signal: AbortSignal }) =>
          hangUntilAborted(request.signal),
        ),
      // eslint-disable-next-line require-yield
      streamText: jest.fn().mockImplementation(async function* (request: {
        signal: AbortSignal;
      }): AsyncGenerator<AiStreamEvent> {
        await hangUntilAborted(request.signal);
      }),
    });

    const report = await runAiSmoke(provider, 'm', 30);
    const text = report.lines.join('\n');

    expect(report.ok).toBe(false);
    expect(text).toContain('FAIL  non-streaming JSON');
    expect(text).toContain('FAIL  streaming');
    expect(text).toContain('APIUserAbortError');
  });

  it('cuts the reply preview to 80 characters', async () => {
    const provider = fakeProvider({
      generateJson: jest.fn().mockResolvedValue({
        text: JSON.stringify({ reply: 'x'.repeat(200) }),
        usage: null,
        truncated: false,
      }),
    });

    const report = await runAiSmoke(provider, 'm');
    const replyLine = report.lines.find((line) => line.includes('reply: "{'));

    expect(replyLine).toBeDefined();
    const reply = JSON.parse(replyLine!.split('reply: ')[1]) as string;
    expect(reply).toHaveLength(80);
  });

  it('fails with the provider status and exits non-ok', async () => {
    const provider = fakeProvider({
      generateJson: jest
        .fn()
        .mockRejectedValue(new AiProviderError('BadRequestError', 400)),
    });

    const report = await runAiSmoke(provider, 'm');
    const text = report.lines.join('\n');

    expect(report.ok).toBe(false);
    expect(text).toContain('FAIL  non-streaming JSON');
    expect(text).toContain('status: 400');
    expect(text).toContain('BadRequestError');
    expect(text).toContain('PASS  streaming');
  });

  it('shows the provider status label next to the error type', async () => {
    const provider = fakeProvider({
      generateJson: jest
        .fn()
        .mockRejectedValue(
          new AiProviderError('InternalServerError', 503, 'UNAVAILABLE'),
        ),
    });

    const report = await runAiSmoke(provider, 'm');

    expect(report.lines.join('\n')).toContain(
      'InternalServerError (UNAVAILABLE)',
    );
  });

  it('fails when the reply is not valid JSON for the schema', async () => {
    const provider = fakeProvider({
      generateJson: jest.fn().mockResolvedValue({
        text: 'sure!',
        usage: null,
        truncated: false,
      }),
    });

    const report = await runAiSmoke(provider, 'm');

    expect(report.ok).toBe(false);
    expect(report.lines.join('\n')).toContain('not valid JSON');
  });

  it('fails when the stream ends without text', async () => {
    const provider = fakeProvider({
      streamText: jest
        .fn()
        .mockImplementation(async function* (): AsyncGenerator<AiStreamEvent> {
          await Promise.resolve();
          yield { type: 'completed', usage: null, truncated: false };
        }),
    });

    const report = await runAiSmoke(provider, 'm');

    expect(report.ok).toBe(false);
    expect(report.lines.join('\n')).toContain('without any text');
  });

  it('never prints an error message that is not an AiProviderError', async () => {
    const provider = fakeProvider({
      generateJson: jest
        .fn()
        .mockRejectedValue(new Error(`Authorization: Bearer ${SECRET}`)),
      streamText: jest.fn().mockImplementation(() => {
        throw new Error(`request body contained ${SECRET}`);
      }),
    });

    const report = await runAiSmoke(provider, 'm');

    expect(report.ok).toBe(false);
    expect(report.lines.join('\n')).not.toContain(SECRET);
    expect(report.lines.join('\n')).toContain('unknown error');
  });

  it('reports what a compatible server was found to accept', async () => {
    const client = {
      chat: {
        completions: {
          create: jest.fn().mockResolvedValue({
            choices: [
              { message: { content: '{"reply":"ok"}' }, finish_reason: 'stop' },
            ],
          }),
        },
      },
    } as unknown as OpenAI;
    const provider = new CompatibleProvider(client);
    jest.spyOn(provider, 'streamText').mockImplementation(async function* () {
      await Promise.resolve();
      yield { type: 'delta', text: 'Hi' };
      yield { type: 'completed', usage: null, truncated: false };
    });

    const report = await runAiSmoke(provider, 'm');

    expect(report.lines.join('\n')).toContain(
      'JSON mode used: json_schema; stream_options.include_usage: sent',
    );
  });
});

describe('runEmbeddingSmoke', () => {
  /** Vectors along one axis per topic, so related pairs score exactly 1. */
  const byTopic = (topicOf: (text: string) => number) => ({
    embed: ({ texts }: { texts: string[] }) =>
      Promise.resolve(
        texts.map((text) =>
          Array.from({ length: 768 }, (_v, i) => (i === topicOf(text) ? 1 : 0)),
        ),
      ),
  });
  const templates = { query: '{text}', document: '{title} {text}' };
  const topic = (text: string) =>
    /release|deploy/i.test(text) ? 0 : /leave|holiday/i.test(text) ? 1 : 2;

  it('prints three related and three unrelated similarities', async () => {
    const report = await runEmbeddingSmoke({
      provider: byTopic(topic),
      model: 'embed-model',
      templates,
    });
    const text = report.lines.join('\n');

    expect(report.ok).toBe(true);
    expect(text).toContain('PASS  embeddings');
    expect(text.match(/ related +1\.000/g)).toHaveLength(3);
    expect(text.match(/unrelated +0\.000/g)).toHaveLength(3);
  });

  it('fails when unrelated pairs score as high as related ones', async () => {
    const report = await runEmbeddingSmoke({
      provider: byTopic(() => 0),
      model: 'embed-model',
      templates,
    });

    expect(report.ok).toBe(false);
    expect(report.lines.join('\n')).toContain('do not all score above');
  });

  it('reports a failure by status without any message body', async () => {
    const report = await runEmbeddingSmoke({
      provider: {
        embed: () => Promise.reject(new AiProviderError('NotFoundError', 404)),
      },
      model: 'embed-model',
      templates,
    });

    expect(report.ok).toBe(false);
    expect(report.lines.join('\n')).toContain('status: 404');
  });
});

describe('aiSmokeMain', () => {
  it('runs the embedding check only when a model is configured', async () => {
    const environment = {
      AI_PROVIDER: 'compatible',
      AI_BASE_URL: 'https://example.invalid/v1',
      AI_API_KEY: SECRET,
      AI_MODEL: 'm',
    };
    const run = jest.fn().mockResolvedValue({ ok: true, lines: [] });
    const runEmbeddings = jest
      .fn()
      .mockResolvedValue({ ok: false, lines: ['FAIL  embeddings'] });
    const lines: string[] = [];
    const print = (line: string) => lines.push(line);

    await expect(
      aiSmokeMain(environment, print, run, runEmbeddings),
    ).resolves.toBe(0);
    expect(runEmbeddings).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('embeddings check skipped');

    await expect(
      aiSmokeMain(
        { ...environment, AI_EMBEDDING_MODEL: 'gemini-embedding-2' },
        print,
        run,
        runEmbeddings,
      ),
    ).resolves.toBe(1);
    expect(runEmbeddings).toHaveBeenCalledTimes(1);
    expect(lines.join('\n')).not.toContain(SECRET);
  });

  it('fails without a provider key and never echoes environment values', async () => {
    const lines: string[] = [];

    const code = await aiSmokeMain(
      { AI_PROVIDER: 'openai', OPENAI_API_KEY: '', DATABASE_URL: SECRET },
      (line) => lines.push(line),
    );

    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('AI is not configured');
    expect(lines.join('\n')).not.toContain(SECRET);
  });

  it('lists only the names of invalid settings, not their values', async () => {
    const lines: string[] = [];

    const code = await aiSmokeMain(
      {
        AI_PROVIDER: 'compatible',
        AI_BASE_URL: `not a url ${SECRET}`,
        AI_API_KEY: SECRET,
        AI_MODEL: 'm',
      },
      (line) => lines.push(line),
    );

    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('AI_BASE_URL');
    expect(lines.join('\n')).not.toContain(SECRET);
  });

  it('uses AI_REQUEST_TIMEOUT_MS as the deadline and says so', async () => {
    const lines: string[] = [];
    const run = jest.fn().mockResolvedValue({ ok: true, lines: [] });

    const code = await aiSmokeMain(
      {
        AI_PROVIDER: 'compatible',
        AI_BASE_URL: 'https://example.invalid/v1',
        AI_API_KEY: SECRET,
        AI_MODEL: 'm',
        AI_REQUEST_TIMEOUT_MS: '1000',
      },
      (line) => lines.push(line),
      run,
    );

    expect(code).toBe(0);
    expect(lines[0]).toContain('deadline 1s per request');
    expect(lines.join('\n')).not.toContain(SECRET);
    expect(run).toHaveBeenCalledWith(expect.anything(), 'm', 1000);
  });

  it('fails when AI_ENABLED is false even with a key', async () => {
    const lines: string[] = [];

    const code = await aiSmokeMain(
      { AI_ENABLED: 'false', OPENAI_API_KEY: SECRET },
      (line) => lines.push(line),
    );

    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('AI is not configured');
    expect(lines.join('\n')).not.toContain(SECRET);
  });
});
