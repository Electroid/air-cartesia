/**
 * Reservation tools — book, look up, cancel.
 *
 * Tools receive the call context as the second argument: `ctx.from` is the
 * caller's phone number, which links bookings to callers and makes
 * "what do you have on file for me?" work with no prompt engineering.
 *
 * There is deliberately no "rebook" tool — the model chains
 * cancel_reservation + search_flights + book_flight on its own.
 */

import { tool } from "cartesia-js";
import * as db from "../data/db.ts";

export const bookFlight = tool({
  name: "book_flight",
  description: "Book a flight from the search results. Needs the flight number and the passenger's full name.",
  parameters: {
    type: "object",
    properties: {
      flight_no: { type: "string", description: "Flight number from the search results, e.g. 'AS 725'" },
      route: { type: "string", description: "Route, e.g. 'San Francisco to New York'" },
      passenger_name: { type: "string", description: "Passenger's full name" },
      notes: { type: "string", description: "Optional preferences: seat, meal, wheelchair, cabin, etc." },
    },
    required: ["flight_no", "route", "passenger_name"],
  },
  execute: (args, ctx) => {
    const r = db.createReservation({
      passenger: String(args.passenger_name),
      phone: ctx.from !== "unknown" ? ctx.from : null,
      flightNo: String(args.flight_no),
      route: String(args.route),
      notes: args.notes ? String(args.notes) : undefined,
    });
    return {
      result: {
        booked: true,
        confirmation: r.confirmation,
        linkedToCallerPhone: r.phone != null,
        hint: "Read the confirmation code letter by letter, then repeat it once.",
      },
      // Custom metric — shows up in the dashboard and `cartesia metric-results ls`.
      emit: [{ type: "log_metric", name: "booking_completed", value: 1 }],
    };
  },
});

export const myReservations = tool({
  name: "my_reservations",
  description:
    "Look up reservations — by confirmation code, or automatically by the caller's phone number if they don't have a code.",
  parameters: {
    type: "object",
    properties: {
      confirmation: { type: "string", description: "6-character confirmation code (optional)" },
    },
  },
  execute: (args, ctx) => {
    const code = String(args.confirmation ?? "").trim();
    if (code) {
      const r = db.findByCode(code);
      return r ?? { error: "not_found", code };
    }
    if (ctx.from === "unknown") {
      return { error: "no_caller_id", hint: "Ask for their confirmation code." };
    }
    return { phone: ctx.from, reservations: db.findByPhone(ctx.from) };
  },
});

export const cancelReservation = tool({
  name: "cancel_reservation",
  description:
    "Cancel an active reservation by confirmation code. Confirm with the caller first. To change flights: cancel, then book the new one.",
  parameters: {
    type: "object",
    properties: {
      confirmation: { type: "string", description: "6-character confirmation code" },
    },
    required: ["confirmation"],
  },
  execute: (args) => {
    const code = String(args.confirmation ?? "");
    return db.cancel(code)
      ? { cancelled: true, confirmation: code.toUpperCase() }
      : { error: "not_found_or_inactive", code: code.toUpperCase() };
  },
});
