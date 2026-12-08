#!/usr/bin/env node
/**
 * watcher.mjs — runs the review round for you.
 *
 * Watches <repo>/.agent-queue/queue.json. When a task reaches `in_review` it runs the
 * configured review command with a ready-made prompt; when a review comes back
 * `changes_requested` it runs the coder command to fix the findings and hand the task
 * back. Every run has a timeout, every round has an attempt limit, and a task that
 * keeps failing is parked with a note instead of looping.
 *
 * An `open` task is picked up and built by the coder first; the handoff moves it to
 * `in_review`, the reviewer decides, and `changes_requested` sends it back. A config
 * that names a tool this machine does not have is repaired against PATH at startup.
 *
 *   node watcher.mjs              # watch until Ctrl+C
 *   node watcher.mjs --once       # one cycle, then exit
 *   node watcher.mjs --dry-run    # print the prompts, run nothing
 *
 * Needs watcher.config.json in the repo root. No dependencies. Node 18+.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { RUNNERS, antigravityApiAvailable, buildRunnerArgs, canWatcherRunAssignee, entryFor, opencodeRunFlags, pickFreeOpencodeModel, probeTool, repairConfig, runnerArgs, toolOfEntry, vscodeExe, which } from "./tools.mjs";

const ARGS = process.argv.slice(2);
const ONCE = ARGS.includes("--once");
const DRY = ARGS.includes("--dry-run");

function findRepoRoot(start) {
  let dir = path.resolve(start);
  for (let i = 0; i < 60; i += 1) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(start);
}

const REPO = findRepoRoot(process.cwd());
const QUEUE_DIR = process.env.AGENT_QUEUE_DIR
  ? path.resolve(process.env.AGENT_QUEUE_DIR)
  : path.join(REPO, ".agent-queue");
const QUEUE_FILE = path.join(QUEUE_DIR, "queue.json");
const STATE_FILE = path.join(QUEUE_DIR, "watcher-state.json");
const RUN_DIR = path.join(QUEUE_DIR, "watcher-runs");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_CANDIDATES = [
  (() => { const i = ARGS.indexOf("--config"); return i !== -1 && ARGS[i + 1] ? path.resolve(ARGS[i + 1]) : null; })(),
  path.join(REPO, "watcher.config.json"),
  path.join(HERE, "watcher.config.json"),
  process.env.AGENT_QUEUE_WATCHER_CONFIG ? path.resolve(process.env.AGENT_QUEUE_WATCHER_CONFIG) : null
].filter(Boolean);

// One-line diagnosis: what this machine can actually run, before a single task moves.
if (ARGS.includes("--check")) {
  runCheck();
  process.exit(0);
}
if (ARGS.includes("--unpark")) {
  unpark();
  process.exit(0);
}

function stamp() { return new Date().toISOString().slice(11, 19); }
function log(msg) { console.log("[" + stamp() + "] " + msg); }
function leaseHeld(iso) {
  if (!iso) return false;
  const at = Date.parse(iso);
  return Number.isFinite(at) && at > Date.now();
}

function readConfig() {
  const configFile = CONFIG_CANDIDATES.find((f) => fs.existsSync(f));
  if (!configFile) return null;
  const raw = JSON.parse(fs.readFileSync(configFile, "utf8"));
  const siblingServer = path.join(HERE, "server.mjs");
  let queueCli = raw.queueCli
    ? path.resolve(path.dirname(configFile), raw.queueCli)
    : process.env.AGENT_QUEUE_SERVER
      ? path.resolve(process.env.AGENT_QUEUE_SERVER)
      : siblingServer;
  // A config written by setup.mjs names "mcp-server/server.mjs", which only exists in the
  // original pack. After a global install server.mjs sits next to the config. Fall back to a
  // server.mjs we can actually find instead of handing the agent a path that does not exist.
  if (!fs.existsSync(queueCli)) {
    const fallbacks = [siblingServer, path.join(REPO, "mcp-server", "server.mjs"), path.join(REPO, "server.mjs")];
    const found = fallbacks.find((f) => fs.existsSync(f));
    if (found) {
      log("queue CLI " + queueCli + " not found; using " + found);
      queueCli = found;
    }
  }
  return {
    configFile,
    review: raw.review || null,
    coder: raw.coder || null,
    queueCli,
    timeoutSec: Number(raw.timeoutSec || 900),
    maxAttempts: Number(raw.maxAttempts || 3),
    pollMs: Number(raw.pollMs || 2000),
    cooldownSec: Number(raw.cooldownSec || 5)
  };
}

function readQueue() {
  try {
    const db = JSON.parse(fs.readFileSync(QUEUE_FILE, "utf8"));
    return { tasks: Array.isArray(db.tasks) ? db.tasks : [] };
  } catch {
    return { tasks: [] };
  }
}

let state = { attempts: {}, lastRunAt: {}, stopped: {}, dispatched: {}, active: null, lastEvent: null };
function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    state = {
      attempts: raw.attempts || {},
      lastRunAt: raw.lastRunAt || {},
      stopped: raw.stopped || {},
      dispatched: raw.dispatched || {},
      active: raw.active || null,
      lastEvent: raw.lastEvent || null
    };
  } catch { /* first run */ }
}
function saveState() {
  try {
    fs.mkdirSync(QUEUE_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n");
  } catch (err) {
    log("could not save watcher state: " + err.message);
  }
}

// One budget per round: a new handoff gets a new review budget, a new review gets a new coder budget.
function reviewKey(t) { return t.id + "#h" + ((t.handoffs || []).length); }
function coderKey(t) { return t.id + "#r" + ((t.reviews || []).length); }

function list(items) { return (items || []).length ? items.join("; ") : "none"; }

function reviewPrompt(task, cfg) {
  const h = (task.handoffs || [])[(task.handoffs || []).length - 1] || {};
  const verdictFile = path.join(QUEUE_DIR, "review-" + task.id + ".json");
  return [
    "You are the Reviewer for task " + task.id + " in " + REPO + ". You review code, you do not edit it.",
    "",
    "Task: " + task.title,
    task.description ? "Description: " + task.description : "",
    "",
    "Handoff from " + (h.from || "coder") + ":",
    "  summary: " + (h.summary || ""),
    "  files changed: " + list(h.files_changed),
    "  needs review: " + list(h.needs_review),
    "  how to verify: " + list(h.how_to_verify),
    "  known gaps: " + list(h.known_gaps),
    "",
    "1. Read the changed files and the code they touch.",
    "2. Run the verification commands when they are safe and fast. Anything you could not run goes in \"unverified\".",
    "3. Write your verdict as JSON to " + verdictFile + " in this shape:",
    "{\"id\":\"" + task.id + "\",\"reviewer\":\"reviewer\",\"verdict\":\"approved|changes_requested\",\"summary\":\"...\",\"findings\":[{\"file\":\"path\",\"line\":\"42\",\"severity\":\"blocker|major|minor\",\"problem\":\"...\",\"impact\":\"...\",\"fix\":\"...\"}],\"unverified\":[]}",
    "4. Record it with the queue:",
    "node \"" + cfg.queueCli + "\" call task_review @\"" + verdictFile + "\"",
    "",
    "If the agent-queue MCP tools are available to you, call task_review with the same content instead of step 4.",
    "Do not edit source files, do not ask questions, and stop once the verdict is recorded."
  ].filter(Boolean).join("\n");
}

function coderPrompt(task, cfg) {
  const review = (task.reviews || [])[(task.reviews || []).length - 1] || {};
  const handoffFile = path.join(QUEUE_DIR, "handoff-" + task.id + ".json");
  const findings = (review.findings || []).map((f, i) =>
    "  " + (i + 1) + ". " + (f.file || "?") + (f.line ? ":" + f.line : "") +
    " [" + (f.severity || "?") + "] " + (f.problem || "") +
    (f.impact ? " | impact: " + f.impact : "") +
    (f.fix ? " | suggested fix: " + f.fix : "")
  );
  return [
    "You are the Coder for task " + task.id + " in " + REPO + ". The review came back with changes requested.",
    "",
    "Task: " + task.title,
    task.description ? "Description: " + task.description : "",
    "",
    "Reviewer " + (review.reviewer || "reviewer") + " said: " + (review.summary || ""),
    "Findings:",
    findings.length ? findings.join("\n") : "  none listed",
    (review.unverified || []).length ? "Unverified: " + list(review.unverified) : "",
    "",
    "1. Fix the findings in the code. Keep the change scoped to this task.",
    "2. Run the tests or build that cover the change.",
    "3. Write the handoff as JSON to " + handoffFile + " in this shape:",
    "{\"id\":\"" + task.id + "\",\"agent\":\"coder\",\"summary\":\"what you changed\",\"files_changed\":[\"path\"],\"needs_review\":[\"what to check\"],\"how_to_verify\":[\"command\"],\"known_gaps\":[]}",
    "4. Record it with the queue:",
    "node \"" + cfg.queueCli + "\" call task_submit_for_review @\"" + handoffFile + "\"",
    "",
    "If the agent-queue MCP tools are available to you, call task_submit_for_review with the same content instead of step 4.",
    "Do not ask questions, and stop once the handoff is recorded."
  ].filter(Boolean).join("\n");
}

/** Fresh task from the dashboard: build it, then hand it to the reviewer. */
function coderBuildPrompt(task, cfg) {
  const handoffFile = path.join(QUEUE_DIR, "handoff-" + task.id + ".json");
  return [
    "You are the Coder for task " + task.id + " in " + REPO + ". Do the work now, on your own; nobody will answer questions.",
    "",
    "Task: " + task.title,
    task.description ? "Description: " + task.description : "",
    (task.files || []).length ? "Expected files: " + (task.files || []).join(", ") : "",
    "",
    "1. Read the code around the task before you change anything.",
    "2. Make the smallest change that satisfies the task. Do not touch unrelated files.",
    "3. Run the test or build that covers the change and report what it printed.",
    "4. Write the handoff as JSON to " + handoffFile + " in this shape:",
    "{\"id\":\"" + task.id + "\",\"agent\":\"coder\",\"summary\":\"what you changed\",\"files_changed\":[\"path\"],\"needs_review\":[\"what to check\"],\"how_to_verify\":[\"command\"],\"known_gaps\":[]}",
    "5. Record it with the queue:",
    "node \"" + cfg.queueCli + "\" call task_submit_for_review @\"" + handoffFile + "\"",
    "",
    "If the agent-queue MCP tools are available to you, call task_submit_for_review with the same content instead of step 5.",
    "Do not ask questions, and stop once the handoff is recorded."
  ].filter(Boolean).join("\n");
}

function quoteWinArg(arg) {
  const s = String(arg);
  if (!s || /[\s"&|<>^()%!]/.test(s)) {
    return '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
  }
  return s;
}

function spawnAgentProcess(command, args, opts) {
  if (process.platform !== "win32") {
    return spawn(command, args, opts);
  }
  const resolved = which(command) || command;
  if (/\.exe$/i.test(resolved)) {
    return spawn(resolved, args, opts);
  }
  const cmdLine = '"' + [resolved, ...args].map(quoteWinArg).join(" ") + '"';
  return spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", cmdLine], {
    ...opts,
    windowsVerbatimArguments: true
  });
}

