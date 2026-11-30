/**
 * The jobs canvas (useCanvasSync) needs what a chat tool returned, not what the model asked
 * for. ChatPanel used to forward `toolCall.input` from useChat's onToolCall, which the AI SDK
 * calls when the call's input arrives, before the server runs the tool: a searchJobs call
 * emptied the canvas, a favoriteJob call cleared the heart of the job it had just added (T-2925).
 *
 * takeNewToolOutputs picks the outputs ChatPanel forwards: each tool call once, when its part
 * reaches "output-available".
 */
import type { UIMessage } from "ai";
import {
  markToolCallsHandled,
  takeNewToolOutputs,
} from "../chat-tool-outputs";

const SEARCH_INPUT = { query: "platform engineer", limit: 10 };
const SEARCH_OUTPUT = {
  jobs: [{ id: 7, title: "Platform Engineer" }],
  totalCount: 1,
  limit: 10,
  offset: 0,
  hasMore: false,
};

type Part = UIMessage["parts"][number];

function assistant(id: string, parts: Part[]): UIMessage {
  return { id, role: "assistant", parts };
}

function searchPart(state: string, extra: Record<string, unknown> = {}): Part {
  return {
    type: "tool-searchJobs",
    toolCallId: "call-search",
    state,
    input: SEARCH_INPUT,
    ...extra,
  } as unknown as Part;
}

const user: UIMessage = {
  id: "u1",
  role: "user",
  parts: [{ type: "text", text: "Find platform engineer jobs" }],
};

describe("takeNewToolOutputs", () => {
  it("does not forward a part whose input is all that has arrived", () => {
    const handled = new Set<string>();

    expect(
      takeNewToolOutputs([user, assistant("a1", [searchPart("input-available")])], handled),
    ).toEqual([]);
    expect(
      takeNewToolOutputs([user, assistant("a1", [searchPart("input-streaming")])], handled),
    ).toEqual([]);
    // Not marked handled: its output must still go through once it arrives.
    expect(handled.size).toBe(0);
  });

  it("forwards the output, never the input, when the part reaches output-available", () => {
    const handled = new Set<string>();
    takeNewToolOutputs([user, assistant("a1", [searchPart("input-available")])], handled);

    const outputs = takeNewToolOutputs(
      [user, assistant("a1", [searchPart("output-available", { output: SEARCH_OUTPUT })])],
      handled,
    );

    expect(outputs).toEqual([
      { toolCallId: "call-search", toolName: "searchJobs", output: SEARCH_OUTPUT },
    ]);
  });

  it("forwards an output-available part once, even across re-renders", () => {
    const handled = new Set<string>();
    const done = assistant("a1", [searchPart("output-available", { output: SEARCH_OUTPUT })]);

    expect(takeNewToolOutputs([user, done], handled)).toHaveLength(1);
    // The same messages again (a re-render), then the turn streaming text after the tool.
    expect(takeNewToolOutputs([user, done], handled)).toEqual([]);
    expect(
      takeNewToolOutputs(
        [
          user,
          assistant("a1", [
            ...done.parts,
            { type: "text", text: "I found one job." },
          ]),
        ],
        handled,
      ),
    ).toEqual([]);
  });

  it("forwards a later tool call of the same turn on its own", () => {
    const handled = new Set<string>();
    const search = searchPart("output-available", { output: SEARCH_OUTPUT });
    takeNewToolOutputs([user, assistant("a1", [search])], handled);

    const favorite = {
      type: "tool-favoriteJob",
      toolCallId: "call-fav",
      state: "output-available",
      input: { jobId: 7 },
      output: { jobId: 7, favorited: true, message: "Job added to favorites!" },
    } as unknown as Part;

    expect(takeNewToolOutputs([user, assistant("a1", [search, favorite])], handled)).toEqual([
      {
        toolCallId: "call-fav",
        toolName: "favoriteJob",
        output: { jobId: 7, favorited: true, message: "Job added to favorites!" },
      },
    ]);
  });

  it("waits for the final output, not a preliminary one", () => {
    const handled = new Set<string>();

    expect(
      takeNewToolOutputs(
        [assistant("a1", [searchPart("output-available", { output: { jobs: [] }, preliminary: true })])],
        handled,
      ),
    ).toEqual([]);
    expect(
      takeNewToolOutputs(
        [assistant("a1", [searchPart("output-available", { output: SEARCH_OUTPUT })])],
        handled,
      ),
    ).toEqual([
      { toolCallId: "call-search", toolName: "searchJobs", output: SEARCH_OUTPUT },
    ]);
  });

  it("forwards nothing for a failed, denied or unapproved call", () => {
    const handled = new Set<string>();

    for (const state of ["output-error", "output-denied", "approval-requested", "approval-responded"]) {
      expect(
        takeNewToolOutputs([assistant("a1", [searchPart(state, { errorText: "boom" })])], handled),
      ).toEqual([]);
    }
  });

  it("names a dynamic tool part by its toolName", () => {
    const part = {
      type: "dynamic-tool",
      toolName: "salaryInsights",
      toolCallId: "call-salary",
      state: "output-available",
      input: { title: "Engineer" },
      output: { sampleSize: 3 },
    } as unknown as Part;

    expect(takeNewToolOutputs([assistant("a1", [part])], new Set())).toEqual([
      { toolCallId: "call-salary", toolName: "salaryInsights", output: { sampleSize: 3 } },
    ]);
  });
});

describe("markToolCallsHandled", () => {
  it("keeps a session loaded from history from being replayed onto the canvas", () => {
    const handled = new Set<string>();
    const history = [
      user,
      assistant("a1", [
        searchPart("output-available", { output: SEARCH_OUTPUT }),
        { type: "text", text: "I found one job." },
      ]),
    ];

    markToolCallsHandled(history, handled);

    expect(takeNewToolOutputs(history, handled)).toEqual([]);
  });
});
