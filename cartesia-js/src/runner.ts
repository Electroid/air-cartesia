/**
 * ConversationRunner — one instance per WebSocket connection = one call.
 *
 * Reimplements the Python SDK's client-side turn policy
 * (reference: line/voice_agent_app.py, ConversationRunner):
 *
 *   `start`                  -> build CallContext, create the agent, run a call_started turn
 *   `message`                -> accumulate STT transcripts into the pending user turn
 *   `user_state: "idle"`     -> the user finished talking: run an agent turn
 *   `user_state: "speaking"` -> barge-in: abort the in-flight turn
 *   `agent_speech`           -> record what TTS actually spoke into history
 *
 * Every output echoes `responding_to` = the event_id that triggered the turn,
 * matching the Python harness-boundary behavior.
 */

import type {
  Agent,
  CallContext,
  GetAgent,
  HistoryEntry,
  InputMessage,
  OutputMessage,
  StartMessage,
  TurnTrigger,
} from "./types.ts";

import { callLog } from "./log.ts";

/** The subset of a WebSocket the runner needs (kept narrow for testability). */
export interface WireSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export class ConversationRunner {
  private agent: Agent | null = null;
  private ctx: CallContext | null = null;
  private history: HistoryEntry[] = [];
  private pendingUserText: string[] = [];
  private abort: AbortController | null = null;

  constructor(
    private ws: WireSocket,
    private getAgent: GetAgent,
  ) {}

  /** Entry point for every raw WebSocket frame. */
  async onMessage(raw: string | Buffer): Promise<void> {
    let msg: StartMessage | InputMessage;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      this.send({ type: "error", content: `Malformed JSON from harness: ${String(raw).slice(0, 200)}` });
      return;
    }

