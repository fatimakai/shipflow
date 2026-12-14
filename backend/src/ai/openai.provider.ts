import OpenAI from 'openai';
import type { Response as OpenAiResponse } from 'openai/resources/responses/responses';
import {
  AiProviderError,
  type AiJsonRequest,
  type AiJsonResult,
  type AiProvider,
  type AiStreamEvent,
  type AiStreamRequest,
  type AiTokenUsage,
} from './ai.types';

function usageOf(response: OpenAiResponse): AiTokenUsage | null {
  const usage = response.usage;
  return usage
    ? { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens }
    : null;
}

function toProviderError(error: unknown): AiProviderError {
  if (error instanceof AiProviderError) return error;
  const status =
    error instanceof OpenAI.APIError && typeof error.status === 'number'
      ? error.status
      : undefined;
  return new AiProviderError(
    error instanceof Error ? error.name : 'Unknown provider error',
    status,
  );
}

export class OpenAiProvider implements AiProvider {
  constructor(private readonly client: OpenAI) {}

  async *streamText(request: AiStreamRequest): AsyncGenerator<AiStreamEvent> {
    try {
      const stream = await this.client.responses.create(
        {
          model: request.model,
          instructions: request.instructions,
          input: request.input,
          max_output_tokens: request.maxOutputTokens,
          store: false,
          stream: true,
        },
        { signal: request.signal },
      );

      for await (const event of stream) {
        if (event.type === 'response.output_text.delta') {
          yield { type: 'delta', text: event.delta };
        } else if (
          event.type === 'response.completed' ||
          event.type === 'response.incomplete'
        ) {
          yield {
            type: 'completed',
            usage: usageOf(event.response),
            truncated: event.type === 'response.incomplete',
          };
          return;
        } else if (event.type === 'response.failed') {
          throw new AiProviderError('Provider reported a failed response');
        } else if (event.type === 'error') {
          throw new AiProviderError('Provider reported a stream error');
        }
      }
    } catch (error) {
      throw toProviderError(error);
    }
  }

  async generateJson(request: AiJsonRequest): Promise<AiJsonResult> {
    try {
      const response = await this.client.responses.create(
        {
          model: request.model,
          instructions: request.instructions,
          input: request.input,
          max_output_tokens: request.maxOutputTokens,
          store: false,
          text: {
            format: {
              type: 'json_schema',
              name: request.schemaName,
              schema: request.schema,
              strict: true,
            },
          },
        },
        { signal: request.signal },
      );

      return {
        text: response.output_text,
        usage: usageOf(response),
        truncated: response.status === 'incomplete',
      };
    } catch (error) {
      throw toProviderError(error);
    }
  }
}
