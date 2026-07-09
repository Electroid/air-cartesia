/**
 * Shared plumbing for the bin/ commands. CLI-first: mutations go through the
 * official `cartesia` CLI; reads use the REST API (clean JSON vs. table
 * scraping). Reference: docs.cartesia.ai/api-reference/agents.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
export const cyan = (s: string) => `\x1b[36m${s}\x1b[0m`;
export const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
export const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
export const step = (label: string, detail: string) =>
  console.log(`${cyan("◆")} ${label.padEnd(10)} ${detail}`);

export function flagValue(args: string[], name: string): string | undefined {
  const eq = args.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}

export function requireBinaries(bins: Array<[name: string, installHint: string]>): void {
  for (const [bin, hint] of bins) {
    if (!Bun.which(bin)) {
      console.error(`${red("✗")} ${bin} not found. Install it:\n  ${hint}`);
      process.exit(1);
    }
  }
}

// -- Cartesia REST reads --------------------------------------------------------

const API = "https://api.cartesia.ai";

function apiHeaders(): Record<string, string> {
  const key = process.env.CARTESIA_API_KEY;
  if (!key) {
    console.error(`${red("✗")} CARTESIA_API_KEY not set (the CLI's key store isn't readable from scripts — export it or put it in .env).`);
    process.exit(1);
  }
  return { Authorization: `Bearer ${key}`, "Cartesia-Version": "2026-03-01" };
}

interface AgentSummary {
  id: string;
  name: string;
  deleted_at: string | null;
  phone_numbers?: Array<{ id: string; number: string }>;
}

export async function listAgents(): Promise<AgentSummary[]> {
  const res = await fetch(`${API}/agents/`, { headers: apiHeaders(), signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`GET /agents -> ${res.status}`);
  const { summaries = [] } = (await res.json()) as { summaries?: AgentSummary[] };
  return summaries.filter((a) => !a.deleted_at);
}

/** Find the agent by name, creating it via `cartesia init --new` if missing. */
export async function ensureAgent(name: string): Promise<AgentSummary> {
  const existing = (await listAgents()).find((a) => a.name === name);
  if (existing) return existing;

  step("agent", `creating ${green(name)} ${dim("(cartesia init --new)")}`);
  // init writes a cartesia.toml into its target dir — use a scratch dir so we
  // don't clutter the user's project.
  const scratch = await mkdtemp(join(tmpdir(), "cartesia-init-"));
  const init = Bun.spawnSync(["cartesia", "init", scratch, "--new", name]);
  await rm(scratch, { recursive: true, force: true });
  if (init.exitCode !== 0) {
    throw new Error(`cartesia init --new ${name} failed:\n${init.stderr.toString()}${init.stdout.toString()}`);
  }
  const created = (await listAgents()).find((a) => a.name === name);
  if (!created) throw new Error(`agent ${name} not found after creation`);
  return created;
}

/** Make sure the agent has a phone number; provision/assign through the CLI. */
export async function ensurePhone(agent: AgentSummary): Promise<string | null> {
  if (agent.phone_numbers?.length) return agent.phone_numbers[0]!.number;

  const res = await fetch(`${API}/agents/phone-numbers/`, { headers: apiHeaders(), signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`GET /agents/phone-numbers -> ${res.status}`);
  const { data = [] } = (await res.json()) as {
    data?: Array<{ id: string; number: string; agent_id?: string | null; agent?: { id?: string } | string | null }>;
  };

  const assignedToUs = data.find((n) => JSON.stringify(n).includes(agent.id));
  if (assignedToUs) return assignedToUs.number;

  let free = data.find((n) => !n.agent_id && !n.agent);
  if (!free) {
    step("phone", dim("provisioning a new number…"));
    const prov = Bun.spawnSync(["cartesia", "phone-numbers", "provision", "demo"]);
    if (prov.exitCode !== 0) {
      console.error(`${red("✗")} could not provision a phone number (plan limit?) — continuing without one.`);
      return null;
    }
    const after = await fetch(`${API}/agents/phone-numbers/`, { headers: apiHeaders() }).then((r) => r.json()) as { data?: typeof data };
    free = (after.data ?? []).find((n) => !n.agent_id && !n.agent);
  }
  if (!free) return null;

  const assign = Bun.spawnSync(["cartesia", "phone-numbers", "assign", free.id, "--agent-id", agent.id]);
  if (assign.exitCode !== 0) {
    console.error(`${red("✗")} phone assign failed:\n${assign.stderr.toString()}`);
    return null;
  }
  step("phone", `${green(free.number)} ${dim("-> " + agent.name)}`);
  return free.number;
}
