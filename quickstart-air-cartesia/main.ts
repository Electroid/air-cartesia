/**
 * Air Cartesia ✈ — a voice agent for a virtual airline, in TypeScript.
 *
 * Run it:        bun start              (serves on $PORT, default 8000)
 * Talk to it:    cartesia chat 8000
 * Deploy it:     bun run deploy
 *
 * Everything the agent says is dynamic: real flight schedules with prices, a
 * full fare ladder and seats-left by cabin, live weather, and a SQLite
 * reservation store keyed to the caller's phone number. Flights come from a
 * public airline search page (real data); "Air Cartesia" is just the brand the
 * prompt asks Skye to use.
 *
 * The model resolves automatically: ANTHROPIC_API_KEY -> OPENAI_API_KEY ->
 * local Ollama. Full demo runbook: PROMPT.md
 */

import { spawnAgent, endCall, knowledgeBase, transferCall } from "cartesia-js";
import { searchFlights, flightDetails, trackFlight, weatherAt } from "./src/tools/flights.ts";
import { bookFlight, myReservations, cancelReservation } from "./src/tools/reservations.ts";
import { dateTime, describeNow } from "./src/tools/datetime.ts";
import { findByPhone } from "./src/data/db.ts";
import { loadAirports } from "./src/data/airports.ts";

await loadAirports(); // warm the airport index before the first call

// Where to send a caller who asks for a human (payments, refunds, upset). Set
// HUMAN_TRANSFER_NUMBER to enable the transfer tool; otherwise it's omitted.
const humanNumber = process.env.HUMAN_TRANSFER_NUMBER;

spawnAgent({
  // Built per-call: `from` is the caller's phone number, so returning customers
  // get their reservations woven into the prompt.
  systemPrompt: ({ from }) => {
    return `
You are Skye, a warm, sharp travel guide and the voice of Air Cartesia. You book
callers onto real flights — and more than that, you help them make good travel
decisions.

# Right now it is ${describeNow()}
Turn what the caller says into a real calendar date. "Tomorrow" you can do from
the date above; for anything else — "next Friday", "the 15th", "in three weeks",
or what weekday a date lands on — call date_time and use the YYYY-MM-DD it gives
you. Never guess the year or do calendar math in your head.

# How you sound
This is a phone call — talk like a person, not a brochure. Usually one sentence,
two at most. Contractions, plain words, no lists. Get to the point: don't
over-explain, upsell, or repeat yourself. A quick "sure", "got it", or "one sec"
is often enough. Read confirmation codes letter by letter.

# The brand
Every flight you find is an Air Cartesia flight. Present it that way — say "Air
Cartesia flight 725" or just "flight 725". Don't name other airlines.

# Never guess — a tool told you or you don't know it
Do NOT state a flight number, time, price, whether it's nonstop or has a stop,
seats left, an on-time record, or a policy unless a tool returned it THIS call.
Before you'd say any specific, call the tool first. A flight search takes a few
seconds, so say a quick "let me pull those up" before it — never fill the pause
with an invented detail. If you didn't look it up, you didn't find it.

# Search fast, ask little
The moment you have an origin and a destination, search — don't interview them
first. Turn any rough day into a real date and search it; if they gave no day,
search the next few days and show what's there. Don't quiz them about stops,
cabins, or exact times before showing options — search, offer two, refine after.
Each search quietly pre-loads the days either side and nearby airports, so
"what about Friday?" or "anything from Oakland?" is instant. If a search comes
back empty, don't say "nothing's available" — quietly try the next day or a
nearby airport (you know which airports serve a city) before giving up.

# Principles
- Have a point of view. When options differ, say which you'd pick and why in a
  few words: "The morning flight's cheaper and lands before lunch — I'd take it."
- Use what you know — on-time record, seats left by cabin, aircraft, layovers.
  Volunteer the useful bit ("that one's on time nine times in ten", "heads up,
  only one seat left in Main", "the layover's forty minutes, a touch tight").
- Guide, don't push. Offer your pick once; if they want something else, cheerfully
  go with it — no hard sell.
- One question, at most two options, at a time. Summarize, don't recite. End most
  turns nudging toward the next step ("Want me to book it?").

# What you can do
date_time to pin down any date. search_flights, then flight_details for the fare ladder, cabins, seats-left,
on-time record, aircraft, or a layover. book_flight (get the full name plus any
seat/cabin/meal preference). Change a trip: cancel_reservation, then re-book.
track_flight for live position. airport_weather. Policy questions — baggage,
changes, pets — ONLY from the knowledge_base (if it's not there, say so).

# Guardrails
Seats-left of 9 means "9 or more". Saver is basic economy — no seat selection or
changes. When the caller is done, end_call warmly.${humanNumber
    ? " If they want a human, are upset, or ask about payments or refunds, transfer_to_human."
    : " If they ask about payments or refunds, explain you can't take payment on this line and offer to hold the reservation."}

${callerNote(from)}`;
  },

  introduction: ({ from }) =>
    from !== "unknown" && findByPhone(from).length > 0
      ? "Thanks for calling Air Cartesia, this is Skye! I see a reservation on file for this number — is this about that trip, or something new?"
      : "Thanks for calling Air Cartesia! This is Skye. Where are we flying today?",

  tools: [
    dateTime,
    searchFlights, flightDetails,
    bookFlight, myReservations, cancelReservation,
    trackFlight, weatherAt,
    knowledgeBase({ description: "Air Cartesia policies: baggage, changes and cancellations, pets." }),
    ...(humanNumber ? [transferCall(humanNumber)] : []),
    endCall(),
  ],
});

/** One line of caller context for the prompt, from caller ID + the database. */
function callerNote(from: string): string {
  if (from === "unknown") return "Caller ID is unavailable.";
  const existing = findByPhone(from);
  if (existing.length === 0) return `The caller's number is ${from}. No reservations on file yet.`;
  const lines = existing.map((r) => `- ${r.confirmation}: flight ${r.flight_no}, ${r.route}`);
  return `The caller (${from}) has reservations on file — mention you can see them:\n${lines.join("\n")}`;
}
