/**
 * Knowledge base — query the documents attached to your Cartesia agent.
 *
 * Call-time API (reference: Python SDK line/knowledge_base.py):
 *   GET {api_base_url}/agents/{agent_id}/documents/query?query=...&top_k=5
 *   Authorization: Bearer {agent_token}   (JWT from the start message;
 *                                          an org API key also works)
 * Response: { "results": [{ "content": string }, ...] }
 *
 * Docs: https://docs.cartesia.ai/line/knowledge-base
 */

import { tool, type Tool } from "./agent.ts";

export interface KnowledgeBaseOptions {
  /** Tool name the model sees. */
  name?: string;
  description?: string;
  topK?: number;
}

/**
 * A retrieval tool over the agent's attached knowledge-base folders.
 *
 * ```ts
 * spawnAgent({
 *   systemPrompt: "...answer policy questions with knowledge_base...",
 *   tools: [knowledgeBase({ description: "Airline policies: baggage, changes, pets." })],
 * });
 * ```
 */
export function knowledgeBase(opts: KnowledgeBaseOptions = {}): Tool {
  return tool({
    name: opts.name ?? "knowledge_base",
    description: opts.description ?? "Search the knowledge base for policies and reference information.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look up, as a natural-language question" },
      },
      required: ["query"],
    },
    execute: async (args, ctx) => {
      // On Cartesia's edge the start message provides a scoped JWT; locally we
      // fall back to the org API key + agent id (or name) from the environment.
      const token = ctx.agentToken ?? process.env.CARTESIA_API_KEY;
      const agentId = ctx.agentId ?? process.env.CARTESIA_AGENT_ID ?? (await resolveAgentIdByName());
      if (!token || !agentId) {
        return { error: "knowledge_base_unavailable", hint: "No agent credentials on this call." };
      }
      const base = ctx.apiBaseUrl ?? "https://api.cartesia.ai";
      const url = new URL(`${base}/agents/${agentId}/documents/query`);
      url.searchParams.set("query", String(args.query ?? ""));
      url.searchParams.set("top_k", String(opts.topK ?? 5));

      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(3000), // same budget as the Python SDK
      });
      if (!res.ok) return { error: "knowledge_base_error", status: res.status };
      const { results = [] } = (await res.json()) as { results?: Array<{ content: string }> };
      return {
        results: results.map((r) => r.content),
        hint: results.length === 0 ? "Nothing found — say so rather than guessing." : "Answer from these passages only.",
      };
    },
  });
}

/** Local-dev fallback: resolve CARTESIA_AGENT_NAME -> id once, then cache. */
let resolvedByName: string | null | undefined;
async function resolveAgentIdByName(): Promise<string | undefined> {
  if (resolvedByName !== undefined) return resolvedByName ?? undefined;
  const name = process.env.CARTESIA_AGENT_NAME;
  const key = process.env.CARTESIA_API_KEY;
  if (!name || !key) {
    resolvedByName = null;
    return undefined;
  }
  try {
    const res = await fetch("https://api.cartesia.ai/agents/", {
      headers: { Authorization: `Bearer ${key}`, "Cartesia-Version": "2026-03-01" },
      signal: AbortSignal.timeout(5000),
    });
    const { summaries = [] } = (await res.json()) as { summaries?: Array<{ id: string; name: string; deleted_at: string | null }> };
    resolvedByName = summaries.find((a) => a.name === name && !a.deleted_at)?.id ?? null;
  } catch {
    resolvedByName = null;
  }
  return resolvedByName ?? undefined;
}
