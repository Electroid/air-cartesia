/**
 * Flight schedules — real future flights with real prices and seat availability,
 * no API key. A public airline search page server-renders its results into a
 * hydration payload in the HTML; a single GET with a browser User-Agent returns
 * it — no cookies, no login, no Cloudflare:
 *
 *   GET https://www.alaskaair.com/search/results?A=1&C=0&L=0&O={IATA}&D={IATA}&OD={YYYY-MM-DD}&RT=false
 *
 * We do almost no parsing. `trimRows()` walks the balanced `rows:[…]` array out
 * of the ~3MB document (purely structural — the only anchor is "rows:[") and
 * keeps the first few complete itineraries; a cheap, fast model (Claude Haiku)
 * turns that into tool-ready JSON. Two passes keep the voice call snappy:
 *   searchAlaska()  — lean list (number, times, stops, cheapest price + seats), ~4s
 *   flightDetail()  — the full fare ladder + on-time + aircraft for ONE flight,
 *                     only when the caller asks about it, ~4s
 * The one hardcoded value in the whole demo is that model id.
 *
 * Unofficial scrape of a public page — fragile by nature, and only covers routes
 * the source airline flies. Flight numbers come through real ("AS 725"); the
 * "Air Cartesia" branding is handled entirely in the prompt.
 */

import { chat, type ModelConfig } from "cartesia-js";
import { firstJsonArray } from "../utils.ts";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36";

// Cheap, fast extraction model (never the agent's brain — always Haiku).
const extractor = (): ModelConfig => ({
  provider: "anthropic",
  model: "claude-haiku-4-5-20251001",
  apiKey: process.env.ANTHROPIC_API_KEY,
});
const MAX_ROWS = 6;

/** Lean search result — what Skye reads back first. */
export interface Flight {
  flightNo: string;     // real, e.g. "AS 725"
  from: string;         // origin IATA
  to: string;           // destination IATA
  departLocal: string;  // ISO w/ offset
  arriveLocal: string;
  stops: number;
  connectAt: string | null; // connection airport IATA when stops > 0
  layover: string | null;   // e.g. "2h 10m"
  cheapestUsd: number | null;
  seatsMain: number | null; // seats left at the cheapest cabin (9 = "9 or more")
}

/** One purchasable fare on a flight. */
export interface Fare {
  name: string;         // "Saver", "Main", "Premium", "First", "Refundable Main", ...
  cabin: string;        // "Main" | "Premium" | "First"
  priceUsd: number;
  seatsLeft: number | null; // 9 means "9 or more"
  refundable: boolean;
  basicEconomy: boolean;    // Saver: no seat selection, no changes
}

/** On-demand detail for a single flight. */
export interface FlightDetail {
  flightNo: string;
  aircraft: string | null;
  amenities: string[];
  onTimePercent: number | null;
  cancelPercent: number | null;
  fares: Fare[];        // cheapest first
}

const cache = new Map<string, { at: number; region: string; flights: Flight[] }>();
const TTL = 10 * 60_000;

export function schedulesAvailable(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

/** Fetch the page and trim it to the itinerary region. "" if nothing hydrated. */
async function fetchRegion(origin: string, dest: string, dateISO: string): Promise<string> {
  const url = `https://www.alaskaair.com/search/results?A=1&C=0&L=0&O=${origin}&D=${dest}&OD=${dateISO}&RT=false`;
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(25_000) });
  if (!res.ok) throw new Error(`schedule search: HTTP ${res.status}`);
  return trimRows(await res.text(), MAX_ROWS);
}

