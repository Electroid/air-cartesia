/**
 * Reservation store — bun:sqlite (https://bun.com/docs/api/sqlite), zero deps.
 *
 * Reservations are linked to the caller's phone number (caller ID from the
 * Line start message), which is what makes "what do you have on file for me?"
 * work across calls. All queries are parameterized.
 */

import { Database } from "bun:sqlite";

const db = new Database(new URL("../../reservations.db", import.meta.url).pathname);
db.run(`
  CREATE TABLE IF NOT EXISTS reservations (
    confirmation TEXT PRIMARY KEY,
    passenger    TEXT NOT NULL,
    phone        TEXT,
    flight_no    TEXT NOT NULL,
    route        TEXT NOT NULL,
    notes        TEXT,
    status       TEXT DEFAULT 'active',
    created_at   TEXT DEFAULT (datetime('now'))
  )
`);

export interface Reservation {
  confirmation: string;
  passenger: string;
  phone: string | null;
  flight_no: string;
  route: string;
  notes: string | null;
  status: string;
}

const LETTERS = "ACDEFHJKLMNPRTUWXY34679"; // no ambiguous characters

export function createReservation(r: {
  passenger: string;
  phone: string | null;
  flightNo: string;
  route: string;
  notes?: string;
}): Reservation {
  // Retry on the (1-in-148M) chance of a code collision.
  for (let attempt = 0; attempt < 3; attempt++) {
    let code = "";
    for (let i = 0; i < 6; i++) code += LETTERS[Math.floor(Math.random() * LETTERS.length)];
    try {
      db.run(
        `INSERT INTO reservations (confirmation, passenger, phone, flight_no, route, notes) VALUES (?, ?, ?, ?, ?, ?)`,
        [code, r.passenger, r.phone, r.flightNo, r.route, r.notes ?? null],
      );
      return findByCode(code)!;
    } catch (err) {
      if (attempt === 2) throw err;
    }
  }
  throw new Error("unreachable");
}

export function findByCode(code: string): Reservation | null {
  // Callers spell codes with spaces/dashes ("R 4 K-P H E") — strip everything
  // that isn't alphanumeric before matching.
  const normalized = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return db
    .query<Reservation, [string]>(`SELECT * FROM reservations WHERE confirmation = ?`)
    .get(normalized);
}

export function findByPhone(phone: string): Reservation[] {
  return db
    .query<Reservation, [string]>(`SELECT * FROM reservations WHERE phone = ? AND status = 'active' ORDER BY created_at DESC`)
    .all(phone);
}

export function cancel(code: string): boolean {
  const r = findByCode(code);
  if (!r || r.status !== "active") return false;
  db.run(`UPDATE reservations SET status = 'cancelled' WHERE confirmation = ?`, [r.confirmation]);
  return true;
}
