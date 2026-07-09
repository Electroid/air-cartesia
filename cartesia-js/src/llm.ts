/**
 * Minimal provider-agnostic LLM client. Zero dependencies, raw fetch, streaming.
 *
 * Two wire dialects cover everything:
 *  - Anthropic Messages API        (ANTHROPIC_API_KEY)
 *  - OpenAI-compatible chat API    (OpenAI, Ollama, Groq, LM Studio, ...)
 *
 * Everything streams: `chatStream()` yields text deltas as the model produces
 * them (so the agent can start speaking mid-response) and returns the final
 * text + tool calls. `chat()` just drains it for callers that want the whole
 * answer at once. `resolveModel()` picks a provider so the quickstart runs with
 * zero config: env keys first, then a local Ollama.
 */

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ChatTurn {
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls?: ToolCall[];   // assistant turns that invoked tools
  toolCallId?: string;      // tool result turns
}

export interface ChatResult {
  text: string;
  toolCalls: ToolCall[];
}

export interface ModelConfig {
  provider: "anthropic" | "openai-compat";
  model: string;
  apiKey?: string;
  baseUrl?: string; // openai-compat only
}

export interface ChatOptions {
  system: string;
  turns: ChatTurn[];
  tools?: ToolSpec[];
  maxTokens?: number;
  signal?: AbortSignal;
}

// ---------------------------------------------------------------------------
// Zero-config model resolution
// ---------------------------------------------------------------------------

const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";

export async function resolveModel(): Promise<ModelConfig> {
  if (process.env.ANTHROPIC_API_KEY) {
    return {
      provider: "anthropic",
      model: process.env.CARTESIA_JS_MODEL ?? "claude-haiku-4-5-20251001",
      apiKey: process.env.ANTHROPIC_API_KEY,
    };
  }
  if (process.env.OPENAI_API_KEY) {
    return {
      provider: "openai-compat",
      model: process.env.CARTESIA_JS_MODEL ?? "gpt-4o-mini",
      apiKey: process.env.OPENAI_API_KEY,
      baseUrl: "https://api.openai.com/v1",
    };
  }
  // Local Ollama: free, no API key.
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(1500) });
    if (res.ok) {
      const { models } = (await res.json()) as { models: Array<{ name: string }> };
      const pick =
        process.env.CARTESIA_JS_MODEL ??
        process.env.OLLAMA_MODEL ??
        models.map((m) => m.name).find((n) => /qwen|llama3\.[12]|mistral/.test(n)) ??
        models[0]?.name;
      if (pick) return { provider: "openai-compat", model: pick, baseUrl: `${OLLAMA_URL}/v1` };
      throw new Error("Ollama is running but has no models. Pull one first:  ollama pull qwen3:4b");
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("Ollama is running")) throw err;
  }
  throw new Error(
    "No model available. Set ANTHROPIC_API_KEY or OPENAI_API_KEY, or run a local Ollama (https://ollama.com):  ollama pull qwen3:4b",
  );
}

// ---------------------------------------------------------------------------
// Streaming chat
// ---------------------------------------------------------------------------

/** Drain a streaming chat into a single result (used for one-shot calls). */
export async function chat(cfg: ModelConfig, opts: ChatOptions): Promise<ChatResult> {
  const it = chatStream(cfg, opts);
  for (;;) {
    const next = await it.next();
    if (next.done) return next.value;
  }
}

/**
 * Yields text deltas as the model produces them; RETURNS the final text + tool
 * calls. Consume with manual iteration to get both:
 *   const it = chatStream(cfg, opts);
 *   for (let n = await it.next(); !n.done; n = await it.next()) speak(n.value);
 *   const { text, toolCalls } = n.value;
 */
export function chatStream(cfg: ModelConfig, opts: ChatOptions): AsyncGenerator<string, ChatResult> {
  return cfg.provider === "anthropic" ? streamAnthropic(cfg, opts) : streamOpenAI(cfg, opts);
}

/** Read an SSE response body, yielding each `data:` payload (minus the prefix). */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.startsWith("data:")) {
        const data = line.slice(5).trim();
        if (data) yield data;
      }
    }
  }
}

function safeJson(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s || "{}") as Record<string, unknown>;
  } catch {
    return {}; // tolerate malformed args from small local models
  }
}

// -- Anthropic --------------------------------------------------------------