function readLogTail(logFile, maxBytes = 8192) {
  try {
    const st = fs.statSync(logFile);
    const start = Math.max(0, st.size - maxBytes);
    const fd = fs.openSync(logFile, "r");
    try {
      const buf = Buffer.alloc(st.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      return buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

function isProviderBillingOrModelError(text) {
  return /billing verification failed|check your payment method|insufficient[_ ]balance|insufficient[_ ]quota|402 payment required|providerautherror|modelnotfounderror/i.test(text);
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === "win32") {
    try { spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true }); } catch { /* ignore */ }
  }
  try { child.kill("SIGTERM"); } catch { /* ignore */ }
  setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* ignore */ } }, 3000).unref();
}

function isTaskAborted(taskId) {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    if (raw && raw.stopped && raw.stopped[taskId]) return true;
  } catch { /* ignore */ }
  try {
    const db = JSON.parse(fs.readFileSync(QUEUE_FILE, "utf8"));
    if (Array.isArray(db.tasks) && !db.tasks.some((t) => t.id === taskId)) return true;
  } catch { /* ignore */ }
  return false;
}

function runAgent(kind, entry, prompt, cfg, taskId) {
  return new Promise((resolve) => {
    fs.mkdirSync(RUN_DIR, { recursive: true });
    const stamp = Date.now();
    // The prompt goes into a briefing file and the agent gets one short, quote-free
    // message. Passing the full prompt via command line fails on Windows cmd length/quoting.
    const briefing = path.join(RUN_DIR, kind + "-" + stamp + ".prompt.md");
    fs.writeFileSync(briefing, prompt);
    const rel = path.relative(REPO, briefing).split(path.sep).join("/");
    const message = "Read the briefing in " + rel + " and follow it exactly. Do not ask questions.";
    const args = buildRunnerArgs(
      toolOfEntry(entry) === "opencode" ? { ...entry, args: runnerArgs("opencode") || entry.args } : entry,
      message
    );
    const logFile = path.join(RUN_DIR, kind + "-" + stamp + ".log");
    const out = fs.createWriteStream(logFile);
    out.write("briefing: " + briefing + "\ncommand: " + entry.command + " " + args.join(" ") +
      "\n\n---- briefing ----\n" + prompt + "\n\n---- output ----\n");
    const child = spawnAgentProcess(entry.command, args, {
      cwd: entry.cwd ? path.resolve(REPO, entry.cwd) : REPO,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
      windowsHide: true
    });
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    // A command that is not installed fires "error" and then "close"; a timeout can also land
    // after the process is gone. Finish the log exactly once, or the stream throws
    // "write after end" and takes the whole watcher down with it.
    const finish = (line, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(abortWatch);
      try { out.write(line); } catch { /* stream already closed */ }
      try { out.end(); } catch { /* stream already closed */ }
      resolve(result);
    };
    const abortWatch = setInterval(() => {
      if (taskId && isTaskAborted(taskId)) {
        cancelled = true;
        killProcessTree(child);
      }
    }, 1500);
    abortWatch.unref();
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, cfg.timeoutSec * 1000);
    child.stdout.pipe(out, { end: false });
    child.stderr.pipe(out, { end: false });
    child.on("error", (err) => {
      finish("\nspawn error: " + err.message + "\n", { code: -1, timedOut, cancelled, logFile });
    });
    child.on("close", (code) => {
      const reason = cancelled ? " (cancelled by user)" : timedOut ? " (killed on timeout)" : "";
      finish("\n---- exit " + code + reason + " ----\n", { code, timedOut, cancelled, logFile });
    });
  });
}

