/**
 * Flight tools — search, look at the details, track, weather.
 *
 * A tool is a plain function plus a JSON-Schema signature. Tools return
 * structured data and a short `hint`; the model does the talking. We keep the
 * imperative code thin: a cheap model already turned the raw page into clean
 * flight objects (see ../data/alaska.ts), so the tools mostly just hand them
 * over and let the agent decide what's worth saying.
 */

import { tool } from "cartesia-js";
import { nearbyAirports, resolveAirport, type Airport } from "../data/airports.ts";
import { searchAlaska, flightDetail, schedulesAvailable, type Flight } from "../data/alaska.ts";
import { airportWeather, whereIsFlight } from "../data/live-flights.ts";
import { addDays, dateOrToday, normFlightNo, todayISO } from "../utils.ts";

// Flights from the latest searches, so flight_details knows which route+date to
// pull the full ladder for. Session-lived; keyed by flight number.
const recent = new Map<string, { flight: Flight; date: string }>();

/**
 * Obsessive background proactivity: the moment someone searches a route, quietly
 * pre-warm the schedule cache for the days either side and a couple of nearby
 * airports — fire-and-forget, never awaited. So when they ask "what about
 * Friday?" or "anything cheaper from Oakland?", the answer is already in cache.
 */
function warmAlternates(origin: Airport, dest: Airport, date: string): void {
  const warm = (from: string, on: string) => { void searchAlaska(from, dest.iata, on).catch(() => {}); };
  for (const d of [addDays(date, -1), addDays(date, 1)]) {
    if (d >= todayISO()) warm(origin.iata, d);
  }
  for (const near of nearbyAirports(origin, 2)) warm(near.iata, date);
}

export const searchFlights = tool({
  name: "search_flights",
  description:
    "Search flights between two cities with real prices, times, and seats left. Returns the cheapest fare per flight; call flight_details for the full cabin ladder, seats by cabin, on-time record, aircraft, and layovers.",
  parameters: {
    type: "object",
    properties: {
      from: { type: "string", description: "Origin city or airport, e.g. 'San Francisco' or 'SFO'" },
      to: { type: "string", description: "Destination city or airport" },
      date: { type: "string", description: "Travel date as YYYY-MM-DD. Omit for today." },
    },
    required: ["from", "to"],
  },
  execute: async (args) => {
    if (!schedulesAvailable()) return { error: "search_unavailable", hint: "Flight search needs ANTHROPIC_API_KEY set." };
    const [origin, dest] = await Promise.all([
      resolveAirport(String(args.from ?? "")),
      resolveAirport(String(args.to ?? "")),
    ]);
    if (!origin || !dest) {
      return { error: "unknown_airport", query: !origin ? args.from : args.to, hint: "Retry with that city's main airport code (you know it, e.g. New York → JFK), or ask which airport." };
    }
    const date = dateOrToday(args.date);
    let [used, flights] = [{ origin, dest }, await searchAlaska(origin.iata, dest.iata, date)];

    // A city can have several airports and the caller just said the city, so the
    // resolver may land on one the airline doesn't serve (Chicago → Midway, not
    // O'Hare). On an empty result, transparently try the metro's other airports
    // (same ~40mi) in parallel and use whichever actually has flights.
    if (flights.length === 0) {
      const combos = [origin, ...nearbyAirports(origin, 1, 40)].flatMap((o) =>
        [dest, ...nearbyAirports(dest, 1, 40)].map((d) => ({ o, d })))
        .filter(({ o, d }) => o.iata !== origin.iata || d.iata !== dest.iata);
      const tried = await Promise.all(combos.map(({ o, d }) =>
        searchAlaska(o.iata, d.iata, date).then((f) => ({ o, d, f })).catch(() => ({ o, d, f: [] as typeof flights }))));
      const hit = tried.find((t) => t.f.length > 0);
      if (hit) { used = { origin: hit.o, dest: hit.d }; flights = hit.f; }
    }

    for (const f of flights) recent.set(normFlightNo(f.flightNo), { flight: f, date });
    warmAlternates(used.origin, used.dest, date); // pre-load nearby airports + adjacent days

    return {
      origin: { city: used.origin.city, iata: used.origin.iata },
      destination: { city: used.dest.city, iata: used.dest.iata },
      date,
      flights: flights.map((f) => ({
        flightNo: f.flightNo,
        departLocal: f.departLocal,
        arriveLocal: f.arriveLocal,
        stops: f.stops,
        ...(f.stops > 0 ? { connectAt: f.connectAt, layover: f.layover } : {}),
        fromUsd: f.cheapestUsd,
        seatsLeft: f.seatsMain,
      })),
      hint: flights.length === 0
        ? "No flights on that route/date. Suggest a nearby date, or ask if another airport works."
        : "Real fares (cheapest shown). Offer at most two; speak times naturally ('eight oh five in the morning'). "
          + "A seatsLeft of 1–2 is worth flagging; 9 means plenty. For cabins, upgrades, reliability, or the plane, call flight_details. "
          + "The airport shown may differ from what they said (a city's main airport) — mention it if so.",
    };
  },
});

