#!/usr/bin/env bun
/**
 * Seed Air Cartesia's knowledge base — three policy documents the agent
 * answers from at call time (baggage, changes, pets).
 *
 *   bun run setup:kb        (idempotent: creates the folder + docs once,
 *                            attaches the folder to the agent)
 *
 * API (docs.cartesia.ai/line/knowledge-base):
 *   POST  /agents/folders               create a folder
 *   POST  /agents/documents/bulk        upload documents (auto-indexed)
 *   PATCH /agents/folders/{id}          attach to agents (replaces the set)
 */

import { dim, ensureAgent, flagValue, green, red } from "cartesia-js/cli";

const FOLDER_NAME = "air-cartesia-policies";
const DOCUMENTS = [
  {
    name: "baggage-policy",
    content:
      "Air Cartesia baggage policy: every passenger may bring one personal item and one carry-on free of charge. " +
      "Checked bags are 35 dollars for the first bag and 45 for the second, waived for window-seat bookings made by phone. " +
      "Maximum checked weight 50 pounds (23 kilograms). Musical instruments fly free if booked as notes on the reservation.",
  },
  {
    name: "change-policy",
    content:
      "Air Cartesia changes and cancellations: all reservations can be cancelled free of charge any time before departure by phone. " +
      "To change a flight, cancel the old reservation and book the new one; the confirmation code changes. No change fees, ever. " +
      "Refunds are not handled by phone agents and require a human specialist.",
  },
  {
    name: "pet-policy",
    content:
      "Air Cartesia pet policy: small cats and dogs under 20 pounds travel in the cabin for a flat 60 dollar fee, noted on the reservation. " +
      "Service animals fly free. No pets on flights longer than 6 hours. Pets must be mentioned when booking so a pet note is added to the reservation.",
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

// Find or create the folder.
const folders = (await (await fetch(`${API}/agents/folders`, { headers })).json()) as {
  data?: Array<{ id: string; name: string; documents?: unknown[] }>;
};
let folder = (folders.data ?? []).find((f) => f.name === FOLDER_NAME);
if (!folder) {
  const res = await fetch(`${API}/agents/folders`, { method: "POST", headers, body: JSON.stringify({ name: FOLDER_NAME }) });
  if (!res.ok) {
    console.error(`${red("✗")} create folder: HTTP ${res.status}`);
    process.exit(1);
  }
  folder = (await res.json()) as { id: string; name: string };
  console.log(`${green("✓")} folder   ${FOLDER_NAME} ${dim(folder.id)}`);

  const docs = await fetch(`${API}/agents/documents/bulk`, {
    method: "POST",
    headers,
    body: JSON.stringify({ documents: DOCUMENTS.map((d) => ({ ...d, folder_id: folder!.id })) }),
  });
  if (!docs.ok) {
    console.error(`${red("✗")} upload documents: HTTP ${docs.status}`);
    process.exit(1);
  }
  console.log(`${green("✓")} uploaded ${DOCUMENTS.length} policy documents ${dim("(auto-indexed)")}`);
} else {
  console.log(`${dim("·")} folder   ${FOLDER_NAME} already exists ${dim(folder.id)}`);
}

// Attach the folder to the agent (PATCH replaces the agent set for this folder).
const attach = await fetch(`${API}/agents/folders/${folder.id}`, {
  method: "PATCH",
  headers,
  body: JSON.stringify({ agents: [{ id: agent.id }] }),
});
console.log(
  attach.ok
    ? `${green("✓")} attached ${FOLDER_NAME} ${dim("-> " + agent.name)}`
    : `${red("✗")} attach failed: HTTP ${attach.status}`,
);
console.log(`\nTry it on a call: ${dim('"can I bring my dog?" · "what does a checked bag cost?"')}`);
