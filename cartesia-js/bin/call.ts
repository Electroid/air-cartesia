#!/usr/bin/env bun
/**
 * cartesia-js call — ring a real phone with your local agent, one command.
 *
 *   bun run call -- +16505551234
 *
 * What happens:
 *   1. your agent starts locally (a child `bun run main.ts`)
 *   2. a Cloudflare quick tunnel exposes it (no account needed)
 *   3. `cartesia connect` points your Cartesia agent at the tunnel
 *   4. `cartesia call` dials the number — your phone rings
 *   5. the call streams live in this terminal (caller words, tool calls,
 *      agent replies) because the agent is running right here
 *
 * Ctrl-C hangs everything up and restores the managed deployment
 * (`cartesia disconnect`).
 *
 * Requires: cartesia CLI (authenticated) and cloudflared
 * (`brew install cloudflared`).
 */

import type { Subprocess } from "bun";
import { dim, ensureAgent, ensurePhone, flagValue, green, red, requireBinaries, step } from "./lib.ts";

// -- arguments ---------------------------------------------------------------

const args = process.argv.slice(2);
const number = args.find((a) => /^\+?[\d][\d\s().-]{6,}$/.test(a))?.replace(/[\s().-]/g, "");
const entry = args.find((a) => a.endsWith(".ts") || a.endsWith(".js")) ?? "main.ts";

if (!number) {
  console.error(`${red("✗")} no phone number.\n  Usage: bun run call -- +16505551234`);
  process.exit(1);
}
requireBinaries([
  ["cartesia", "curl -fsSL https://cartesia.sh | sh   (then: cartesia auth login <key>)"],
  ["cloudflared", "brew install cloudflared"],
]);

// Resolve the agent: explicit id, or find-or-create by name (+ phone number).
let agentId = flagValue(args, "--agent-id") ?? process.env.CARTESIA_AGENT_ID;
if (!agentId) {
  const name = flagValue(args, "--agent-name") ?? process.env.CARTESIA_AGENT_NAME;
  if (name) {
    const agent = await ensureAgent(name);
    await ensurePhone(agent); // outbound calls originate from the agent's number
    agentId = agent.id;
  }
}

// -- deployed mode: dial from the edge agent, no local run, no tunnel ---------------

if (args.includes("--deployed")) {
  if (!agentId) {
    console.error(`${red("✗")} --deployed needs --agent-name or --agent-id.`);
    process.exit(1);
  }
  step("dialing", `${green(number)} ${dim(`from the deployed agent …pick up!`)}`);
  const dial = Bun.spawnSync(["cartesia", "call", number, agentId], { stdout: "inherit", stderr: "inherit" });
  if (dial.exitCode === 0) {
    console.log(dim(`live transcript & tools: https://play.cartesia.ai/agents/${agentId} → calls`));
  }
  process.exit(dial.exitCode ?? 0);
}

// -- helpers ---------------------------------------------------------------------

const children: Subprocess[] = [];
let connected = false;

async function cleanup(code = 0): Promise<never> {
  console.log(`\n${dim("cleaning up…")}`);
  if (connected && agentId) {
    Bun.spawnSync(["cartesia", "disconnect", "--agent-id", agentId]);
    console.log(`${green("✓")} managed deployment restored (${dim("cartesia disconnect")})`);
  }
  for (const c of children) c.kill();
  process.exit(code);
}
process.on("SIGINT", () => void cleanup(0));
process.on("SIGTERM", () => void cleanup(0));

async function waitFor(url: string, timeoutMs: number, intervalMs = 500): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (res.ok) return true;
    } catch { /* not up yet */ }
    await Bun.sleep(intervalMs);
  }
  return false;
}

// -- 1 · start the agent locally ---------------------------------------------------

