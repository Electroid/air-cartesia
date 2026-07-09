/**
 * LlmAgent — system prompt + tools -> a working voice agent.
 *
 * Mirrors the Python SDK's LlmAgent (line/llm_agent/) in spirit, provider-
 * agnostic in practice: Anthropic, OpenAI, or any OpenAI-compatible endpoint
 * (Ollama, Groq, LM Studio) — see llm.ts.
 */

import type { Agent, CallContext, HistoryEntry, OutputMessage, TurnTrigger } from "./types.ts";
import { chatStream, resolveModel, type ChatResult, type ChatTurn, type ModelConfig, type ToolSpec } from "./llm.ts";

// ---------------------------------------------------------------------------
// Tools
//
// The shape follows the emerging JS convention (Vercel AI SDK, OpenAI SDKs):
// { description, parameters (JSON Schema), execute }. We use plain JSON Schema
// instead of zod to stay dependency-free — the two are interchangeable here.
// ---------------------------------------------------------------------------

export interface ToolResult {
  /** Fed back to the model. Non-strings are JSON-stringified. */
  result: unknown;
  /** Wire messages to emit directly — how end_call/transfer tools act. */
  emit?: OutputMessage[];
}

/** What a tool may return: structured data (preferred), a string, or a full ToolResult. */
export type ToolReturn = ToolResult | string | object;

export interface Tool {
  name: string;
  description: string;
  /** JSON Schema for the arguments (https://json-schema.org). */
  parameters: Record<string, unknown>;
  /**
   * Return plain data — `{ flights: [...] }` — and let the model verbalize it.
   * Return `{ result, emit }` only when the tool needs to put messages on the
   * wire itself (see endCall/transferCall).
   */
  execute: (args: Record<string, unknown>, ctx: CallContext) => Promise<ToolReturn> | ToolReturn;
}

/** Identity helper — exists so tool definitions get checked where they're written. */
export function tool(t: Tool): Tool {
  return t;
}

/**
 * Built-in: end the call gracefully.
 * Wire behavior mirrors the Python SDK's `end_call` passthrough tool
 * (line/llm_agent/builtin_tools.py): speak an uninterruptible farewell, then
 * `{"type": "end_call"}`.
 */
export function endCall(description = "End the call when the conversation has naturally concluded."): Tool {
  return tool({
    name: "end_call",
    description,
    parameters: {
      type: "object",
      properties: {
        farewell: { type: "string", description: "A short goodbye to say before hanging up." },
      },
      required: ["farewell"],
    },
    execute: (args) => ({
      result: "Call ended.",
      emit: [
        { type: "message", content: String(args.farewell ?? "Goodbye!"), interruptible: false },
        { type: "end_call", reason: "agent_ended", interruptible: false },
      ],
    }),
  });
}

/** Built-in: warm-transfer the caller to a human (emits `{"type": "transfer"}`). */
export function transferCall(
  targetNumber: string,
  description = "Transfer the caller to a human agent when they ask for a person or you cannot help.",
): Tool {
  return tool({
    name: "transfer_to_human",
    description,
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Why the caller is being transferred." },
      },
      required: ["reason"],
    },
    execute: (args) => ({
      result: `Transferring: ${String(args.reason ?? "")}`,
      emit: [
        { type: "message", content: "Of course — connecting you with a teammate now. One moment.", interruptible: false },
        { type: "transfer", target_phone_number: targetNumber, interruptible: false },
      ],
    }),
  });
}

// ---------------------------------------------------------------------------
// LlmAgent
// ---------------------------------------------------------------------------

export interface LlmAgentOptions {
  systemPrompt: string;
  /** Spoken at call start. Empty string = wait for the caller to speak first. */
  introduction?: string;
  tools?: Tool[];
  /** Omit to auto-resolve (env keys, then local Ollama — see resolveModel). */
  model?: ModelConfig;
  maxTokens?: number;
  /** Cap on model<->tool round-trips within one turn. */
  maxToolIterations?: number;
  /** Call context, passed to every tool execution. */
  ctx?: CallContext;
}

export class LlmAgent implements Agent {
  private tools: Map<string, Tool>;
  private model: ModelConfig | null;

  constructor(private opts: LlmAgentOptions) {
    this.tools = new Map((opts.tools ?? []).map((t) => [t.name, t]));
    this.model = opts.model ?? null;
  }

  async *handleTurn(
    trigger: TurnTrigger,
    history: HistoryEntry[],
    signal: AbortSignal,
  ): AsyncGenerator<OutputMessage, void, unknown> {
    if (trigger.kind === "call_started") {
      if (this.opts.introduction) yield { type: "message", content: this.opts.introduction };
      return;
    }
    if (trigger.kind === "call_ended") return;

    this.model ??= await resolveModel();

    // Spoken history in, tool loop for this turn only. (The Python SDK also
    // threads tool traces across turns; we trade that for simplicity.)
    const turns: ChatTurn[] = history.map((h) => ({ role: h.role, content: h.content }));
    if (trigger.kind === "dtmf") {
      turns.push({ role: "user", content: `[The caller pressed ${trigger.button}.]` });
    }

    const toolSpecs: ToolSpec[] = [...this.tools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));
    const ctx = this.opts.ctx ?? UNKNOWN_CALL;

