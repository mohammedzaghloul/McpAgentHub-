/**
 * tools.mjs — which agent tools are actually installed on this machine.
 *
 * Nothing here guesses from a list: every tool is looked up on PATH. The watcher
 * config is only ever pointed at a tool that resolves, so a machine without
 * Codex never gets a Codex command written into it.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

/** Tools that can run a task in the background, with the non-interactive form. */
export const RUNNERS = {
  opencode: {
    id: "opencode",
    label: "OpenCode",
    bin: "opencode",
    command: "opencode",
    // The permission flag moved between releases, so the real one is read from the
    // installed CLI's own help at startup (opencodeRunFlags) instead of being assumed.
    args: ["run", "--auto", "{prompt}"]
  },
  claude: {
    id: "claude",
    label: "Claude Code",
    bin: "claude",
    command: "claude",
    args: ["-p", "--permission-mode", "bypassPermissions", "{prompt}"]
  },
  codex: {
    id: "codex",
    label: "Codex CLI",
    bin: "codex",
    command: "codex",
    args: ["exec", "--sandbox", "workspace-write", "{prompt}"]
  }
};

export function antigravityApiAvailable() {
  return Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN);
}

export function which(command) {
  if (!command) return null;
  if (path.isAbsolute(command) || command.includes("/") || command.includes("\\")) {
    return fs.existsSync(command) ? command : null;
  }
  const probe = spawnSync(process.platform === "win32" ? "where" : "which", [command], {
    encoding: "utf8",
    windowsHide: true
  });
  if (probe.status !== 0) return null;
  const matches = String(probe.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!matches.length) return null;
  if (process.platform === "win32") {
    const winBin = matches.find((m) => /\.(exe|cmd|bat|com)$/i.test(m));
    if (winBin) return winBin;
  }
  return matches[0];
}

export function commandInstalled(command) {
  return Boolean(which(command));
}

/**
 * Spawn through the platform's own shell rules, so an npm-installed `opencode.cmd`
 * shim runs exactly like it does when a person types the command. A .cmd/.bat file
 * is not a real executable on Windows: CreateProcess refuses it, and only cmd.exe
 * can start it. Everything here goes through the same path so a probe and a real
 * run can never disagree.
 */
function quoteWinArg(arg) {
  const s = String(arg);
  if (!s || /[\s"&|<>^()%!]/.test(s)) {
    return '"' + s.replace(/(\\*)"/g, "$1$1\\\"").replace(/(\\+)$/, "$1$1") + '"';
  }
  return s;
}

export function spawnTool(command, args, opts) {
  if (process.platform !== "win32") return spawn(command, args, opts);
  const resolved = which(command) || command;
  if (/\.exe$/i.test(resolved)) return spawn(resolved, args, opts);
  const cmdLine = '"' + [resolved, ...args].map(quoteWinArg).join(" ") + '"';
  return spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", cmdLine], {
    ...opts,
    windowsVerbatimArguments: true
  });
}

export function probeTool(command, args, options = {}) {
  const opts = { encoding: "utf8", timeout: options.timeout || 20000, windowsHide: true, cwd: options.cwd };
  if (process.platform !== "win32") return spawnSync(command, args, opts);
  const resolved = which(command) || command;
  if (/\.exe$/i.test(resolved)) return spawnSync(resolved, args, opts);
  const cmdLine = '"' + [resolved, ...args].map(quoteWinArg).join(" ") + '"';
  return spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", cmdLine], {
    ...opts,
    windowsVerbatimArguments: true
  });
}

let opencodeFlagsCache = null;

/**
 * What the installed OpenCode actually accepts for `run`, read from its own help.
 * A release without --auto would otherwise reject every run in under a second and
 * park every task, which looks exactly like "the watcher never starts anything".
 */
export function opencodeRunFlags(forceRefresh = false) {
  if (opencodeFlagsCache && !forceRefresh) return opencodeFlagsCache;
  const bin = which("opencode");
  if (!bin) {
    opencodeFlagsCache = { found: false, permissionFlag: null, args: ["run", "{prompt}"], help: "opencode is not on PATH" };
    return opencodeFlagsCache;
  }
  const probe = probeTool("opencode", ["run", "--help"], { timeout: 30000 });
  const text = String(probe.stdout || "") + "\n" + String(probe.stderr || "");
  const candidates = ["--auto", "--dangerously-skip-permissions", "--yolo"];
  const permissionFlag = candidates.find((flag) => text.includes(flag)) || null;
  const args = permissionFlag ? ["run", permissionFlag, "{prompt}"] : ["run", "{prompt}"];
  opencodeFlagsCache = {
    found: true,
    bin,
    helpOk: probe.status === 0,
    permissionFlag,
    args,
    help: text.trim().slice(0, 4000)
  };
  return opencodeFlagsCache;
}

