export const AI_PROVIDER = Symbol('AI_PROVIDER');

/** Most recent completed messages replayed to the model as context. */
export const AI_HISTORY_MESSAGE_LIMIT = 20;

/** Upper bound on the characters accepted by the request DTO validation. */
export const AI_MESSAGE_ABSOLUTE_MAX_CHARS = 20000;

export const AI_CONVERSATION_TITLE_MAX_CHARS = 80;

export const AI_CHAT_RATE_LIMIT = { limit: 10, ttlMs: 60 * 1000 } as const;

export const AI_CHAT_INSTRUCTIONS = [
  'You are the ShipFlow assistant, helping members of a team workspace.',
  'Answer concisely and accurately. If you are not sure, say so.',
  'You cannot see or change workspace data in this conversation; do not claim to.',
].join(' ');