export async function searchAlaska(origin: string, dest: string, dateISO: string): Promise<Flight[]> {
  const key = `${origin}-${dest}-${dateISO}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.flights;

  const region = await fetchRegion(origin, dest, dateISO);
  const flights = region ? await extractLean(region, dateISO) : [];
  cache.set(key, { at: Date.now(), region, flights });
  return flights;
}

/** The full ladder + on-time + aircraft for one flight — paid only when asked. */
export async function flightDetail(origin: string, dest: string, dateISO: string, flightNo: string): Promise<FlightDetail | null> {
  const key = `${origin}-${dest}-${dateISO}`;
  let hit = cache.get(key);
  if (!hit || Date.now() - hit.at >= TTL) {
    const region = await fetchRegion(origin, dest, dateISO);
    hit = { at: Date.now(), region, flights: hit?.flights ?? [] };
    cache.set(key, hit);
  }
  return hit.region ? extractDetail(hit.region, flightNo) : null;
}

// ---------------------------------------------------------------------------
// Generic HTML trim — balanced-bracket walk, no field/route-specific parsing
// ---------------------------------------------------------------------------

/** Pull the first `maxRows` complete `{…}` itineraries out of the `rows:[…]`
 * array by matching brackets (string-aware), re-wrapped as a JSON-ish array.
 * The only anchor is the structural "rows:[" — nothing route- or field-specific. */
function trimRows(html: string, maxRows: number): string {
  const anchor = html.indexOf("rows:[");
  if (anchor < 0) return "";
  const objs: string[] = [];
  const n = html.length;
  let i = anchor + "rows:[".length;
  while (objs.length < maxRows && i < n) {
    while (i < n && html[i] !== "{" && html[i] !== "]") i++; // next object, or array end
    if (i >= n || html[i] === "]") break;
    const start = i;
    let depth = 0, inStr = false, quote = "";
    for (; i < n; i++) {
      const c = html[i]!;
      if (inStr) {
        if (c === "\\") i++;            // skip the escaped char
        else if (c === quote) inStr = false;
      } else if (c === '"' || c === "'") { inStr = true; quote = c; }
      else if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") { if (--depth === 0) { i++; break; } }
    }
    objs.push(html.slice(start, i));
  }
  return objs.length ? `[${objs.join(",")}]` : "";
}

// ---------------------------------------------------------------------------
// Extraction passes
// ---------------------------------------------------------------------------

const SYSTEM =
  "You turn a raw airline search payload (a JavaScript object literal, not valid " +
  "JSON) into clean flight data. Return ONLY a JSON array — no prose, no code fences.";

async function extractLean(region: string, dateISO: string): Promise<Flight[]> {
  const prompt = `From the payload below (an array of itineraries), extract up to ${MAX_ROWS} departing on ${dateISO}, as a JSON array. Each object EXACTLY:
- flightNo: first segment carrierCode + " " + flightNumber, e.g. "AS 725"
- from: row.origin ; to: row.destination
- departLocal: first segment departureTime ; arriveLocal: last segment arrivalTime
- stops: (number of segments) - 1
- connectAt: if stops>0, first segment arrivalStation IATA, else null
- layover: if stops>0, first segment stopoverInformation (e.g. "2h 10m"), else null
- cheapestUsd: the smallest grandTotal across row.solutions, or null
- seatsMain: row.solutions.MAIN.seatsRemaining (or the cheapest present cabin's), a number or null
Return ONLY the JSON array. Nonstops before connections.

PAYLOAD:
${region}`;

  const { text } = await chat(extractor(), { system: SYSTEM, turns: [{ role: "user", content: prompt }], maxTokens: 900 });
  return firstJsonArray<Flight>(text)
    .filter((f) => f?.flightNo && f?.departLocal)
    .slice(0, MAX_ROWS);
}

async function extractDetail(region: string, flightNo: string): Promise<FlightDetail | null> {
  const prompt = `From the payload below, find the itinerary whose FIRST segment is flight ${flightNo} (carrierCode + flightNumber). Return a JSON array with exactly ONE object:
- flightNo: "${flightNo}"
- aircraft: first segment aircraft, shortened (e.g. "Boeing 737 MAX 9"), or null
- amenities: first segment amenities, simplified to short words like ["Wi-Fi","Power","Streaming"] ([] if none)
- onTimePercent: first segment performance[0].percentOnTime (number or null)
- cancelPercent: first segment performance[0].canceledPercentage (number or null)
- fares: an array, cheapest first, one object per row.solutions entry that has a grandTotal:
    { name, cabin, priceUsd, seatsLeft, refundable, basicEconomy }
  name is a friendly label (SAVER->"Saver", MAIN->"Main", PREMIUM->"Premium", FIRST->"First",
  REFUNDABLE_MAIN->"Refundable Main", etc.); cabin is "First" for FIRST, "Premium" for PREMIUM, else "Main";
  priceUsd is grandTotal; seatsLeft is that solution's seatsRemaining (9 means 9+);
  refundable is true only for REFUNDABLE_* keys; basicEconomy is true only for SAVER.
Return ONLY the JSON array (one object). If no such flight, return [].

PAYLOAD:
${region}`;

  const { text } = await chat(extractor(), { system: SYSTEM, turns: [{ role: "user", content: prompt }], maxTokens: 900 });
  const d = firstJsonArray<FlightDetail>(text)[0];
  if (!d) return null;
  return { ...d, amenities: Array.isArray(d.amenities) ? d.amenities : [], fares: Array.isArray(d.fares) ? d.fares : [] };
}
