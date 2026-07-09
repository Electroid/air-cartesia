# Air Cartesia

A voice agent for a virtual airline. Call it to search live flights, compare fares, and book a real trip, all by voice. Built on [Cartesia Line](https://docs.cartesia.ai/line), in TypeScript.

<img src="docs/air-cartesia.webp" alt="A phone call with the Air Cartesia voice agent" width="760">

---

Cartesia Line runs the voice on every call. It listens, speaks, and knows whose turn it is, so you just bring the logic: a prompt and a few tools. This repo brings that to **TypeScript and JavaScript**, with the Air Cartesia demo you can call today plus the SDK it's built on, so you can ship your own agents to Cartesia's global edge.

## Get started

Clone the repo, open it in Claude Code / Codex / Cursor, and paste:

```
Set up and run the Air Cartesia voice demo per quickstart-air-cartesia/PROMPT.md. Install what's missing, help me put my Cartesia and Anthropic API keys in .env, then start a call so I can talk to the agent.
```

A prompt or two later, your mic is on a live call. Prefer to wire it up by hand? Follow [`quickstart-air-cartesia`](quickstart-air-cartesia/README.md).

## What's inside

| package | what it is |
|---|---|
| [**cartesia-js**](cartesia-js/README.md) | The SDK. Define an agent with a prompt and tools, run it, and ship it to the edge. |
| [**quickstart-air-cartesia**](quickstart-air-cartesia/README.md) | Air Cartesia, a full airline agent: live flights, per-cabin fares, reservations, a knowledge base, and call scoring. |

## What Cartesia handles for you

Speech-to-text, text-to-speech, and turn-taking on every call. [Knowledge bases](https://docs.cartesia.ai/line/knowledge-base) your agent can search mid-conversation. [Evaluation metrics](https://docs.cartesia.ai/line/evaluations/metrics) that grade each transcript. A phone number, and hosting across the US, EU, and APAC. You write the prompt and the tools; the platform runs the call.

<sub>Community project. Not affiliated with Cartesia.</sub>