async function callAntigravityService(method, body) {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !csrf) return { ok: false, error: "Antigravity LS environment unavailable" };
  try {
    const res = await fetch("http://" + addr + "/product.v1.ConversationService/" + method, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
        "x-antigravity-csrf-token": csrf
      },
      body: JSON.stringify(body || {})
    });
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { /* ignore */ }
    if (!res.ok) return { ok: false, status: res.status, error: data.message || text.slice(0, 200) };
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

function resolveCoderTarget(cfg, task, overrideToolId = null) {
  const id = String(overrideToolId || (task && task.assigned_agent) || "").trim().toLowerCase();
  if (!id || id === "auto" || id === "coder") {
    return cfg.coder ? { mode: "cli", toolId: toolOfEntry(cfg.coder), entry: cfg.coder } : null;
  }
  if (id === "antigravity") {
    if (antigravityApiAvailable()) return { mode: "antigravity", toolId: "antigravity" };
    if (!overrideToolId && task && task.auto_fallback && task.fallback_agent) {
      return resolveCoderTarget(cfg, task, task.fallback_agent);
    }
    return null;
  }
  if (id === "copilot") {
    if (vscodeExe()) return { mode: "copilot", toolId: "copilot" };
    if (!overrideToolId && task && task.auto_fallback && task.fallback_agent) {
      return resolveCoderTarget(cfg, task, task.fallback_agent);
    }
    return null;
  }
  if (RUNNERS[id] && which(RUNNERS[id].bin)) {
    const entry = (cfg.coder && toolOfEntry(cfg.coder) === id) ? cfg.coder : entryFor(id);
    return { mode: "cli", toolId: id, entry };
  }
  if (!overrideToolId && task && task.auto_fallback && task.fallback_agent) {
    return resolveCoderTarget(cfg, task, task.fallback_agent);
  }
  return null;
}

