/**
 * Cartesia Line wire protocol, as TypeScript types.
 *
 * Transcribed 1:1 from the Python SDK's wire schemas:
 *   cartesia-line 0.2.16 · line/_harness_types.py
 *   https://github.com/cartesia-ai/line · https://docs.cartesia.ai/line
 *
 * Direction naming follows the Python SDK:
 *   Input*  = harness (Cartesia) -> agent (this process)
 *   Output* = agent (this process) -> harness (Cartesia)
 */

// ---------------------------------------------------------------------------
// Connection setup
// Reference: line/voice_agent_app.py (create_chat_session, websocket_endpoint)
// ---------------------------------------------------------------------------

/** First message the harness sends after the WebSocket opens (StartInput). */
export interface StartMessage {
  type: "start";
  call_id: string;
  from: string;
  to: string;
  agent_call_id: string;
  /** Caller-supplied overrides, e.g. from the Calls API. */
  agent: {
    id?: string;
    system_prompt?: string;
    introduction?: string;
    [k: string]: unknown;
  };
  metadata?: Record<string, unknown> | null;
  /** Agent-scoped JWT for calling back into the Cartesia API (knowledge bases etc.). */
  agent_token?: string | null;
  /** Base URL for those callbacks (defaults to https://api.cartesia.ai). */
  api_base_url?: string | null;
}

/** Body of `POST /chats` — session negotiation before the WebSocket opens. */
export interface ChatSessionRequest {
  call_id?: string;
  from?: string;
  /** The Python SDK accepts both `from` and `from_` (keyword-collision escape). */
  from_?: string;
  to?: string;
  agent_call_id?: string;
  agent?: StartMessage["agent"];
  metadata?: Record<string, unknown>;
}

/** Response to `POST /chats`. */
export interface ChatSessionResponse {
  websocket_url: string;
  cartesia_version: string;
  metadata: Record<string, unknown>;
  config?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Harness -> agent (7 input messages)
// Reference: line/_harness_types.py (InputMessage union)
// ---------------------------------------------------------------------------

/** User speech transcript, from Ink STT. */
export interface TranscriptionInput {
  type: "message";
  content: string;
  event_id?: string | null;
}

/** Keypad press. */
export interface DtmfInput {
  type: "dtmf";
  button: string;
  event_id?: string | null;
}

/** Voice-activity turn signal — drives turn-taking (see runner.ts). */
export interface UserStateInput {
  type: "user_state";
  value: "speaking" | "idle" | (string & {});
  event_id?: string | null;
}

/** Agent audio playback state. */
export interface AgentStateInput {
  type: "agent_state";
  value: "speaking" | "idle" | (string & {});
  event_id?: string | null;
}

/** Ack-back: what Sonic TTS actually spoke (trimmed if the caller barged in). */
export interface AgentSpeechInput {
  type: "agent_speech";
  content: string;
  event_id?: string | null;
}

/** The harness rejected one of our messages. */
export interface ValidationErrorInput {
  type: "validation_error";
  error_message: string;
  error_type: string;
  event_id?: string | null;
}

/** Application-defined payload (Calls API `custom` messages). */
export interface CustomInput {
  type: "custom";
  metadata: Record<string, unknown>;
  event_id?: string | null;
}

export type InputMessage =
  | TranscriptionInput
  | DtmfInput
  | UserStateInput
  | AgentStateInput
  | AgentSpeechInput
  | ValidationErrorInput
  | CustomInput;

// ---------------------------------------------------------------------------
// Agent -> harness (10 output messages)
// Reference: line/_harness_types.py (OutputMessage union)
// ---------------------------------------------------------------------------

/** Text for Cartesia to speak via Sonic TTS. */
export interface MessageOutput {
  type: "message";
  content: string;
  /** false = the caller cannot barge in over this (default true). */
  interruptible?: boolean;
  responding_to?: string | null;
}

export interface DtmfOutput {
  type: "dtmf";
  button: string;
  responding_to?: string | null;
}

export interface EndCallOutput {
  type: "end_call";
  /** Canonical values: "agent_ended" | "voicemail_detected" (line/events.py). */
  reason?: string;
  interruptible?: boolean;
  responding_to?: string | null;
}

export interface TransferOutput {
  type: "transfer";
  /** E.164 number to hand the call to. */
  target_phone_number: string;
  interruptible?: boolean;
  responding_to?: string | null;
}

/** Observability record — tools execute inside the agent process. */
export interface ToolCallOutput {
  type: "tool_call";
  name: string;
  arguments: Record<string, unknown>;
  result?: string | null;
  id?: string | null;
  responding_to?: string | null;
}

export interface LogEventOutput {
  type: "log_event";
  event: string;
  metadata?: Record<string, unknown> | null;
  responding_to?: string | null;
}

/** Shows up in the dashboard's call metrics (e.g. agent_turn_ms). */
export interface LogMetricOutput {
  type: "log_metric";
  name: string;
  value: unknown;
  responding_to?: string | null;
}

/** Mid-call voice or language change. */
export interface ConfigOutput {
  type: "config";
  tts?: {
    voice_id?: string | null;
    pronunciation_dict_id?: string | null;
    language?: string | null;
  } | null;
  stt?: { language?: string | null } | null;
  language?: string | null;
  responding_to?: string | null;
}

export interface CustomOutput {
  type: "custom";
  metadata: Record<string, unknown>;
  responding_to?: string | null;
}

export interface ErrorOutput {
  type: "error";
  content: string;
}

export type OutputMessage =
  | MessageOutput
  | DtmfOutput
  | EndCallOutput
  | TransferOutput
  | ToolCallOutput
  | LogEventOutput
  | LogMetricOutput
  | ConfigOutput
  | CustomOutput
  | ErrorOutput;

// ---------------------------------------------------------------------------
// SDK-level types (this SDK's API surface — not part of the wire protocol)
// ---------------------------------------------------------------------------

/** Everything an agent (and its tools) knows about the call it is handling. */
export interface CallContext {
  callId: string;
  /** Caller's phone number (caller ID) — or "unknown" for web/chat sessions. */
  from: string;
  to: string;
  agentCallId: string;
  /** The Cartesia agent id handling this call (from the start message). */
  agentId?: string;
  /** Caller-supplied system prompt override, if any (takes priority). */
  systemPrompt?: string;
  /** Caller-supplied introduction. Empty string = wait for the caller to speak. */
  introduction?: string;
  metadata: Record<string, unknown>;
  agentToken?: string | null;
  apiBaseUrl?: string | null;
}

/**
 * One entry of spoken conversation history.
 * Shape-compatible with OpenAI-style chat messages ({ role, content }).
 */
export interface HistoryEntry {
  role: "user" | "assistant";
  content: string;
}

/** What starts an agent turn. */
export type TurnTrigger =
  | { kind: "call_started"; eventId?: string | null }
  | { kind: "user_turn_ended"; text: string; eventId?: string | null }
  | { kind: "dtmf"; button: string; eventId?: string | null }
  | { kind: "call_ended" };

/**
 * The Agent contract: given a trigger and history, yield wire messages.
 * Barge-in cancellation arrives via the AbortSignal.
 */
export interface Agent {
  handleTurn(
    trigger: TurnTrigger,
    history: HistoryEntry[],
    signal: AbortSignal,
  ): AsyncGenerator<OutputMessage, void, unknown>;
}

/** Factory invoked once per call. */
export type GetAgent = (ctx: CallContext) => Agent | Promise<Agent>;
