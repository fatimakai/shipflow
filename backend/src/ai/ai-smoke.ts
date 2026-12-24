import type { ConfigService } from '@nestjs/config';
import {
  environmentValidationSchema,
  type EnvironmentVariables,
} from '../config/env.validation';
import { createAiProvider } from './ai.providers';
import {
  AiProviderError,
  type AiProvider,
  type AiTokenUsage,
} from './ai.types';
import { CompatibleProvider } from './compatible.provider';
import { createEmbeddingProvider } from './embedding.providers';
import {
  embeddingTemplates,
  formatDocument,
  formatQuery,
  type EmbeddingTemplates,
} from './embedding-text';
import {
  EMBEDDING_DIMENSIONS,
  type EmbeddingProvider,
} from './embedding.types';
import { OpenAiEmbeddingProvider } from './openai-embedding.provider';

const REPLY_PREVIEW_CHARS = 80;
/** Used when the caller does not pass one; matches AI_REQUEST_TIMEOUT_MS. */
const DEFAULT_SMOKE_TIMEOUT_MS = 60000;

interface SmokeCheck {
  name: string;
  ok: boolean;
  /** "2xx" on success: the SDK does not expose the status of a good call. */
  status: string;
  usage: AiTokenUsage | null;
  detail: string;
  reply: string;
  elapsedMs: number;
}

const SUMMARY_SCHEMA = {
  type: 'object',
  properties: { reply: { type: 'string' } },
  required: ['reply'],
  additionalProperties: false,
};

function preview(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, REPLY_PREVIEW_CHARS);
}

/**
 * Failures are described by type and status only. The provider already strips
 * message bodies, and anything else is reported as unknown, so a key or a
 * request fragment cannot reach the output.
 */
function describeFailure(error: unknown): { status: string; detail: string } {
  if (error instanceof AiProviderError) {
    return {
      status: error.providerStatus?.toString() ?? 'none',
      detail: error.providerCode
        ? `${error.message} (${error.providerCode})`
        : error.message,
    };
  }
  return { status: 'none', detail: 'unknown error' };
}

async function checkJson(
  provider: AiProvider,
  model: string,
  timeoutMs: number,
): Promise<SmokeCheck> {
  const name = 'non-streaming JSON';
  const startedAt = Date.now();
  try {
    const result = await provider.generateJson({
      model,
      instructions: 'Reply with a JSON object whose "reply" field is "ok".',
      input: [{ role: 'user', content: 'ping' }],
      maxOutputTokens: 256,
      schemaName: 'smoke_reply',
      schema: SUMMARY_SCHEMA,
      signal: AbortSignal.timeout(timeoutMs),
    });
    let validJson = false;
    try {
      const parsed = JSON.parse(result.text) as unknown;
      validJson =
        typeof parsed === 'object' &&
        parsed !== null &&
        typeof (parsed as { reply?: unknown }).reply === 'string';
    } catch {
      validJson = false;
    }
    return {
      name,
      ok: validJson && !result.truncated,
      status: '2xx',
      usage: result.usage,
      detail: validJson
        ? `valid JSON matching the schema${result.truncated ? ', but truncated' : ''}`
        : 'reply is not valid JSON for the schema',
      reply: preview(result.text),
      elapsedMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      name,
      ok: false,
      usage: null,
      reply: '',
      elapsedMs: Date.now() - startedAt,
      ...describeFailure(error),
    };
  }
}

async function checkStream(
  provider: AiProvider,
  model: string,
  timeoutMs: number,
): Promise<SmokeCheck> {
  const name = 'streaming';
  const startedAt = Date.now();
  try {
    let text = '';
    let usage: AiTokenUsage | null = null;
    let completed = false;
    for await (const event of provider.streamText({
      model,
      instructions: 'Answer in at most five words.',
      input: [{ role: 'user', content: 'Say hello.' }],
      maxOutputTokens: 128,
      signal: AbortSignal.timeout(timeoutMs),
    })) {
      if (event.type === 'delta') text += event.text;
      else {
        completed = true;
        usage = event.usage;
      }
    }
    const ok = completed && text.trim().length > 0;
    return {
      name,
      ok,
      status: '2xx',
      usage,
      detail: ok ? 'stream completed' : 'stream ended without any text',
      reply: preview(text),
      elapsedMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      name,
      ok: false,
      usage: null,
      reply: '',
      elapsedMs: Date.now() - startedAt,
      ...describeFailure(error),
    };
  }
}

