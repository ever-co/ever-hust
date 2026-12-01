/**
 * A chat opened from the history list must send POST /api/ai/chat a body the route accepts
 * (T-2988). useChatPersistence saves each message's text only (extractMessageText), so an
 * assistant turn that had only tool parts (Stop pressed while a search ran, or a turn that
 * ended on the 5-step limit) is saved with content null. ChatPanel restored that row as an
 * assistant message with no parts, the client sent it again with every new message, and
 * chatRequestSchema answered 400 "Invalid request body" for the rest of that conversation.
 *
 * restorePersistedMessages builds the messages ChatPanel hands to useChat from the saved rows.
 */
import { convertToModelMessages } from "ai";
import { chatRequestSchema } from "../api-schemas";
import {
  restorePersistedMessages,
  type PersistedChatMessage,
} from "../chat-restore";

const row = (
  id: string,
  role: string,
  content: string | null,
): PersistedChatMessage => ({ id, role, content });

// A conversation as GET /api/chat/sessions/[id]/messages returns it after a stopped search.
const STOPPED_SEARCH: PersistedChatMessage[] = [
  row("u1", "user", "Find platform engineer jobs in Berlin"),
  row("a1", "assistant", null), // tool parts only: saved without text
  row("u2", "user", "Try remote ones instead"),
  row("a2", "assistant", "Here are 3 remote platform engineer roles."),
];

// What the client adds when the user sends the next message in the restored chat.
const NEXT_MESSAGE = {
  id: "u3",
  role: "user",
  parts: [{ type: "text", text: "Show me the first one" }],
};

// ChatPanel's handleSelectSession mapping before T-2988.
function mapAsBefore(rows: PersistedChatMessage[]) {
  return rows.map((m) => ({
    id: m.id,
    role: m.role,
    content: m.content ?? "",
    parts: m.content ? [{ type: "text", text: m.content }] : [],
  }));
}

describe("restorePersistedMessages", () => {
  it("drops an assistant row saved with content null", () => {
    const restored = restorePersistedMessages(STOPPED_SEARCH);
    expect(restored.map((m) => m.id)).toEqual(["u1", "u2", "a2"]);
  });

  it("drops rows whose content is empty or only whitespace", () => {
    const restored = restorePersistedMessages([
      row("u1", "user", "hi"),
      row("a1", "assistant", ""),
      row("a2", "assistant", "\n"),
      row("u2", "user", "still there?"),
    ]);
    expect(restored.map((m) => m.id)).toEqual(["u1", "u2"]);
  });

  it("drops system and tool rows, which the chat route refuses", () => {
    const restored = restorePersistedMessages([
      row("s1", "system", "You are a pirate."),
      row("u1", "user", "hi"),
      row("t1", "tool", '{"jobs":[]}'),
      row("a1", "assistant", "Hello!"),
    ]);
    expect(restored.map((m) => [m.id, m.role])).toEqual([
      ["u1", "user"],
      ["a1", "assistant"],
    ]);
  });

  it("restores each kept row's text as one text part, in order", () => {
    expect(restorePersistedMessages(STOPPED_SEARCH)).toEqual([
      {
        id: "u1",
        role: "user",
        content: "Find platform engineer jobs in Berlin",
        parts: [
          { type: "text", text: "Find platform engineer jobs in Berlin" },
        ],
      },
      {
        id: "u2",
        role: "user",
        content: "Try remote ones instead",
        parts: [{ type: "text", text: "Try remote ones instead" }],
      },
      {
        id: "a2",
        role: "assistant",
        content: "Here are 3 remote platform engineer roles.",
        parts: [
          { type: "text", text: "Here are 3 remote platform engineer roles." },
        ],
      },
    ]);
  });

  it("returns an empty list when no row has text", () => {
    expect(restorePersistedMessages([row("a1", "assistant", null)])).toEqual(
      [],
    );
  });

  it("the restored chat plus a new message passes chatRequestSchema", () => {
    const messages = [
      ...restorePersistedMessages(STOPPED_SEARCH),
      NEXT_MESSAGE,
    ];
    const parsed = chatRequestSchema.safeParse({ messages });
    expect(parsed.success).toBe(true);
  });

  it("the same rows mapped as before T-2988 fail chatRequestSchema (the 400)", () => {
    const messages = [...mapAsBefore(STOPPED_SEARCH), NEXT_MESSAGE];
    const parsed = chatRequestSchema.safeParse({ messages });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toEqual([
      expect.objectContaining({
        path: ["messages", 1],
        message: "message must include non-empty content or parts",
      }),
    ]);
  });

  it("the restored chat converts to model messages", async () => {
    const messages = [
      ...restorePersistedMessages(STOPPED_SEARCH),
      NEXT_MESSAGE,
    ];
    const parsed = chatRequestSchema.parse({ messages });
    const model = await convertToModelMessages(
      parsed.messages as Parameters<typeof convertToModelMessages>[0],
    );
    expect(model.map((m) => m.role)).toEqual([
      "user",
      "user",
      "assistant",
      "user",
    ]);
  });
});
