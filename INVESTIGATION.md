# Investigation: Can Cartesia Line run a JavaScript agent?

*2026-07-08. Evidence: Line Python SDK v0.2.16 source, Cartesia CLI v0.1.17 (Go binary), docs.cartesia.ai, and live experiments against api.cartesia.ai.*

## TL;DR

**The Line "runtime" is just a protocol.** An agent is any process that serves
three routes — `POST /chats`, `GET /status`, and a WebSocket at `/ws` — and
exchanges small typed JSON messages. Audio never touches the agent process
(STT/TTS run Cartesia-side; you receive transcripts, you send text). Nothing in
the contract is Python-specific.

We proved it: a **Bun/TypeScript agent** (~600 lines, zero dependencies) passes
the official `cartesia chat` client end-to-end — and now **runs on Cartesia's
managed edge** (US/EU/APAC, live on a real phone number). The build pipeline
only accepts Python `cartesia-line` projects, so the deployed artifact ships a
~150-line Python relay that satisfies the builder and forwards every
conversation to the Bun agent over the same wire protocol. The other official
path is `cartesia connect --url` (self-hosting at any URL).

## The wire protocol (reverse-engineered from `line/_harness_types.py`)

### Call start
1. Harness `POST /chats` with `{call_id, from, to, agent_call_id, agent{system_prompt, introduction}, metadata}` →
   agent replies `{"websocket_url": "/ws", "cartesia_version": "2026-04-03", "metadata": {...}}`.
2. Harness opens WS to that URL and sends one **start** message:
   `{"type":"start", call_id, from, to, agent_call_id, agent, metadata, agent_token, api_base_url}`.
   (`agent_token` = agent-scoped JWT for calling back into the Cartesia API, e.g. knowledge bases.)

### Harness → agent (7 types)
| type | meaning |
|---|---|
| `message` | user speech transcript (from Ink STT) |
| `dtmf` | keypad press |
| `user_state` | `"speaking"` / `"idle"` — the turn-taking signal |
| `agent_state` | agent playback state |
| `agent_speech` | ack-back: what TTS *actually* spoke (authoritative on interruption) |
| `custom` | app-specific payload |
| `validation_error` | harness rejected a message |

### Agent → harness (10 types)
`message` (text to speak, `interruptible` flag), `dtmf`, `end_call`, `transfer`,
`tool_call` (observability; tools execute in-process), `log_event`, `log_metric`,
`config` (mid-call voice/language swap), `custom`, `error`.

### Turn-taking is client-side policy, not server magic
The Python SDK accumulates `message` transcripts, runs the agent when
`user_state="idle"`, and **aborts generation** when `user_state="speaking"`
(barge-in). Our JS SDK reimplements exactly this in `runner.ts`.

## Deploy experiments (all against the real platform)

| # | Archive | `[run] cmd` | Result |
|---|---|---|---|
| 1 | `agent.js` bundle only | `bun agent.js` | ❌ `build_error` (US/EU/APAC) |
| 2 | Python `cartesia-line` project (control) | *(empty toml)* | ✅ `Ready`, deployed to 3 regions |
| 3 | `agent.js` + minimal `pyproject.toml` shim | `bun agent.js` | ❌ `build_error` |
| 4 | Same as 3, no run cmd, plain `main.py` | *(none)* | ❌ `build_error` |
| 5 | Line project + stdlib-bootstrap `main.py` (downloads bun, execs agent.js) | *(none)* | ❌ `build_error` |
| 6 | Control + inert `agent.js` file added | *(none)* | ✅ `Ready` — extra JS files are tolerated |
| 7 | Control with ONLY `main.py` swapped for the bootstrap | *(none)* | ❌ `build_error` — **the builder validates `main.py` itself** |
| 8 | **Python relay**: real `VoiceAgentApp` in `main.py` that spawns Bun and forwards the conversation over the wire protocol | *(none)* | ✅ **`Ready` — TypeScript agent live on the managed edge** |

**Conclusions:**
- The upload path is generic, but the **server-side builder requires a Python
  `cartesia-line` project AND validates `main.py`** (experiments 4/5/7). The
  generic-looking `[build]/[run]` toml scaffold is aspirational, not honored.
- **The wall is bypassable**: a genuine Python `VoiceAgentApp` whose agent is a
  ~150-line relay (aiohttp) to a Bun child process passes validation and runs
  TypeScript on the edge (experiment 8; now packaged as the SDK's deploy kit —
  `cartesia-js/deploy/relay.py`, staged by `cartesia-js/bin/deploy.ts`).
  The Bun runtime is fetched per-container on first call (~20s cold start).
- Build error detail is opaque ("deployment failed") — no build logs via CLI.
- Failed builds don't interrupt the currently-serving version (versions are
  immutable; rollback = redeploy an earlier `av_*`).

## The official multi-runtime path that already exists

```
cartesia connect --url=STRING   # "Connect an agent to your self-hosted agent code"
```

Cartesia will dial **any URL** that speaks the protocol. Self-host the Bun agent
(any host + tunnel), `cartesia connect`, and phone calls hit JavaScript today.
We did not run `connect` against the live agent to avoid pointing the account's
only agent (and its phone number) at a dead URL.

## What Cartesia would need to productize JS support
1. **Publish the protocol** (it's 18 message types — this doc is most of it).
2. **Honor `[build]/[run]` cmds** in the builder image (or ship a bun/node buildpack) — the toml format already anticipates this.
3. Ship `@cartesia/line` on npm (~600 lines proves the surface is small).
4. `cartesia chat` and `connect` already work unmodified — no CLI changes needed.

## Repo map
- `cartesia-js/` — the unofficial JS/TS SDK (Bun). Zero deps. Includes the
  managed-edge deploy kit (`bin/deploy.ts` + `deploy/relay.py`).
- `quickstart-air-cartesia/` — airline demo agent on that SDK (live flight
  data, reservations, caller ID; deployed with `bun run deploy`).
- `lab/hello-line/` — official Python template (control group for the experiments).
