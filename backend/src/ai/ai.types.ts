export interface AiTokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface AiInputMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface AiRequestBase {
  model: string;
  instructions: string;
  input: AiInputMessage[];
  maxOutputTokens: number;
  signal: AbortSignal;
}

export type AiStreamRequest = AiRequestBase;

export interface AiJsonRequest extends AiRequestBase {
  schemaName: string;
  schema: Record<string, unknown>;
}

export type AiStreamEvent =
  | { type: 'delta'; text: string }
  | {
      type: 'completed';
      usage: AiTokenUsage | null;
      /** True when the provider stopped because of the output-token cap. */
      truncated: boolean;
    };

export interface AiJsonResult {
  text: string;
  usage: AiTokenUsage | null;
  truncated: boolean;
}

/**
 * Narrow seam over the model provider so the rest of the module (and every
 * test) never touches a real SDK or network.
 */
export interface AiProvider {
  streamText: (request: AiStreamRequest) => AsyncIterable<AiStreamEvent>;
  generateJson: (request: AiJsonRequest) => Promise<AiJsonResult>;
}

/** A provider failure whose message is safe to log (it carries no content). */
export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly providerStatus?: number,
    /** Short machine label from the provider's error body, e.g. UNAVAILABLE. */
    readonly providerCode?: string,
  ) {
    super(message);
    this.name = 'AiProviderError';
  }
}

/** A note an answer may cite as [index]. */
export interface NoteCitation {
  index: number;
  noteId: string;
  title: string;
}

export type ChatStreamEvent =
  | { type: 'delta'; text: string }
  | {
      type: 'done';
      conversationId: string;
      usage: AiTokenUsage | null;
      truncated: boolean;
    };