export const flightDetails = tool({
  name: "flight_details",
  description:
    "Everything about one flight from the search results: the full fare ladder (Saver, Main, Premium, First + refundable) with the price and seats left in EACH cabin, plus on-time record, aircraft, amenities, and any layover. Use for cabins, upgrades, first class, 'how many seats left', reliability, or the aircraft.",
  parameters: {
    type: "object",
    properties: {
      flight_no: { type: "string", description: "Flight number from the search results, e.g. 'AS 725'" },
    },
    required: ["flight_no"],
  },
  execute: async (args) => {
    const entry = recent.get(normFlightNo(String(args.flight_no ?? "")));
    if (!entry) return { error: "unknown_flight", query: args.flight_no, hint: "Search that route first, then ask about a specific flight." };
    const { flight: f, date } = entry;
    const detail = await flightDetail(f.from, f.to, date, f.flightNo);
    if (!detail) return { error: "no_detail", flightNo: f.flightNo, hint: "Couldn't pull details for that flight." };
    return {
      flightNo: f.flightNo,
      from: f.from,
      to: f.to,
      stops: f.stops,
      ...(f.stops > 0 ? { connectAt: f.connectAt, layover: f.layover } : {}),
      aircraft: detail.aircraft,
      amenities: detail.amenities,
      onTimePercent: detail.onTimePercent,
      cancelPercent: detail.cancelPercent,
      fares: detail.fares, // [{ name, cabin, priceUsd, seatsLeft, refundable, basicEconomy }]
      hint:
        "seatsLeft of 9 means 9 or more (plenty); 1–2 is genuinely low — flag it. "
        + "First can have more seats left than Main. Saver is basic economy (no seat selection, no changes). "
        + "onTimePercent is historical: 80+ is reliable, under 50 is often late.",
    };
  },
});

export const trackFlight = tool({
  name: "track_flight",
  description: "Where a flight is right now — live position, altitude, speed, and distance to destination.",
  parameters: {
    type: "object",
    properties: {
      flight_no: { type: "string", description: "Flight number, e.g. 'AS 523'" },
    },
    required: ["flight_no"],
  },
  execute: async (args) => {
    const position = await whereIsFlight(String(args.flight_no ?? ""));
    if (!position) return { error: "unknown_flight", query: args.flight_no };
    return {
      ...position,
      hint: position.altitudeFt == null
        ? "Not airborne right now — likely on the ground or between legs."
        : "Speak altitude in thousands of feet, distance in miles.",
    };
  },
});

export const weatherAt = tool({
  name: "airport_weather",
  description: "Current weather at an airport (live METAR data).",
  parameters: {
    type: "object",
    properties: {
      airport: { type: "string", description: "City or airport code" },
    },
    required: ["airport"],
  },
  execute: async (args) => {
    const apt = await resolveAirport(String(args.airport ?? ""));
    if (!apt) return { error: "unknown_airport", query: args.airport };
    const weather = await airportWeather(apt.icao);
    return { airport: { name: apt.name, iata: apt.iata }, weather: weather ?? null };
  },
});