async function runAntigravityTask(kind, cfg, task, buildPrompt) {
  const key = coderKey(task);
  const counter = (state.attempts[key] || 0) + 1;
  state.attempts[key] = counter;
  state.lastRunAt[kind + ":" + key] = Date.now();
  const prompt = buildPrompt ? buildPrompt(task, cfg) : coderPrompt(task, cfg);
  fs.mkdirSync(RUN_DIR, { recursive: true });
  const stampNow = Date.now();
  const logFile = path.join(RUN_DIR, "antigravity-" + stampNow + ".log");
  fs.writeFileSync(logFile, "---- output ----\nDispatching " + task.id + " to Antigravity...\n");

  const created = await callAntigravityService("CreateConversation", {
    title: task.id + " · " + task.title,
    tags: ["agent-queue", task.id],
    prompt: [{ text: prompt }]
  });
  if (!created.ok || !created.data || !created.data.conversation) {
    const errMsg = (created && created.error) || "CreateConversation failed";
    fs.appendFileSync(logFile, "Antigravity error: " + errMsg + "\n");
    log("  antigravity dispatch failed for " + task.id + ": " + errMsg);
    if (task.auto_fallback && task.fallback_agent && canWatcherRunAssignee(task.fallback_agent)) {
      return runKind(kind, cfg, task, buildPrompt, [], task.fallback_agent);
    }
    if (task.status === "in_progress") {
      spawnSync("node", [cfg.queueCli, "call", "task_release", JSON.stringify({
        id: task.id, agent: task.lease_owner || "antigravity", note: "antigravity dispatch failed: " + errMsg
      })], { cwd: REPO, encoding: "utf8" });
    }
    state.stopped[task.id] = "تعذر إرسال المهمة لـ Antigravity: " + errMsg;
    state.active = null;
    saveState();
    return;
  }

  const convId = created.data.conversation.id;
  fs.appendFileSync(logFile, "Antigravity conversation started: " + convId + "\n");
  state.dispatched[key] = { tool: "antigravity", conversationId: convId, at: new Date().toISOString() };
  state.active = { taskId: task.id, kind, tool: "antigravity", model: "IDE", startedAt: new Date().toISOString() };
  state.lastEvent = "antigravity " + task.id + " -> " + convId.slice(0, 8);
  saveState();
  log("dispatched " + task.id + " to Antigravity conversation " + convId);

  const startedAt = Date.now();
  let lastBeat = Date.now();
  while (Date.now() - startedAt < cfg.timeoutSec * 1000) {
    await new Promise((r) => setTimeout(r, 3000));
    if (isTaskAborted(task.id)) {
      fs.appendFileSync(logFile, "Cancelled by user.\n");
      break;
    }
    const latest = readQueue().tasks.find((t) => t.id === task.id);
    if (!latest || (latest.status !== "in_progress" && latest.status !== "changes_requested")) {
      fs.appendFileSync(logFile, "Task status changed to " + (latest ? latest.status : "removed") + ".\n");
      break;
    }
    if (latest.status === "in_progress" && Date.now() - lastBeat >= 120000) {
      lastBeat = Date.now();
      spawnSync("node", [cfg.queueCli, "call", "task_heartbeat", JSON.stringify({
        id: task.id, agent: latest.lease_owner || "antigravity"
      })], { cwd: REPO, encoding: "utf8" });
    }
    if (Date.now() - startedAt > 8000) {
      const conv = await callAntigravityService("GetConversation", { conversationId: convId });
      const rs = conv.ok && conv.data && conv.data.state && conv.data.state.runState;
      if (rs && rs !== "RUN_STATE_RUNNING") {
        fs.appendFileSync(logFile, "Antigravity finished (" + rs + ").\n");
        break;
      }
    }
  }
  loadState();
  state.active = null;
  const after = readQueue().tasks.find((t) => t.id === task.id);
  if (after && after.status === "in_progress") {
    spawnSync("node", [cfg.queueCli, "call", "task_release", JSON.stringify({
      id: task.id, agent: after.lease_owner || "antigravity", note: "antigravity conversation ended without handoff"
    })], { cwd: REPO, encoding: "utf8" });
  }
  state.lastEvent = "antigravity " + task.id + " -> " + (after ? after.status : "(gone)");
  saveState();
}

