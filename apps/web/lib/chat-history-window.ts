import { MAX_MESSAGES_PER_REQUEST } from "./constants";

/**
 * The messages ChatPanel's transport sends POST /api/ai/chat: the newest ones, at most `max`.
 *
 * useChat hands the transport every message it holds, and `chatRequestSchema` takes at most
 * MAX_MESSAGES_PER_REQUEST (100). Each turn adds a user and an assistant message, so after
 * about 50 turns every send answered 400 "Invalid request body", and Retry sent the same list
 * again (T-2998). Older messages stay on screen; only the request leaves them out.
 *
 * When the list is cut, it starts on a user message: an assistant answer whose question was
 * cut off is dropped too. A list within `max` is returned as it is.
 *
 * Imports only constants.ts (no zod, no AI SDK) so the client bundle stays small.
 */
export function trimChatHistory<M extends { role: string }>(
  messages: readonly M[],
  max: number = MAX_MESSAGES_PER_REQUEST,
): M[] {
  if (messages.length <= max) return [...messages];
  const newest = messages.slice(messages.length - max);
  const firstUser = newest.findIndex((m) => m.role === "user");
  // No user message among the newest `max` (not something the chat produces): send them as
  // they are rather than more than the route takes.
  return firstUser > 0 ? newest.slice(firstUser) : newest;
}
