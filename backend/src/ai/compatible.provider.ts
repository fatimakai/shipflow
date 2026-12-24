import OpenAI, { type APIError } from 'openai';
import type {
  ChatCompletionChunk,
  ChatCompletionMessageParam,
} from 'openai/resources/chat/completions';
import type { Stream } from 'openai/streaming';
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

const SAFE_LABEL = /^[A-Za-z0-9_.-]{1,40}$/;

/**
 * A short label such as `UNAVAILABLE` or `invalid_api_key` from the error body.
 * Only values that look like labels are kept, so a message that echoes part of
 * the request or a key can never be passed on.
 */
function providerCodeOf(
  error: Pick<APIError, 'error' | 'code' | 'type'>,
): string | undefined {
  // The SDK keeps the `error` member of the JSON body here. A body that is a
  // bare array is dropped by the SDK, in which case there is no label.
  const body: unknown = error.error;
  const candidates: unknown[] = [
    typeof body === 'object' && body !== null
      ? (body as { status?: unknown }).status
      : undefined,
    error.code,
    error.type,
  ];
  for (const candidate of candidates) {
    const label = typeof candidate === 'number' ? String(candidate) : candidate;
    if (typeof label === 'string' && SAFE_LABEL.test(label)) return label;
  }
  return undefined;
}

export function toProviderError(error: unknown): AiProviderError {
  if (error instanceof AiProviderError) return error;
  if (error instanceof OpenAI.APIError) {
    return new AiProviderError(
      // The SDK's error classes all report the name "Error"; the class name
      // (InternalServerError, APIConnectionError, ...) is the useful part.
      error.constructor.name,
      typeof error.status === 'number' ? error.status : undefined,
      providerCodeOf(error),
    );
  }
  return new AiProviderError(
    error instanceof Error ? error.constructor.name : 'Unknown provider error',
  );
}

export type JsonMode = 'json_schema' | 'json_object' | 'prompt';
const JSON_MODES: readonly JsonMode[] = [
  'json_schema',
  'json_object',
  'prompt',
];

/** A 4xx that says the request shape was refused, not that the call failed. */
function isUnsupportedFormat(error: AiProviderError): boolean {
  return (
    error.providerStatus === 400 ||
    error.providerStatus === 404 ||
    error.providerStatus === 422
  );
}

/** A 400/422 on a streaming request that carried `stream_options`. */
function isStreamOptionsRejection(error: AiProviderError): boolean {
  return error.providerStatus === 400 || error.providerStatus === 422;
}

/** Models without a JSON mode often wrap the object in a markdown fence. */
function stripJsonFences(text: string): string {
  const match = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i.exec(text);
  return match ? match[1] : text;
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
  private jsonModeIndex = 0;
  private streamOptionsSupported = true;

  constructor(private readonly client: OpenAI) {}

  /** What this server has been found to accept; read by `ai:smoke`. */
  get capabilities(): {
    jsonMode: JsonMode;
    streamUsageOption: 'sent' | 'rejected';
  } {
    return {
      jsonMode: JSON_MODES[this.jsonModeIndex],
      streamUsageOption: this.streamOptionsSupported ? 'sent' : 'rejected',
    };
  }

  /**
   * Opens the stream asking for usage. A server that rejects `stream_options`
   * with 400/422 gets one retry without it, and later calls skip the option.
   * That server then reports no usage, so the caller falls back to estimating.
   */
  private async openStream(
    request: AiStreamRequest,
  ): Promise<Stream<ChatCompletionChunk>> {
    const open = (includeUsage: boolean) =>
      this.client.chat.completions.create(
        {
          model: request.model,
          messages: toMessages(request, request.instructions),
          max_tokens: request.maxOutputTokens,
          stream: true,
          ...(includeUsage && { stream_options: { include_usage: true } }),
        },
        { signal: request.signal },
      );

    if (!this.streamOptionsSupported) return open(false);

    try {
      return await open(true);
    } catch (error) {
      const failure = toProviderError(error);
      if (!isStreamOptionsRejection(failure)) throw failure;
      const stream = await open(false);
      this.streamOptionsSupported = false;
      return stream;
    }
  }

  async *streamText(request: AiStreamRequest): AsyncGenerator<AiStreamEvent> {
    try {
      const stream = await this.openStream(request);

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

  /**
   * Structured output, using the strongest mode the server accepts: strict
   * `json_schema`, then `json_object`, then a plain prompt asking for JSON. A
   * 4xx rejection of one mode moves to the next, and the working mode is
   * remembered so later calls do not repeat the failed attempts. The caller
   * still validates the result, so a weaker mode only risks a 502 downstream.
   */
  async generateJson(request: AiJsonRequest): Promise<AiJsonResult> {
    let lastError: AiProviderError | undefined;

    for (
      let index = this.jsonModeIndex;
      index < JSON_MODES.length;
      index += 1
    ) {
      const mode = JSON_MODES[index];
      try {
        const result = await this.requestJson(request, mode);
        this.jsonModeIndex = index;
        return result;
      } catch (error) {
        lastError = toProviderError(error);
        if (!isUnsupportedFormat(lastError)) throw lastError;
      }
    }

    throw lastError ?? new AiProviderError('No JSON mode available');
  }

  private async requestJson(
    request: AiJsonRequest,
    mode: JsonMode,
  ): Promise<AiJsonResult> {
    const instructions =
      mode === 'json_schema'
        ? request.instructions
        : `${request.instructions} Respond with a single JSON object and ` +
          'nothing else (no markdown, no commentary). It must match this ' +
          `JSON Schema: ${JSON.stringify(request.schema)}`;

    const response = await this.client.chat.completions.create(
      {
        model: request.model,
        messages: toMessages(request, instructions),
        max_tokens: request.maxOutputTokens,
        ...(mode === 'json_schema' && {
          response_format: {
            type: 'json_schema' as const,
            json_schema: {
              name: request.schemaName,
              schema: request.schema,
              strict: true,
            },
          },
        }),
        ...(mode === 'json_object' && {
          response_format: { type: 'json_object' as const },
        }),
      },
      { signal: request.signal },
    );

    const choice = response.choices[0] as
      (typeof response.choices)[number] | undefined;
    return {
      text: stripJsonFences(choice?.message?.content ?? ''),
      usage: usageOf(response.usage),
      truncated: choice?.finish_reason === 'length',
    };
  }
}
