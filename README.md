# Cartesia Line × TypeScript

Experimental TypeScript support for [Cartesia Line](https://docs.cartesia.ai/line) voice agents: a [Bun](https://bun.com)-native SDK that speaks Line's wire protocol, plus an airline demo you can call on the phone.

Line ships a Python SDK, but its runtime is a small JSON-over-WebSocket protocol — nothing Python-specific. This repo reimplements it in TypeScript: the `cartesia` CLI can't tell these agents from Python ones, and they run on Cartesia's managed edge and answer real calls.

| package | what |
|---|---|
| [cartesia-js/](cartesia-js/README.md) | the SDK — `spawnAgent()`, tools, edge deploy, terminal voice |
| [quickstart-air-cartesia/](quickstart-air-cartesia/README.md) | Air Cartesia — an airline agent with live flights, reservations, a knowledge base, and call metrics |

## ⚡ One prompt to a phone call

Clone the repo, open it in **Claude Code / Codex / Cursor**, and paste this:

```text
Set up and run the Air Cartesia voice demo in this repo. Follow the runbook at
quickstart-air-cartesia/PROMPT.md: install anything missing (Bun, the Cartesia
CLI, sox), copy .env.example to a root .env and help me fill in my CARTESIA_API_KEY
and ANTHROPIC_API_KEY (ask me for whichever you need), run `bun install`, then
start `bun run talk` so I can talk to the agent. To ring my phone instead, use
`bun run call -- <my number>`.
```

A couple of prompts later, your mic is on a live call with the agent. The full
demo script — what to say, the metrics, deploy — is in
[quickstart-air-cartesia/PROMPT.md](quickstart-air-cartesia/PROMPT.md).

## Or set it up yourself

```sh
curl -fsSL https://bun.sh/install | sh
curl -fsSL https://cartesia.sh | sh
brew install sox                     # mic + speakers for `talk`

bun install                          # Bun workspace — run once at the root
cp .env.example .env                 # add CARTESIA_API_KEY + ANTHROPIC_API_KEY
cartesia auth login <key>

cd quickstart-air-cartesia && bun run talk
```

`bun run deploy` ships to the edge (US/EU/APAC); `bun run call -- +1XXXXXXXXXX` rings a real phone.

## How it works

An agent is any process serving `POST /chats`, `GET /status`, and a WebSocket `/ws`, exchanging ~18 JSON message types. Audio never reaches your code — Cartesia runs STT, TTS, and turn-taking and sends transcripts. Cartesia's builder only accepts Python, so deploy stages a small Python relay that forwards to your bundled Bun agent. Details: [INVESTIGATION.md](INVESTIGATION.md).

Not affiliated with Cartesia.