function dispatchCopilotTask(cfg, task, buildPrompt) {
  const exe = vscodeExe();
  if (!exe) return false;
  const key = coderKey(task);
  const prompt = buildPrompt ? buildPrompt(task, cfg) : coderPrompt(task, cfg);
  fs.mkdirSync(RUN_DIR, { recursive: true });
  const stampNow = Date.now();
  const briefing = path.join(RUN_DIR, "copilot-" + stampNow + ".prompt.md");
  fs.writeFileSync(briefing, prompt);
  const rel = path.relative(REPO, briefing).split(path.sep).join("/");
  const msg = "Read " + rel + " and complete task " + task.id + " in " + REPO + ".";
  const logFile = path.join(RUN_DIR, "copilot-" + stampNow + ".log");
  fs.writeFileSync(logFile, "---- output ----\nOpened VS Code Copilot Agent chat for " + task.id + " (" + rel + ")\n");
  try {
    const child = spawn(exe, ["chat", "-m", "agent", "-r", msg], {
      cwd: REPO,
      detached: true,
      stdio: "ignore",
      windowsHide: false
    });
    child.on("error", () => {});
    child.unref();
    state.dispatched[key] = { tool: "copilot", at: new Date().toISOString() };
    state.lastEvent = "copilot " + task.id + " opened";
    saveState();
    spawnSync("node", [cfg.queueCli, "call", "task_comment", JSON.stringify({
      id: task.id, author: "watcher", text: "تم فتح VS Code Copilot وإرسال برومبت المهمة له (" + rel + ")"
    })], { cwd: REPO, encoding: "utf8" });
    log("dispatched " + task.id + " to VS Code Copilot");
    return true;
  } catch (err) {
    log("could not launch VS Code Copilot: " + err.message);
    return false;
  }
}

async function runKind(kind, cfg, task, buildPrompt, triedModels = [], overrideToolId = null) {
  const roleKey = kind === "review" ? "review" : "coder";
  let entry = cfg[roleKey];
  if (kind === "coder") {
    const target = resolveCoderTarget(cfg, task, overrideToolId);
    if (!target) {
      log("no runnable target for " + task.id + " (" + (task.assigned_agent || "auto") + ")");
      return;
    }
    if (target.mode === "antigravity") return runAntigravityTask(kind, cfg, task, buildPrompt);
    if (target.mode === "copilot") { dispatchCopilotTask(cfg, task, buildPrompt); return; }
    entry = target.entry;
  }
  const key = kind === "review" ? reviewKey(task) : coderKey(task);
  const counter = (state.attempts[key] || 0) + 1;
  state.attempts[key] = counter;
  state.lastRunAt[kind + ":" + key] = Date.now();
  state.active = entry ? {
    taskId: task.id,
    kind,
    tool: entry.command,
    model: entry.model || null,
    startedAt: new Date().toISOString()
  } : null;
  state.lastEvent = kind + " " + task.id + " (" + (entry ? entry.command + (entry.model ? " " + entry.model : "") : "unset") + ")";
  saveState();

  if (!entry) {
    log("no " + kind + " command in watcher.config.json; parking " + task.id);
    state.stopped[task.id] = "no " + kind + " command configured";
    state.active = null;
    saveState();
    return;
  }

  const prompt = buildPrompt
    ? buildPrompt(task, cfg)
    : kind === "review"
      ? reviewPrompt(task, cfg)
      : coderPrompt(task, cfg);
  log(kind + " run " + counter + "/" + cfg.maxAttempts + " for " + task.id + " (" + task.title + ")" + (entry.model ? " [" + entry.model + "]" : ""));
  if (DRY) {
    console.log("\n" + prompt + "\n");
    state.active = null;
    saveState();
    return;
  }
  const before = task.status;
  // Keep the lease alive while the agent works, so the task is not swept back to
  // `open` halfway through a long run.
  let heartbeat = null;
  if (before === "in_progress") {
    heartbeat = setInterval(() => {
      spawnSync("node", [cfg.queueCli, "call", "task_heartbeat", JSON.stringify({ id: task.id, agent: "coder" })], {
        cwd: REPO,
        encoding: "utf8"
      });
    }, 120000);
    heartbeat.unref();
  }
  const result = await runAgent(kind, entry, prompt, cfg, task.id);
  if (heartbeat) clearInterval(heartbeat);
  loadState();
  state.active = null;

  if (result.cancelled) {
    const current = readQueue().tasks.find((t) => t.id === task.id);
    if (current && current.status === "in_progress") {
      spawnSync("node", [cfg.queueCli, "call", "task_release", JSON.stringify({
        id: task.id,
        agent: "user",
        note: "paused by user"
      })], { cwd: REPO, encoding: "utf8" });
    }
    state.lastEvent = "paused " + task.id;
    saveState();
    log("  cancelled by user: " + task.id);
    return;
  }

  // If opencode failed due to a paid/broken provider billing or missing model error,
  // switch this role to a free working model and retry immediately without wasting attempts.
  if (result.code !== 0 && toolOfEntry(entry) === "opencode") {
    const tail = readLogTail(result.logFile);
    if (isProviderBillingOrModelError(tail)) {
      const nextTried = triedModels.concat(entry.model ? [entry.model] : []);
      const fallback = pickFreeOpencodeModel(nextTried);
      if (fallback) {
        log("  provider/billing error on " + (entry.model || "default") + "; switching " + roleKey + " to " + fallback);
        state.attempts[key] = Math.max(0, counter - 1);
        state.lastEvent = "switched " + roleKey + " to " + fallback;
        saveState();
        try {
          const rawCfg = JSON.parse(fs.readFileSync(cfg.configFile, "utf8"));
          rawCfg[roleKey] = { ...(rawCfg[roleKey] || entry), model: fallback };
          fs.writeFileSync(cfg.configFile, JSON.stringify(rawCfg, null, 2) + "\n");
          cfg[roleKey] = rawCfg[roleKey];
        } catch {
          cfg[roleKey] = { ...entry, model: fallback };
        }
        return runKind(kind, cfg, task, buildPrompt, nextTried);
      }
    }
  }

  let after = readQueue().tasks.find((t) => t.id === task.id);
  // A coder run that came back without a handoff would hold the task until its lease
  // runs out. Put it straight back so the next cycle can retry (or park) right away.
  if (kind === "coder" && before === "in_progress" && after && after.status === "in_progress") {
    spawnSync("node", [cfg.queueCli, "call", "task_release", JSON.stringify({
      id: task.id,
      agent: "coder",
      note: "coder finished without a handoff; returned to the queue"
    })], { cwd: REPO, encoding: "utf8" });
    after = readQueue().tasks.find((t) => t.id === task.id) || after;
  }
  const status = after ? after.status : "(gone)";
  state.lastEvent = kind + " " + task.id + " -> " + status + " (exit " + result.code + ")";
  saveState();
  if (result.timedOut) log("  killed after " + cfg.timeoutSec + "s; status " + before + " -> " + status);
  else log("  exit " + result.code + "; status " + before + " -> " + status);
  log("  log: " + path.relative(REPO, result.logFile));
  if (result.code !== 0 && !result.timedOut && !result.cancelled) {
    const tail = readLogTail(result.logFile, 4000).trim().split(/\r?\n/).filter(Boolean).slice(-6);
    if (tail.length) log("  said: " + tail.join(" | ").slice(0, 700));
  }
  if (kind === "review" && status === "in_review") log("  no verdict recorded; retrying until maxAttempts");
  if (kind === "coder" && status === "changes_requested") log("  no handoff recorded; retrying until maxAttempts");
}