    switch (msg.type) {
      case "start":
        await this.onStart(msg);
        break;

      case "message":
        callLog.caller(msg.content);
        this.pendingUserText.push(msg.content);
        break;

      case "user_state":
        if (msg.value === "speaking") this.cancelTurn("user barge-in");
        else if (msg.value === "idle") await this.endUserTurn(msg.event_id);
        break;

      case "dtmf":
        // Matches the Python SDK: DTMF accumulates into the current user turn
        // (the agent sees it at the next user_state: "idle"), rather than
        // triggering an immediate turn of its own.
        callLog.dtmf(msg.button);
        this.pendingUserText.push(`[pressed ${msg.button}]`);
        break;

      case "agent_speech":
        // Authoritative record of what was spoken (trimmed on interruption).
        this.recordAssistantSpeech(msg.content);
        break;

      case "validation_error":
        callLog.error(`harness rejected a message: ${msg.error_type} — ${msg.error_message}`);
        break;

      case "agent_state":
      case "custom":
        break; // not used by the default policy

      default:
        callLog.info("ignoring unknown input", (msg as { type: string }).type);
    }
  }

  onClose(): void {
    this.cancelTurn("connection closed");
    callLog.callEnded(this.ctx?.callId ?? "?");
    // Give the agent its cleanup hook (outputs are discarded — socket's gone).
    void this.runTurn({ kind: "call_ended" });
  }

  // -- call lifecycle ---------------------------------------------------------

  private async onStart(start: StartMessage): Promise<void> {
    this.ctx = {
      callId: start.call_id,
      from: start.from,
      to: start.to,
      agentCallId: start.agent_call_id,
      agentId: start.agent?.id,
      systemPrompt: start.agent?.system_prompt || undefined,
      // Empty string is meaningful: "wait for the caller to speak first".
      introduction: start.agent?.introduction,
      metadata: start.metadata ?? {},
      agentToken: start.agent_token,
      apiBaseUrl: start.api_base_url,
    };
    callLog.call(this.ctx.from, this.ctx.to);
    try {
      this.agent = await this.getAgent(this.ctx);
    } catch (err) {
      // Mirror the Python SDK's _close_with_error: report, then hang up.
      const detail = err instanceof Error ? err.message : String(err);
      callLog.error(`agent factory failed: ${detail}`);
      this.send({ type: "error", content: `Failed to create agent: ${detail}` });
      this.ws.close(1011, "agent factory failed");
      return;
    }
    await this.runTurn({ kind: "call_started" });
  }

  private async endUserTurn(eventId?: string | null): Promise<void> {
    const text = this.pendingUserText.join(" ").trim();
    this.pendingUserText = [];
    // Divergence from the Python SDK (which runs the agent on every idle,
    // even empty): noise-only turns are skipped so VAD hiccups don't trigger
    // spurious "[The caller is silent.]" prompts.
    if (!text) return;
    this.history.push({ role: "user", content: text });
    await this.runTurn({ kind: "user_turn_ended", text, eventId });
  }

  // -- turn execution -----------------------------------------------------------

  private async runTurn(trigger: TurnTrigger): Promise<void> {
    if (!this.agent) return;
    this.cancelTurn("superseded by new turn");

    const abort = new AbortController();
    this.abort = abort;
    const startedAt = performance.now();

    try {
      for await (const out of this.agent.handleTurn(trigger, [...this.history], abort.signal)) {
        if (abort.signal.aborted) break;
        this.dispatch(out, trigger);
      }
      if (!abort.signal.aborted) {
        // End-of-turn marker; also consumed by the edge relay (deploy/relay.py).
        this.send({
          type: "log_metric",
          name: "agent_turn_ms",
          value: performance.now() - startedAt,
          responding_to: triggerEventId(trigger),
        });
      }
    } catch (err) {
      if (!abort.signal.aborted) {
        const detail = err instanceof Error ? err.message : String(err);
        callLog.error(`agent turn failed: ${detail}`);
        this.send({ type: "error", content: `Error in agent turn: ${detail}` });
      }
    } finally {
      if (this.abort === abort) this.abort = null;
    }
  }

  private cancelTurn(why: string): void {
    if (!this.abort) return;
    callLog.info("turn cancelled", why);
    this.abort.abort();
    this.abort = null;
  }

  // -- output plumbing ------------------------------------------------------------

  private dispatch(out: OutputMessage, trigger: TurnTrigger): void {
    // Stamp the triggering event id on every output that supports it
    // (ErrorOutput is the only wire type without a responding_to field).
    if (out.type !== "error" && out.responding_to == null) {
      out.responding_to = triggerEventId(trigger);
    }
    switch (out.type) {
      case "message":
        callLog.agent(out.content, out.interruptible ?? true);
        // Record optimistically; the agent_speech ack-back is authoritative.
        this.recordAssistantSpeech(out.content, /* optimistic */ true);
        break;
      case "tool_call":
        if (out.result == null) callLog.tool(out.name, out.arguments);
        else callLog.toolResult(out.result);
        break;
      case "end_call":
        callLog.endCall(out.reason ?? "agent_ended");
        break;
      case "transfer":
        callLog.transfer(out.target_phone_number);
        break;
    }
    this.send(out);
  }

  /**
   * History bookkeeping for agent speech.
   *
   * Text is recorded into history the moment we emit it. The harness later
   * acks what Sonic *actually* spoke via `agent_speech` — normalized
   * (whitespace/emoji stripped) and trimmed if the caller barged in. Matching
   * an ack-back to its optimistic entry therefore uses normalized prefix
   * matching, and on an interruption the entry is rewritten to the spoken
   * prefix so history stays faithful to what the caller heard.
   * (Mirrors line/voice_agent_app.py `_get_processed_history`.)
   */
  private pendingAckBacks: Array<{ normalized: string; historyIndex: number }> = [];

  private recordAssistantSpeech(content: string, optimistic = false): void {
    if (!content.trim()) return;
    if (optimistic) {
      this.history.push({ role: "assistant", content });
      this.pendingAckBacks.push({ normalized: normalizeSpeech(content), historyIndex: this.history.length - 1 });
      return;
    }
    const acked = normalizeSpeech(content);
    const i = this.pendingAckBacks.findIndex(
      (p) => p.normalized.startsWith(acked) || acked.startsWith(p.normalized),
    );
    if (i === -1) {
      // Ack for text we never emitted this way — record it verbatim.
      this.history.push({ role: "assistant", content });
      return;
    }
    const [match] = this.pendingAckBacks.splice(i, 1);
    if (match && match.normalized !== acked) {
      // Interrupted mid-sentence: keep only what was actually spoken.
      const entry = this.history[match.historyIndex];
      if (entry) entry.content = content;
    }
  }

  private send(out: OutputMessage): void {
    try {
      this.ws.send(JSON.stringify(out));
    } catch (err) {
      callLog.info("socket send failed", err instanceof Error ? err.message : String(err));
    }
  }
}

function triggerEventId(trigger: TurnTrigger): string | null {
  return "eventId" in trigger ? (trigger.eventId ?? null) : null;
}

/** Approximation of the harness's TTS normalization (whitespace + symbols). */
function normalizeSpeech(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
