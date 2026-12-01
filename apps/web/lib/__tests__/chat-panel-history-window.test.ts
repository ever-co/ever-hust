/**
 * ChatPanel's transport must send POST /api/ai/chat no more messages than the route takes
 * (T-2998). useChat hands the transport every message it holds, and DefaultChatTransport
 * put all of them in the body, so a conversation past 100 messages answered 400 "Invalid
 * request body" on every send. The panel now gives the transport a
 * prepareSendMessagesRequest that keeps the newest messages (trimChatHistory,
 * chat-history-window.test.ts) and the id, trigger and messageId it sends by default.
 * The newest messages it sends also fit the route's 500K-character cap (T-3004).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { chatRequestSchema, MAX_MESSAGES_PER_REQUEST } from "../api-schemas";
import { MAX_CHAT_PAYLOAD_CHARS } from "../constants";

const mockTransportOptions = jest.fn();
jest.mock("ai", () => ({
  DefaultChatTransport: class {
    constructor(options: unknown) {
      mockTransportOptions(options);
    }
  },
}));
jest.mock("@ai-sdk/react", () => ({
  useChat: () => ({
    messages: [],
    sendMessage: jest.fn(),
    stop: jest.fn(),
    setMessages: jest.fn(),
    status: "ready",
    error: undefined,
  }),
}));
jest.mock("@/hooks/use-chat-persistence", () => ({
  useChatPersistence: () => ({
    sessions: [],
    activeSessionId: null,
    isLoadingSessions: false,
    createSession: jest.fn(),
    startNewSession: jest.fn(),
    loadMessages: jest.fn(),
    saveMessages: jest.fn(),
    deleteSession: jest.fn(),
  }),
}));
// Only the transport is under test: keep the rest of the panel inert.
// lucide-react's CJS build can't be require()d by this CJS Jest on Linux CI.
jest.mock("lucide-react", () => ({
  MessageSquarePlus: () => null,
  RefreshCcw: () => null,
  ArrowDown: () => null,
  Sparkles: () => null,
}));
jest.mock("@/components/chat/chat-history", () => ({ ChatHistory: () => null }));
jest.mock("@/components/chat/chat-messages", () => ({
  ChatMessages: () => null,
}));
jest.mock("@/components/chat/chat-input", () => ({ ChatInput: () => null }));
jest.mock("@/components/chat/chat-empty-state", () => ({
  ChatEmptyState: () => null,
}));
jest.mock("@/components/chat/agent-status", () => ({
  AgentStatus: () => null,
}));
jest.mock("@ever-hust/ui/button", () => ({ Button: () => null }));
jest.mock("next/link", () => ({ __esModule: true, default: () => null }));

import { ChatPanel } from "@/components/chat/chat-panel";

type Message = {
  id: string;
  role: "user" | "assistant";
  parts: Array<Record<string, unknown>>;
};

type PrepareSendMessagesRequest = (options: {
  id: string;
  messages: Message[];
  requestMetadata: unknown;
  body: Record<string, unknown> | undefined;
  credentials: RequestCredentials | undefined;
  headers: HeadersInit | undefined;
  api: string;
  trigger: "submit-message" | "regenerate-message";
  messageId: string | undefined;
}) => { body: Record<string, unknown> } | PromiseLike<{ body: Record<string, unknown> }>;

type TransportOptions = {
  api: string;
  fetch?: unknown;
  prepareSendMessagesRequest?: PrepareSendMessagesRequest;
};

// `count` messages, oldest first, alternating user question and assistant answer.
function conversation(count: number): Message[] {
  return Array.from({ length: count }, (_, i) =>
    i % 2 === 0
      ? { id: `m${i}`, role: "user", parts: [{ type: "text", text: `Question ${i}` }] }
      : { id: `m${i}`, role: "assistant", parts: [{ type: "text", text: `Answer ${i}` }] },
  );
}

function transportOptions(): TransportOptions {
  const client = new QueryClient();
  renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(ChatPanel, {})),
  );
  client.clear();
  expect(mockTransportOptions).toHaveBeenCalled();
  return mockTransportOptions.mock.calls[0]![0] as TransportOptions;
}

describe("ChatPanel transport", () => {
  beforeEach(() => {
    mockTransportOptions.mockReset();
  });

  it("posts to the chat route through the limit-aware fetch", () => {
    const options = transportOptions();
    expect(options.api).toBe("/api/ai/chat");
    expect(typeof options.fetch).toBe("function");
  });

  it("sends the newest messages of a 120-message chat, within the route's cap", async () => {
    const options = transportOptions();
    expect(typeof options.prepareSendMessagesRequest).toBe("function");

    const all = conversation(120);
    const { body } = await options.prepareSendMessagesRequest!({
      api: "/api/ai/chat",
      id: "chat-1",
      messages: all,
      requestMetadata: undefined,
      body: undefined,
      credentials: undefined,
      headers: undefined,
      trigger: "submit-message",
      messageId: undefined,
    });

    // The fields DefaultChatTransport sends by default are kept.
    expect(body.id).toBe("chat-1");
    expect(body.trigger).toBe("submit-message");
    expect("messageId" in body).toBe(true);
    expect(body.messageId).toBeUndefined();

    const sent = body.messages as Message[];
    expect(sent.length).toBeLessThanOrEqual(MAX_MESSAGES_PER_REQUEST);
    expect(sent[0]!.role).toBe("user");
    expect(sent.map((m) => m.id)).toEqual(all.slice(20).map((m) => m.id));
    expect(chatRequestSchema.safeParse(body).success).toBe(true);
  });

  it("keeps a regenerate's messageId and any extra body fields", async () => {
    const options = transportOptions();
    const all = conversation(150);
    const { body } = await options.prepareSendMessagesRequest!({
      api: "/api/ai/chat",
      id: "chat-2",
      messages: all,
      requestMetadata: undefined,
      body: { locale: "en" },
      credentials: undefined,
      headers: undefined,
      trigger: "regenerate-message",
      messageId: "m149",
    });

    expect(body).toMatchObject({
      id: "chat-2",
      locale: "en",
      trigger: "regenerate-message",
      messageId: "m149",
    });
    const sent = body.messages as Message[];
    expect(sent).toHaveLength(MAX_MESSAGES_PER_REQUEST);
    expect(sent[sent.length - 1]!.id).toBe("m149");
    expect(chatRequestSchema.safeParse(body).success).toBe(true);
  });

  it("sends the newest messages of a chat over the payload cap, within it", async () => {
    const options = transportOptions();
    // 40 messages; each of the 20 answers carries a 40K-character tool output: 800K in all.
    const all: Message[] = conversation(40).map((m) =>
      m.role === "assistant"
        ? {
            ...m,
            parts: [
              {
                type: "tool-searchJobs",
                toolCallId: `call-${m.id}`,
                state: "output-available",
                input: { keywords: "engineer" },
                output: { jobs: [{ description: "x".repeat(40_000) }] },
              },
              ...m.parts,
            ],
          }
        : m,
    );
    const chars = (messages: Message[]) =>
      messages.reduce((sum, m) => sum + JSON.stringify(m.parts).length, 0);
    expect(chars(all)).toBeGreaterThan(MAX_CHAT_PAYLOAD_CHARS);

    const { body } = await options.prepareSendMessagesRequest!({
      api: "/api/ai/chat",
      id: "chat-4",
      messages: all,
      requestMetadata: undefined,
      body: undefined,
      credentials: undefined,
      headers: undefined,
      trigger: "submit-message",
      messageId: undefined,
    });

    const sent = body.messages as Message[];
    expect(chars(sent)).toBeLessThanOrEqual(MAX_CHAT_PAYLOAD_CHARS);
    expect(sent[0]!.role).toBe("user");
    expect(sent[sent.length - 1]!.id).toBe("m39");
    expect(chatRequestSchema.safeParse(body).success).toBe(true);
  });

  it("sends a short chat whole", async () => {
    const options = transportOptions();
    const all = conversation(3);
    const { body } = await options.prepareSendMessagesRequest!({
      api: "/api/ai/chat",
      id: "chat-3",
      messages: all,
      requestMetadata: undefined,
      body: undefined,
      credentials: undefined,
      headers: undefined,
      trigger: "submit-message",
      messageId: undefined,
    });
    expect(body.messages).toEqual(all);
  });
});