/** The argument template to write into the config and to spawn with. */
export function runnerArgs(toolId) {
  if (toolId === "opencode") return opencodeRunFlags().args.slice();
  const tool = RUNNERS[toolId];
  return tool ? tool.args.slice() : null;
}

function vscodeUserDirs() {
  const dirs = [];
  if (process.platform === "win32" && process.env.APPDATA) {
    dirs.push(path.join(process.env.APPDATA, "Code", "User"));
  } else if (process.platform === "darwin") {
    dirs.push(path.join(os.homedir(), "Library", "Application Support", "Code", "User"));
  } else {
    dirs.push(path.join(os.homedir(), ".config", "Code", "User"));
  }
  return dirs;
}

function copilotExtension() {
  const extDir = path.join(os.homedir(), ".vscode", "extensions");
  try {
    if (fs.readdirSync(extDir).some((name) => name.toLowerCase().startsWith("github.copilot"))) return true;
  } catch { /* ignore */ }
  for (const userDir of vscodeUserDirs()) {
    const gs = path.join(userDir, "globalStorage");
    try {
      if (fs.readdirSync(gs).some((name) => name.toLowerCase().startsWith("github.copilot"))) return true;
    } catch { /* ignore */ }
  }
  const copilotHome = path.join(os.homedir(), ".copilot");
  return fs.existsSync(path.join(copilotHome, "config.json")) || fs.existsSync(path.join(copilotHome, "ide"));
}

function localAppExe(...parts) {
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA) return null;
  const p = path.join(process.env.LOCALAPPDATA, "Programs", ...parts);
  return fs.existsSync(p) ? p : null;
}

function freebuffExe() {
  return localAppExe("@codebufffreebuff-desktop", "Freebuff.exe");
}

function antigravityExe() {
  return which("antigravity") || which("agy") || localAppExe("Antigravity", "Antigravity.exe");
}

function devinExe() {
  return localAppExe("Windsurf", "Devin.exe") || localAppExe("Devin", "Devin.exe");
}

export function vscodeExe() {
  return localAppExe("Microsoft VS Code", "Code.exe") || which("code");
}

function antigravityInstalled() {
  return Boolean(antigravityExe() || fs.existsSync(path.join(os.homedir(), ".gemini", "config")));
}

const CLIENTS = [
  {
    id: "freebuff",
    label: "Freebuff",
    defaultRole: "Frontend",
    detect: () => {
      const exe = freebuffExe();
      const mcp = fs.existsSync(path.join(os.homedir(), ".agents", "mcp.json"));
      return { installed: Boolean(exe || mcp), where: exe || path.join(os.homedir(), ".agents", "mcp.json"), launchPath: exe };
    }
  },
  {
    id: "antigravity",
    label: "Antigravity",
    defaultRole: "Design & Planning",
    detect: () => {
      const exe = antigravityExe();
      return { installed: antigravityInstalled(), where: exe || path.join(os.homedir(), ".gemini", "config"), launchPath: exe };
    }
  },
  {
    id: "copilot",
    label: "VS Code Copilot",
    defaultRole: "Testing",
    detect: () => {
      const code = which("code");
      const exe = vscodeExe();
      return { installed: Boolean(code) && copilotExtension(), where: code, launchPath: exe };
    }
  },
  {
    id: "devin",
    label: "Devin",
    defaultRole: "Hard Bug",
    detect: () => {
      const exe = devinExe();
      const dir = process.platform === "win32" && process.env.APPDATA
        ? path.join(process.env.APPDATA, "Devin")
        : path.join(os.homedir(), ".devin");
      return { installed: Boolean(exe || fs.existsSync(dir)), where: exe || dir, launchPath: exe };
    }
  },
  {
    id: "zed",
    label: "Zed",
    defaultRole: "Code",
    detect: () => ({ installed: Boolean(which("zed")), where: which("zed"), launchPath: which("zed") })
  }
];

let cachedTools = null;
let cachedToolsAt = 0;