function park(cfg, task, reason) {
  state.stopped[task.id] = reason;
  saveState();
  log("parking " + task.id + ": " + reason);
  if (DRY) return;
  const noteFile = path.join(QUEUE_DIR, "watcher-note-" + task.id + ".json");
  try {
    fs.mkdirSync(QUEUE_DIR, { recursive: true });
    fs.writeFileSync(noteFile, JSON.stringify({
      id: task.id,
      author: "watcher",
      text: "watcher stopped after " + cfg.maxAttempts + " attempts: " + reason + ". Needs a human."
    }, null, 2));
    const r = spawnSync("node", [cfg.queueCli, "call", "task_comment", "@" + noteFile], { cwd: REPO, encoding: "utf8" });
    if (r.status !== 0) log("  could not write the note: " + String(r.stderr || "").trim());
  } catch (err) {
    log("  could not write the note: " + err.message);
  }
}

function claim(cfg, task, minutes, agentName = "coder") {
  const file = path.join(QUEUE_DIR, "claim-" + task.id + ".json");
  try {
    fs.mkdirSync(QUEUE_DIR, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ id: task.id, agent: agentName || "coder", lease_minutes: minutes }));
    const run = spawnSync("node", [cfg.queueCli, "call", "task_claim", "@" + file], { cwd: REPO, encoding: "utf8" });
    if (run.status !== 0) {
      log("  could not claim " + task.id + ": " + String(run.stderr || run.stdout || "").trim().slice(0, 200));
      return false;
    }
    return true;
  } catch (err) {
    log("  could not claim " + task.id + ": " + err.message);
    return false;
  } finally {
    try { fs.unlinkSync(file); } catch { /* best effort */ }
  }
}