function formatCheck(check: SmokeCheck, model: string): string[] {
  const usage = check.usage
    ? `reported (in ${check.usage.inputTokens}, out ${check.usage.outputTokens})`
    : 'not reported';
  return [
    `${check.ok ? 'PASS' : 'FAIL'}  ${check.name}`,
    `      status: ${check.status}   model: ${model}   usage: ${usage}   time: ${(check.elapsedMs / 1000).toFixed(1)}s`,
    `      ${check.detail}`,
    `      reply: ${JSON.stringify(check.reply)}`,
  ];
}

export interface SmokeReport {
  ok: boolean;
  lines: string[];
}

/**
 * Sends one tiny non-streaming and one tiny streaming request, each with its
 * own deadline of `timeoutMs` (AI_REQUEST_TIMEOUT_MS when run from the CLI).
 */
export async function runAiSmoke(
  provider: AiProvider,
  model: string,
  timeoutMs: number = DEFAULT_SMOKE_TIMEOUT_MS,
): Promise<SmokeReport> {
  const checks = [
    await checkJson(provider, model, timeoutMs),
    await checkStream(provider, model, timeoutMs),
  ];
  const lines = checks.flatMap((check) => formatCheck(check, model));

  if (provider instanceof CompatibleProvider) {
    const { jsonMode, streamUsageOption } = provider.capabilities;
    lines.push(
      `INFO  JSON mode used: ${jsonMode}; stream_options.include_usage: ${streamUsageOption}`,
    );
  }
  return { ok: checks.every((check) => check.ok), lines };
}

/** Invented sentences; no workspace data is sent. */
const SIMILARITY_SAMPLES = [
  {
    question: 'When do we release new versions?',
    title: 'Release schedule',
    text: 'We deploy to production every Tuesday after the review meeting.',
  },
  {
    question: 'How many holiday days do I get?',
    title: 'Leave policy',
    text: 'Staff receive twenty-five days of paid annual leave each year.',
  },
  {
    question: 'What should I do if a password leaks?',
    title: 'Security incidents',
    text: 'Rotate the exposed credential at once and tell the on-call engineer.',
  },
];

/** Cosine similarity of two unit vectors. */
function similarity(left: number[], right: number[]): number {
  return left.reduce((total, value, index) => total + value * right[index], 0);
}

export interface EmbeddingSmoke {
  provider: EmbeddingProvider;
  model: string;
  templates: EmbeddingTemplates;
}

/**
 * Embeds three questions and three notes, then prints how similar each question
 * is to its own note (related) and to the next one (unrelated). It passes only
 * if every related pair scores above every unrelated pair.
 */
