<h1 align="center">Cartesia Line × TypeScript</h1>

<p align="center">
  Build <a href="https://docs.cartesia.ai/line">Cartesia Line</a> voice agents in TypeScript and JavaScript.
</p>

<p align="center">
  <img src="docs/air-cartesia.webp" alt="A phone call with the Air Cartesia voice agent" width="760">
</p>

---

Cartesia Line lets you build voice agents that pick up the phone and hold a real conversation. It runs the voice — listening, speaking, and knowing whose turn it is — so you bring the logic: a prompt, a few tools, and you have an agent people can call.

This repo brings that to **TypeScript and JavaScript**. Write your agent in TS, run it locally, and deploy it to Cartesia's global edge behind a phone number.

To feel it end to end, it ships with **Air Cartesia** (pictured) — a complete airline agent you can call to search live flights, compare fares, and book a real trip, reading your confirmation code back letter by letter.

## Get started

Clone the repo, open it in Claude Code / Codex / Cursor, and paste:

```
Set up and run the Air Cartesia voice demo per quickstart-air-cartesia/PROMPT.md — install what's missing, help me put my Cartesia and Anthropic API keys in .env, then start a call so I can talk to the agent.
```

A prompt or two later, your mic is on a live call. Prefer to wire it up by hand? Follow [`quickstart-air-cartesia`](quickstart-air-cartesia/README.md).

## What's inside

| package | what it is |
|---|---|
| [**cartesia-js**](cartesia-js/README.md) | The SDK — define an agent with a prompt and tools, run it, and ship it to the edge. |
| [**quickstart-air-cartesia**](quickstart-air-cartesia/README.md) | Air Cartesia — a full airline agent: live flights, per-cabin fares, reservations, a knowledge base, and call scoring. |

## What Cartesia handles for you

Speech-to-text, text-to-speech, and turn-taking on every call. [Knowledge bases](https://docs.cartesia.ai/line/knowledge-base) your agent can search mid-conversation. [Evaluation metrics](https://docs.cartesia.ai/line/evaluations/metrics) that grade each transcript. A phone number, and hosting across the US, EU, and APAC. You write the prompt and the tools — the platform runs the call.

<sub>Community project. Not affiliated with Cartesia.</sub>