async function cycle(cfg) {
  loadState();
  try {
    const freshCfg = readConfig();
    if (freshCfg) {
      cfg.coder = freshCfg.coder;
      cfg.review = freshCfg.review;
      cfg.timeoutSec = freshCfg.timeoutSec;
      cfg.maxAttempts = freshCfg.maxAttempts;
      cfg.cooldownSec = freshCfg.cooldownSec;
    }
  } catch { /* keep current cfg if config file is mid-edit */ }
  const tasks = readQueue().tasks;
  const now = Date.now();
  const cooled = (key) => now - (state.lastRunAt[key] || 0) > cfg.cooldownSec * 1000;

  const review = tasks.find((t) =>
    t.status === "in_review" &&
    !leaseHeld(t.review_lease_expires_at) &&
    !state.stopped[t.id] &&
    (state.attempts[reviewKey(t)] || 0) < cfg.maxAttempts &&
    cooled("review:" + reviewKey(t)));
  if (review) { await runKind("review", cfg, review); return; }

  const coder = tasks.find((t) =>
    t.status === "changes_requested" &&
    canWatcherRunAssignee(t.assigned_agent, t) &&
    !state.dispatched[coderKey(t)] &&
    !state.stopped[t.id] &&
    (state.attempts[coderKey(t)] || 0) < cfg.maxAttempts &&
    cooled("coder:" + coderKey(t)));
  if (coder) { await runKind("coder", cfg, coder); return; }

  // A task typed into the dashboard lands here as `open`: claim it as a lease, then
  // run it with the assigned tool (OpenCode, Claude Code, Antigravity, Copilot, or auto-fallback).
  const fresh = tasks.find((t) =>
    t.status === "open" &&
    canWatcherRunAssignee(t.assigned_agent, t) &&
    !state.dispatched[coderKey(t)] &&
    !state.stopped[t.id] &&
    (state.attempts[coderKey(t)] || 0) < cfg.maxAttempts &&
    cooled("coder:" + coderKey(t)));
  if (fresh) {
    const resolved = resolveCoderTarget(cfg, fresh);
    if (!resolved) {
      log("  skipping " + fresh.id + ": its agent (" + (fresh.assigned_agent || "auto") + ") is not runnable here");
      return;
    }
    if (resolved.mode === "copilot") {
      await runKind("coder", cfg, fresh, coderBuildPrompt);
      return;
    }
    const minutes = Math.max(2, Math.ceil(cfg.timeoutSec / 60) + 2);
    const claimAgent = resolved.toolId === "opencode" ? "coder" : resolved.toolId;
    if (!claim(cfg, fresh, minutes, claimAgent)) {
      state.lastRunAt["coder:" + coderKey(fresh)] = Date.now();
      return;
    }
    const claimed = readQueue().tasks.find((t) => t.id === fresh.id) || fresh;
    await runKind("coder", cfg, claimed, coderBuildPrompt);
    return;
  }

  for (const t of tasks) {
    if (state.stopped[t.id]) continue;
    if (t.status === "in_review" && (state.attempts[reviewKey(t)] || 0) >= cfg.maxAttempts) {
      park(cfg, t, "reviewer recorded no verdict in " + cfg.maxAttempts + " runs");
    } else if (t.status === "changes_requested" && (state.attempts[coderKey(t)] || 0) >= cfg.maxAttempts) {
      park(cfg, t, "coder handed nothing back in " + cfg.maxAttempts + " runs");
    } else if (t.status === "open" && (state.attempts[coderKey(t)] || 0) >= cfg.maxAttempts) {
      park(cfg, t, "coder handed nothing back in " + cfg.maxAttempts + " runs");
    }
  }
}

const cfg = readConfig();
if (!cfg) {
  const example = path.join(HERE, "watcher.config.example.json");
  const target = path.join(HERE, "watcher.config.json");
  console.error("no watcher.config.json found. looked in:");
  for (const f of CONFIG_CANDIDATES) console.error("  " + f);
  console.error("");
  console.error("create " + target + " with the coder and review commands, or run:");
  console.error('  copy "' + example + '" "' + target + '"');
  console.error("then edit the two commands in it and start again.");
  process.exit(1);
}
// A config can name a tool this machine does not have (an older install wrote codex by
// default). Point it at one that resolves before any run starts, and never spawn a
// command that is not there.
const repaired = repairConfig(cfg.configFile);
if (repaired.changes.length) {
  log("config fixed: " + repaired.changes.join("; "));
  Object.assign(cfg, readConfig());
}
/* ------------------------------------------------------------------ checks */

function runCheck() {
  const say = (line) => console.log(line);
  const good = [];
  const bad = [];
  const where = resolveQueuePaths();
  say("node " + process.version + " on " + process.platform + " (" + process.arch + ")");
  say("repo    " + REPO);
  say("queue   " + where.queueFile + (where.note || "") + (fs.existsSync(where.queueFile) ? "" : "  (not created yet)"));
  const config = readConfig();
  say("config  " + (config ? config.configFile : "MISSING"));
  if (!config) bad.push("no watcher.config.json was found: run setup.mjs once, or copy watcher.config.example.json");

  for (const role of ["coder", "review"]) {
    const entry = config && config[role];
    if (!entry) {
      say(role + "    not configured");
      continue;
    }
    const resolved = which(entry.command);
    const kind = toolOfEntry(entry);
    say(role + "    " + entry.command + (entry.model ? "  (model " + entry.model + ")" : ""));
    say("        resolves to " + (resolved || "NOT FOUND on PATH"));
    if (!resolved) {
      bad.push(role + " runs " + entry.command + ", which is not on PATH");
    } else {
      good.push(role + " -> " + path.basename(resolved));
      say("        starts via  " + (process.platform === "win32"
        ? (/\.exe$/i.test(resolved) ? resolved + " (direct)" : "cmd.exe /c " + resolved + " (shim)")
        : entry.command));
    }
    if (kind === "opencode") {
      const flags = opencodeRunFlags(true);
      say("        opencode run --help: " + (flags.helpOk ? "ok" : "FAILED"));
      say("        permission flag:    " + (flags.permissionFlag || "none advertised"));
      say("        will run as:        opencode " + flags.args.join(" ").replace("{prompt}", "<briefing>"));
      if (!flags.helpOk) bad.push("opencode run --help failed: " + String(flags.help || "").split("\n").slice(0, 3).join(" / "));
    }
  }

  if (which("opencode")) {
    const v = probeTool("opencode", ["--version"], { timeout: 20000 });
    const line = (String(v.stdout || "") + " " + String(v.stderr || "")).trim().split(/\r?\n/)[0];
    say("opencode --version  " + (line || "(no output, exit " + v.status + ")"));
  }

  let tasks = [];
  try { tasks = JSON.parse(fs.readFileSync(where.queueFile, "utf8")).tasks || []; } catch { /* no queue yet */ }
  const byStatus = {};
  for (const t of tasks) byStatus[t.status] = (byStatus[t.status] || 0) + 1;
  say("tasks   " + (tasks.length ? Object.entries(byStatus).map(([k, n]) => k + ":" + n).join("  ") : "none yet"));
  let parked = {};
  try { parked = JSON.parse(fs.readFileSync(where.stateFile, "utf8")).stopped || {}; } catch { /* no state yet */ }
  const parkedIds = Object.keys(parked);
  if (parkedIds.length) {
    say("parked  " + parkedIds.join(", "));
    bad.push(parkedIds.length + " parked task(s) will not move again until you run: node watcher.mjs --unpark");
  }

  say("");
  if (bad.length) {
    say("PROBLEM");
    for (const line of bad) say("  - " + line);
  } else {
    say("OK: the watcher can run " + (good.join(", ") || "nothing configured"));
  }
}

