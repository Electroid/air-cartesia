#!/usr/bin/env bun
/**
 * cartesia-js deploy — ship a TypeScript Line agent to Cartesia's managed edge.
 *
 *   bun run deploy.ts main.ts --agent-name air-cartesia
 *
 * 1. finds (or creates) the agent by name and makes sure it has a phone number
 * 2. bundles your agent (`bun build --target bun`) into one agent.js
 * 3. stages it with the SDK's Python relay (Cartesia's builder currently
 *    accepts Python Line projects only — the relay forwards every conversation
 *    to your Bun agent over the same wire protocol; see ../deploy/relay.py)
 * 4. runs `cartesia deploy` and syncs ANTHROPIC_API_KEY to the agent's env
 *
 * Flags: --agent-name <name> | --agent-id <id> | --stage-only
 */

import { cp, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { dim, ensureAgent, ensurePhone, flagValue, green, listAgents, red, requireBinaries, step } from "./lib.ts";

const args = process.argv.slice(2);
const entry = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--agent")) ?? "main.ts";
const stageOnly = args.includes("--stage-only");

requireBinaries([["cartesia", "curl -fsSL https://cartesia.sh | sh   (then: cartesia auth login <key>)"]]);

// -- resolve the agent -----------------------------------------------------------

const agentId = flagValue(args, "--agent-id") ?? process.env.CARTESIA_AGENT_ID;
const agentName = flagValue(args, "--agent-name") ?? process.env.CARTESIA_AGENT_NAME;

let agent: { id: string; name: string } | null = null;
if (!stageOnly) {
  if (agentId) {
    agent = (await listAgents()).find((a) => a.id === agentId) ?? { id: agentId, name: agentId };
  } else if (agentName) {
    const found = await ensureAgent(agentName);
    agent = found;
    const number = await ensurePhone(found);
    if (number) step("phone", `${green(number)} ${dim("rings this agent")}`);
  } else {
    console.error(`${red("✗")} pass --agent-name <name> (created if missing) or --agent-id <id>.`);
    process.exit(1);
  }
  step("agent", `${agent.name} ${dim(agent.id)}`);
}

// -- bundle + stage ----------------------------------------------------------------

const sdkRoot = resolve(import.meta.dir, "..");
const stage = join(process.cwd(), ".cartesia-deploy");
await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });

const build = Bun.spawnSync(
  ["bun", "build", resolve(process.cwd(), entry), "--target", "bun", "--outfile", join(stage, "agent.js")],
  { stdout: "inherit", stderr: "inherit" },
);
if (build.exitCode !== 0) {
  console.error(`${red("✗")} bundle failed for ${entry}`);
  process.exit(1);
}
await cp(join(sdkRoot, "deploy", "relay.py"), join(stage, "main.py"));
await cp(join(sdkRoot, "deploy", "pyproject.toml"), join(stage, "pyproject.toml"));
await cp(join(sdkRoot, "deploy", "uv.lock"), join(stage, "uv.lock"));
await Bun.write(join(stage, "cartesia.toml"), "");
step("bundle", `${entry} ${dim("-> .cartesia-deploy/ (agent.js + Python relay)")}`);

if (stageOnly || !agent) {
  console.log(`\nDeploy it with:\n  cartesia deploy --agent-id <id> .cartesia-deploy/`);
  process.exit(0);
}

// -- deploy + env ------------------------------------------------------------------

const deploy = Bun.spawnSync(["cartesia", "deploy", "--agent-id", agent.id, stage], {
  stdout: "inherit",
  stderr: "inherit",
});
if (deploy.exitCode !== 0) {
  console.error(`${red("✗")} cartesia deploy failed (authenticated? \`cartesia auth status\`)`);
  process.exit(1);
}

// The deployed agent needs a model key; sync the local one if we have it.
// CARTESIA_AGENT_ID rides along so the knowledge_base tool can identify the
// agent even if the start message omits agent.id.
if (process.env.ANTHROPIC_API_KEY) {
  const vars = [`ANTHROPIC_API_KEY=${process.env.ANTHROPIC_API_KEY}`, `CARTESIA_AGENT_ID=${agent.id}`];
  const env = Bun.spawnSync(["cartesia", "env", "set", "--agent-id", agent.id, ...vars]);
  step("env", env.exitCode === 0 ? `ANTHROPIC_API_KEY, CARTESIA_AGENT_ID ${dim("synced to the agent")}` : red("env set failed"));
} else {
  console.log(`${dim("note:")} set the model key for the deployed agent:\n  cartesia env set --agent-id ${agent.id} ANTHROPIC_API_KEY=sk-ant-...`);
}

console.log(`\nNext:
  cartesia status                      ${dim("# wait for Ready (US/EU/APAC)")}
  bun run talk                         ${dim("# voice call from this terminal")}
  bun run call -- +1XXXXXXXXXX         ${dim("# ring a real phone")}
${dim("First call after a fresh deploy cold-starts ~20s (the relay fetches Bun once per container).")}`);
