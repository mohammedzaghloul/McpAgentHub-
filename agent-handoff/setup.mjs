#!/usr/bin/env node
/**
 * setup.mjs — one-time install.
 *
 *   node setup.mjs --global     once per machine: MCP server + instructions registered
 *                               for the tools that are actually installed here
 *   node setup.mjs --project    optional: per-project config files for one repo
 *
 * --global copies the scripts to a fixed folder (C:\agent-queue on Windows,
 * ~/agent-queue elsewhere; override with --home <dir>), registers the MCP server
 * in each installed tool's user config, and writes the instruction file where that
 * tool reads global rules. A tool that is not installed is skipped and left alone,
 * so nothing ends up configured for something this machine cannot run.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { detectTools, entryFor, repairConfig, firstRunnable, pickFreeOpencodeModel } from "./tools.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ARGS = process.argv.slice(2);

function flagValue(name) {
  const i = ARGS.indexOf(name);
  return i === -1 ? null : ARGS[i + 1];
}

const posix = (p) => p.split(path.sep).join("/");

function backup(file) {
  if (!fs.existsSync(file)) return;
  fs.copyFileSync(file, file + ".bak");
}

function copyFile(from, to) {
  if (!fs.existsSync(from)) return false;
  if (path.resolve(from) === path.resolve(to)) return false;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  return true;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

// opencode accepts JSONC; read it without comments so its settings survive a merge.
function readJsonc(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  const raw = fs.readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
    .replace(/,(\s*[}\]])/g, "$1");
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

const INSTRUCTIONS_MARKER = "## Task queue (agent-queue)";

function instructionBody() {
  const file = path.join(HERE, "instructions", "queue.instructions.md");
  if (!fs.existsSync(file)) return "";
  return fs.readFileSync(file, "utf8");
}

/** Append our rules to a global AGENTS.md once, never overwrite what is there. */
function writeGlobalAgents(file) {
  const body = instructionBody();
  if (!body) return false;
  const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (existing.includes(INSTRUCTIONS_MARKER) || existing.includes("agent-queue")) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const glue = existing.trim() ? "\n\n" : "";
  fs.writeFileSync(file, existing.replace(/\s*$/, "") + glue + INSTRUCTIONS_MARKER + "\n\n" + body.replace(/^---[\s\S]*?---\s*/, "") + "\n");
  return true;
}