    for (let i = 0; i < (this.opts.maxToolIterations ?? 6); i++) {
      if (signal.aborted) return;

      // Stream the model and speak in chunks, so Sonic starts talking while the
      // rest is still generating. Chunks are at least SPEAK_CHUNK chars and end
      // on a sentence boundary: long enough that each one's audio keeps playing
      // until the next arrives (tiny fragments leave gaps that read as the caller
      // barging in, which cuts the turn short).
      const SPEAK_CHUNK = 80;
      const stream = chatStream(this.model, {
        system: this.opts.systemPrompt,
        turns,
        tools: toolSpecs,
        maxTokens: this.opts.maxTokens,
        signal,
      });
      let buf = "";
      let res: ChatResult;
      for (;;) {
        const next = await stream.next();
        if (next.done) { res = next.value; break; }
        if (signal.aborted) return;
        buf += next.value;
        buf = buf.replace(/<think>[\s\S]*?<\/think>/g, ""); // drop local-model reasoning
        if (buf.includes("<think>")) continue;              // ...wait for its close tag
        for (let c = takeChunk(buf, SPEAK_CHUNK); c; c = takeChunk(buf, SPEAK_CHUNK)) {
          if (speakable(c.text)) yield { type: "message", content: c.text };
          buf = c.rest;
        }
      }
      const tail = buf.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      if (speakable(tail)) yield { type: "message", content: tail };
      if (res.toolCalls.length === 0) return;

      // Run every tool the model asked for concurrently — the agent searches
      // routes, nearby airports, and alternate dates in one turn, so obsessive
      // proactivity doesn't cost N sequential round-trips.
      turns.push({ role: "assistant", content: res.text, toolCalls: res.toolCalls });
      for (const call of res.toolCalls) yield { type: "tool_call", name: call.name, arguments: call.input, id: call.id };
      const outcomes = await Promise.all(res.toolCalls.map((c) => this.executeTool(c.name, c.input, ctx)));
      for (let k = 0; k < res.toolCalls.length; k++) {
        const call = res.toolCalls[k]!;
        const { result, emit } = outcomes[k]!;
        yield { type: "tool_call", name: call.name, arguments: call.input, result, id: call.id };
        for (const extra of emit ?? []) yield extra;
        turns.push({ role: "tool", content: result, toolCallId: call.id });
      }
    }
  }

  private async executeTool(
    name: string,
    args: Record<string, unknown>,
    ctx: CallContext,
  ): Promise<{ result: string; emit?: OutputMessage[] }> {
    const t = this.tools.get(name);
    if (!t) return { result: JSON.stringify({ error: `Unknown tool: ${name}` }) };
    try {
      const raw = await t.execute(args, ctx);
      // Normalize the three return shapes (string | data object | ToolResult)
      // into a string result for the model.
      if (typeof raw === "string") return { result: raw };
      if (isToolResult(raw)) {
        const r = raw.result;
        return { result: typeof r === "string" ? r : JSON.stringify(r), emit: raw.emit };
      }
      return { result: JSON.stringify(raw) };
    } catch (err) {
      // Same guidance as the Python SDK: return an error, never throw —
      // an uncaught throw would end the call.
      return { result: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }) };
    }
  }
}

/**
 * Take the shortest prefix of a streaming buffer that is at least `minLen` chars
 * AND ends on a sentence boundary (. ! ? … + optional closing quote, then
 * whitespace) — or null if no such prefix exists yet. Coalescing short sentences
 * this way keeps each spoken chunk long enough to play continuously. Prices like
 * "$208.39" don't split (the '.' isn't followed by a space).
 */
function takeChunk(buf: string, minLen: number): { text: string; rest: string } | null {
  const re = /[.!?…]["'”’)\]]*\s/g;
  for (let m = re.exec(buf); m; m = re.exec(buf)) {
    const end = m.index + m[0].length;
    if (end >= minLen) return { text: buf.slice(0, end).trim(), rest: buf.slice(end) };
  }
  return null;
}

/** Worth sending to TTS? (Has an actual letter or number — skips lone emoji/punctuation.) */
function speakable(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

const UNKNOWN_CALL: CallContext = {
  callId: "unknown",
  from: "unknown",
  to: "unknown",
  agentCallId: "unknown",
  metadata: {},
};

/** Distinguish a ToolResult from arbitrary data the tool returned. */
function isToolResult(v: object): v is ToolResult {
  return "result" in v || "emit" in v;
}