export async function runEmbeddingSmoke(
  { provider, model, templates }: EmbeddingSmoke,
  timeoutMs: number = DEFAULT_SMOKE_TIMEOUT_MS,
): Promise<SmokeReport> {
  const startedAt = Date.now();
  let queries: number[][];
  let documents: number[][];
  let requests = 0;
  let inputTokens: number | null = null;
  const embed = (texts: string[]) =>
    provider.embed({
      model,
      texts,
      signal: AbortSignal.timeout(timeoutMs),
      onCall: (call) => {
        requests += 1;
        if (call.inputTokens !== null) {
          inputTokens = (inputTokens ?? 0) + call.inputTokens;
        }
      },
    });
  try {
    queries = await embed(
      SIMILARITY_SAMPLES.map((s) => formatQuery(templates, s.question)),
    );
    documents = await embed(
      SIMILARITY_SAMPLES.map((s) => formatDocument(templates, s.title, s.text)),
    );
  } catch (error) {
    const { status, detail } = describeFailure(error);
    return {
      ok: false,
      lines: [
        'FAIL  embeddings',
        `      status: ${status}   model: ${model}`,
        `      ${detail}`,
      ],
    };
  }

  const count = SIMILARITY_SAMPLES.length;
  const related = queries.map((query, i) => similarity(query, documents[i]));
  const unrelated = queries.map((query, i) =>
    similarity(query, documents[(i + 1) % count]),
  );
  const ok = Math.min(...related) > Math.max(...unrelated);
  const pair = (label: string, value: number, q: number, d: number) =>
    `      ${label.padEnd(9)} ${value.toFixed(3)}  "${SIMILARITY_SAMPLES[q].question}" / ${SIMILARITY_SAMPLES[d].title}`;

  const lines = [
    `${ok ? 'PASS' : 'FAIL'}  embeddings`,
    `      status: 2xx   model: ${model}   requests: ${requests}   tokens: ${inputTokens ?? 'not reported'}   time: ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
    `      stored dimensions: ${EMBEDDING_DIMENSIONS}`,
    ...related.map((value, i) => pair('related', value, i, i)),
    ...unrelated.map((value, i) =>
      pair('unrelated', value, i, (i + 1) % count),
    ),
    ok
      ? '      every related pair scores above every unrelated pair'
      : '      related pairs do not all score above unrelated pairs',
  ];
  if (provider instanceof OpenAiEmbeddingProvider) {
    const found = provider.capabilities;
    lines.push(
      `INFO  batching: ${found.batching}; dimensions option: ${found.dimensionsOption}; server returned ${found.returnedDimensions} dimensions`,
    );
  }
  return { ok, lines };
}

/**
 * Builds the configured provider from environment values, validating them with
 * the application's own rules. Only AI settings are read, so unrelated
 * configuration (and the database) is not needed or touched.
 */
export function createProviderFromEnvironment(
  env: Record<string, string | undefined>,
):
  | {
      provider: AiProvider;
      model: string;
      timeoutMs: number;
      /** Null when no embedding model is configured. */
      embeddings: EmbeddingSmoke | null;
    }
  | { error: string } {
  const aiValues = Object.fromEntries(
    Object.entries(env).filter(
      ([key, value]) =>
        value !== undefined &&
        (key.startsWith('AI_') || key.startsWith('OPENAI_')),
    ),
  );
  const result = environmentValidationSchema.validate(
    // The schema requires a database URL; this check never connects to one.
    {
      DATABASE_URL: 'postgresql://smoke:smoke@localhost:5432/smoke',
      ...aiValues,
    },
    { abortEarly: false, allowUnknown: true },
  );
  if (result.error) {
    const keys = [
      ...new Set(result.error.details.map((d) => d.path.join('.'))),
    ];
    return { error: `Invalid AI settings: ${keys.join(', ')}` };
  }

  const values = result.value as EnvironmentVariables;
  const config = {
    get: (key: keyof EnvironmentVariables) => values[key],
    getOrThrow: (key: keyof EnvironmentVariables) => values[key],
  } as unknown as ConfigService<EnvironmentVariables, true>;
  const provider = createAiProvider(config);
  if (!provider) {
    return {
      error:
        'AI is not configured: AI_ENABLED is false, or the key (and for ' +
        `AI_PROVIDER=compatible the base URL) is missing for AI_PROVIDER=${values.AI_PROVIDER}`,
    };
  }
  const embedder = createEmbeddingProvider(config);
  const embeddingModel = values.AI_EMBEDDING_MODEL;
  return {
    provider,
    model: values.AI_MODEL,
    timeoutMs: values.AI_REQUEST_TIMEOUT_MS,
    embeddings:
      embedder && embeddingModel
        ? {
            provider: embedder,
            model: embeddingModel,
            templates: embeddingTemplates(embeddingModel, {
              query: values.AI_EMBEDDING_QUERY_TEMPLATE,
              document: values.AI_EMBEDDING_DOCUMENT_TEMPLATE,
            }),
          }
        : null,
  };
}

/** Entry point for `pnpm ai:smoke`; returns the process exit code. */
export async function aiSmokeMain(
  env: Record<string, string | undefined>,
  print: (line: string) => void,
  run: typeof runAiSmoke = runAiSmoke,
  runEmbeddings: typeof runEmbeddingSmoke = runEmbeddingSmoke,
): Promise<number> {
  const created = createProviderFromEnvironment(env);
  if ('error' in created) {
    print(`FAIL  ${created.error}`);
    return 1;
  }
  print(
    `Provider check using model ${created.model} ` +
      `(deadline ${created.timeoutMs / 1000}s per request, from AI_REQUEST_TIMEOUT_MS)`,
  );
  const report = await run(created.provider, created.model, created.timeoutMs);
  report.lines.forEach(print);
  let ok = report.ok;
  if (created.embeddings) {
    const embeddings = await runEmbeddings(
      created.embeddings,
      created.timeoutMs,
    );
    embeddings.lines.forEach(print);
    ok = ok && embeddings.ok;
  } else {
    print('INFO  embeddings check skipped: AI_EMBEDDING_MODEL is not set');
  }
  print(ok ? 'Smoke test passed.' : 'Smoke test FAILED.');
  return ok ? 0 : 1;
}