function unpark() {
  const where = resolveQueuePaths();
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(where.stateFile, "utf8")); } catch { /* no state yet */ }
  const ids = Object.keys(raw.stopped || {});
  const attempts = Object.keys(raw.attempts || {}).length;
  raw.stopped = {};
  raw.attempts = {};
  raw.dispatched = {};
  fs.mkdirSync(path.dirname(where.stateFile), { recursive: true });
  fs.writeFileSync(where.stateFile, JSON.stringify(raw, null, 2) + "\n");
  console.log("queue: " + where.queueFile + (where.note || ""));
  console.log("unparked: " + (ids.length ? ids.join(", ") : "nothing") + " (cleared " + attempts + " attempt counter(s))");
  console.log("the next cycle retries every task that is still open or in review");
}

/*
 * Running --check from the install folder (C:\agent-queue) has no project around it, so
 * the queue would look empty. project.txt, written when the dashboard starts, names the
 * project the watcher actually watches.
 */
function resolveQueuePaths() {
  if (process.env.AGENT_QUEUE_DIR) return { queueFile: QUEUE_FILE, stateFile: STATE_FILE, note: "  (AGENT_QUEUE_DIR)" };
  let project = null;
  try { project = fs.readFileSync(path.join(HERE, "project.txt"), "utf8").trim() || null; } catch { /* no project.txt */ }
  if (project) {
    const dir = path.join(project, ".agent-queue");
    const q = path.join(dir, "queue.json");
    if (fs.existsSync(q) || !fs.existsSync(QUEUE_FILE)) {
      return { queueFile: q, stateFile: path.join(dir, "watcher-state.json"), note: "  (project from project.txt)" };
    }
  }
  return { queueFile: QUEUE_FILE, stateFile: STATE_FILE, note: "" };
}

const LOCK_FILE = path.join(QUEUE_DIR, "watcher.lock");
function acquireLock() {
  try {
    const pid = Number(fs.readFileSync(LOCK_FILE, "utf8").trim());
    if (pid && pid !== process.pid) {
      try { process.kill(pid, 0); return false; } catch { /* stale lock, take it */ }
    }
  } catch { /* no lock file yet */ }
  try {
    fs.mkdirSync(QUEUE_DIR, { recursive: true });
    fs.writeFileSync(LOCK_FILE, String(process.pid));
    return true;
  } catch {
    return true;
  }
}
function releaseLock() {
  try {
    const pid = Number(fs.readFileSync(LOCK_FILE, "utf8").trim());
    if (pid === process.pid) {
      fs.unlinkSync(LOCK_FILE);
      if (state.active) {
        state.active = null;
        saveState();
      }
    }
  } catch { /* nothing to release */ }
}

if (!acquireLock()) {
  console.error("another watcher is already running on this queue; exiting so two do not run at once");
  process.exit(1);
}
process.on("exit", releaseLock);

loadState();
if (state.active) { state.active = null; saveState(); }
log("config: " + cfg.configFile);
log("watching " + QUEUE_FILE);
log("review: " + (cfg.review ? cfg.review.command + " " + (cfg.review.args || []).join(" ") + (cfg.review.model ? " [" + cfg.review.model + "]" : "") : "not configured"));
log("coder:  " + (cfg.coder ? cfg.coder.command + " " + (cfg.coder.args || []).join(" ") + (cfg.coder.model ? " [" + cfg.coder.model + "]" : "") : "not configured"));
log("timeout " + cfg.timeoutSec + "s, maxAttempts " + cfg.maxAttempts + ", poll " + cfg.pollMs + "ms, cooldown " + cfg.cooldownSec + "s");

let busy = false;
async function loop() {
  if (busy) return;
  busy = true;
  try {
    await cycle(cfg);
  } catch (err) {
    log("error: " + (err && err.stack ? err.stack : err));
  }
  busy = false;
}

if (ONCE || DRY) {
  await loop();
  process.exit(0);
}
loop();
setInterval(loop, cfg.pollMs);
process.on("SIGINT", () => { log("stopped"); releaseLock(); process.exit(0); });
process.on("SIGTERM", () => { log("stopped"); releaseLock(); process.exit(0); });
