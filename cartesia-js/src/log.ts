/**
 * Call logging — one aligned, colored line per event, Bun-style.
 *
 *   0.0s ● call            +16505551234 -> +15550001234
 *   2.1s › caller          "any flights from Seattle to SF?"
 *   2.9s ⚙ search_flights  {"from":"Seattle","to":"San Francisco"}
 *   4.0s   └ result        {"flights":[{"flightNo":"AS 528","fromUsd":248,...}]}
 *   4.2s ✦ agent           "Air Cartesia flight 528 at 8:53, from $248 — shall I book it?"
 *
 * Colors respect NO_COLOR and non-TTY output (plain text in pipes/CI).
 */

const useColor = process.stdout.isTTY === true && !process.env.NO_COLOR;

const paint = (code: string) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
export const dim = paint("2");
export const cyan = paint("36");
export const green = paint("32");
export const yellow = paint("33");
export const red = paint("31");

const startedAt = performance.now();

function stamp(): string {
  const s = (performance.now() - startedAt) / 1000;
  return dim(`${s >= 100 ? s.toFixed(0) : s.toFixed(1)}s`.padStart(6));
}

function row(glyph: string, label: string, detail: string): void {
  console.log(`${stamp()} ${glyph} ${label.padEnd(16)} ${detail}`);
}

const clip = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** One logger per call keeps multi-call output attributable. */
export const callLog = {
  call: (from: string, to: string) => row(dim("●"), dim("call"), dim(`${from} -> ${to}`)),
  callEnded: (callId: string) => row(dim("●"), dim("call ended"), dim(callId)),
  caller: (text: string) => row(cyan("›"), cyan("caller"), `"${text}"`),
  agent: (text: string, interruptible = true) =>
    row(green("✦"), green("agent"), `"${text}"${interruptible ? "" : dim(" (uninterruptible)")}`),
  dtmf: (button: string) => row(cyan("#"), cyan("keypad"), button),
  tool: (name: string, args: unknown) => row(yellow("⚙"), yellow(name), dim(clip(JSON.stringify(args)))),
  toolResult: (result: string) => row(" ", dim("└ result"), dim(clip(result))),
  endCall: (reason: string) => row(red("■"), red("hang up"), dim(reason)),
  transfer: (number: string) => row(yellow("⇄"), yellow("transfer"), number),
  info: (label: string, detail = "") => row(dim("·"), dim(label), dim(detail)),
  error: (detail: string) => row(red("✗"), red("error"), detail),
};
