/**
 * A long conversation must keep working (T-2998). useChat hands the transport every message
 * it holds, and POST /api/ai/chat (`chatRequestSchema`) takes at most 100. Each turn adds a
 * user and an assistant message, so after about 50 turns the next send carried 101 messages,
 * the route answered 400 "Invalid request body", and Retry sent the same list again: the
 * conversation was stuck for good. A saved session with more than 100 rows failed on its
 * first send.
 *
 * The route also caps the messages at 500K characters (MAX_CHAT_PAYLOAD_CHARS), counting tool
 * outputs. A searchJobs turn with 25 results is about 35K characters, so after about 14
 * searches every send answered 400 "Total message content is too large", well within the
 * newest 100 messages, and the chat was stuck again (T-3004).
 *
 * trimChatHistory picks the messages ChatPanel's transport sends: the newest ones, at most
 * the count cap and the character cap, starting on a user message.
 */
import { chatRequestSchema, MAX_MESSAGES_PER_REQUEST } from "../api-schemas";
import { chatMessagePayloadChars, trimChatHistory } from "../chat-history-window";
import { MAX_CHAT_PAYLOAD_CHARS } from "../constants";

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

// What POST /api/ai/chat counts toward MAX_CHAT_PAYLOAD_CHARS (route.ts before T-3004).
const routeChars = (messages: ReadonlyArray<{ content?: string; parts?: unknown[] }>) =>
  messages.reduce((sum, m) => sum + JSON.stringify(m.parts ?? m.content ?? "").length, 0);

// A searchJobs output of about 35K characters, as a 25-result search returns.
function searchOutput(n: number) {
  return {
    jobs: Array.from({ length: 25 }, (_, j) => ({
      id: n * 100 + j,
      title: "Senior Full Stack Engineer",
      description: "d".repeat(1_350),
    })),
    totalCount: 812,
  };
}

// 100 messages, oldest first; every third assistant answer (15 in all) ran a 25-result search.
function chatWithSearches(): Message[] {
  const out = conversation(100);
  let searches = 0;
  for (let i = 1; i < out.length; i += 2) {
    if (((i - 1) / 2) % 3 !== 0 || searches === 15) continue;
    searches++;
    out[i] = {
      id: `m${i}`,
      role: "assistant",
      parts: [
        {
          type: "tool-searchJobs",
          toolCallId: `call-${i}`,
          state: "output-available",
          input: { keywords: "platform engineer", limit: 25 },
          output: searchOutput(i),
        },
        { type: "text", text: `Answer ${i}` },
      ],
    };
  }
  expect(searches).toBe(15);
  return out;
}

describe("chatMessagePayloadChars", () => {
  it("counts a message the way the chat route does", () => {
    const parts = [{ type: "text", text: "hi" }];
    expect(chatMessagePayloadChars({ parts })).toBe(JSON.stringify(parts).length);
    expect(chatMessagePayloadChars({ content: "hello" })).toBe(JSON.stringify("hello").length);
    expect(chatMessagePayloadChars({ content: "hello", parts })).toBe(JSON.stringify(parts).length);
    expect(chatMessagePayloadChars({})).toBe(2);
    const all = chatWithSearches();
    expect(all.reduce((sum, m) => sum + chatMessagePayloadChars(m), 0)).toBe(routeChars(all));
  });
});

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

  it("sends 100 messages with 15 searches of 35K characters under the payload cap", () => {
    const all = chatWithSearches();
    const searchChars = JSON.stringify(searchOutput(1)).length;
    expect(searchChars).toBeGreaterThan(35_000);
    expect(searchChars).toBeLessThan(36_000);
    // What ChatPanel sent before: 100 messages, so the count cap kept them all, and the route
    // answered 400 on every send.
    expect(routeChars(all)).toBeGreaterThan(MAX_CHAT_PAYLOAD_CHARS);
    expect(chatRequestSchema.safeParse({ messages: all }).success).toBe(true);

    const sent = trimChatHistory(all);

    expect(routeChars(sent)).toBeLessThanOrEqual(MAX_CHAT_PAYLOAD_CHARS);
    expect(sent[0]!.role).toBe("user");
    expect(sent[sent.length - 1]).toBe(all[all.length - 1]);
    // The newest messages, in order: a suffix of the conversation.
    expect(sent).toEqual(all.slice(all.length - sent.length));
    // Only as much is dropped as needed: one more question and its answer go over the cap.
    expect(routeChars(all.slice(all.length - sent.length - 2))).toBeGreaterThan(
      MAX_CHAT_PAYLOAD_CHARS,
    );
    expect(chatRequestSchema.safeParse({ messages: sent }).success).toBe(true);
  });

  it("starts on a user message when the payload cut lands on an answer", () => {
    // 4 messages of the same size and a cap that fits 3 of them: the newest 3 open on m1,
    // an answer whose question is cut off, so it goes too.
    const all = conversation(4).map((m) => ({
      ...m,
      parts: [{ type: "text", text: `${m.id} ${"x".repeat(80)}` }],
    }));
    const each = chatMessagePayloadChars(all[0]!);
    const sent = trimChatHistory(all, 100, each * 3);
    expect(sent.map((m) => m.id)).toEqual(["m2", "m3"]);
  });

  it("sends the newest user turn unchanged when it is over the payload cap by itself", () => {
    const all = conversation(10);
    all[8] = { id: "m8", role: "user", parts: [{ type: "text", text: "x".repeat(600_000) }] };

    const sent = trimChatHistory(all);

    // Nothing smaller would be a turn the model can answer: the route answers 400 with
    // limitType "payload", and the panel says to start a new chat.
    expect(sent).toEqual([all[8], all[9]]);
    expect(sent[0]).toBe(all[8]);
  });

  it("sends a newest user message that is over the payload cap by itself", () => {
    const all = conversation(11);
    all[10] = { id: "m10", role: "user", parts: [{ type: "text", text: "x".repeat(600_000) }] };
    expect(trimChatHistory(all)).toEqual([all[10]]);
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
