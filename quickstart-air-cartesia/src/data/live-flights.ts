/**
 * Live flight tracking + weather. Zero-key public APIs:
 *
 *  adsbdb      https://www.adsbdb.com — callsign → airline, route, ICAO callsign
 *  adsb.lol    https://api.adsb.lol/docs — live aircraft position by callsign
 *  NOAA METAR  https://aviationweather.gov/data/api/ — airport weather
 *
 * Responses are cached with a timeout; failures degrade to a friendly null.
 */

import { cachedJson, normFlightNo } from "../utils.ts";

/** Live METAR weather at an airport (NOAA aviationweather.gov, no key). */
export async function airportWeather(icao: string): Promise<string | null> {
  const data = await cachedJson<Array<{ fltCat?: string; temp?: number; wspd?: number }>>(
    `https://aviationweather.gov/api/data/metar?ids=${icao}&format=json`,
  );
  const m = data?.[0];
  if (!m) return null;
  const bits = [
    m.fltCat === "VFR" ? "clear flying weather" : m.fltCat ? `${m.fltCat} conditions` : null,
    typeof m.temp === "number" ? `${Math.round(m.temp)} degrees Celsius` : null,
    typeof m.wspd === "number" ? `wind ${m.wspd} knots` : null,
  ].filter(Boolean);
  return bits.length ? bits.join(", ") : null;
}

export interface FlightPosition {
  airline: string | null;
  flightNo: string;
  originCity: string | null;
  destCity: string | null;
  altitudeFt: number | null;
  speedKts: number | null;
  milesToDest: number | null;
}

/** Where is this flight right now? (adsbdb route + adsb.lol live position). */
export async function whereIsFlight(raw: string): Promise<FlightPosition | null> {
  const cs = normFlightNo(raw);
  const data = await cachedJson<{
    response: {
      flightroute?: {
        callsign: string;
        /** ICAO form (e.g. "UAL523") — what aircraft actually broadcast. */
        callsign_icao?: string;
        callsign_iata?: string;
        airline?: { name: string };
        origin?: { municipality: string };
        destination?: { municipality: string; latitude: number; longitude: number };
      };
    } | string;
  }>(`https://api.adsbdb.com/v0/callsign/${cs}`, 6 * 3600_000);
  const fr = typeof data?.response === "object" ? data.response.flightroute : undefined;
  if (!fr) return null;

  // Position lookup must use the ICAO callsign: adsbdb echoes whatever form we
  // queried in `callsign` ("AS523"), but adsb.lol only matches the broadcast
  // form ("ASA523").
  const live = await cachedJson<{ ac?: Array<{ lat: number; lon: number; alt_baro?: number | string; gs?: number }> }>(
    `https://api.adsb.lol/v2/callsign/${fr.callsign_icao ?? fr.callsign}`,
    30_000,
  );
  const ac = live?.ac?.[0];
  let milesToDest: number | null = null;
  if (ac && fr.destination) {
    const R = 3959; // miles
    const dLat = ((fr.destination.latitude - ac.lat) * Math.PI) / 180;
    const dLon = ((fr.destination.longitude - ac.lon) * Math.PI) / 180;
    const s =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((ac.lat * Math.PI) / 180) * Math.cos((fr.destination.latitude * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
    milesToDest = Math.round(R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s)));
  }
  return {
    airline: fr.airline?.name ?? null,
    flightNo: fr.callsign_iata ?? fr.callsign,
    originCity: fr.origin?.municipality ?? null,
    destCity: fr.destination?.municipality ?? null,
    altitudeFt: typeof ac?.alt_baro === "number" ? ac.alt_baro : null,
    speedKts: ac?.gs ? Math.round(ac.gs) : null,
    milesToDest,
  };
}
