#!/usr/bin/env bun
/**
 * cartesia-js talk — a live voice call with your agent from the terminal.
 * No phone number, no telephony, no tunnel: your mic and speakers, straight
 * to the agent over Cartesia's Calls API.
 *
 *   bun run talk                        # half-duplex: mic mutes while she speaks (speaker-safe)
 *   bun run talk -- --full-duplex       # barge-in any time — wear headphones!
 *
 * Protocol: wss://api.cartesia.ai/agents/stream/{agent_id} — JSON frames,
 * base64 PCM audio both ways (docs.cartesia.ai/line/integrations/websocket-api).
 * Audio I/O uses sox (`brew install sox`): 16 kHz, 16-bit signed LE, mono.
 */

import type { Subprocess } from "bun";
import { cyan, dim, ensureAgent, flagValue, green, red, requireBinaries } from "./lib.ts";

const step = (glyph: string, label: string, detail = "") =>
  console.log(`${glyph} ${label.padEnd(12)} ${detail}`);

// -- setup ---------------------------------------------------------------------

const args = process.argv.slice(2);
const apiKey = process.env.CARTESIA_API_KEY;
if (!apiKey) {
  console.error(`${red("✗")} CARTESIA_API_KEY not set.`);
  process.exit(1);
}
requireBinaries([["sox", "brew install sox   (mic + speaker I/O)"]]);

// Resolve the agent: explicit id, or find-or-create by name.
let agentId = flagValue(args, "--agent-id") ?? process.env.CARTESIA_AGENT_ID;
if (!agentId) {
  const name = flagValue(args, "--agent-name") ?? process.env.CARTESIA_AGENT_NAME;
  if (!name) {
    console.error(`${red("✗")} pass --agent-name <name> or --agent-id <id>.`);
    process.exit(1);
  }
  agentId = (await ensureAgent(name)).id;
}

// Speakers + mic = acoustic feedback (she hears herself; a raw sox pipeline has
// no echo cancellation). Default is half-duplex: the mic mutes while she speaks.
// Headphones? --full-duplex keeps the mic live so you can barge in any time.
const fullDuplex = args.includes("--full-duplex");

const RATE = 16000; // pcm_16000: 16 kHz, 16-bit signed LE, mono
const PLAYER_LATENCY_MS = 300; // sox + CoreAudio startup before audio is audible
const SOX_ARGS = ["-q", "-t", "raw", "-r", String(RATE), "-e", "signed", "-b", "16", "-c", "1"];

// -- audio plumbing ---------------------------------------------------------------

/**
 * Speaker: one long-lived sox process; on barge-in we respawn it to flush.
 * `--input-buffer 512` (~16 ms) keeps sox from holding the tail of one streamed
 * chunk in its default 8 KB (~256 ms) buffer until the next chunk arrives — that
 * stall is what made a leftover fragment play after a silence.
 */
function spawnPlayer(): Subprocess<"pipe", "ignore", "ignore"> {
  return Bun.spawn(["sox", "--input-buffer", "512", ...SOX_ARGS, "-", "-d"], {
    stdin: "pipe", stdout: "ignore", stderr: "ignore",
  });
}
let flushTimer: ReturnType<typeof setTimeout> | undefined;

let player = spawnPlayer();
const mic = Bun.spawn(["sox", "-d", ...SOX_ARGS, "-"], { stdout: "pipe", stderr: "ignore" });

function cleanup(code = 0): never {
  mic.kill();
  player.kill();
  process.exit(code);
}
process.on("SIGINT", () => {
  console.log(`\n${dim("hanging up…")}`);
  cleanup(0);
});

// -- the call -----------------------------------------------------------------------

const url = `wss://api.cartesia.ai/agents/stream/${agentId}`;
step(cyan("◆"), "connecting", dim(url));

const ws = new WebSocket(url, {
  // Bun extension: custom headers on WebSocket (browsers can't do this).
  headers: {
    Authorization: `Bearer ${apiKey}`,
    "Cartesia-Version": "2025-04-16",
  },
} as unknown as string[]);

