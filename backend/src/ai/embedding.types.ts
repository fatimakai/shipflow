export const EMBEDDING_PROVIDER = Symbol('EMBEDDING_PROVIDER');

/** The width of the note_chunks.embedding column; changing it needs a migration. */
export const EMBEDDING_DIMENSIONS = 768;

/** One request the server answered, so that it can be counted. */
export interface EmbeddingCall {
  /** Null when the server reports no usage. */
  inputTokens: number | null;
  inputChars: number;
}

export interface EmbeddingRequest {
  model: string;
  texts: string[];
  signal: AbortSignal;
  onCall?: (call: EmbeddingCall) => Promise<void> | void;
}

export interface EmbeddingProvider {
  /**
   * One unit-length vector of EMBEDDING_DIMENSIONS per text, in order. Throws
   * rather than return a missing, extra or wrongly sized vector.
   */
  embed: (request: EmbeddingRequest) => Promise<number[][]>;
}