export function detectTools(forceRefresh = false) {
  if (forceRefresh || !cachedTools || Date.now() - cachedToolsAt >= 30000) {
    const out = [];
    for (const tool of Object.values(RUNNERS)) {
      const found = which(tool.bin);
      const hasCodexApp = tool.id === "codex" && fs.existsSync(path.join(os.homedir(), ".codex", "config.toml"));
      const launchPath = tool.id === "opencode" ? (localAppExe("ai.opencode.desktop", "OpenCode.exe") || found) : found;
      out.push({
        id: tool.id,
        label: tool.label,
        installed: Boolean(found || hasCodexApp),
        canRun: Boolean(found),
        canDispatch: Boolean(found),
        where: found || (hasCodexApp ? path.join(os.homedir(), ".codex", "config.toml") : null),
        launchPath: launchPath || null,
        defaultRole: tool.id === "codex" ? "Code" : tool.id === "claude" ? "Code & Review" : "Frontend"
      });
    }
    for (const tool of CLIENTS) {
      const info = tool.detect();
      out.push({
        id: tool.id,
        label: tool.label,
        installed: Boolean(info.installed),
        canRun: false,
        canDispatch: tool.id === "copilot" && Boolean(info.launchPath),
        where: info.installed ? (info.where || null) : null,
        launchPath: info.installed ? (info.launchPath || null) : null,
        defaultRole: tool.defaultRole || null
      });
    }
    cachedTools = out;
    cachedToolsAt = Date.now();
  }
  const agyLive = antigravityApiAvailable();
  return cachedTools.map((t) => t.id === "antigravity"
    ? { ...t, canRun: agyLive, canDispatch: agyLive }
    : t);
}

/** True when the watcher can execute (or dispatch) this task automatically. */
export function canWatcherRunAssignee(assignedAgent, task = null) {
  const id = String(assignedAgent || "").trim().toLowerCase();
  if (!id || id === "auto" || id === "coder") return true;
  if (id === "antigravity" && antigravityApiAvailable()) return true;
  if (id === "copilot" && Boolean(vscodeExe())) return true;
  const runner = RUNNERS[id];
  if (runner && which(runner.bin)) return true;
  if (task && task.auto_fallback && task.fallback_agent) {
    return canWatcherRunAssignee(task.fallback_agent, null);
  }
  return false;
}

let cachedModels = null;
let cachedModelsAt = 0;

function readOpencodeConfigModels() {
  const dir = path.join(os.homedir(), ".config", "opencode");
  const out = [];
  for (const name of ["opencode.json", "opencode.jsonc"]) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) continue;
    try {
      const raw = fs.readFileSync(file, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1")
        .replace(/,(\s*[}\]])/g, "$1");
      const cfg = JSON.parse(raw);
      if (cfg.model && typeof cfg.model === "string") out.push(cfg.model);
      if (cfg.provider && typeof cfg.provider === "object") {
        for (const [pid, pval] of Object.entries(cfg.provider)) {
          if (pval && pval.models && typeof pval.models === "object") {
            for (const mid of Object.keys(pval.models)) out.push(pid + "/" + mid);
          }
        }
      }
    } catch { /* ignore invalid user config */ }
  }
  return out;
}

function parseAndSortModels(stdout) {
  const seen = new Set();
  const add = (m) => {
    const s = String(m || "").trim();
    if (s && s.includes("/") && !seen.has(s)) seen.add(s);
  };
  for (const line of String(stdout || "").split(/\r?\n/)) add(line);
  for (const m of readOpencodeConfigModels()) add(m);
  const all = Array.from(seen);
  all.sort((a, b) => {
    const aFree = a.startsWith("opencode/") && a.endsWith("-free") ? 0 : a.startsWith("opencode/") ? 1 : 2;
    const bFree = b.startsWith("opencode/") && b.endsWith("-free") ? 0 : b.startsWith("opencode/") ? 1 : 2;
    return aFree - bFree || a.localeCompare(b);
  });
  cachedModels = all;
  cachedModelsAt = Date.now();
  return all;
}

