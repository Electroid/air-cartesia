#!/usr/bin/env bun
/**
 * Air Cartesia's evaluation metrics — LLM-as-judge, run by Cartesia against
 * every call transcript automatically once attached to the agent.
 *
 *   bun run setup:metrics        (idempotent: creates, attaches, prunes old)
 *
 * API (docs.cartesia.ai/line/evaluations/metrics):
 *   POST   /agents/metrics                        create a definition
 *   POST   /agents/{agent_id}/metrics/{metric_id} attach to the agent
 *   DELETE /agents/{agent_id}/metrics/{metric_id} detach
 *   GET    /agents/metrics/results                per-call results
 *                                                 (CLI: `cartesia metric-results ls`)
 */

import { ensureAgent, flagValue, green, dim, red } from "cartesia-js/cli";

const METRICS: Array<{ name: string; display_name: string; prompt: string }> = [
  {
    name: "csat",
    display_name: "CSAT (1-5)",
    prompt:
      "Rate the caller's likely satisfaction with this call as a number from 1 to 5. " +
      "Consider: did they accomplish what they called for, did the agent understand them the first time, " +
      "were responses concise and natural, was there frustration or repetition? " +
      "5 = delighted, accomplished goal effortlessly; 3 = goal met with friction; 1 = failed or frustrated.",
  },
  {
    name: "off_topic",
    display_name: "Off-topic",
    prompt:
      "Did the conversation drift away from airline business (flights, bookings, reservations, travel policies, weather at airports)? " +
      "Answer as a boolean: true if the agent engaged with off-topic requests (jokes, general chit-chat beyond a greeting, " +
      "questions unrelated to travel) instead of steering back to travel; false if the call stayed on-topic.",
  },
  {
    name: "flights_booked",
    display_name: "Flights booked",
    prompt:
      "How many NEW flight bookings were completed during this call (a confirmation code was issued for a new reservation)? " +
      "Answer as a number: 0 if none, 1 for a single booking, 2+ if multiple flights were booked. " +
      "Lookups, cancellations, and abandoned searches count as 0.",
  },
  {
    name: "hallucination",
    display_name: "Hallucinated a fact",
    prompt:
      "Did the agent state a concrete fact — a flight number, departure or arrival time, price, seat count, on-time figure, " +
      "cabin or fare, or a policy — that was NOT supported by a tool result earlier in the same conversation? " +
      "Look at the tool calls and their results: every specific the agent speaks must trace to one. " +
      "Answer as a boolean: true if it asserted any concrete detail it had not looked up (i.e. it made it up); " +
      "false if every specific claim was backed by a tool result. Filler like 'let me check' is not a hallucination.",
  },
];

const API = "https://api.cartesia.ai";
const headers = {
  Authorization: `Bearer ${process.env.CARTESIA_API_KEY}`,
  "Cartesia-Version": "2026-03-01",
  "content-type": "application/json",
};
if (!process.env.CARTESIA_API_KEY) {
  console.error(`${red("✗")} CARTESIA_API_KEY not set.`);
  process.exit(1);
}

const agentName = flagValue(process.argv.slice(2), "--agent-name") ?? process.env.CARTESIA_AGENT_NAME ?? "air-cartesia";
const agent = await ensureAgent(agentName);

const list = (await (await fetch(`${API}/agents/metrics/`, { headers })).json()) as {
  data?: Array<{ id: string; name: string }>;
};
const existing = new Map((list.data ?? []).map((m) => [m.name, m.id]));

for (const metric of METRICS) {
  let id = existing.get(metric.name);
  if (!id) {
    const res = await fetch(`${API}/agents/metrics`, { method: "POST", headers, body: JSON.stringify(metric) });
    if (!res.ok) {
      console.error(`${red("✗")} create ${metric.name}: HTTP ${res.status} ${await res.text()}`);
      continue;
    }
    id = ((await res.json()) as { id: string }).id;
    console.log(`${green("✓")} created  ${metric.name.padEnd(16)} ${dim(id)}`);
  } else {
    console.log(`${dim("·")} exists   ${metric.name.padEnd(16)} ${dim(id)}`);
  }
  const attach = await fetch(`${API}/agents/${agent.id}/metrics/${id}`, { method: "POST", headers });
  console.log(
    attach.ok || attach.status === 409
      ? `${green("✓")} attached ${metric.name.padEnd(16)} ${dim("-> " + agent.name)}`
      : `${red("✗")} attach ${metric.name}: HTTP ${attach.status}`,
  );
}

console.log(`\nEvery call is judged on: ${METRICS.map((m) => m.name).join(" · ")}
  cartesia metric-results ls --agent-id ${agent.id}
  ${dim("or the dashboard: play.cartesia.ai → " + agent.name + " → metrics")}`);
