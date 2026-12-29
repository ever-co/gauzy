/**
 * How often one signed-in person may start paid AI work, per minute and per route.
 *
 * Each is far above what the chat sends for a person: it posts once per message, and once more after each page action
 * or approval. Without a limit of their own these routes fall under the installation-wide one, 60000 a minute.
 */
const MINUTE_MS = 60_000;

/** One chat turn, or the continuation of one. */
export const AI_CHAT_TURN_LIMIT = { default: { limit: 120, ttl: MINUTE_MS } };

/** One dictation, sent to a speech provider. */
export const AI_CHAT_TRANSCRIBE_LIMIT = { default: { limit: 60, ttl: MINUTE_MS } };

/** One attached file, which is stored and may then be indexed. */
export const AI_CHAT_ATTACHMENT_LIMIT = { default: { limit: 120, ttl: MINUTE_MS } };

/** One company consultation. */
export const AI_CHAT_CONSULTATION_LIMIT = { default: { limit: 60, ttl: MINUTE_MS } };
