import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AssistantMessage } from "@earendil-works/pi-ai/compat";

type Body = Record<string, unknown>;

export interface Continuation {
  responseId: string;
  inputLength: number;
  fingerprint: string;
  reply: unknown[];
}

// Hash the actual post-hook request, so a pooled socket need not retain the entire
// transcript. Pi may clamp max_output_tokens differently as the context grows.
function fingerprint(body: Body, input: unknown[]) {
  const { input: _input, max_output_tokens: _limit, ...params } = body;
  return createHash("sha256").update(JSON.stringify(params)).update(JSON.stringify(input)).digest("hex");
}

// Match Pi's Responses replay representation, including signed reasoning and
// normalized tool arguments. Unknown signatures or shapes force a full request.
function replayItems(message: AssistantMessage): unknown[] | undefined {
  const items: unknown[] = [];
  for (const block of message.content) {
    if (block.type === "thinking") {
      if (!block.thinkingSignature) return;
      items.push(JSON.parse(block.thinkingSignature));
    } else if (block.type === "text") {
      if (!block.textSignature) return;
      const signature = JSON.parse(block.textSignature);
      if (signature?.v !== 1 || !signature.id) return;
      items.push({
        type: "message", role: "assistant", status: "completed", id: signature.id,
        ...(signature.phase ? { phase: signature.phase } : {}),
        content: [{ type: "output_text", text: block.text, annotations: [] }],
      });
    } else if (block.type === "toolCall") {
      const [callId, id] = block.id.split("|");
      const call = {
        call_id: callId, name: block.name, status: "completed",
        ...(block.namespace === undefined ? {} : { namespace: block.namespace }),
      };
      if (id?.startsWith("ctc_")) {
        const args = Object.values(block.arguments);
        if (args.length !== 1 || typeof args[0] !== "string") return;
        items.push({ type: "custom_tool_call", ...call, id, input: args[0] });
      } else {
        items.push({
          type: "function_call", ...call, ...(id?.startsWith("fc_") ? { id } : {}),
          arguments: JSON.stringify(block.arguments),
        });
      }
    } else return;
  }
  return items;
}

export function remember(body: Body, message: AssistantMessage): Continuation | undefined {
  if (!message.responseId || !Array.isArray(body.input) || "previous_response_id" in body || body.conversation) return;
  try {
    const reply = replayItems(message);
    if (!reply?.length) return;
    return {
      responseId: message.responseId,
      inputLength: body.input.length,
      fingerprint: fingerprint(body, body.input),
      reply,
    };
  } catch {
    // A nonstandard provider signature must not turn a successful turn into a failure.
    return;
  }
}

export function deltaRequest(body: Body, previous?: Continuation): Body | undefined {
  const input = body.input;
  if (!previous || !Array.isArray(input) || "previous_response_id" in body || body.conversation) return;
  const { inputLength, reply, responseId } = previous;
  const end = inputLength + reply.length;
  if (input.length < end || !isDeepStrictEqual(input.slice(inputLength, end), reply)) return;
  if (fingerprint(body, input.slice(0, inputLength)) !== previous.fingerprint) return;
  return { ...body, previous_response_id: responseId, input: input.slice(end) };
}
