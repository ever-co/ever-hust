import type { UIMessage } from "ai";

/**
 * Restores a saved chat session into the messages ChatPanel hands to useChat.
 *
 * useChatPersistence saves each message's text only (`extractMessageText`), so an assistant
 * turn that had only tool parts (Stop pressed while a tool ran, or a turn that ended on the
 * 5-step limit) is saved with content null. useChat sends every message it holds with the next
 * one, and POST /api/ai/chat (`chatRequestSchema`) refuses a message with no text or parts and
 * any role but user and assistant: one such row made every later message in that conversation
 * answer 400 "Invalid request body". Those rows are left out.
 *
 * Kept free of runtime imports (types only) so the web-lib Jest project can test it.
 */

/** A row of GET /api/chat/sessions/[id]/messages: the fields read here. */
export interface PersistedChatMessage {
  id: string;
  role: string;
  content: string | null;
}

/** A restored message: its text as one text part, and the same text as `content`. */
export type RestoredChatMessage = UIMessage & {
  role: "user" | "assistant";
  content: string;
};

/**
 * The user and assistant rows that have text, in order, each with its text as one text part.
 * A row with no text (null, empty or only whitespace) and a system or tool row are dropped.
 */
export function restorePersistedMessages(
  rows: readonly PersistedChatMessage[],
): RestoredChatMessage[] {
  const restored: RestoredChatMessage[] = [];
  for (const m of rows) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    if (!m.content?.trim()) continue;
    restored.push({
      id: m.id,
      role: m.role,
      content: m.content,
      parts: [{ type: "text", text: m.content }],
    });
  }
  return restored;
}