async function* streamAnthropic(cfg: ModelConfig, opts: ChatOptions): AsyncGenerator<string, ChatResult> {
  type Block =
    | { type: "text"; text: string }
    | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
    | { type: "tool_result"; tool_use_id: string; content: string };

  const messages: Array<{ role: "user" | "assistant"; content: string | Block[] }> = [];
  for (const t of opts.turns) {
    if (t.role === "assistant" && t.toolCalls?.length) {
      const blocks: Block[] = [];
      if (t.content) blocks.push({ type: "text", text: t.content });
      for (const c of t.toolCalls) blocks.push({ type: "tool_use", id: c.id, name: c.name, input: c.input });
      messages.push({ role: "assistant", content: blocks });
    } else if (t.role === "tool") {
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: t.toolCallId!, content: t.content }] });
    } else {
      const prev = messages[messages.length - 1];
      if (prev && prev.role === t.role && typeof prev.content === "string") prev.content += `\n${t.content}`;
      else messages.push({ role: t.role, content: t.content });
    }
  }
  if (messages[messages.length - 1]?.role !== "user") {
    messages.push({ role: "user", content: "[The caller is silent.]" });
  }

  // Reference: https://docs.anthropic.com/en/api/messages-streaming
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal: opts.signal,
    headers: { "content-type": "application/json", "x-api-key": cfg.apiKey!, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: cfg.model,
      max_tokens: opts.maxTokens ?? 512,
      system: opts.system,
      messages,
      stream: true,
      ...(opts.tools?.length
        ? { tools: opts.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) }
        : {}),
    }),
  });
  if (!res.ok || !res.body) throw new Error(`Anthropic API ${res.status}: ${(await res.text()).slice(0, 300)}`);

  let text = "";
  const toolBlocks = new Map<number, { id: string; name: string; json: string }>();
  for await (const data of sseData(res.body)) {
    const ev = JSON.parse(data) as {
      type: string; index?: number;
      content_block?: { type: string; id?: string; name?: string };
      delta?: { type?: string; text?: string; partial_json?: string };
      error?: unknown;
    };
    if (ev.type === "content_block_start" && ev.content_block?.type === "tool_use") {
      toolBlocks.set(ev.index!, { id: ev.content_block.id ?? "", name: ev.content_block.name ?? "", json: "" });
    } else if (ev.type === "content_block_delta") {
      if (ev.delta?.type === "text_delta" && ev.delta.text) {
        text += ev.delta.text;
        yield ev.delta.text;
      } else if (ev.delta?.type === "input_json_delta") {
        const b = toolBlocks.get(ev.index!);
        if (b) b.json += ev.delta.partial_json ?? "";
      }
    } else if (ev.type === "error") {
      throw new Error(`Anthropic stream error: ${JSON.stringify(ev.error)}`);
    }
  }
  const toolCalls = [...toolBlocks.values()].map((b) => ({ id: b.id, name: b.name, input: safeJson(b.json) }));
  return { text: text.trim(), toolCalls };
}

// -- OpenAI-compatible ------------------------------------------------------

async function* streamOpenAI(cfg: ModelConfig, opts: ChatOptions): AsyncGenerator<string, ChatResult> {
  type Msg = {
    role: "system" | "user" | "assistant" | "tool";
    content: string | null;
    tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
    tool_call_id?: string;
  };

  const messages: Msg[] = [{ role: "system", content: opts.system }];
  for (const t of opts.turns) {
    if (t.role === "assistant" && t.toolCalls?.length) {
      messages.push({
        role: "assistant",
        content: t.content || null,
        tool_calls: t.toolCalls.map((c) => ({
          id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.input) },
        })),
      });
    } else if (t.role === "tool") {
      messages.push({ role: "tool", content: t.content, tool_call_id: t.toolCallId });
    } else {
      messages.push({ role: t.role, content: t.content });
    }
  }
  if (messages[messages.length - 1]?.role === "system") {
    messages.push({ role: "user", content: "[The caller is silent.]" });
  }

  // Reference: https://platform.openai.com/docs/api-reference/chat/streaming
  // (also served by Ollama at /v1 — https://docs.ollama.com/api/openai-compatibility).
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    signal: opts.signal,
    headers: { "content-type": "application/json", ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
    body: JSON.stringify({
      model: cfg.model,
      max_tokens: opts.maxTokens ?? 512,
      messages,
      stream: true,
      ...(opts.tools?.length
        ? { tools: opts.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) }
        : {}),
    }),
  });
  if (!res.ok || !res.body) throw new Error(`${cfg.baseUrl} ${res.status}: ${(await res.text()).slice(0, 300)}`);

  let text = "";
  const toolAcc = new Map<number, { id: string; name: string; args: string }>();
  for await (const data of sseData(res.body)) {
    if (data === "[DONE]") break;
    const delta = (JSON.parse(data) as {
      choices?: Array<{ delta?: { content?: string; tool_calls?: Array<{ index: number; id?: string; function?: { name?: string; arguments?: string } }> } }>;
    }).choices?.[0]?.delta;
    if (!delta) continue;
    if (delta.content) {
      text += delta.content;
      yield delta.content;
    }
    for (const tc of delta.tool_calls ?? []) {
      const cur = toolAcc.get(tc.index) ?? { id: "", name: "", args: "" };
      if (tc.id) cur.id = tc.id;
      if (tc.function?.name) cur.name = tc.function.name;
      if (tc.function?.arguments) cur.args += tc.function.arguments;
      toolAcc.set(tc.index, cur);
    }
  }
  const toolCalls = [...toolAcc.values()].map((c) => ({ id: c.id || crypto.randomUUID(), name: c.name, input: safeJson(c.args) }));
  // Strip <think> blocks some local models emit (the streamed deltas are cleaned in the agent).
  return { text: text.replace(/<think>[\s\S]*?<\/think>/g, "").trim(), toolCalls };
}
