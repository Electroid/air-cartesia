/**
 * Local test harness: plays the Cartesia side of the protocol against any Line
 * agent server (Python or JS), like `cartesia chat` but scriptable.
 *
 * Usage:
 *   bun run src/harness.ts <port> "utterance one" "utterance two" ...
 */

export interface HarnessEvent {
  dir: "recv" | "send";
  msg: Record<string, unknown>;
  at: number;
}

// Simulated caller/callee identity for the test session. Override to exercise
// phone-keyed behavior (findByPhone, caller-note personalization) with your own
// number; defaults are clearly test-only.
const FROM = process.env.HARNESS_FROM ?? "+15550000001";
const TO = process.env.HARNESS_TO ?? "+15550000002";

export async function runConversation(
  port: number,
  utterances: string[],
  opts: { turnGapMs?: number; settleMs?: number } = {},
): Promise<HarnessEvent[]> {
  const events: HarnessEvent[] = [];
  const t0 = performance.now();
  const record = (dir: "recv" | "send", msg: Record<string, unknown>) =>
    events.push({ dir, msg, at: Math.round(performance.now() - t0) });

  // One id per simulated call, reused in the POST body and the start frame.
  const callId = `harness-${Date.now()}`;
  const agentCallId = `harness-agent-${Date.now()}`;

  const res = await fetch(`http://localhost:${port}/chats`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      call_id: callId,
      from_: FROM,
      to: TO,
      agent_call_id: agentCallId,
      agent: {},
      metadata: { harness: true },
    }),
  });
  if (!res.ok) throw new Error(`POST /chats failed: ${res.status}`);
  const session = (await res.json()) as { websocket_url: string };

  const ws = new WebSocket(`ws://localhost:${port}${session.websocket_url}`);
  const send = (msg: Record<string, unknown>) => {
    record("send", msg);
    ws.send(JSON.stringify(msg));
  };

  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("websocket failed to open"));
  });

  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    record("recv", msg);
    // Simulate the harness ack-back: acknowledge agent text as spoken.
    if (msg.type === "message" && typeof msg.content === "string") {
      send({ type: "agent_speech", content: msg.content });
    }
  };

  send({
    type: "start",
    call_id: callId,
    from: FROM,
    to: TO,
    agent_call_id: agentCallId,
    agent: {},
    metadata: { harness: true },
  });

  const turnGap = opts.turnGapMs ?? 2500;
  for (const text of utterances) {
    await Bun.sleep(turnGap);
    send({ type: "user_state", value: "speaking" });
    send({ type: "message", content: text });
    send({ type: "user_state", value: "idle" });
  }
  await Bun.sleep(opts.settleMs ?? 6000);
  ws.close();
  return events;
}

if (import.meta.main) {
  const [portArg, ...utterances] = process.argv.slice(2);
  const port = Number(portArg || 8000);
  const script = utterances.length
    ? utterances
    : ["Hi, what can you help me with?"];
  const events = await runConversation(port, script);
  for (const e of events) {
    const arrow = e.dir === "recv" ? "<-" : "->";
    console.log(`${String(e.at).padStart(6)}ms ${arrow} ${JSON.stringify(e.msg)}`);
  }
}
