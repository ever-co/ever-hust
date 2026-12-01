import { MAX_CHAT_PAYLOAD_CHARS, MAX_MESSAGES_PER_REQUEST } from "./constants";

/** The fields of a chat message that POST /api/ai/chat counts toward MAX_CHAT_PAYLOAD_CHARS. */
type ChatPayloadMessage = { content?: unknown; parts?: unknown };

/**
 * The characters one chat message counts toward MAX_CHAT_PAYLOAD_CHARS: its `parts` (AI SDK
 * v6), or the legacy `content` string when it has none, as JSON. Reasoning parts and tool
 * inputs and outputs reach the model too, so they count.
 *
 * POST /api/ai/chat and trimChatHistory both use this, so the client counts the way the route
 * does. The route's schema keeps every key of a part (passthrough), so the server gets the
 * same count as the client.
 */
export function chatMessagePayloadChars(message: ChatPayloadMessage): number {
  return JSON.stringify(message.parts ?? message.content ?? "").length;
}

// The newest `max` messages, starting on a user message when the list is cut.
function trimByCount<M extends { role: string }>(messages: readonly M[], max: number): M[] {
  if (messages.length <= max) return [...messages];
  const newest = messages.slice(messages.length - max);
  const firstUser = newest.findIndex((m) => m.role === "user");
  // No user message among the newest `max` (not something the chat produces): send them as
  // they are rather than more than the route takes.
  return firstUser > 0 ? newest.slice(firstUser) : newest;
}

/**
 * The messages ChatPanel's transport sends POST /api/ai/chat: the newest ones, at most `max`
 * messages and at most `maxChars` characters as the route counts them
 * (chatMessagePayloadChars).
 *
 * useChat hands the transport every message it holds, and the route takes at most
 * MAX_MESSAGES_PER_REQUEST (100) messages and MAX_CHAT_PAYLOAD_CHARS (500K) characters. Each
 * turn adds a user and an assistant message, so after about 50 turns every send answered 400
 * "Invalid request body" (T-2998). A searchJobs turn with 25 results is about 35K characters,
 * so after about 14 searches every send answered 400 "Total message content is too large"
 * (T-3004). Retry sent the same list again either way. Older messages stay on screen; only
 * the request leaves them out.
 *
 * When the list is cut, it starts on a user message: an assistant answer whose question was
 * cut off is dropped too. A list within both caps is returned as it is. When the newest user
 * turn (the last user message and what follows it) is over `maxChars` by itself, it is sent
 * unchanged: the route answers 400 with limitType "payload", and the panel says to start a
 * new chat.
 *
 * Imports only constants.ts (no zod, no AI SDK) so the client bundle stays small.
 */
export function trimChatHistory<M extends { role: string } & ChatPayloadMessage>(
  messages: readonly M[],
  max: number = MAX_MESSAGES_PER_REQUEST,
  maxChars: number = MAX_CHAT_PAYLOAD_CHARS,
): M[] {
  const newest = trimByCount(messages, max);
  const sizes = newest.map(chatMessagePayloadChars);
  let total = sizes.reduce((sum, size) => sum + size, 0);
  if (total <= maxChars) return newest;

  // Drop the oldest messages until the rest fits and starts on a user message.
  for (let start = 0; start < newest.length; start++) {
    if (total <= maxChars && newest[start]!.role === "user") return newest.slice(start);
    total -= sizes[start]!;
  }

  // Not even the newest user turn fits: send it unchanged rather than nothing.
  let lastUser = newest.length - 1;
  while (lastUser >= 0 && newest[lastUser]!.role !== "user") lastUser--;
  return lastUser >= 0 ? newest.slice(lastUser) : newest;
}