let streamId = crypto.randomUUID();
let agentSpeaking = false;
let playbackUntil = 0; // when queued speaker audio finishes (ms epoch)

// Timeline debugging (CARTESIA_TALK_DEBUG=1): print every audio burst, gap,
// backlog, clear, and mic transition so the playback bug is visible, not guessed.
const DEBUG = Boolean(process.env.CARTESIA_TALK_DEBUG);
const startMs = Date.now();
let lastMediaAt = 0;
const dbg = (m: string) => { if (DEBUG) console.error(`  [dbg ${String(Date.now() - startMs).padStart(6)}] ${m}`); };

ws.onopen = () => {
  ws.send(JSON.stringify({
    event: "start",
    stream_id: streamId,
    config: { input_format: `pcm_${RATE}` },
    agent: {},
    metadata: { from: "terminal", to: agentId },
  }));
};

ws.onmessage = (e) => {
  const msg = JSON.parse(String(e.data));
  switch (msg.event) {
    case "ack":
      streamId = msg.stream_id ?? streamId;
      step(green("✓"), "connected", dim(fullDuplex ? "barge in any time · headphones recommended · Ctrl-C to hang up" : "start talking — Ctrl-C to hang up"));
      void pumpMic();
      break;
    case "media_output": {
      const audio = Buffer.from(msg.media?.payload ?? "", "base64");
      const chunkMs = (audio.length / (RATE * 2)) * 1000;
      const now = Date.now();
      dbg(`media ${audio.length}b ${chunkMs.toFixed(0)}ms | gapSincePrev=${lastMediaAt ? now - lastMediaAt : 0} backlog=${Math.max(0, playbackUntil - now).toFixed(0)}`);
      lastMediaAt = now;
      if (!agentSpeaking) {
        agentSpeaking = true;
        step(green("✦"), "agent", dim(fullDuplex ? "speaking… (interrupt any time)" : "speaking… (mic muted — talk when she stops)"));
        // Fresh speech segment: pad for sox/CoreAudio startup latency so the
        // mic doesn't reopen while the tail is still audibly playing.
        playbackUntil = Date.now() + PLAYER_LATENCY_MS;
      }
      playbackUntil = Math.max(Date.now(), playbackUntil) + chunkMs;
      player.stdin.write(audio);
      player.stdin.flush();
      // When a segment ends (no more audio for a beat), close sox's stdin so it
      // flushes its whole buffer via EOF and plays the tail NOW — otherwise sox's
      // last ~256 ms sits stuck in its processing buffer and only escapes when the
      // next segment arrives, i.e. it plays back late, after a silence. Respawn a
      // clean player for the next segment. (250 ms clears inter-frame gaps.)
      clearTimeout(flushTimer);
      flushTimer = setTimeout(() => {
        dbg("segment end → EOF flush + respawn");
        try { player.stdin.end(); } catch { /* already closed */ }
        player = spawnPlayer();
      }, 250);
      break;
    }
    case "clear": {
      // Barge-in: discard buffered playback. Killing sox mid-drain chops the
      // audio, so in half-duplex only hard-flush when a real backlog remains
      // (an actual interruption); a sub-second tail just drains naturally.
      const remainingMs = playbackUntil - Date.now();
      agentSpeaking = false;
      playbackUntil = 0;
      clearTimeout(flushTimer);
      const flush = fullDuplex || remainingMs > 800;
      dbg(`CLEAR backlog=${remainingMs.toFixed(0)} -> ${flush ? "FLUSH" : "keep (drains after silence)"}`);
      if (flush) {
        step(cyan("›"), "you", dim("interrupted — mic is live"));
        player.kill();
        player = spawnPlayer();
      }
      break;
    }
    case "transfer_call":
      step(cyan("⇄"), "transfer", msg.transfer?.target_phone_number ?? "");
      break;
    case "error":
      step(red("✗"), "error", JSON.stringify(msg).slice(0, 200));
      break;
  }
};

