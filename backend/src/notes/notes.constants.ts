/** Both limits count Unicode code points, as PostgreSQL's char_length does. */
export const NOTE_TITLE_MAX_CHARS = 200;
export const NOTE_BODY_MAX_CHARS = 20000;

export const NOTE_EXCERPT_CHARS = 200;

/** Changing either means notes must be indexed again to use the new size. */
export const NOTE_CHUNK_CHARS = 1500;
export const NOTE_CHUNK_OVERLAP_CHARS = 200;
export const NOTE_EMBED_BATCH_SIZE = 16;
/** Passages given to the assistant for one question. */
export const NOTE_RETRIEVAL_TOP_K = 5;
export const NOTE_INGEST_MAX_ATTEMPTS = 3;
export const NOTE_INGEST_SWEEP_LIMIT = 500;
export const NOTE_REINDEX_RATE_LIMIT = { limit: 5, ttlMs: 60000 } as const;
