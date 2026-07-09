/**
 * The HTTP + WebSocket server surface a Line agent must expose.
 *
 * Matches the Python SDK's server exactly (reference: line/voice_agent_app.py):
 *   POST /chats  -> { websocket_url: "/ws", cartesia_version, metadata }
 *   GET  /status -> health check
 *   WS   /ws     -> the conversation (see runner.ts)
 *
 * Built on Bun.serve — https://bun.com/docs/api/websockets
 */

import type { ChatSessionRequest, ChatSessionResponse, GetAgent } from "./types.ts";
import { ConversationRunner } from "./runner.ts";

/** Mirrored from cartesia-line 0.2.16 (line/voice_agent_app.py CARTESIA_VERSION). */
const CARTESIA_VERSION = "2026-04-03";

export interface ServeOptions {
  /** Defaults to $PORT, then 8000 — the same resolution as the Python SDK. */
  port?: number;
  /**
   * Inspect/reject calls before the WebSocket opens (mirrors the Python SDK's
   * pre_call_handler). Return null to reject with 403; returned metadata is
   * merged into the session.
   */
  preCall?: (body: ChatSessionRequest) => Promise<{ metadata?: Record<string, unknown> } | null>;
}

/** Handle returned by `spawnAgent()` / `serve()`. */
export interface AgentServer {
  port: number;
  url: string;
  stop(): void;
}

type WsData = { runner: ConversationRunner };

/**
 * Start serving a Line agent. One `getAgent` call per incoming phone call.
 *
 * ```ts
 * const server = serve((ctx) => new LlmAgent({ systemPrompt: "..." }));
 * console.log(`agent on ${server.url}`);
 * ```
 */
export function serve(getAgent: GetAgent, options: ServeOptions = {}): AgentServer {
  const port = options.port ?? Number(process.env.PORT ?? 8000);

  const server = Bun.serve<WsData>({
    port,

    async fetch(req, srv) {
      const url = new URL(req.url);

      // The harness upgrades to WebSocket here after negotiating /chats.
      if (url.pathname === "/ws") {
        const upgraded = srv.upgrade(req, {
          data: { runner: null as unknown as ConversationRunner }, // bound in open()
        });
        return upgraded ? undefined : new Response("websocket upgrade failed", { status: 400 });
      }

      if (url.pathname === "/chats" && req.method === "POST") {
        const body = (await req.json().catch(() => ({}))) as ChatSessionRequest;
        let metadata = body.metadata ?? {};
        if (options.preCall) {
          const result = await options.preCall(body);
          if (result === null) return Response.json({ detail: "Call rejected" }, { status: 403 });
          metadata = { ...metadata, ...(result.metadata ?? {}) };
        }
        const res: ChatSessionResponse = {
          websocket_url: "/ws",
          cartesia_version: CARTESIA_VERSION,
          metadata,
        };
        return Response.json(res);
      }

      if (url.pathname === "/status") {
        // Same shape as the Python SDK's health response.
        return Response.json({
          status: "ok",
          timestamp: new Date().toISOString(),
          service: "cartesia-js",
        });
      }

      return Response.json({ detail: "Not Found" }, { status: 404 });
    },

    websocket: {
      idleTimeout: 240, // seconds; phone calls have long silences
      open(ws) {
        ws.data.runner = new ConversationRunner(
          { send: (d) => ws.send(d), close: (c, r) => ws.close(c, r) },
          getAgent,
        );
      },
      async message(ws, raw) {
        await ws.data.runner.onMessage(typeof raw === "string" ? raw : Buffer.from(raw));
      },
      close(ws) {
        ws.data.runner.onClose();
      },
    },
  });

  console.log(`[cartesia-js] agent listening on ${server.url} (POST /chats · GET /status · WS /ws)`);
  return {
    port: server.port ?? port,
    url: String(server.url),
    stop: () => server.stop(),
  };
}
