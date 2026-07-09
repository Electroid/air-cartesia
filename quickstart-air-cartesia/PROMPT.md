# Air Cartesia runbook

A virtual-airline voice agent on [Cartesia Line](https://docs.cartesia.ai/line). Real flights, prices, and per-cabin seats; live tracking and weather; SQLite reservations; a Cartesia knowledge base. Only keys: Cartesia + Anthropic.

## One-prompt demo

Paste into Claude Code / Codex / Cursor from the repo root:

```text
Set up and demo the Air Cartesia voice agent:
1. Install if missing: Bun (curl -fsSL https://bun.sh/install | sh),
   Cartesia CLI (curl -fsSL https://cartesia.sh | sh), sox (brew install sox).
2. cartesia auth status; if needed, ask me for my key and run cartesia auth login <key>.
   cp .env.example .env and fill CARTESIA_API_KEY + ANTHROPIC_API_KEY (ask for missing).
3. bun install at the repo root.
4. cd quickstart-air-cartesia && bun run setup:kb && bun run setup:metrics && bun run talk
   That's a live voice call through my mic and speakers.
To ring my phone instead: find my mobile from Contacts
(osascript -e 'tell application "Contacts" to get value of every phone of my card'),
confirm it with me, then bun run call -- <number>.
```

## What to say

| say | shows |
|---|---|
| "Flights from Seattle to San Francisco next Friday?" | real schedules + prices |
| "Which is most reliable?" | real on-time records; she steers off the 10%-on-time flight |
| "How many seats in first?" | per-cabin fare ladder + seats-left |
| "Book it for Jordan Rivera." | SQLite booking, code read back letter-by-letter |
| "Can I bring my dog?" | knowledge-base retrieval |
| "Where's flight 523?" | live position: altitude, speed, miles out |
| hang up, call again | recognized as a returning caller |

## Commands

```sh
bun run talk                   # voice call in your terminal
bun run call -- +1XXXXXXXXXX   # ring a real phone, logs stream live
bun run deploy                 # ship to US/EU/APAC
cartesia status                # deployment state
```

## Flight data

One source: a public airline search page ([alaskaair.com](https://www.alaskaair.com)) renders results into its HTML. A single GET returns it; we slice the itinerary region and hand it to Claude Haiku, which returns tool-ready JSON: schedules, the fare ladder, and seats-left per cabin. `search_flights` gives the cheapest fare; `flight_details` gives every cabin (a `seatsLeft` of 9 means "9 or more"; 1 to 2 is low; Saver is basic economy), on-time %, aircraft, and layovers. `track_flight` and `airport_weather` are separate zero-key APIs (adsbdb, adsb.lol, NOAA).

"Air Cartesia" is a fiction applied in the prompt only. Real flight numbers (`AS 528`) flow through, and the prompt tells Skye to say "flight 528". Her personality and principles live at the top of [main.ts](main.ts).

## Observability

- **Dashboard:** play.cartesia.ai, then air-cartesia, then calls: transcripts, tool calls, audio.
- **Metrics:** `bun run setup:metrics` registers four [LLM-judge metrics](https://docs.cartesia.ai/line/evaluations/metrics) (`csat`, `off_topic`, `flights_booked`, `hallucination`), scored on every call.
- **Knowledge base:** `bun run setup:kb` seeds policy docs, queried at call time with the call's scoped token.

## Notes

- The dashboard shows an empty system prompt. That's expected: this is a code-first agent (prompt + tools live in `main.ts`).
- Reservations are per-container on the edge. `track_flight` only finds flights airborne right now.
- Human transfer is opt-in: set `HUMAN_TRANSFER_NUMBER` in `.env`.