function installGlobal() {
  const home = path.resolve(
    flagValue("--home") ||
    (process.platform === "win32" ? "C:\\agent-queue" : path.join(os.homedir(), "agent-queue"))
  );
  fs.mkdirSync(home, { recursive: true });

  const copies = [
    ["mcp-server/server.mjs", "server.mjs"],
    ["dashboard.mjs", "dashboard.mjs"],
    ["watcher.mjs", "watcher.mjs"],
    ["start.mjs", "start.mjs"],
    ["tools.mjs", "tools.mjs"],
    ["set-tool.mjs", "set-tool.mjs"],
    ["setup.mjs", "setup.mjs"],
    ["start.bat", "start.bat"],
    ["install.bat", "install.bat"],
    ["watcher.config.example.json", "watcher.config.example.json"],
    ["instructions/queue.instructions.md", "instructions/queue.instructions.md"],
    ["PICK-A-TASK.md", "PICK-A-TASK.md"],
    ["AGENTS.md", "AGENTS.md"]
  ];
  for (const [from, to] of copies) copyFile(path.join(HERE, from), path.join(home, to));

  const tools = detectTools();
  const runner = firstRunnable();
  if (!runner) {
    console.log("! No tool on this machine can run a task in the background.");
    console.log("  Install OpenCode (or Codex CLI) and run this again; the dashboard will still start.");
  }

  const watcherConfig = path.join(home, "watcher.config.json");
  if (!fs.existsSync(watcherConfig)) {
    // A fresh install gets a tool that exists here, never a hard-coded Codex.
    let example = {};
    try {
      example = JSON.parse(fs.readFileSync(path.join(HERE, "watcher.config.example.json"), "utf8"));
    } catch { example = {}; }
    example.queueCli = "server.mjs";
    if (runner) {
      const model = runner.id === "opencode" ? pickFreeOpencodeModel() : undefined;
      example.coder = entryFor(runner.id, model);
      example.review = entryFor(runner.id, model);
    }
    fs.writeFileSync(watcherConfig, JSON.stringify(example, null, 2) + "\n");
  }
  const repaired = repairConfig(watcherConfig);
  if (repaired.changes.length) console.log("  watcher config repaired: " + repaired.changes.join("; "));

  const serverPath = path.join(home, "server.mjs");
  const registered = [];

  // VS Code Copilot — user-level MCP servers + instructions, so every project sees it.
  const copilot = tools.find((t) => t.id === "copilot");
  if (copilot && copilot.installed) {
    const copilotDir = path.join(os.homedir(), ".copilot");
    const mcpFile = path.join(copilotDir, "mcp-config.json");
    fs.mkdirSync(copilotDir, { recursive: true });
    if (fs.existsSync(mcpFile)) backup(mcpFile);
    const mcp = readJson(mcpFile, {});
    mcp.mcpServers = mcp.mcpServers || {};
    mcp.mcpServers["agent-queue"] = { type: "stdio", command: "node", args: [posix(serverPath)] };
    fs.writeFileSync(mcpFile, JSON.stringify(mcp, null, 2) + "\n");

    const vscodeUserDir = process.platform === "win32" && process.env.APPDATA
      ? path.join(process.env.APPDATA, "Code", "User")
      : process.platform === "darwin"
        ? path.join(os.homedir(), "Library", "Application Support", "Code", "User")
        : path.join(os.homedir(), ".config", "Code", "User");
    if (fs.existsSync(vscodeUserDir)) {
      const vscodeMcpFile = path.join(vscodeUserDir, "mcp.json");
      if (fs.existsSync(vscodeMcpFile)) backup(vscodeMcpFile);
      const vscodeMcp = readJsonc(vscodeMcpFile, {});
      vscodeMcp.servers = vscodeMcp.servers && typeof vscodeMcp.servers === "object" ? vscodeMcp.servers : {};
      vscodeMcp.servers["agent-queue"] = { type: "stdio", command: "node", args: [posix(serverPath)] };
      fs.writeFileSync(vscodeMcpFile, JSON.stringify(vscodeMcp, null, 2) + "\n");
      registered.push("VS Code User MCP: " + vscodeMcpFile);
    }

    const instrFile = path.join(copilotDir, "instructions", "queue.instructions.md");
    copyFile(path.join(HERE, "instructions", "queue.instructions.md"), instrFile);
    registered.push("VS Code Copilot: " + mcpFile);
    registered.push("  instructions: " + instrFile);
  } else {
    console.log("  skip VS Code Copilot: not installed");
  }

  // OpenCode — ~/.config/opencode/opencode.json (+ global AGENTS.md for the rules).
  const opencode = tools.find((t) => t.id === "opencode");
  if (opencode && opencode.installed) {
    const dir = path.join(os.homedir(), ".config", "opencode");
    const jsonFile = path.join(dir, "opencode.json");
    const jsoncFile = path.join(dir, "opencode.jsonc");
    const target = fs.existsSync(jsonFile) ? jsonFile : fs.existsSync(jsoncFile) ? jsoncFile : jsonFile;
    // Keep the user's model/provider settings: an older install dropped them by writing a
    // fresh opencode.json next to their opencode.jsonc. Missing top-level keys are taken
    // from whichever file the user had, then the MCP entry is added.
    const fromAlt = readJsonc(target === jsoncFile ? jsonFile : jsoncFile, {});
    const current = target === jsoncFile ? readJsonc(target, {}) : readJson(target, {});
    const merged = { ...fromAlt, ...current };
    merged.$schema = merged.$schema || "https://opencode.ai/config.json";
    // OpenCode reads `mcp` as a flat map of servers (the newer `mcp.servers` wrapper is
    // rejected by 1.18.x as an invalid server named "servers"). `enabled` is required.
    merged.mcp = merged.mcp && typeof merged.mcp === "object" ? merged.mcp : {};
    if (merged.mcp.servers && typeof merged.mcp.servers === "object") {
      for (const [name, value] of Object.entries(merged.mcp.servers)) {
        if (!merged.mcp[name]) merged.mcp[name] = value;
      }
      delete merged.mcp.servers;
    }
    merged.mcp["agent-queue"] = { type: "local", command: ["node", posix(serverPath)], enabled: true };
    if (fs.existsSync(target)) backup(target);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(target, JSON.stringify(merged, null, 2) + "\n");
    const agents = path.join(dir, "AGENTS.md");
    const wroteAgents = writeGlobalAgents(agents);
    registered.push("OpenCode: " + target);
    registered.push((wroteAgents ? "  instructions: " : "  instructions already present: ") + agents);
  } else {
    console.log("  skip OpenCode: not installed");
  }

  // Codex CLI — only when the CLI is really on PATH.
  const codex = tools.find((t) => t.id === "codex");
  if (codex && codex.installed) {
    const codexFile = path.join(os.homedir(), ".codex", "config.toml");
    fs.mkdirSync(path.dirname(codexFile), { recursive: true });
    let body = fs.existsSync(codexFile) ? fs.readFileSync(codexFile, "utf8") : "";
    if (!body.includes("mcp_servers.agent_queue")) {
      const block = "[mcp_servers.agent_queue]\ncommand = \"node\"\nargs = [\"" + posix(serverPath) + "\"]\nstartup_timeout_sec = 20\n";
      if (body) backup(codexFile);
      body = (body ? body.replace(/\s*$/, "\n\n") : "") + block;
      fs.writeFileSync(codexFile, body);
    }
    const wroteAgents = writeGlobalAgents(path.join(os.homedir(), ".codex", "AGENTS.md"));
    registered.push("Codex CLI: " + codexFile);
    registered.push((wroteAgents ? "  instructions: " : "  instructions already present: ") + path.join(os.homedir(), ".codex", "AGENTS.md"));
  } else {
    console.log("  skip Codex CLI: not installed");
  }

  // Antigravity — ~/.gemini/config/mcp_config.json if Antigravity is present.
  const agy = tools.find((t) => t.id === "antigravity");
  if (agy && agy.installed) {
    const agyDir = path.join(os.homedir(), ".gemini", "config");
    const agyMcpFile = path.join(agyDir, "mcp_config.json");
    fs.mkdirSync(agyDir, { recursive: true });
    if (fs.existsSync(agyMcpFile) && fs.statSync(agyMcpFile).size > 0) backup(agyMcpFile);
    const agyMcp = readJson(agyMcpFile, {});
    agyMcp.mcpServers = agyMcp.mcpServers && typeof agyMcp.mcpServers === "object" ? agyMcp.mcpServers : {};
    agyMcp.mcpServers["agent-queue"] = { command: "node", args: [posix(serverPath)] };
    fs.writeFileSync(agyMcpFile, JSON.stringify(agyMcp, null, 2) + "\n");
    registered.push("Antigravity: " + agyMcpFile);
  }

  // Devin IDE (Windsurf fork) — %APPDATA%/Devin/User/mcp.json + ~/.codeium/windsurf/mcp_config.json if present.
  const devin = tools.find((t) => t.id === "devin");
  if (devin && devin.installed && process.platform === "win32" && process.env.APPDATA) {
    const devinUser = path.join(process.env.APPDATA, "Devin", "User");
    if (fs.existsSync(devinUser)) {
      const devinMcpFile = path.join(devinUser, "mcp.json");
      if (fs.existsSync(devinMcpFile)) backup(devinMcpFile);
      const devinMcp = readJsonc(devinMcpFile, {});
      devinMcp.servers = devinMcp.servers && typeof devinMcp.servers === "object" ? devinMcp.servers : {};
      devinMcp.servers["agent-queue"] = { type: "stdio", command: "node", args: [posix(serverPath)] };
      fs.writeFileSync(devinMcpFile, JSON.stringify(devinMcp, null, 2) + "\n");
      registered.push("Devin: " + devinMcpFile);
    }
  }

  // Freebuff / Codebuff — one global file, read by every project on this machine.
  const freebuff = tools.find((t) => t.id === "freebuff");
  if (freebuff && freebuff.installed) {
    const agentsMcpFile = path.join(os.homedir(), ".agents", "mcp.json");
    fs.mkdirSync(path.dirname(agentsMcpFile), { recursive: true });
    if (fs.existsSync(agentsMcpFile)) backup(agentsMcpFile);
    const freebuffMcp = readJson(agentsMcpFile, {});
    freebuffMcp.mcpServers = freebuffMcp.mcpServers && typeof freebuffMcp.mcpServers === "object" ? freebuffMcp.mcpServers : {};
    freebuffMcp.mcpServers["agent-queue"] = { command: "node", args: [posix(serverPath)] };
    fs.writeFileSync(agentsMcpFile, JSON.stringify(freebuffMcp, null, 2) + "\n");
    registered.push("Freebuff: " + agentsMcpFile);
  } else {
    console.log("  skip Freebuff: not installed on this machine");
  }

  // Zed — context_servers inside settings.json. Zed settings are JSONC and often carry
  // comments, so a file we cannot parse as plain JSON gets the block inserted after its
  // opening brace instead of being rewritten without the user's comments.
  const zed = tools.find((t) => t.id === "zed");
  const zedDir = process.env.APPDATA
    ? path.join(process.env.APPDATA, "Zed")
    : path.join(os.homedir(), ".config", "zed");
  const zedFile = path.join(zedDir, "settings.json");
  if (zed && zed.installed) {
    const zedEntry = { command: "node", args: [posix(serverPath)], env: {} };
    fs.mkdirSync(zedDir, { recursive: true });
    if (!fs.existsSync(zedFile)) {
      fs.writeFileSync(zedFile, JSON.stringify({ context_servers: { "agent-queue": zedEntry } }, null, 2) + "\n");
      registered.push("Zed: " + zedFile);
    } else {
      backup(zedFile);
      const raw = fs.readFileSync(zedFile, "utf8");
      let plain = null;
      try { plain = JSON.parse(raw); } catch { plain = null; }
      if (plain && typeof plain === "object") {
        plain.context_servers = plain.context_servers && typeof plain.context_servers === "object" ? plain.context_servers : {};
        plain.context_servers["agent-queue"] = zedEntry;
        fs.writeFileSync(zedFile, JSON.stringify(plain, null, 2) + "\n");
        registered.push("Zed: " + zedFile);
      } else if (/"context_servers"/.test(raw)) {
        console.log("  Zed settings.json has comments and already sets context_servers; left it alone.");
        console.log("  Add by hand inside context_servers: \"agent-queue\": { \"command\": \"node\", \"args\": [\"" + posix(serverPath) + "\"] }");
      } else {
        const brace = raw.indexOf("{");
        const inserted = brace === -1
          ? JSON.stringify({ context_servers: { "agent-queue": zedEntry } }, null, 2) + "\n"
          : raw.slice(0, brace + 1) + "\n  \"context_servers\": " +
            JSON.stringify({ "agent-queue": zedEntry }, null, 2).split("\n").join("\n  ") + "," + raw.slice(brace + 1);
        fs.writeFileSync(zedFile, inserted);
        registered.push("Zed: " + zedFile + " (comments kept)");
      }
    }
  } else {
    console.log("  skip Zed: not installed on this machine");
  }

  // A rules file for the editors that read one, so an open agent pulls from the queue
  // before it starts anything. The same text is already in the server's own instructions;
  // this is the copy that survives a client that ignores them.
  const QUEUE_RULE = [
    "# Shared task queue",
    "",
    "This machine has a shared task queue behind the MCP server `agent-queue`; its tools start with `task_`.",
    "Before starting work, call `task_next` with your role and your tool name:",
    "",
    "- `task_next {\"role\":\"worker\"}` takes the next task to build.",
    "- `task_next {\"role\":\"verifier\"}` takes the next task to check.",
    "- `task_next {\"role\":\"deploy\"}` takes the next approved task to commit and ship.",
    "",
    "If it returns `task: null` the queue is empty for you: say so and stop, do not invent work.",
    "Finish with `task_submit_for_review`, `task_review` or `task_deploy`, depending on your role."
  ].join("\n");
  const ruleFiles = [];
  if (agy && agy.installed) ruleFiles.push(path.join(os.homedir(), ".gemini", "config", "AGENTS.md"));
  if (zed && zed.installed) ruleFiles.push(path.join(zedDir, "AGENTS.md"));
  for (const ruleFile of ruleFiles) {
    let body = "";
    try { body = fs.readFileSync(ruleFile, "utf8"); } catch { body = ""; }
    if (body.includes("agent-queue")) continue;
    fs.mkdirSync(path.dirname(ruleFile), { recursive: true });
    if (body) backup(ruleFile);
    fs.writeFileSync(ruleFile, (body ? body.replace(/\s*$/, "\n\n") : "") + QUEUE_RULE + "\n");
    registered.push("rules: " + ruleFile);
  }

  console.log("");
  console.log("pack copied to:   " + home);
  console.log("MCP server:       " + posix(serverPath));
  for (const line of registered) console.log(line);
  console.log("Watcher config:   " + watcherConfig);
  console.log("");
  console.log("Next: double-click \"" + path.join(home, "start.bat") + "\"");
  return home;
}

