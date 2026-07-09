/**
 * cartesia-js — an unofficial TypeScript SDK for Cartesia Line voice agents.
 *
 * Line's runtime contract is plain JSON over HTTP + WebSocket
 * (POST /chats -> session, then typed events over WS /ws). This SDK speaks
 * that contract natively from Bun — no Python anywhere.
 *
 * ```ts
 * import { spawnAgent, endCall } from "cartesia-js";
 *
 * spawnAgent({
 *   systemPrompt: "You are a friendly voice assistant.",
 *   tools: [endCall()],
 * });
 * ```
 *
 * Protocol reference: cartesia-line (Python) line/_harness_types.py
 * Docs: https://docs.cartesia.ai/line
 */

// The one-call API (most apps only need this).
export { spawnAgent } from "./spawn-agent.ts";
export type { SpawnAgentOptions } from "./spawn-agent.ts";

// Lower-level: bring your own Agent implementation.
export { serve } from "./app.ts";
export type { AgentServer, ServeOptions } from "./app.ts";
export { ConversationRunner } from "./runner.ts";

// The LLM agent + tools.
export { LlmAgent, tool, endCall, transferCall } from "./agent.ts";
export type { Tool, ToolResult, LlmAgentOptions } from "./agent.ts";
export { resolveModel, chat } from "./llm.ts";
export type { ModelConfig } from "./llm.ts";

// Knowledge base retrieval tool.
export { knowledgeBase } from "./kb.ts";

// Wire protocol + agent contract types.
export type {
  Agent,
  CallContext,
  GetAgent,
  HistoryEntry,
  InputMessage,
  OutputMessage,
  StartMessage,
  TurnTrigger,
} from "./types.ts";
