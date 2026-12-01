/**
 * A long conversation must keep working (T-2998). useChat hands the transport every message
 * it holds, and POST /api/ai/chat (`chatRequestSchema`) takes at most 100. Each turn adds a
 * user and an assistant message, so after about 50 turns the next send carried 101 messages,
 * the route answered 400 "Invalid request body", and Retry sent the same list again: the
 * conversation was stuck for good. A saved session with more than 100 rows failed on its
 * first send.
 *
 * trimChatHistory picks the messages ChatPanel's transport sends: the newest ones, at most
 * the cap, starting on a user message.
 */
import { chatRequestSchema, MAX_MESSAGES_PER_REQUEST } from "../api-schemas";
import { trimChatHistory } from "../chat-history-window";

type Message = {
  id: string;
  role: "user" | "assistant";
  parts: Array<Record<string, unknown>>;
};

// `count` messages of one conversation, oldest first: a user message, then the assistant's
// answer (a searchJobs tool part and its text), and so on.
function conversation(count: number, firstRole: Message["role"] = "user"): Message[] {
  const out: Message[] = [];
  for (let i = 0; i < count; i++) {
    const role: Message["role"] =
      (i % 2 === 0) === (firstRole === "user") ? "user" : "assistant";
    out.push(
      role === "user"
        ? { id: `m${i}`, role, parts: [{ type: "text", text: `Question ${i}` }] }
        : {
            id: `m${i}`,
            role,
            parts: [
              {
                type: "tool-searchJobs",
                toolCallId: `call-${i}`,
                state: "output-available",
                input: { query: "platform engineer" },
                output: { jobs: [] },
              },
              { type: "text", text: `Answer ${i}` },
            ],
          },
    );
  }
  return out;
}

describe("trimChatHistory", () => {
  it("keeps the server cap at 100 messages", () => {
    expect(MAX_MESSAGES_PER_REQUEST).toBe(100);
    expect(chatRequestSchema.safeParse({ messages: conversation(100) }).success).toBe(true);
    expect(chatRequestSchema.safeParse({ messages: conversation(101) }).success).toBe(false);
  });

  it("sends the newest 100 of 120 messages, starting on a user message", () => {
    const all = conversation(120);
    // What useChat sent before: the route refuses it.
    expect(chatRequestSchema.safeParse({ messages: all }).success).toBe(false);

    const sent = trimChatHistory(all);

    expect(sent.length).toBeLessThanOrEqual(MAX_MESSAGES_PER_REQUEST);
    expect(sent).toHaveLength(100);
    expect(sent[0]!.role).toBe("user");
    expect(sent.map((m) => m.id)).toEqual(all.slice(20).map((m) => m.id));
    expect(chatRequestSchema.safeParse({ messages: sent }).success).toBe(true);
  });

  it("drops a leading assistant message so the slice starts on a user message", () => {
    // The newest 100 of 121 start on m21, an assistant answer whose question is cut off.
    const all = conversation(121);

    const sent = trimChatHistory(all);

    expect(sent).toHaveLength(99);
    expect(sent[0]!.id).toBe("m22");
    expect(sent[0]!.role).toBe("user");
    expect(sent[sent.length - 1]!.id).toBe("m120");
    expect(chatRequestSchema.safeParse({ messages: sent }).success).toBe(true);
  });

  it("always keeps the newest message", () => {
    for (const count of [101, 150, 199, 200, 201, 500]) {
      const all = conversation(count);
      const sent = trimChatHistory(all);
      expect(sent.length).toBeLessThanOrEqual(MAX_MESSAGES_PER_REQUEST);
      expect(sent.length).toBeGreaterThanOrEqual(MAX_MESSAGES_PER_REQUEST - 1);
      expect(sent[0]!.role).toBe("user");
      expect(sent[sent.length - 1]).toBe(all[all.length - 1]);
      expect(chatRequestSchema.safeParse({ messages: sent }).success).toBe(true);
    }
  });

  it("sends a conversation within the cap unchanged", () => {
    for (const count of [1, 2, 99, 100]) {
      const all = conversation(count);
      expect(trimChatHistory(all)).toEqual(all);
    }
    // A restored session may open on an assistant message: nothing is cut while it fits.
    const fromAssistant = conversation(4, "assistant");
    expect(trimChatHistory(fromAssistant)).toEqual(fromAssistant);
  });

  it("takes a smaller cap", () => {
    const sent = trimChatHistory(conversation(10), 4);
    expect(sent.map((m) => m.id)).toEqual(["m6", "m7", "m8", "m9"]);
    expect(trimChatHistory(conversation(10), 3).map((m) => m.id)).toEqual(["m8", "m9"]);
  });

  it("does not change the list it is given", () => {
    const all = conversation(120);
    const ids = all.map((m) => m.id);
    trimChatHistory(all);
    expect(all.map((m) => m.id)).toEqual(ids);
  });
});