/** Non-blocking variant for the dashboard server so the HTTP event loop never stalls. */
export function listOpencodeModelsAsync(forceRefresh = false) {
  if (!which("opencode")) return Promise.resolve([]);
  if (!forceRefresh && cachedModels && Date.now() - cachedModelsAt < 300000) return Promise.resolve(cachedModels);
  return new Promise((resolve) => {
    const child = spawn(process.platform === "win32" ? "cmd.exe" : "opencode",
      process.platform === "win32" ? ["/d", "/c", "opencode models"] : ["models"],
      { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    let out = "";
    let done = false;
    const finish = (text) => {
      if (done) return;
      done = true;
      clearTimeout(tm);
      resolve(parseAndSortModels(text));
    };
    const tm = setTimeout(() => { try { child.kill(); } catch {} finish(""); }, 10000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => { out += d; });
    child.on("error", () => finish(""));
    child.on("close", (code) => finish(code === 0 ? out : ""));
  });
}

/** Models reported by `opencode models`, cached for 5 minutes. Free opencode/* models come first. */
export function listOpencodeModels(forceRefresh = false) {
  if (!which("opencode")) return [];
  if (!forceRefresh && cachedModels && Date.now() - cachedModelsAt < 300000) return cachedModels;
  const probe = spawnSync(process.platform === "win32" ? "cmd.exe" : "opencode",
    process.platform === "win32" ? ["/d", "/c", "opencode models"] : ["models"],
    { encoding: "utf8", windowsHide: true, timeout: 10000 });
  return parseAndSortModels(probe.status === 0 ? probe.stdout : "");
}

export function pickFreeOpencodeModel(exclude = []) {
  const skip = new Set(exclude.filter(Boolean));
  const preferred = [
    "opencode/deepseek-v4.1-flash-free",
    "opencode/mimo-v2.6-flash-free",
    "opencode/big-pickle"
  ];
  const models = listOpencodeModels();
  for (const p of preferred) {
    if (!skip.has(p) && models.includes(p)) return p;
  }
  return models.find((m) => !skip.has(m) && m.startsWith("opencode/")) || null;
}

export function runnerIds() {
  return Object.keys(RUNNERS);
}

/** First runner that is on PATH, preferring the one already in the config. */
export function firstRunnable(preferred) {
  const order = runnerIds();
  if (preferred && RUNNERS[preferred] && which(RUNNERS[preferred].bin)) return RUNNERS[preferred];
  for (const id of order) {
    const tool = RUNNERS[id];
    if (which(tool.bin)) return tool;
  }
  return null;
}

/**
 * Point coder/review at an installed runner. Returns the changes it made;
 * an empty list means the config was already usable.
 */
export function repairConfig(file, options = {}) {
  if (!file || !fs.existsSync(file)) return { changed: false, changes: [], reason: "no config file" };
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return { changed: false, changes: [], reason: "config is not valid JSON" };
  }
  const changes = [];
  for (const role of ["coder", "review"]) {
    const entry = cfg[role];
    const known = entry && entry.command ? toolOfEntry(entry) : null;
    if (entry && entry.command && commandInstalled(entry.command)) {
      // Same tool, but its flags moved on (an older opencode call has no --auto, so it
      // stops to ask for permission in a run nobody answers). Preserve any chosen model.
      if (known && known !== "custom" && JSON.stringify(entry.args || []) !== JSON.stringify(runnerArgs(known))) {
        cfg[role] = entryFor(known, entry.model);
        changes.push(role + ": args updated for " + known);
      }
      continue;
    }
    const pick = firstRunnable(options.preferred);
    if (!pick) continue;
    if (entry && entry.command) {
      changes.push(role + ": " + entry.command + " (not installed) -> " + pick.command);
    } else {
      changes.push(role + ": (unset) -> " + pick.command);
    }
    cfg[role] = entryFor(pick.id, pick.id === "opencode" ? pickFreeOpencodeModel() : undefined);
  }
  if (changes.length) fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
  return { changed: changes.length > 0, changes };
}

/** Shape written into watcher.config.json for one role. */
export function entryFor(toolId, model) {
  const tool = RUNNERS[toolId];
  if (!tool) return null;
  const out = { command: tool.command, args: runnerArgs(toolId) || tool.args.slice() };
  if (model) out.model = String(model);
  return out;
}

/** Expand {prompt} and inject -m <model> for opencode when a model is configured. */
export function buildRunnerArgs(entry, promptText) {
  const template = (entry && Array.isArray(entry.args) ? entry.args : []).slice();
  const hasModelFlag = template.includes("-m") || template.includes("--model");
  const withModel = [];
  for (const token of template) {
    if (token === "{prompt}") {
      if (entry && entry.model && toolOfEntry(entry) === "opencode" && !hasModelFlag) {
        withModel.push("-m", String(entry.model));
      }
      withModel.push(promptText);
    } else {
      withModel.push(token);
    }
  }
  if (!template.includes("{prompt}")) {
    if (entry && entry.model && toolOfEntry(entry) === "opencode" && !hasModelFlag) {
      withModel.push("-m", String(entry.model));
    }
    withModel.push(promptText);
  }
  return withModel;
}

/** Which runner a config entry uses, or "custom". */
export function toolOfEntry(entry) {
  if (!entry || !entry.command) return "custom";
  for (const tool of Object.values(RUNNERS)) {
    if (path.basename(String(entry.command)).toLowerCase().startsWith(tool.bin)) return tool.id;
  }
  return "custom";
}
