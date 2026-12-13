import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import type { EnvironmentVariables } from '../config/env.validation';
import type { AiProvider } from './ai.types';
import { OpenAiProvider } from './openai.provider';

/** Returns null when no API key is configured, which disables the endpoints. */
export function createAiProvider(
  config: ConfigService<EnvironmentVariables, true>,
): AiProvider | null {
  const apiKey = config.get<string | undefined>('OPENAI_API_KEY');
  if (!apiKey) return null;

  return new OpenAiProvider(
    new OpenAI({
      apiKey,
      // Retrying would silently multiply cost and defeat the request deadline.
      maxRetries: 0,
      timeout: config.getOrThrow<number>('AI_REQUEST_TIMEOUT_MS'),
    }),
  );
}

export function requireAiProvider(provider: AiProvider | null): AiProvider {
  if (!provider) {
    throw new ServiceUnavailableException(
      'The AI assistant is not configured for this deployment',
    );
  }
  return provider;
}
