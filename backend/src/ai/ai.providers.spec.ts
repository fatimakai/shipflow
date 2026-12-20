import type { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/env.validation';
import { createAiProvider } from './ai.providers';
import { CompatibleProvider } from './compatible.provider';
import { OpenAiProvider } from './openai.provider';

function configWith(values: Record<string, unknown>) {
  return {
    get: (key: string) => values[key],
    getOrThrow: (key: string) => values[key],
  } as unknown as ConfigService<EnvironmentVariables, true>;
}

describe('createAiProvider', () => {
  it('uses the OpenAI provider by default', () => {
    const provider = createAiProvider(
      configWith({ OPENAI_API_KEY: 'k', AI_REQUEST_TIMEOUT_MS: 1000 }),
    );

    expect(provider).toBeInstanceOf(OpenAiProvider);
  });

  it('returns null when AI_ENABLED is false, whatever the keys say', () => {
    const provider = createAiProvider(
      configWith({
        AI_ENABLED: false,
        OPENAI_API_KEY: 'k',
        AI_REQUEST_TIMEOUT_MS: 1000,
      }),
    );

    expect(provider).toBeNull();
  });

  it('returns null for openai without a key, even if compatible settings exist', () => {
    const provider = createAiProvider(
      configWith({
        AI_PROVIDER: 'openai',
        AI_API_KEY: 'k',
        AI_BASE_URL: 'https://example.invalid/v1',
        AI_REQUEST_TIMEOUT_MS: 1000,
      }),
    );

    expect(provider).toBeNull();
  });

  it('uses the compatible provider when selected and fully configured', () => {
    const provider = createAiProvider(
      configWith({
        AI_PROVIDER: 'compatible',
        AI_API_KEY: 'k',
        AI_BASE_URL: 'https://example.invalid/v1',
        AI_REQUEST_TIMEOUT_MS: 1000,
      }),
    );

    expect(provider).toBeInstanceOf(CompatibleProvider);
  });

  it.each([
    ['key', { AI_BASE_URL: 'https://example.invalid/v1' }],
    ['base URL', { AI_API_KEY: 'k' }],
  ])('returns null for compatible without a %s', (_name, values) => {
    const provider = createAiProvider(
      configWith({
        AI_PROVIDER: 'compatible',
        AI_REQUEST_TIMEOUT_MS: 1000,
        ...values,
      }),
    );

    expect(provider).toBeNull();
  });
});