/** Names of the tools that can run a task, for the .bat and the summary. */
export function runnableLabels() {
  return detectTools().filter((t) => t.installed && t.canRun).map((t) => t.label);
}

function installProject() {
  const root = path.resolve(flagValue("--root") || HERE);
  const serverPath = path.join(root, "mcp-server", "server.mjs");
  if (!fs.existsSync(serverPath)) {
    console.error("server not found: " + serverPath);
    process.exit(1);
  }
  const jobs = [
    { template: "mcp.copilot.json", target: path.join(root, ".mcp.json"), value: serverPath, label: "VS Code Copilot - .mcp.json" },
    { template: "mcp.vscode-local.json", target: path.join(root, ".vscode", "mcp.json"), value: serverPath, label: "VS Code Local harness - .vscode/mcp.json" },
    { template: "mcp.freebuff.json", target: path.join(root, ".agents", "mcp.json"), value: serverPath, label: "Freebuff - .agents/mcp.json" },
    { template: "opencode.json", target: path.join(root, "opencode.json"), value: serverPath, label: "OpenCode - opencode.json" }
  ];
  const done = [];
  for (const job of jobs) {
    const body = fs.readFileSync(path.join(HERE, "templates", job.template), "utf8").split("__SERVER_PATH__").join(job.value);
    fs.mkdirSync(path.dirname(job.target), { recursive: true });
    if (fs.existsSync(job.target) && fs.readFileSync(job.target, "utf8") !== body) backup(job.target);
    fs.writeFileSync(job.target, body);
    done.push(job.label + "  ->  " + job.target);
  }
  if (ARGS.includes("--codex-prompts")) {
    const dir = path.join(os.homedir(), ".codex", "prompts");
    fs.mkdirSync(dir, { recursive: true });
    for (const name of ["coder.md", "reviewer.md"]) {
      const src = path.join(HERE, "codex-prompts", name);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(dir, name));
        done.push("Codex prompt -> " + path.join(dir, name));
      }
    }
  }
  console.log("project root: " + root);
  for (const line of done) console.log("  " + line);
}

function startNow() {
  const i = ARGS.indexOf("--start");
  if (i === -1) return;
  const target = ARGS[i + 1] && !ARGS[i + 1].startsWith("--") ? path.resolve(ARGS[i + 1]) : process.cwd();
  const home = path.resolve(
    flagValue("--home") ||
    (process.platform === "win32" ? "C:\\agent-queue" : path.join(os.homedir(), "agent-queue"))
  );
  console.log("");
  console.log("starting: " + path.join(home, "start.mjs") + " " + target);
  const child = spawn(process.execPath, [path.join(home, "start.mjs"), target], { stdio: "inherit", cwd: target });
  child.on("exit", (code) => process.exit(code || 0));
}

if (ARGS.includes("--global") || ARGS.includes("-g")) installGlobal();
else if (ARGS.includes("--project")) installProject();
startNow();
