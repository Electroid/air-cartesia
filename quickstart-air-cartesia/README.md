# Air Cartesia ✈

A voice agent for a virtual airline, built on [Cartesia Line](https://docs.cartesia.ai/line). Call it and it books you onto real flights: quoting live fares, flagging the last seat in a cabin, and reading your confirmation code back letter by letter. It's one `spawnAgent()` call in [main.ts](main.ts), and a tour of what a real Line agent can do.

```
you:   flights from Seattle to San Francisco next Friday?
skye:  Flight 528 at 8:53, nonstop, from $248. One seat left in Main.
you:   how many in first?
skye:  Four in First at $348. First's wide open; Main's down to one.
you:   book first for Jordan Rivera
skye:  Booked. Confirmation X, 3, C, J, R, L.
```

## What it does, and where it lives

Every capability maps to a small, readable slice of the code:

| the agent can… | how | code |
|---|---|---|
| **Find real flights** with prices, per-cabin fares, and seats left | a fast model reads a live airline search page; no flight API, no signup | [`data/alaska.ts`](src/data/alaska.ts), [`tools/flights.ts`](src/tools/flights.ts) |
| **Reason about dates** like "next Friday", "the 15th", "in three weeks" | a deterministic date tool, so the model never guesses the calendar | [`tools/datetime.ts`](src/tools/datetime.ts) |
| **Recognize callers**, so "what's on file for me?" just works | reservations in SQLite, keyed to the caller ID Line passes in | [`data/db.ts`](src/data/db.ts), [`tools/reservations.ts`](src/tools/reservations.ts) |
| **Answer policy questions** on bags, changes, and pets | a Cartesia [knowledge base](https://docs.cartesia.ai/line/knowledge-base), searched at call time | [`scripts/seed-kb.ts`](scripts/seed-kb.ts) |
| **Track a flight and check weather** live | zero-key public data (ADS-B, NOAA) | [`data/live-flights.ts`](src/data/live-flights.ts) |
| **Get graded on every call** for CSAT, on-topic, bookings, hallucinations | LLM-judged [evaluation metrics](https://docs.cartesia.ai/line/evaluations/metrics) | [`scripts/setup-metrics.ts`](scripts/setup-metrics.ts) |

The prompt, the tools, and the per-caller personalization all live in one file: [main.ts](main.ts).

## Run it

```sh
# from the repo root
bun install
cp .env.example .env          # CARTESIA_API_KEY + ANTHROPIC_API_KEY
cartesia auth login <key>

cd quickstart-air-cartesia
bun run talk                  # a live voice call in your terminal
```

The agent and its phone number are created on first use. From there, `bun run call -- +1XXXXXXXXXX` rings a real phone, and `bun run deploy` ships it to the US, EU, and APAC.

## Good to know

- **[PROMPT.md](PROMPT.md)** is the full demo script: what to say, the metrics, and how to watch a call.
- **[../cartesia-js](../cartesia-js/README.md)** is the SDK it's built on.
- Air Cartesia is a white-label: the flights, times, and prices are real; the airline name is applied in the prompt.

Cartesia handles the voice on every turn, so you just return data and let the agent speak it.
