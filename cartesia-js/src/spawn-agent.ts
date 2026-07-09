/**
 * spawnAgent() — spawn a voice agent the way you'd spawn a Bun server.
 *
 * ```ts
 * import { spawnAgent, tool, endCall } from "cartesia-js";
 *
 * spawnAgent({
 *   systemPrompt: "You are a helpful barista. Keep replies short.",
 *   introduction: "Hi! What can I get started for you?",
 *   tools: [takeOrder, endCall()],
 * });
 * ```
 *
 * Serving starts immediately (like `Bun.serve`); the returned handle has
 * `url`, `port`, and `stop()`. Test it with `cartesia chat <port>`.
 *
 * The model resolves automatically — ANTHROPIC_API_KEY, OPENAI_API_KEY, or a
 * local Ollama (see llm.ts `resolveModel`).
 */

import { serve, type AgentServer, type ServeOptions } from "./app.ts";
import { LlmAgent, type Tool } from "./agent.ts";
import { resolveModel, type ModelConfig } from "./llm.ts";
import type { CallContext } from "./types.ts";

/** A value, or a function of the call (use `ctx.from` for caller ID). */
type PerCall<T> = T | ((ctx: CallContext) => T);

export interface SpawnAgentOptions extends ServeOptions {
  systemPrompt: PerCall<string>;
  /** Spoken at call start. Empty string = wait for the caller. Per-call allowed. */
  introduction?: PerCall<string>;
  tools?: Tool[];
  /** Explicit model; omit to auto-resolve from the environment. */
  model?: ModelConfig;
  maxTokens?: number;
}

export function spawnAgent(options: SpawnAgentOptions): AgentServer {
  const { systemPrompt, introduction, tools, model, maxTokens, ...serveOptions } = options;

  const perCall = <T,>(value: PerCall<T>, ctx: CallContext): T =>
    typeof value === "function" ? (value as (c: CallContext) => T)(ctx) : value;

  // Resolve the model once, on the first call (not per-call — the Ollama
  // probe would otherwise add latency to every call setup).
  let resolved: Promise<ModelConfig> | null = model ? Promise.resolve(model) : null;

  return serve(async (ctx) => {
    resolved ??= resolveModel();
    return new LlmAgent({
      // Caller-supplied overrides (Calls API) win, mirroring the Python SDK's
      // LlmConfig.from_call_request priority: caller value > your fallback.
      systemPrompt: ctx.systemPrompt || perCall(systemPrompt, ctx),
      introduction: ctx.introduction ?? perCall(introduction ?? "", ctx),
      tools,
      model: await resolved,
      maxTokens,
      ctx,
    });
  }, serveOptions);
}