ws.onclose = (e) => {
  dbg(`WS CLOSE code=${e.code} reason="${e.reason}" (inSent=${inSent})`);
  step(dim("●"), "call ended", dim(`${e.code} ${e.reason || ""}`));
  console.log(dim(`transcript & metrics: https://play.cartesia.ai/agents/${agentId} → calls`));
  cleanup(0);
};
ws.onerror = () => {
  step(red("✗"), "socket error", dim("check CARTESIA_API_KEY / agent id"));
};

let inSent = 0;  // media_input frames sent (for debug rate tracking)
let inPeak = 0;  // loudest mic sample in the last second (0..32767)

/** Peak 16-bit-LE sample magnitude in a PCM buffer — is the mic actually hearing anything? */
function peak(buf: Uint8Array): number {
  let mx = 0;
  for (let i = 0; i + 1 < buf.length; i += 2) {
    let v = buf[i]! | (buf[i + 1]! << 8);
    if (v & 0x8000) v -= 0x10000;
    const a = v < 0 ? -v : v;
    if (a > mx) mx = a;
  }
  return mx;
}

if (DEBUG) {
  let prev = 0;
  setInterval(() => {
    dbg(`input: ${inSent - prev} frames/s, mic peak=${inPeak} ${inPeak < 200 ? "(≈silent — mic not reaching this process?)" : "(hearing audio ✓)"}`);
    prev = inSent; inPeak = 0;
  }, 1000);
}

/** Mic -> 100ms base64 PCM chunks -> media_input frames. */
async function pumpMic(): Promise<void> {
  const CHUNK = (RATE * 2) / 10; // 100 ms of 16-bit mono
  const GUARD_MS = 800; // reopen the mic a beat after playback drains (bridges
                        // the brief gap between the agent's streamed chunks so a
                        // mid-turn pause isn't mistaken for her being finished)
  let pending = Buffer.alloc(0);
  let muted = false;
  for await (const data of mic.stdout as ReadableStream<Uint8Array>) {
    if (DEBUG) { const p = peak(data); if (p > inPeak) inPeak = p; }
    // Half-duplex: while the agent's audio is playing, drop the real mic (so the
    // agent doesn't hear itself through the speakers) but send equivalent SILENCE
    // in its place. Going fully quiet makes Cartesia end the call with "stream
    // complete" — an input-starved stream is closed — which was killing the call
    // during the muted intro before the caller could say a word.
    if (!fullDuplex && Date.now() < playbackUntil + GUARD_MS) {
      if (!muted) dbg(`mic MUTE (playbackUntil+guard = +${(playbackUntil + GUARD_MS - Date.now()).toFixed(0)}ms)`);
      muted = true;
      pending = Buffer.alloc(0);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ event: "media_input", stream_id: streamId, media: { payload: Buffer.alloc(data.length).toString("base64") } }));
        inSent++;
      }
      continue;
    }
    if (muted) {
      muted = false;
      agentSpeaking = false;
      dbg("mic LIVE");
      step(cyan("›"), "you", dim("your turn"));
    }
    pending = Buffer.concat([pending, Buffer.from(data)]);
    while (pending.length >= CHUNK) {
      const frame = pending.subarray(0, CHUNK);
      pending = pending.subarray(CHUNK);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          event: "media_input",
          stream_id: streamId,
          media: { payload: frame.toString("base64") },
        }));
        inSent++;
      }
    }
  }
  dbg("!! mic.stdout ENDED — pumpMic is exiting; no more input will be sent");
}

// Keep the socket alive past the 180s inactivity timeout. (Continuous
// media_input already does this while the mic runs; this is a backstop.
// Bun's WebSocket exposes ping() as an extension over the browser API.)
setInterval(() => {
  if (ws.readyState === WebSocket.OPEN) (ws as unknown as { ping?: () => void }).ping?.();
}, 60_000);
