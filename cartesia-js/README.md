# cartesia-js

Build a [Cartesia Line](https://docs.cartesia.ai/line) voice agent in TypeScript — one that answers the phone, runs your tools, and talks back in real time. Define it with a prompt and a few functions; Cartesia runs the voice and hosts it on the edge. Zero dependencies.

## Your first agent

```ts
import { spawnAgent, endCall } from "cartesia-js";

spawnAgent({
  systemPrompt: "You are a friendly barista. One sentence per reply.",
  introduction: "Hi! What can I get started for you?",
  tools: [endCall()],
});
```

That's a working voice agent. Talk to it right away with `cartesia chat 8000`, or deploy it and put a phone number on it. Cartesia listens, speaks, and handles turn-taking; your code owns the conversation. Replies stream, so it starts talking mid-sentence.

Models resolve automatically from your environment — `ANTHROPIC_API_KEY`, then `OPENAI_API_KEY`, then a local [Ollama](https://ollama.com).

## What you can give it

- **Tools** — plain functions with a JSON-Schema signature. Return data; the agent says it. Built-ins to hang up or warm-transfer to a human.
- **[Knowledge bases](https://docs.cartesia.ai/line/knowledge-base)** — `knowledgeBase()` searches your agent's docs mid-call and answers from them.
- **Caller context** — the caller's number and metadata reach your prompt and every tool, so returning callers can be recognized.
- **[Call scoring](https://docs.cartesia.ai/line/evaluations/metrics)** — LLM-judged metrics on every transcript.

The [Air Cartesia quickstart](../quickstart-air-cartesia/README.md) puts all of these together into one agent you can call.

## API

### `spawnAgent(options)`

The one-call entry point.

```ts
function spawnAgent(options: SpawnAgentOptions): AgentServer

interface SpawnAgentOptions {
  systemPrompt: string | ((ctx: CallContext) => string)   // per-call fn → personalize by caller
  introduction?: string | ((ctx: CallContext) => string)  // spoken first; "" waits for the caller
  tools?: Tool[]
  model?: ModelConfig            // omit to auto-resolve
  port?: number                  // default: $PORT, then 8000
  preCall?: (body) => Promise<{ metadata?: Record<string, unknown> } | null>  // return null → reject
}
```

### `tool({ ... })`

```ts
import { tool } from "cartesia-js";

const takeOrder = tool({
  name: "take_order",
  description: "Record the customer's drink order.",
  parameters: {
    type: "object",
    properties: { drink: { type: "string" }, size: { type: "string", enum: ["small", "large"] } },
    required: ["drink"],
  },
  execute: (args, ctx) => ({ placed: true, drink: args.drink }),  // ctx.from = caller ID
});
```

Return **data, not prose** — objects are handed to the model, which verbalizes them. Return `{ result, emit }` to drive the call yourself (speak, hang up, transfer, log a metric). Built-ins: `endCall()`, `transferCall(number)`, `knowledgeBase()`.

### `CallContext`

Passed to per-call prompts and every tool:

```ts
interface CallContext {
  from: string           // caller ID, or "unknown"
  to: string
  callId: string
  metadata: Record<string, unknown>
  agentToken?: string    // scoped token for Cartesia API calls (e.g. knowledge-base queries)
}
```

### `serve(getAgent)` — bring your own brain

Skip the built-in LLM loop. An `Agent` is one generator that yields the messages your agent speaks; interruptions arrive as an `AbortSignal`.

```ts
import { serve, type Agent } from "cartesia-js";

const echo: Agent = {
  async *handleTurn(trigger) {
    if (trigger.kind === "user_turn_ended") yield { type: "message", content: `You said: ${trigger.text}` };
  },
};
serve(() => echo);  // getAgent runs once per call
```

## Commands

```sh
bun run bin/deploy.ts main.ts --agent-name my-agent   # deploy to the edge, behind a phone number
bun run bin/talk.ts --agent-name my-agent             # talk from your terminal (mic + speakers)
bun run bin/call.ts main.ts +1XXXXXXXXXX             # ring a real phone, transcript streams live
bun run src/harness.ts 8000 "hello" "goodbye"         # scripted test, no audio
```

## The code

| file | what it is |
|---|---|
| [`src/types.ts`](src/types.ts) | every message an agent sends and receives, fully typed |
| [`src/app.ts`](src/app.ts) | `serve()` — the server your agent runs as |
| [`src/runner.ts`](src/runner.ts) | turn-taking: transcripts in, speech out, interruptions handled |
| [`src/agent.ts`](src/agent.ts) | the streaming LLM loop, `tool()`, and the built-in tools |
| [`src/llm.ts`](src/llm.ts) | the model client — Anthropic, OpenAI-compatible, or Ollama — and `resolveModel()` |
| [`src/kb.ts`](src/kb.ts) | the `knowledgeBase()` retrieval tool |
| [`bin/`](bin) | the `deploy`, `talk`, and `call` commands |

<sub>Runs on <a href="https://bun.com">Bun</a>. Community project, not affiliated with Cartesia.</sub>
