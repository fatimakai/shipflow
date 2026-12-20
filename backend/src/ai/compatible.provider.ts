import OpenAI from 'openai';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import {
  AiProviderError,
  type AiJsonRequest,
  type AiJsonResult,
  type AiProvider,
  type AiStreamEvent,
  type AiStreamRequest,
  type AiTokenUsage,
} from './ai.types';

interface ChatUsage {
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
}

/** Providers may omit usage or send zeros; both mean "not reported". */
function usageOf(usage: ChatUsage | null | undefined): AiTokenUsage | null {
  if (!usage) return null;
  const inputTokens = usage.prompt_tokens ?? 0;
  const outputTokens = usage.completion_tokens ?? 0;
  return inputTokens + outputTokens > 0 ? { inputTokens, outputTokens } : null;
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

function toMessages(
  request: AiStreamRequest,
  instructions: string,
): ChatCompletionMessageParam[] {
  return [{ role: 'system', content: instructions }, ...request.input];
}

/**
 * Talks to any server that implements the OpenAI chat-completions API (many
 * free tiers and local servers do). It deliberately sticks to the long-standing
 * subset of that API: `max_tokens`, `stream_options.include_usage` and
 * `response_format`.
 */
export class CompatibleProvider implements AiProvider {
  constructor(protected readonly client: OpenAI) {}

  async *streamText(request: AiStreamRequest): AsyncGenerator<AiStreamEvent> {
    try {
      const stream = await this.client.chat.completions.create(
        {
          model: request.model,
          messages: toMessages(request, request.instructions),
          max_tokens: request.maxOutputTokens,
          stream: true,
          // Usage arrives in a final chunk after the last choice. Servers that
          // ignore the option simply never send it, which is handled below.
          stream_options: { include_usage: true },
        },
        { signal: request.signal },
      );

      let finishReason: string | null = null;
      let usage: AiTokenUsage | null = null;

      for await (const chunk of stream) {
        const choice = chunk.choices[0] as
          (typeof chunk.choices)[number] | undefined;
        const text = choice?.delta?.content;
        if (text) yield { type: 'delta', text };
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        // Keep reading after the finish reason: the usage chunk comes later.
        usage = usageOf(chunk.usage) ?? usage;
      }

      if (!finishReason) {
        throw new AiProviderError('Provider stream ended before completion');
      }
      yield {
        type: 'completed',
        usage,
        truncated: finishReason === 'length',
      };
    } catch (error) {
      throw toProviderError(error);
    }
  }

  async generateJson(request: AiJsonRequest): Promise<AiJsonResult> {
    try {
      const response = await this.client.chat.completions.create(
        {
          model: request.model,
          messages: toMessages(request, request.instructions),
          max_tokens: request.maxOutputTokens,
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: request.schemaName,
              schema: request.schema,
              strict: true,
            },
          },
        },
        { signal: request.signal },
      );

      const choice = response.choices[0] as
        (typeof response.choices)[number] | undefined;
      return {
        text: choice?.message?.content ?? '',
        usage: usageOf(response.usage),
        truncated: choice?.finish_reason === 'length',
      };
    } catch (error) {
      throw toProviderError(error);
    }
  }
}
