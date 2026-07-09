/**
 * Airport resolution backed by the OurAirports public-domain dataset
 * (https://ourairports.com/data/, mirrored at davidmegginson.github.io).
 *
 * Downloaded at first boot (cached on disk for 24h), indexed in memory —
 * ~3,300 scheduled-service airports. Resolves whatever a caller says
 * ("SFO", "KSFO", "San Francisco") to one airport. No keys, no hardcoding.
 */

export interface Airport {
  icao: string;
  iata: string;
  name: string;
  city: string;
  country: string;
  lat: number;
  lon: number;
  large: boolean;
}

const DATA_URL = "https://davidmegginson.github.io/ourairports-data/airports.csv";
const CACHE = new URL("../../.cache/airports.csv", import.meta.url).pathname;

let AIRPORTS: Airport[] | null = null;

/** Minimal CSV row parser (handles quoted fields with commas). */
function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

export async function loadAirports(): Promise<Airport[]> {
  if (AIRPORTS) return AIRPORTS;

  let csv: string | null = null;
  const cached = Bun.file(CACHE);
  if (await cached.exists()) {
    const ageMs = Date.now() - (await cached.stat()).mtime.getTime();
    if (ageMs < 24 * 3600 * 1000) csv = await cached.text();
  }
  if (!csv) {
    const res = await fetch(DATA_URL, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`OurAirports fetch failed: ${res.status}`);
    csv = await res.text();
    await Bun.write(CACHE, csv);
  }

  const lines = csv.split("\n");
  const header = parseCsvLine(lines[0] ?? "");
  const col = (name: string) => header.indexOf(name);
  const [cType, cName, cLat, cLon, cCountry, cCity, cSched, cIcao, cIata, cIdent] = [
    col("type"), col("name"), col("latitude_deg"), col("longitude_deg"),
    col("iso_country"), col("municipality"), col("scheduled_service"),
    col("icao_code"), col("iata_code"), col("ident"),
  ];

  const list: Airport[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const f = parseCsvLine(line);
    const field = (idx: number) => f[idx] ?? "";
    const type = field(cType);
    if (type !== "large_airport" && type !== "medium_airport") continue;
    if (field(cSched) !== "yes") continue;
    const iata = field(cIata).trim();
    if (!iata) continue; // voice callers name IATA-served airports
    const name = field(cName);
    list.push({
      icao: (field(cIcao) || field(cIdent)).trim(),
      iata,
      name,
      city: field(cCity) || name,
      country: field(cCountry),
      lat: Number(field(cLat)),
      lon: Number(field(cLon)),
      large: type === "large_airport",
    });
  }
  AIRPORTS = list;
  console.log(`[airports] indexed ${list.length} scheduled-service airports`);
  return list;
}

/** Resolve whatever the caller said — IATA, ICAO, city, or airport name. The
 * agent passes a real city or code (it knows "SF" → San Francisco); we just
 * match it, and refuse ambiguous scraps rather than guessing a wrong airport. */
export async function resolveAirport(query: string): Promise<Airport | null> {
  const airports = await loadAirports();
  const q = fold(query);
  if (!q) return null;

  if (q.length === 3) {
    const byIata = airports.find((a) => a.iata === q);
    if (byIata) return byIata;
  }
  if (q.length === 4) {
    const byIcao = airports.find((a) => a.icao === q);
    if (byIcao) return byIcao;
  }
  // Below 4 chars, fuzzy city/name matching is too loose (it matches obscure
  // airports over real hubs — "SF" → Sfax) — a genuine code was handled above.
  if (q.length < 4) return null;

  const scored = airports
    .map((a) => {
      const city = fold(a.city);
      const name = fold(a.name);
      let score = 0;
      if (city === q) score = 100;
      else if (city.startsWith(q) || q.startsWith(city)) score = 80;
      else if (city.includes(q) || q.includes(city)) score = 60;
      else if (name.includes(q)) score = 40;
      if (score) score += a.large ? 25 : 0; // strongly prefer hubs over regional fields
      return { a, score };
    })
    .filter((s) => s.score > 0)
    .sort((x, y) => y.score - x.score);
  return scored[0]?.a ?? null;
}

/** The `n` closest other scheduled airports within `maxMiles` — metro alternates
 * (OAK/SJC for SFO, BUR/LGB for LAX). Used to pre-warm nearby-airport searches. */
export function nearbyAirports(apt: Airport, n = 2, maxMiles = 90): Airport[] {
  if (!AIRPORTS) return [];
  const rad = Math.PI / 180;
  return AIRPORTS
    .filter((a) => a.large && a.iata !== apt.iata) // real hubs, not GA fields
    .map((a) => {
      const dLat = a.lat - apt.lat;
      const dLon = (a.lon - apt.lon) * Math.cos(((a.lat + apt.lat) / 2) * rad);
      return { a, mi: Math.sqrt(dLat * dLat + dLon * dLon) * 69 };
    })
    .filter((x) => x.mi <= maxMiles)
    .sort((x, y) => x.mi - y.mi)
    .slice(0, n)
    .map((x) => x.a);
}

/** Uppercase + strip diacritics, so "Zurich" matches "Zürich". */
function fold(s: string): string {
  return s.trim().toUpperCase().normalize("NFD").replace(/\p{M}/gu, "");
}
