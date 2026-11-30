import type { UIMessage } from "ai";

/**
 * Tool results the chat hands to the jobs canvas (`useCanvasSync`).
 *
 * useChat's `onToolCall` runs when a tool call's input arrives, before the server runs the
 * tool, so it only knows the model's arguments. The result arrives later in the same stream:
 * the message part of that call reaches state "output-available" and carries `output`.
 * ChatPanel calls takeNewToolOutputs on every messages update and forwards what it returns.
 *
 * Kept free of runtime imports (types only) so the web-lib Jest project can test it.
 */

export interface ChatToolOutput {
  toolCallId: string;
  toolName: string;
  output: unknown;
}

type MessagePart = UIMessage["parts"][number];

/** The fields of a static (`tool-<name>`) or dynamic (`dynamic-tool`) tool part read here. */
interface ToolPartFields {
  type: string;
  toolName?: unknown;
  toolCallId?: unknown;
  state?: unknown;
  output?: unknown;
  preliminary?: unknown;
}

/** A tool part's call id and tool name, or null for any other part. */
function toolCallOf(part: MessagePart): { toolCallId: string; toolName: string } | null {
  const p = part as ToolPartFields;
  let toolName: unknown;
  if (p.type === "dynamic-tool") toolName = p.toolName;
  else if (p.type.startsWith("tool-")) toolName = p.type.slice("tool-".length);
  else return null;
  if (typeof toolName !== "string" || typeof p.toolCallId !== "string") return null;
  return { toolCallId: p.toolCallId, toolName };
}

/**
 * The tool outputs in `messages` that are not in `handled` yet, in message order, and adds
 * their call ids to `handled`, so each call is forwarded once however often this runs.
 *
 * Only a final output counts: a part with only its input ("input-streaming",
 * "input-available"), a preliminary output, a failed, denied or unapproved call is skipped and
 * stays unhandled until its final output arrives.
 */
export function takeNewToolOutputs(
  messages: readonly UIMessage[],
  handled: Set<string>,
): ChatToolOutput[] {
  const outputs: ChatToolOutput[] = [];
  for (const message of messages) {
    for (const part of message.parts) {
      const call = toolCallOf(part);
      if (!call || handled.has(call.toolCallId)) continue;
      const p = part as ToolPartFields;
      if (p.state !== "output-available" || p.preliminary === true) continue;
      handled.add(call.toolCallId);
      outputs.push({ ...call, output: p.output });
    }
  }
  return outputs;
}

/**
 * Marks every tool call in `messages` handled without forwarding it: a session loaded from
 * history is not replayed onto the canvas.
 */
export function markToolCallsHandled(
  messages: readonly UIMessage[],
  handled: Set<string>,
): void {
  for (const message of messages) {
    for (const part of message.parts) {
      const call = toolCallOf(part);
      if (call) handled.add(call.toolCallId);
    }
  }
}
