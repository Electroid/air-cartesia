/**
 * Small shared helpers for the data layer — one place for the boring bits so
 * the tools and data sources stay short.
 */

/** Today as YYYY-MM-DD (UTC). */
export const todayISO = (): string => new Date().toISOString().slice(0, 10);

/** A YYYY-MM-DD argument if it looks valid, else today. */
export const dateOrToday = (v: unknown): string =>
  /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : todayISO();

/** Shift a YYYY-MM-DD date by `n` days. */
export function addDays(dateISO: string, n: number): string {
  const d = new Date(`${dateISO}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Normalize a flight number / code for keying: "AS 725" and "as725" → "AS725". */
export const normFlightNo = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Fetch JSON with a timeout, cached in-memory by URL for `ttlMs`. Null on any failure. */
const jsonCache = new Map<string, { at: number; value: unknown }>();
export async function cachedJson<T>(url: string, ttlMs = 5 * 60_000, init?: RequestInit): Promise<T | null> {
  const hit = jsonCache.get(url);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: "follow", ...init });
    if (!res.ok) return null;
    const value = (await res.json()) as T;
    jsonCache.set(url, { at: Date.now(), value });
    return value;
  } catch {
    return null;
  }
}

/** The first top-level JSON array in an LLM response (models like to add prose). */
export function firstJsonArray<T>(text: string): T[] {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  try {
    return JSON.parse(text.slice(start, end + 1)) as T[];
  } catch {
    return [];
  }
}
