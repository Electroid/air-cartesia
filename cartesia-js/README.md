# cartesia-js

Experimental TypeScript SDK for [Cartesia Line](https://docs.cartesia.ai/line) voice agents. Zero dependencies, [Bun](https://bun.com)-native, streaming. The `cartesia chat` client can't tell these agents from Python ones; they deploy to the managed edge and answer real calls.

Protocol transcribed from `cartesia-line` 0.2.16. Not affiliated with Cartesia. Reverse-engineering trail: [../INVESTIGATION.md](../INVESTIGATION.md).

## Quick start

```ts
import { spawnAgent, endCall } from "cartesia-js";

spawnAgent({
  systemPrompt: "You are a friendly barista. One sentence per reply.",
  introduction: "Hi! What can I get started for you?",
  tools: [endCall()],
});
```

```sh
cartesia chat 8000
```

Models are zero-config: `ANTHROPIC_API_KEY` → `OPENAI_API_KEY` → local [Ollama](https://ollama.com). Responses stream — the agent speaks each sentence as it's generated.

## API

### `spawnAgent(options)`

| option | type | |
|---|---|---|
| `systemPrompt` | `string \| (ctx) => string` | per-call fn receives the `CallContext` (`ctx.from` = caller ID) |
| `introduction` | `string \| (ctx) => string` | spoken at start; `""` waits for the caller |
| `tools` | `Tool[]` | |
| `model` | `ModelConfig?` | omit to auto-resolve |
| `port` | `number?` | default `$PORT`, then 8000 |
| `preCall` | `(body) => {metadata?} \| null` | return `null` to reject a call with 403 |

### `tool({...})`

A plain function with a JSON-Schema signature. Return **data, not prose** — the model verbalizes it.

```ts
import { tool } from "cartesia-js";

const takeOrder = tool({
  name: "take_order",
  description: "Record the drink order.",
  parameters: {
    type: "object",
    properties: { drink: { type: "string" }, size: { type: "string", enum: ["small", "large"] } },
    required: ["drink"],
  },
  execute: (args, ctx) => ({ placed: true, drink: args.drink }),
});
```

Return `{ result, emit }` to put wire messages on the call directly (hang up, transfer, log a metric). Built-ins: `endCall()`, `transferCall(number)`, `knowledgeBase()` ([KB docs](https://docs.cartesia.ai/line/knowledge-base)).

### `serve(getAgent, options)`

Lower-level — bring your own brain. An `Agent` is one generator that yields wire messages; barge-in arrives as an `AbortSignal`.

```ts
import { serve, type Agent } from "cartesia-js";

const parrot: Agent = {
  async *handleTurn(trigger) {
    if (trigger.kind === "user_turn_ended") yield { type: "message", content: `You said: ${trigger.text}` };
  },
};
serve(() => parrot);   // getAgent runs once per call
```

## Commands

```sh
bun run bin/deploy.ts main.ts --agent-name my-agent   # bundle + deploy to the edge
bun run bin/talk.ts --agent-name my-agent             # mic + speakers (needs sox)
bun run bin/call.ts main.ts +1XXXXXXXXXX              # ring a phone, logs stream live
bun run src/harness.ts 8000 "hello" "goodbye"         # scripted test, no audio
```

`deploy` finds-or-creates the agent, bundles (`bun build --target bun`), and runs `cartesia deploy`. Cartesia's builder only accepts Python, so the artifact includes [deploy/relay.py](deploy/relay.py) — a Python `VoiceAgentApp` that forwards to your Bun agent. `talk`/`call` use the [Calls API](https://docs.cartesia.ai/line/integrations/websocket-api).

## Layout

| file | |
|---|---|
| `src/types.ts` | the wire protocol (7 input / 10 output messages) |
| `src/app.ts` | `serve()` — HTTP + WS on `Bun.serve` |
| `src/runner.ts` | turn-taking, barge-in, `agent_speech` reconciliation |
| `src/agent.ts` | `LlmAgent` + tool loop, `tool()`, built-ins |
| `src/llm.ts` | streaming client (Anthropic + OpenAI-compatible) + `resolveModel()` |
| `src/kb.ts` · `src/log.ts` · `src/harness.ts` | KB tool · call log · test client |
| `bin/*.ts` · `deploy/relay.py` | the commands · the edge relay |

## Limitations

- Bun-only (`Bun.serve` WebSocket).
- No MCP client; tool traces aren't threaded across turns.
- Managed deploy needs the Python relay until Cartesia accepts JS builds.
