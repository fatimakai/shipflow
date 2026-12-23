import type { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import type { EnvironmentVariables } from '../config/env.validation';
import { embeddingTemplates, type EmbeddingTemplates } from './embedding-text';
import type { EmbeddingProvider } from './embedding.types';
import { OpenAiEmbeddingProvider } from './openai-embedding.provider';

/** The text templates for `model`, with any overrides from the settings. */
export function configuredTemplates(
  config: ConfigService<EnvironmentVariables, true>,
  model: string,
): EmbeddingTemplates {
  // `||`, not `??`: a setting left blank reads back as "", because
  // ConfigService falls back to process.env for a value validation dropped.
  return embeddingTemplates(model, {
    query:
      config.get<string | undefined>('AI_EMBEDDING_QUERY_TEMPLATE') ||
      undefined,
    document:
      config.get<string | undefined>('AI_EMBEDDING_DOCUMENT_TEMPLATE') ||
      undefined,
  });
}

/**
 * Returns null, meaning notes are stored but not indexed, when AI is off, no
 * AI_EMBEDDING_MODEL is named or the selected AI_PROVIDER has no key.
 */
export function createEmbeddingProvider(
  config: ConfigService<EnvironmentVariables, true>,
): EmbeddingProvider | null {
  if (config.get<boolean | undefined>('AI_ENABLED') === false) return null;
  if (!config.get<string | undefined>('AI_EMBEDDING_MODEL')) return null;

  const compatible =
    config.get<string | undefined>('AI_PROVIDER') === 'compatible';
  const apiKey = config.get<string | undefined>(
    compatible ? 'AI_API_KEY' : 'OPENAI_API_KEY',
  );
  const baseURL = compatible
    ? config.get<string | undefined>('AI_BASE_URL')
    : undefined;
  if (!apiKey || (compatible && !baseURL)) return null;

  return new OpenAiEmbeddingProvider(
    new OpenAI({
      apiKey,
      ...(baseURL && { baseURL }),
      maxRetries: 0,
      timeout: config.getOrThrow<number>('AI_REQUEST_TIMEOUT_MS'),
    }),
  );
}
