import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import type { EnvironmentVariables } from '../config/env.validation';
import type { AiProvider } from './ai.types';
import { CompatibleProvider } from './compatible.provider';
import { OpenAiProvider } from './openai.provider';

/**
 * Returns null when AI_ENABLED is false, or the selected provider has no key
 * (or, for "compatible", no base URL), which makes the endpoints answer 503.
 */
export function createAiProvider(
  config: ConfigService<EnvironmentVariables, true>,
): AiProvider | null {
  if (config.get<boolean | undefined>('AI_ENABLED') === false) return null;

  // Retrying would silently multiply cost and defeat the request deadline.
  const clientOptions = {
    maxRetries: 0,
    timeout: config.getOrThrow<number>('AI_REQUEST_TIMEOUT_MS'),
  };

  if (config.get<string | undefined>('AI_PROVIDER') === 'compatible') {
    const apiKey = config.get<string | undefined>('AI_API_KEY');
    const baseURL = config.get<string | undefined>('AI_BASE_URL');
    if (!apiKey || !baseURL) return null;
    return new CompatibleProvider(
      new OpenAI({ apiKey, baseURL, ...clientOptions }),
    );
  }

  const apiKey = config.get<string | undefined>('OPENAI_API_KEY');
  if (!apiKey) return null;
  return new OpenAiProvider(new OpenAI({ apiKey, ...clientOptions }));
}

export function requireAiProvider(provider: AiProvider | null): AiProvider {
  if (!provider) {
    throw new ServiceUnavailableException(
      'The AI assistant is not configured for this deployment',
    );
  }
  return provider;
}
