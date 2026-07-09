<p align="center">
  <img src="docs/air-cartesia.webp" alt="A phone call with the Air Cartesia voice agent" width="760">
</p>

<h1 align="center">Cartesia Line × TypeScript</h1>

<p align="center">
  Experimental TypeScript SDK support for <a href="https://docs.cartesia.ai/line">Cartesia Line</a> voice agents.
</p>

---

Line ships a Python SDK, but its runtime is a small JSON-over-WebSocket protocol — nothing about it is Python-specific. This repo reimplements it in TypeScript: the official `cartesia` CLI can't tell these agents from Python ones, and they deploy to Cartesia's managed edge and answer real phone calls.

It comes with **Air Cartesia** (pictured) — an airline agent that books real flights over the phone and reads your confirmation code back letter by letter.

## Get started

Clone the repo and, from its root, run one line:

```sh
# Claude Code
claude "Set up and run the Air Cartesia voice demo per quickstart-air-cartesia/PROMPT.md — install what's missing, help me put my Cartesia and Anthropic API keys in .env, then start a call so I can talk to the agent."

# …or Codex
codex "Set up and run the Air Cartesia voice demo per quickstart-air-cartesia/PROMPT.md — install what's missing, help me put my Cartesia and Anthropic API keys in .env, then start a call so I can talk to the agent."
```

A prompt or two later, your mic is on a live call. Prefer to wire it up by hand? Follow [`quickstart-air-cartesia`](quickstart-air-cartesia/README.md).

## What's inside

| package | what it is |
|---|---|
| [**cartesia-js**](cartesia-js/README.md) | The SDK — `spawnAgent()`, tools, automatic model resolution, edge deploy, and a terminal voice client. Zero dependencies. |
| [**quickstart-air-cartesia**](quickstart-air-cartesia/README.md) | Air Cartesia — the airline agent: live flights, per-cabin fares, reservations, a knowledge base, and LLM-judged call metrics. |

## How it works

An agent is any process that serves `POST /chats`, `GET /status`, and a WebSocket at `/ws`, trading ~18 small JSON message types. Audio never touches your code — Cartesia runs speech-to-text, text-to-speech, and turn-taking, and hands you transcripts. For deployment, Cartesia's builder currently accepts only Python, so the SDK stages a small Python relay that forwards each call to your compiled agent. Your code stays 100% TypeScript.

<sub>Not affiliated with Cartesia.</sub>
