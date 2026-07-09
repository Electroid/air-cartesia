# Air Cartesia ✈

An airline voice agent on [Cartesia Line](https://docs.cartesia.ai/line), in TypeScript. Real flights, prices, and seats-left by cabin — pulled live and read back over the phone. Nothing is hardcoded except the model that reads the data.

The whole agent is one `spawnAgent()` call: [main.ts](main.ts).

## Run it

```sh
# from the repo root:
bun install                    # once (Bun workspace)
cp .env.example .env           # add CARTESIA_API_KEY + ANTHROPIC_API_KEY
cartesia auth login <key>

cd quickstart-air-cartesia
bun run talk                   # live voice call in your terminal
```

Keys auto-load from the repo-root `.env`. The agent and its phone number are created on first use. Other ways in: `bun run call -- +1XXXXXXXXXX` (rings a phone) · `bun start` + `cartesia chat 8000` (text).

## What it does

```
you:   flights from Seattle to San Francisco next Friday?
skye:  Flight 528 at 8:53, nonstop, from $248 — one seat left in Main.
you:   how many seats in first?
skye:  Four in First at $348. First's wide open; Main's down to one.
you:   book first for Jordan Rivera
skye:  Booked — confirmation X, 3, C, J, R, L.
```

Also: reliability (*"which is most reliable?"* → real on-time records), live tracking, airport weather, pet policy (knowledge base), and returning-caller recognition by phone number.

## Deploy

```sh
bun run deploy        # bundle + ship to US/EU/APAC
cartesia status       # wait for Ready
```

Runbook — what to say, metrics, observability: [PROMPT.md](PROMPT.md).

## Files

| file | |
|---|---|
| [main.ts](main.ts) | the agent: prompt, intro, tools |
| [src/tools/](src/tools/) | flights (search / details / track / weather), reservations |
| [src/data/alaska.ts](src/data/alaska.ts) | Haiku extracts schedules + fares + per-cabin seats from a public search page |
| [src/data/live-flights.ts](src/data/live-flights.ts) | zero-key live tracking + weather (adsbdb, adsb.lol, NOAA) |
| [src/data/db.ts](src/data/db.ts) · [airports.ts](src/data/airports.ts) | bun:sqlite reservations · airport index |

The SDK underneath: [../cartesia-js](../cartesia-js/README.md).
