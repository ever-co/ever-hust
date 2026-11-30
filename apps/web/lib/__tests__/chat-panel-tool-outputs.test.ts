/**
 * ChatPanel must not hand a tool call's input to the jobs canvas. useChat's onToolCall runs
 * when the call's input arrives, before the server runs the tool, so `toolCall.input` holds
 * the model's arguments: forwarded as a result, a searchJobs call emptied the canvas and a
 * favoriteJob call cleared the heart (T-2925). The outputs go through takeNewToolOutputs
 * (chat-tool-outputs.test.ts) once each part reaches "output-available".
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Capture the options ChatPanel hands to useChat.
const mockUseChat = jest.fn();
jest.mock("@ai-sdk/react", () => ({
  useChat: (options: unknown) => mockUseChat(options),
}));
jest.mock("ai", () => ({ DefaultChatTransport: class {} }));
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
// Only the useChat wiring is under test: keep the rest of the panel inert.
// lucide-react's CJS build can't be require()d by this CJS Jest on Linux CI.
jest.mock("lucide-react", () => ({
  MessageSquarePlus: () => null,
  RefreshCcw: () => null,
  ArrowDown: () => null,
  Sparkles: () => null,
}));
jest.mock("@/components/chat/chat-messages", () => ({
  ChatMessages: () => null,
}));
jest.mock("@/components/chat/chat-input", () => ({ ChatInput: () => null }));
jest.mock("@/components/chat/chat-empty-state", () => ({
  ChatEmptyState: () => null,
}));
jest.mock("@/components/chat/chat-history", () => ({
  ChatHistory: () => null,
}));
jest.mock("@/components/chat/agent-status", () => ({
  AgentStatus: () => null,
}));
jest.mock("@ever-hust/ui/button", () => ({ Button: () => null }));
jest.mock("next/link", () => ({ __esModule: true, default: () => null }));

import { ChatPanel } from "@/components/chat/chat-panel";

type ToolCall = { toolName: string; toolCallId: string; input: unknown };
type UseChatOptions = { onToolCall?: (arg: { toolCall: ToolCall }) => void };

describe("ChatPanel tool calls", () => {
  beforeEach(() => mockUseChat.mockReset());

  it("does not forward a tool call's input to the canvas", () => {
    const onToolResult = jest.fn();
    mockUseChat.mockReturnValue({
      messages: [],
      sendMessage: jest.fn(),
      stop: jest.fn(),
      setMessages: jest.fn(),
      status: "streaming",
      error: undefined,
    });
    const client = new QueryClient();
    renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(ChatPanel, { onToolResult }),
      ),
    );
    const { onToolCall } = mockUseChat.mock.calls[0]![0] as UseChatOptions;
    expect(onToolCall).toEqual(expect.any(Function));

    onToolCall!({
      toolCall: {
        toolName: "searchJobs",
        toolCallId: "call-search",
        input: { query: "platform engineer" },
      },
    });
    onToolCall!({
      toolCall: { toolName: "favoriteJob", toolCallId: "call-fav", input: { jobId: 7 } },
    });

    expect(onToolResult).not.toHaveBeenCalled();
    client.clear();
  });
});
