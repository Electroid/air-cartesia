/**
 * Date & time — deterministic calendar math so the model never guesses a date.
 *
 * Two parts: the current date+time is injected into the system prompt
 * (describeNow), and the date_time tool resolves anything non-trivial ("next
 * Friday", "the 15th", "in three weeks", what weekday a date is) in real JS
 * instead of the model doing arithmetic in its head. Reference timezone is US
 * Pacific — flight times themselves carry their own local offset.
 */

import { tool } from "cartesia-js";

const TZ = "America/Los_Angeles";
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Current YYYY-MM-DD in the reference timezone. */
function todayISO(): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(new Date()).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}

// Anchor each calendar date at noon UTC — far from any date boundary, so adding
// whole days and reading the weekday is DST-proof.
const noon = (iso: string) => new Date(`${iso}T12:00:00Z`);
const weekdayOf = (iso: string) => WEEKDAYS[noon(iso).getUTCDay()]!;
function addDays(iso: string, n: number): string {
  const d = noon(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const daysBetween = (a: string, b: string) => Math.round((noon(b).getTime() - noon(a).getTime()) / 864e5);

/** Human current date + time for the prompt, e.g. "Thursday, July 9, 2026 at 3:42 PM Pacific". */
export function describeNow(): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, weekday: "long", month: "long", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit",
  }).format(new Date()) + " Pacific";
}

export const dateTime = tool({
  name: "date_time",
  description:
    "Resolve dates precisely instead of doing calendar math yourself. Returns the current date/time, and — given a relative expression — the exact YYYY-MM-DD. Use for 'tomorrow', 'next Friday', 'the 15th', 'in three weeks', or to check what weekday a date is.",
  parameters: {
    type: "object",
    properties: {
      days_from_today: { type: "number", description: "Resolve the date this many days out (1 = tomorrow, 7 = a week, -1 = yesterday)." },
      weekday: { type: "string", enum: WEEKDAYS.map((w) => w.toLowerCase()), description: "Resolve the coming named weekday." },
      weeks_ahead: { type: "number", description: "With weekday: 0 = the nearest upcoming ('this Friday'), 1 = the one after ('next Friday')." },
      date: { type: "string", description: "A YYYY-MM-DD date to describe (its weekday and how many days off it is)." },
    },
  },
  execute: (args) => {
    const today = todayISO();
    const now = { date: today, weekday: weekdayOf(today), full: describeNow() };
    let resolved: { date: string; weekday: string; daysFromToday: number } | undefined;

    if (typeof args.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.date)) {
      resolved = { date: args.date, weekday: weekdayOf(args.date), daysFromToday: daysBetween(today, args.date) };
    } else if (typeof args.weekday === "string") {
      const wd = args.weekday.toLowerCase();
      const target = WEEKDAYS.findIndex((w) => w.toLowerCase() === wd);
      if (target >= 0) {
        const delta = (target - noon(today).getUTCDay() + 7) % 7 + 7 * Math.max(0, Math.round(Number(args.weeks_ahead) || 0));
        const date = addDays(today, delta);
        resolved = { date, weekday: weekdayOf(date), daysFromToday: delta };
      }
    } else if (args.days_from_today != null && Number.isFinite(Number(args.days_from_today))) {
      const n = Math.round(Number(args.days_from_today));
      resolved = { date: addDays(today, n), weekday: weekdayOf(addDays(today, n)), daysFromToday: n };
    }

    return {
      now,
      ...(resolved ? { resolved } : {}),
      hint: resolved
        ? `Search ${resolved.date} (${resolved.weekday}). If it's ambiguous which week they meant, say the day back to confirm.`
        : "Current date/time. For a specific date pass days_from_today, weekday (+weeks_ahead), or date.",
    };
  },
});
