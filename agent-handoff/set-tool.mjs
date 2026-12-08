#!/usr/bin/env node
/**
 * set-tool.mjs — make watcher.config.json point at a tool that exists here.
 *
 *   node set-tool.mjs            show what is installed
 *   node set-tool.mjs --auto     write the detected tool into coder/review
 *   node set-tool.mjs --tool opencode --role coder
 *
 * Only tools found on PATH are offered. If none is installed nothing is written.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectTools, entryFor, pickFreeOpencodeModel, repairConfig, RUNNERS } from "./tools.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ARGS = process.argv.slice(2);
const AUTO = ARGS.includes("--auto") || ARGS.includes("--write");
const QUIET = ARGS.includes("--quiet");
const flag = (name) => {
  const i = ARGS.indexOf(name);
  return i === -1 || i + 1 >= ARGS.length ? null : ARGS[i + 1];
};

const configFile = path.resolve(flag("--config") || path.join(HERE, "watcher.config.json"));

function say(line) {
  if (!QUIET) console.log(line);
}

const tools = detectTools();
say("installed tools:");
for (const tool of tools) {
  const state = tool.installed ? (tool.canRun ? "yes - can run tasks" : "yes - MCP client only") : "no";
  say("  " + tool.label.padEnd(18) + state + (tool.where ? "  (" + tool.where + ")" : ""));
}

const runnable = tools.filter((t) => t.installed && t.canRun);
if (!runnable.length) {
  console.error("no tool on this machine can run a task in the background.");
  console.error("install one (opencode is the easiest) and run this again.");
  process.exit(1);
}

const wanted = flag("--tool");
const role = flag("--role");
const chosen = wanted ? RUNNERS[wanted] : null;
if (wanted && !chosen) {
  console.error("unknown tool: " + wanted + " (choose: " + Object.keys(RUNNERS).join(", ") + ")");
  process.exit(1);
}
if (chosen && !tools.find((t) => t.id === chosen.id && t.installed)) {
  console.error(chosen.label + " is not installed; not writing it into the config.");
  process.exit(1);
}

if (!AUTO && !chosen) {
  const fixed = repairConfig(configFile);
  if (fixed.changes.length) say("\nconfig needs a fix (run with --auto): " + fixed.changes.join("; "));
  process.exit(0);
}

// --auto keeps whatever tool the config already uses and only repairs what is broken
// (a command that is not installed, stale flags). An explicit --tool rewrites the role.
if (AUTO && !chosen) {
  const fixed = repairConfig(configFile);
  if (fixed.changes.length) {
    say("\nconfig repaired: " + fixed.changes.join("; "));
    say("config: " + configFile);
  } else {
    const cfg = (() => { try { return JSON.parse(fs.readFileSync(configFile, "utf8")); } catch { return {}; } })();
    say("\nconfig is fine: coder = " + ((cfg.coder && cfg.coder.command) || "unset") + ", review = " + ((cfg.review && cfg.review.command) || "unset"));
  }
  process.exit(0);
}

const target = chosen ? chosen.id : runnable[0].id;
const modelFlag = flag("--model");
const defaultModel = target === "opencode" ? pickFreeOpencodeModel() : undefined;
const entry = entryFor(target, modelFlag || defaultModel);
if (role === "coder" || role === "review") {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(configFile, "utf8")); } catch { cfg = {}; }
  cfg[role] = entry;
  cfg.queueCli = cfg.queueCli || "server.mjs";
  fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2) + "\n");
  say("\n" + role + " -> " + entry.command + (entry.model ? " (" + entry.model + ")" : ""));
} else {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(configFile, "utf8")); } catch { cfg = {}; }
  cfg.coder = entry;
  cfg.review = entryFor(target, modelFlag || defaultModel);
  cfg.queueCli = cfg.queueCli || "server.mjs";
  fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2) + "\n");
  say("\ncoder and review -> " + entry.command + (entry.model ? " (" + entry.model + ")" : ""));
}
say("config: " + configFile);
