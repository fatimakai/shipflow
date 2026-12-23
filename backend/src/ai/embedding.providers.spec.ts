import type { ConfigService } from '@nestjs/config';
import { environmentValidationSchema } from '../config/env.validation';
import type { EnvironmentVariables } from '../config/env.validation';
import { createEmbeddingProvider } from './embedding.providers';
import {
  embeddingTemplates,
  formatDocument,
  formatQuery,
} from './embedding-text';

const configured = (values: Record<string, unknown>) =>
  ({
    get: (key: string) => values[key],
    getOrThrow: (key: string) => values[key],
  }) as unknown as ConfigService<EnvironmentVariables, true>;

const base = {
  AI_ENABLED: true,
  AI_PROVIDER: 'compatible',
  AI_API_KEY: 'test-key',
  AI_BASE_URL: 'https://example.invalid/v1',
  AI_EMBEDDING_MODEL: 'embedding-model',
  AI_REQUEST_TIMEOUT_MS: 1000,
};

describe('createEmbeddingProvider', () => {
  it('builds a provider for either AI_PROVIDER when configured', () => {
    expect(createEmbeddingProvider(configured(base))).not.toBeNull();
    expect(
      createEmbeddingProvider(
        configured({
          ...base,
          AI_PROVIDER: 'openai',
          OPENAI_API_KEY: 'test-key',
        }),
      ),
    ).not.toBeNull();
  });

  it.each([
    ['AI is disabled', { AI_ENABLED: false }],
    ['no embedding model is named', { AI_EMBEDDING_MODEL: undefined }],
    ['the key is missing', { AI_API_KEY: undefined }],
    ['the base URL is missing', { AI_BASE_URL: undefined }],
    ['the OpenAI key is missing', { AI_PROVIDER: 'openai' }],
  ])('stays off when %s', (_name, override) => {
    expect(
      createEmbeddingProvider(configured({ ...base, ...override })),
    ).toBeNull();
  });
});

describe('embedding configuration', () => {
  const validate = (values: Record<string, string>) =>
    environmentValidationSchema.validate(
      {
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
        ...values,
      },
      { abortEarly: false },
    );

  it('is off by default with a 768-wide vector', () => {
    const env = validate({ AI_EMBEDDING_MODEL: '' })
      .value as EnvironmentVariables;

    expect(env.AI_EMBEDDING_MODEL).toBeUndefined();
    expect(env.AI_EMBEDDING_DIMENSIONS).toBe(768);
  });

  it('accepts no other dimension', () => {
    expect(
      validate({ AI_EMBEDDING_DIMENSIONS: '1536' }).error?.message,
    ).toContain('AI_EMBEDDING_DIMENSIONS');
  });

  it('requires {text} in a template override', () => {
    const { error } = validate({
      AI_EMBEDDING_QUERY_TEMPLATE: 'query without the placeholder',
    });

    expect(error?.message).toContain('AI_EMBEDDING_QUERY_TEMPLATE');
  });
});

describe('embedding templates', () => {
  it('writes the documented prefixes for gemini-embedding-2', () => {
    const templates = embeddingTemplates('gemini-embedding-2');

    expect(formatQuery(templates, 'when do we deploy?')).toBe(
      'task: search result | query: when do we deploy?',
    );
    expect(formatDocument(templates, 'Deploys', 'On Fridays.')).toBe(
      'title: Deploys | text: On Fridays.',
    );
    expect(embeddingTemplates('models/gemini-embedding-2').query).toBe(
      templates.query,
    );
  });

  it('adds no prefix for other models, and takes overrides', () => {
    expect(formatQuery(embeddingTemplates('text-embedding-3-small'), 'q')).toBe(
      'q',
    );
    const custom = embeddingTemplates('gemini-embedding-2', {
      query: 'find: {text}',
    });
    expect(formatQuery(custom, 'q')).toBe('find: q');
    expect(custom.document).toBe('title: {title} | text: {text}');
  });

  it('does not expand placeholders or $ patterns found in a note', () => {
    const templates = embeddingTemplates('gemini-embedding-2');

    expect(formatDocument(templates, '{text}', "cost: $& and $'")).toBe(
      "title: {text} | text: cost: $& and $'",
    );
  });
});