const port = 8000 + Math.floor(Math.random() * 800);
step("agent", `${entry} ${dim(`on :${port}`)}`);
const agent = Bun.spawn(["bun", "run", entry], {
  env: { ...process.env, PORT: String(port) },
  stdout: "inherit", // the agent's live call log IS the show
  stderr: "inherit",
});
children.push(agent);
if (!(await waitFor(`http://localhost:${port}/status`, 30_000))) {
  console.error(`${red("✗")} agent never became healthy on :${port}`);
  await cleanup(1);
}

// -- 2 · tunnel -----------------------------------------------------------------------

step("tunnel", dim("starting cloudflared quick tunnel…"));
const tunnel = Bun.spawn(
  ["cloudflared", "tunnel", "--url", `http://localhost:${port}`, "--no-autoupdate"],
  // stdout ignored + stderr drained below: an unread pipe fills up and blocks
  // cloudflared entirely (the tunnel registers but never routes).
  { stdout: "ignore", stderr: "pipe" },
);
children.push(tunnel);

const tunnelUrl = await (async () => {
  const stderr = tunnel.stderr as ReadableStream<Uint8Array>;
  const decoder = new TextDecoder();
  const reader = stderr.getReader();
  let buffer = "";
  let url: string | null = null;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value);
    const m = buffer.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m) {
      url = m[0];
      break;
    }
  }
  // Keep draining stderr forever — cloudflared blocks (and the tunnel stalls)
  // if its pipe buffer fills up.
  void (async () => {
    while (true) {
      const { done } = await reader.read();
      if (done) return;
    }
  })();
  return url;
})();
if (!tunnelUrl) {
  console.error(`${red("✗")} tunnel never came up (cloudflared)`);
  await cleanup(1);
  throw 0; // unreachable
}
step("tunnel", tunnelUrl);
// The edge 530s for the first ~20-40s while the tunnel registers. Probe with
// curl: a fresh process per attempt sidesteps Bun's in-process DNS cache,
// which can pin the hostname's initial NXDOMAIN.
const tunnelReady = await (async () => {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const probe = Bun.spawnSync(["curl", "-s", "-o", "/dev/null", "-w", "%{http_code}", "-m", "6", `${tunnelUrl}/status`]);
    if (probe.stdout.toString().trim() === "200") return true;
    await Bun.sleep(4000);
  }
  return false;
})();
if (!tunnelReady) {
  console.error(`${red("✗")} tunnel is up but not routing yet — try again`);
  await cleanup(1);
}

// -- 3 · connect the Cartesia agent to the tunnel ----------------------------------------

if (!agentId) {
  console.error(`${red("✗")} no agent id. Pass --agent-id agent_xxx (or set CARTESIA_AGENT_ID).\n  Find yours:  cartesia agents ls`);
  await cleanup(1);
  throw 0;
}
const connect = Bun.spawnSync(["cartesia", "connect", "--agent-id", agentId, "--url", tunnelUrl]);
if (connect.exitCode !== 0) {
  console.error(`${red("✗")} cartesia connect failed:\n${connect.stderr.toString()}`);
  await cleanup(1);
}
connected = true;
step("connect", `${agentId} ${dim("-> tunnel")}`);

// -- 4 · ring the phone --------------------------------------------------------------------

if (args.includes("--dry-run")) {
  step("dry run", dim(`skipping the dial — would run: cartesia call ${number} ${agentId}`));
  await cleanup(0);
}

step("dialing", `${green(number)} ${dim("…pick up!")}`);
const call = Bun.spawnSync(["cartesia", "call", number, agentId]);
if (call.exitCode !== 0) {
  console.error(`${red("✗")} cartesia call failed:\n${call.stderr.toString()}${call.stdout.toString()}`);
  await cleanup(1);
}

console.log(dim("─".repeat(64)));
console.log(dim("live call log (Ctrl-C to hang up and restore the managed deploy)"));
console.log(dim("─".repeat(64)));

// Keep running: the agent child streams the conversation until Ctrl-C.
await agent.exited;
await cleanup(0);
