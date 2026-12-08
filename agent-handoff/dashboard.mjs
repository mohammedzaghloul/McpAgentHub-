#!/usr/bin/env node
/**
 * dashboard.mjs — local dashboard for the agent queue.
 * No dependencies. Node 18+.
 *
 *   node dashboard.mjs                 # http://localhost:7777 (or the first free port)
 *   PORT=8080 node dashboard.mjs       # start looking from another port
 *
 * Reads <repo root>/.agent-queue/queue.json, creates tasks through server.mjs and
 * can start/stop the watcher. Binds to the first free port, so an old copy left
 * running never takes the page down.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { RUNNERS, detectTools, entryFor, listOpencodeModelsAsync, repairConfig, toolOfEntry } from "./tools.mjs";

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

const HERE = path.dirname(fileURLToPath(import.meta.url));
// A PORT of 0 (or junk) would mean "any free port" and print a URL nobody can open.
const envPort = Number(process.env.PORT);
const BASE_PORT = Number.isInteger(envPort) && envPort > 0 && envPort < 65536 ? envPort : 7777;
let currentRepo = findRepoRoot(process.cwd());

function queueDir() {
  return process.env.AGENT_QUEUE_DIR
    ? path.resolve(process.env.AGENT_QUEUE_DIR)
    : path.join(currentRepo, ".agent-queue");
}
function queueFile() {
  return path.join(queueDir(), "queue.json");
}
function watcherStateFile() {
  return path.join(queueDir(), "watcher-state.json");
}
function serverCli() {
  const local = path.join(HERE, "server.mjs");
  if (fs.existsSync(local)) return local;
  return path.join(currentRepo, "mcp-server", "server.mjs");
}
const WATCHER_SCRIPT = path.join(HERE, "watcher.mjs");

function configFile() {
  const repoCfg = path.join(currentRepo, "watcher.config.json");
  if (fs.existsSync(repoCfg)) return repoCfg;
  const hereCfg = path.join(HERE, "watcher.config.json");
  if (fs.existsSync(hereCfg)) return hereCfg;
  return repoCfg;
}
function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile(), "utf8"));
  } catch {
    return {};
  }
}
function readWatcherState() {
  try {
    return JSON.parse(fs.readFileSync(watcherStateFile(), "utf8"));
  } catch {
    return { attempts: {}, lastRunAt: {}, stopped: {}, active: null, lastEvent: null };
  }
}
function watcherLockPid() {
  try {
    const pid = Number(fs.readFileSync(path.join(queueDir(), "watcher.lock"), "utf8").trim());
    if (!pid) return null;
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

let watcherChild = null;
function startWatcherChild() {
  const st = watcherStatus();
  if (st.running) return st;
  if (!fs.existsSync(WATCHER_SCRIPT)) return st;
  watcherChild = spawn(process.execPath, [WATCHER_SCRIPT], {
    cwd: currentRepo,
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env
  });
  watcherChild.stdout.on("data", (d) => process.stdout.write("[watcher] " + d));
  watcherChild.stderr.on("data", (d) => process.stderr.write("[watcher] " + d));
  watcherChild.on("exit", () => { watcherChild = null; });
  return watcherStatus();
}
function stopWatcherChild() {
  return new Promise((resolve) => {
    const st = watcherStatus();
    if (watcherChild && watcherChild.exitCode === null) {
      const child = watcherChild;
      watcherChild = null;
      child.once("exit", () => resolve());
      try { child.kill("SIGTERM"); } catch { resolve(); }
      setTimeout(resolve, 600).unref();
      return;
    }
    if (st.pid) {
      try { process.kill(st.pid, "SIGTERM"); } catch { /* ignore */ }
      setTimeout(resolve, 350).unref();
      return;
    }
    resolve();
  });
}
function watcherStatus() {
  const mine = watcherChild && watcherChild.exitCode === null ? watcherChild.pid : null;
  const other = mine ? null : watcherLockPid();
  const wstate = readWatcherState();
  return {
    running: Boolean(mine || other),
    mine: Boolean(mine),
    pid: mine || other || null,
    active: wstate.active || null,
    lastEvent: wstate.lastEvent || null,
    stopped: wstate.stopped || {}
  };
}

let cachedModels = [];
function refreshModelsAsync() {
  listOpencodeModelsAsync().then((models) => { cachedModels = models; }).catch(() => { cachedModels = []; });
}

function readQueue() {
  const qf = queueFile();
  try {
    const db = JSON.parse(fs.readFileSync(qf, "utf8"));
    return { tasks: Array.isArray(db.tasks) ? db.tasks : [], queue_file: qf, project: currentRepo };
  } catch (err) {
    return {
      tasks: [],
      queue_file: qf,
      project: currentRepo,
      error: err.code === "ENOENT" ? "queue file not created yet" : String(err.message || err)
    };
  }
}

const PAGE = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>طابور المهام</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
  :root {
    --bg: #f5f6f3;
    --panel: #ffffff;
    --line: #dfe3dc;
    --line-2: #eceee9;
    --ink: #191d1a;
    --muted: #616a63;
    --faint: #8e968f;
    --green: #266347;  --green-bg: #e7f1ec;
    --blue: #2d5582;   --blue-bg: #e8eff8;
    --amber: #8a5614;  --amber-bg: #f8efdf;
    --violet: #524d8c; --violet-bg: #eeecf8;
    --red: #9c3329;    --red-bg: #faecea;
    --slate: #555e58;  --slate-bg: #eef0ec;
    --mono: ui-monospace, "Cascadia Mono", Consolas, monospace;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0; background: var(--bg); color: var(--ink);
    font: 14px/1.65 "IBM Plex Sans Arabic", "Segoe UI", Tahoma, Arial, sans-serif;
    display: flex; flex-direction: column;
    -webkit-font-smoothing: antialiased;
  }
  header {
    background: var(--panel); border-bottom: 1px solid var(--line);
    padding: 12px 22px; display: flex; align-items: center; gap: 22px; flex: 0 0 auto; flex-wrap: wrap;
  }
  .brand { margin-inline-end: auto; min-width: 0; }
  .brand h1 { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: 0; }
  .brand-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .brand p {
    margin: 2px 0 0; font: 11.5px/1.4 var(--mono); color: var(--faint);
    direction: ltr; text-align: right; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    max-width: 42vw;
  }
  .btn-sm {
    background: #fff; color: var(--ink); border: 1px solid #cdd3ca; border-radius: 6px;
    padding: 4px 11px; font: inherit; font-size: 12px; font-weight: 500; cursor: pointer;
    transition: background .12s, border-color .12s;
  }
  .btn-sm:hover { background: #f4f6f2; border-color: #b9c1b6; }
  .btn-sm:disabled { opacity: .5; cursor: default; }
  .btn-sm.primary { background: var(--green); color: #fff; border-color: var(--green); }
  .btn-sm.primary:hover { background: #1f533b; }
  .btn-sm.danger { color: var(--red); border-color: #e4c5c1; }
  .btn-sm.danger:hover { background: var(--red-bg); border-color: #d6a49f; }
  .btn-sm.warn { color: var(--amber); border-color: #e5d2b3; }
  .btn-sm.warn:hover { background: var(--amber-bg); }
  .proj-edit { display: none; gap: 6px; align-items: center; margin-top: 6px; }
  .proj-edit.open { display: flex; }
  .proj-edit input {
    width: 310px; max-width: 52vw; direction: ltr; text-align: left;
    background: #fff; color: var(--ink); border: 1px solid var(--line);
    border-radius: 5px; padding: 4px 8px; font: 12px/1.4 var(--mono);
  }
  .stats { display: flex; gap: 22px; }
  .stat { min-width: 56px; }
  .stat span { display: block; font-size: 11px; color: var(--muted); }
  .stat b { font-size: 16px; font-weight: 600; font-variant-numeric: tabular-nums; }

  .composer {
    background: var(--panel); border-bottom: 1px solid var(--line);
    padding: 12px 20px 10px; display: flex; flex-direction: column; gap: 9px; flex: 0 0 auto;
  }
  .composer .row { display: flex; gap: 9px; align-items: stretch; }
  #taskInput {
    flex: 1 1 auto; min-height: 54px; max-height: 190px; resize: vertical;
    background: #fff; color: var(--ink); border: 1px solid var(--line);
    border-radius: 7px; padding: 9px 12px; font: inherit; line-height: 1.6;
  }
  #taskInput::placeholder { color: #a9b0a9; }
  #taskInput:focus { outline: none; border-color: #a9c3b2; box-shadow: 0 0 0 3px #eef4f0; }
  #addBtn {
    flex: 0 0 auto; padding: 0 20px; border-radius: 7px; cursor: pointer;
    background: var(--green); color: #fff; border: 1px solid var(--green);
    font: inherit; font-weight: 500;
  }
  #addBtn:hover { background: #2a5f46; }
  #addBtn:disabled { opacity: .55; cursor: default; }
  .composer-opts {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
    font-size: 12px; color: var(--muted);
  }
  .chips { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .chip {
    background: #fff; color: var(--ink); border: 1px solid var(--line);
    border-radius: 999px; padding: 3px 11px; font: inherit; font-size: 12px;
    cursor: pointer; transition: border-color .12s, background .12s;
  }
  .chip:hover { border-color: #b7c6bd; background: #fafbf9; }
  .chip.on { background: var(--green-bg); border-color: var(--green); color: var(--green); font-weight: 500; }
  .chip small { color: var(--muted); font-weight: 400; margin-inline-start: 4px; font-size: 11px; }
  .chip.on small { color: var(--green); opacity: .85; }
  .fb-check { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--muted); cursor: pointer; }
  .bar.collapsed { display: none; }
  .hdr-actions { display: flex; align-items: center; gap: 10px; }
  .card .tags { display: flex; gap: 5px; flex-wrap: wrap; margin-bottom: 5px; }
  .tag {
    display: inline-block; font-size: 10.5px; padding: 0 7px; border-radius: 999px;
    background: var(--slate-bg); color: var(--slate);
  }
  .tag.auto { background: var(--green-bg); color: var(--green); }
  .tag.app { background: var(--blue-bg); color: var(--blue); }

  .bar {
    background: var(--panel); border-bottom: 1px solid var(--line);
    padding: 8px 20px; display: flex; align-items: center; gap: 16px;
    font-size: 12px; color: var(--muted); flex: 0 0 auto; flex-wrap: wrap;
  }
  .bar label { display: inline-flex; align-items: center; gap: 6px; }
  .bar select {
    background: #fff; color: var(--ink); border: 1px solid var(--line);
    border-radius: 5px; padding: 3px 7px; font: inherit; font-size: 12px;
  }
  .bar .note { color: var(--faint); }
  .bar .note.bad { color: var(--red); }
  .bar .grow { margin-inline-start: auto; }
  #hint { color: var(--green); min-height: 16px; }
  #hint.bad { color: var(--red); }
  .wstate { display: inline-flex; align-items: center; gap: 7px; }
  #watcherBtn {
    background: #fff; color: var(--ink); border: 1px solid #ccd2c9; border-radius: 5px;
    padding: 3px 12px; font: inherit; font-size: 12px; cursor: pointer;
  }
  #watcherBtn:hover { background: #f4f6f2; }
  #watcherBtn:disabled { opacity: .5; cursor: default; }

  main {
    flex: 1 1 auto; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 12px; padding: 14px 22px 20px; overflow-y: auto; align-items: stretch; min-height: 0;
  }
  @media (max-width: 1080px) {
    main { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @media (max-width: 640px) {
    main { grid-template-columns: 1fr; }
  }
  .lane {
    display: flex; flex-direction: column; min-height: 220px;
    background: var(--panel); border: 1px solid var(--line); border-radius: 10px; overflow: hidden;
  }
  .lane-head {
    display: flex; align-items: center; gap: 8px; padding: 10px 14px 9px;
    border-bottom: 1px solid var(--line-2); flex: 0 0 auto; background: #fbfcfa;
  }
  .lane-head .name { font-size: 13px; color: var(--ink); font-weight: 600; }
  .lane-head .count {
    margin-inline-start: auto; font-size: 11.5px; color: var(--muted); font-weight: 600;
    background: var(--slate-bg); border-radius: 999px; padding: 1px 9px;
    font-variant-numeric: tabular-nums;
  }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--faint); flex: 0 0 auto; }
  .dot.todo { background: #8f9890; }
  .dot.doing { background: var(--green); }
  .dot.review { background: var(--violet); }
  .dot.done { background: #2c7a56; }
  .dot.in_progress { background: var(--green); }
  .lane-body { padding: 9px; overflow-y: auto; flex: 1 1 auto; }
  .lane-body::-webkit-scrollbar { width: 7px; }
  .lane-body::-webkit-scrollbar-thumb { background: #dde1da; border-radius: 4px; }
  .card {
    background: #fff; border: 1px solid var(--line-2); border-radius: 8px;
    padding: 10px 11px 9px; margin-bottom: 8px; cursor: pointer;
    transition: border-color .12s, box-shadow .12s;
  }
  .card:hover { border-color: #c5cec2; box-shadow: 0 2px 8px rgba(25, 35, 28, .04); }
  .card.sel { border-color: #93b5a2; box-shadow: 0 0 0 2px #e8f1ec; }
  .card.paused { background: #fcfbf8; border-color: #eadcc4; }
  .card-top { display: flex; align-items: center; gap: 6px; margin-bottom: 5px; }
  .card .id { font: 11px/1.4 var(--mono); color: var(--faint); direction: ltr; margin-inline-start: auto; }
  .card .title { margin: 2px 0 7px; font-size: 14px; font-weight: 500; line-height: 1.55; word-break: break-word; }
  .card .meta { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--muted); }
  .card .meta .sep { color: #ccd2c9; }
  .card-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-top: 6px; }
  .card-btns { display: flex; gap: 4px; opacity: 0; transition: opacity .12s; }
  .card:hover .card-btns, .card.sel .card-btns, .card.paused .card-btns { opacity: 1; }
  .mini-btn {
    background: #fff; color: var(--muted); border: 1px solid var(--line); border-radius: 5px;
    padding: 1px 7px; font: inherit; font-size: 11px; cursor: pointer; line-height: 1.5;
  }
  .mini-btn:hover { background: #f4f6f2; color: var(--ink); border-color: #bfc7bc; }
  .mini-btn.play { color: var(--green); border-color: #c2dacb; }
  .mini-btn.play:hover { background: var(--green-bg); }
  .mini-btn.pause { color: var(--amber); border-color: #e4d1b0; }
  .mini-btn.pause:hover { background: var(--amber-bg); }
  .mini-btn.del { color: var(--red); border-color: #e6c6c2; }
  .mini-btn.del:hover { background: var(--red-bg); }
  .tag.st-approved { background: var(--green-bg); color: var(--green); }
  .tag.st-closed { background: var(--slate-bg); color: var(--slate); }
  .tag.st-in_review { background: var(--violet-bg); color: var(--violet); }
  .tag.st-changes_requested { background: var(--amber-bg); color: var(--amber); }
  .tag.st-paused { background: var(--amber-bg); color: var(--amber); }
  .card .flags { margin-top: 5px; font-size: 11px; color: var(--faint); }
  .card .flags .ret, .card .flags .late { color: var(--amber); }
  .empty { color: #a6ada6; font-size: 12px; padding: 14px 6px; text-align: center; }

  aside {
    position: fixed; top: 0; left: 0; bottom: 0; width: 470px;
    background: var(--panel); border-inline-end: 1px solid var(--line);
    box-shadow: 18px 0 40px rgba(20, 30, 24, .10);
    transform: translateX(-100%); transition: transform 150ms ease-out;
    display: flex; flex-direction: column; z-index: 10;
  }
  aside.open { transform: translateX(0); }
  aside .head { display: flex; align-items: flex-start; gap: 10px; padding: 15px 18px 12px; border-bottom: 1px solid var(--line-2); }
  aside .head .id { font: 11px/1.4 var(--mono); color: var(--faint); direction: ltr; }
  aside .head h2 { margin: 4px 0 0; font-size: 15px; font-weight: 600; line-height: 1.5; word-break: break-word; }
  aside .head button {
    margin-inline-start: auto; background: none; border: 1px solid var(--line); color: var(--muted);
    border-radius: 5px; width: 25px; height: 25px; cursor: pointer; font-size: 13px; line-height: 1; flex: 0 0 auto;
  }
  aside .head button:hover { color: var(--ink); border-color: #ccd2c9; }
  aside .body { padding: 14px 18px 26px; overflow-y: auto; }
  aside h3 { margin: 18px 0 6px; font-size: 11.5px; font-weight: 600; color: var(--faint); }
  aside h3:first-child { margin-top: 0; }
  aside p { margin: 0 0 6px; color: #39423b; unicode-bidi: plaintext; text-align: start; }
  .kv { display: grid; grid-template-columns: 92px 1fr; gap: 4px 10px; font-size: 12.5px; }
  .kv dt { color: var(--muted); }
  .kv dd { margin: 0; color: #39423b; font-variant-numeric: tabular-nums; unicode-bidi: plaintext; }
  ul.plain { margin: 0; padding-inline-start: 18px; color: #39423b; }
  ul.plain li { margin: 2px 0; word-break: break-word; unicode-bidi: plaintext; text-align: start; }
  ul.plain li::marker { color: #b3bab2; }
  .timeline { border-inline-start: 1px solid var(--line); margin-inline-start: 3px; padding-inline-start: 13px; }
  .timeline .row { margin: 0 0 10px; }
  .timeline .when { font: 10.5px/1.5 var(--mono); color: var(--faint); direction: ltr; text-align: right; }
  .timeline .what { font-size: 12.5px; color: #39423b; }
  .timeline .what b { font-weight: 600; color: var(--ink); }
  .timeline .note { font-size: 11.5px; color: var(--muted); }
  .finding { border: 1px solid var(--line-2); border-radius: 6px; padding: 8px 10px; margin: 0 0 6px; background: #fbfcfa; }
  .finding .loc { font: 10.5px/1.5 var(--mono); color: var(--muted); direction: ltr; text-align: right; }
  .finding .sev { float: left; font-size: 10.5px; color: var(--amber); }
  .finding .sev.blocker { color: var(--red); }
  .pill {
    display: inline-block; font-size: 11px; padding: 1px 8px; border-radius: 999px;
    background: var(--slate-bg); color: var(--slate);
  }
  .stale { color: var(--red); }
  .drawer-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
  .park-box {
    border: 1px solid #ead5b5; background: var(--amber-bg); color: var(--amber);
    border-radius: 6px; padding: 8px 10px; font-size: 12px; margin-top: 10px;
  }
  .live-bar {
    background: #fafbf9; border-bottom: 1px solid var(--line);
    padding: 6px 20px; display: none; align-items: center; gap: 10px;
    font-size: 12px; color: var(--muted); flex: 0 0 auto;
  }
  .live-bar.on { display: flex; }
  .live-bar .live-line {
    font: 11.5px/1.5 var(--mono); color: var(--ink); direction: ltr; text-align: right;
    unicode-bidi: plaintext; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1 1 auto;
  }
  .backdrop {
    position: fixed; inset: 0; background: rgba(20, 28, 22, .22);
    opacity: 0; pointer-events: none; transition: opacity 150ms ease-out; z-index: 9;
  }
  .backdrop.on { opacity: 1; pointer-events: auto; }
  .log-box {
    background: #f8f9f7; border: 1px solid var(--line); border-radius: 6px;
    padding: 8px 10px; font: 11px/1.5 var(--mono); color: #2b322d;
    direction: ltr; text-align: left; white-space: pre-wrap; word-break: break-word;
    max-height: 240px; overflow-y: auto; margin: 6px 0 0;
  }
</style>
</head>
<body>
<header>
  <div class="brand">
    <div class="brand-row">
      <h1>طابور المهام</h1>
      <button class="btn-sm" id="projToggleBtn" type="button">تبديل المشروع</button>
    </div>
    <p id="queuePath">queue.json</p>
    <div class="proj-edit" id="projEdit">
      <input id="projInput" type="text" placeholder="C:\path\to\project">
      <button class="btn-sm primary" id="projSaveBtn" type="button">تطبيق</button>
      <button class="btn-sm" id="projBrowseBtn" type="button">استعراض…</button>
    </div>
  </div>
  <div class="stats">
    <div class="stat"><span>المهام</span><b id="statTotal">0</b></div>
    <div class="stat"><span>شغّالة</span><b id="statFlight">0</b></div>
    <div class="stat"><span>معتمدة</span><b id="statDone">0%</b></div>
    <div class="stat" style="display:none"><b id="statWho">لا أحد</b></div>
  </div>
  <div class="hdr-actions">
    <span class="wstate"><i class="dot" id="wDot"></i><span id="wText">التلقائي</span><button id="watcherBtn">تشغيل</button></span>
    <button class="btn-sm" id="settingsToggleBtn" type="button" title="إعدادات الأداة والموديل">إعدادات ⚙</button>
  </div>
</header>

<section class="composer">
  <div class="row">
    <textarea id="taskInput" rows="2" placeholder="اكتب المهمة المطلوبة… (السطر الأول عنوان، واللي بعده تفاصيل اختيارية)"></textarea>
    <button id="addBtn">أضف المهمة</button>
  </div>
  <div class="composer-opts">
    <span>مين ينفّذ؟</span>
    <div class="chips" id="agentChips"></div>
    <label class="fb-check" id="fbWrap" style="display:none">
      <input type="checkbox" id="taskFallbackChk">
      <span>لو الأداة مفيهاش تشغيل تلقائي، نفّذها بالبديل (OpenCode)</span>
    </label>
    <span id="hint" style="margin-inline-start:auto"></span>
  </div>
</section>

<section class="bar collapsed" id="settingsBar">
  <label>التنفيذ التلقائي <select id="coderTool"></select></label>
  <select id="coderModel" style="display:none" title="موديل التنفيذ"></select>
  <label>المراجعة التلقائية <select id="reviewerTool"></select></label>
  <select id="reviewerModel" style="display:none" title="موديل المراجعة"></select>
  <span class="note" id="toolsNote"></span>
</section>

<section class="live-bar" id="liveBar">
  <span id="liveLabel">آخر نشاط:</span>
  <span class="live-line" id="liveLine"></span>
</section>

<main id="lanes"></main>

<div class="backdrop" id="backdrop"></div>
<aside id="drawer">
  <div class="head">
    <div style="min-width:0">
      <div class="id" id="dId"></div>
      <h2 id="dTitle"></h2>
    </div>
    <button id="dClose" title="إغلاق">&#10005;</button>
  </div>
  <div class="body" id="dBody"></div>
</aside>

<script>
var LANES = [
  { key: "todo", label: "المطلوبة", statuses: ["open"] },
  { key: "doing", label: "قيد التنفيذ", statuses: ["in_progress"] },
  { key: "review", label: "المراجعة والتعديل", statuses: ["in_review", "changes_requested"] },
  { key: "done", label: "المنتهية", statuses: ["approved", "closed"] }
];
var LANE_BY_STATUS = {
  open: "todo",
  in_progress: "doing",
  in_review: "review",
  changes_requested: "review",
  approved: "done",
  closed: "done"
};
var STATUS_AR = {
  open: "مطلوب تنفيذها",
  in_progress: "شغّال عليها",
  in_review: "مستنية مراجعة",
  changes_requested: "محتاجة تعديل",
  approved: "معتمدة",
  closed: "مغلقة"
};
var ACTION_AR = {
  created: "أنشأ المهمة",
  claimed: "استلم المهمة",
  lease_renewed: "جدّد الاستلام",
  heartbeat: "جدّد الاستلام",
  submitted_for_review: "سلّم للمراجعة",
  approved: "اعتمد",
  changes_requested: "طلب تعديلات",
  closed: "أغلق المهمة",
  reopened: "أعاد فتح المهمة",
  reassigned: "حوّل المهمة",
  comment: "علّق",
  lease_expired: "رجعت للطابور (انتهى الاستلام)",
  released: "توقفت / رجعت للطابور"
};
var ALIAS = { for_review: "in_review", review: "in_review" };
var state = { tasks: [], openId: null, lanes: {}, tools: [], models: [], watcher: {}, project: "", logTail: null, selectedAgent: "" };

function norm(s) { return ALIAS[s] || s || "open"; }
function el(tag, cls, text) {
  var n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}
function rel(iso) {
  if (!iso) return "";
  var ms = Date.now() - Date.parse(iso);
  if (!isFinite(ms)) return "";
  if (ms < 0) {
    var ahead = Math.round(-ms / 60000);
    return ahead < 1 ? "بعد لحظات" : "بعد " + ahead + " د";
  }
  var m = Math.floor(ms / 60000);
  if (m < 1) return "الآن";
  if (m < 60) return "قبل " + m + " د";
  var h = Math.floor(m / 60);
  if (h < 24) return "قبل " + h + " س " + (m % 60) + " د";
  return "قبل " + Math.floor(h / 24) + " يوم";
}
function leaseLeft(t) {
  if (!t.lease_expires_at) return "";
  var ms = Date.parse(t.lease_expires_at) - Date.now();
  if (!isFinite(ms)) return "";
  if (ms <= 0) return "انتهى الاستلام";
  return "الاستلام " + Math.ceil(ms / 60000) + " د";
}
function listBlock(items) {
  var ul = el("ul", "plain");
  (items || []).forEach(function (x) {
    var li = el("li", "", x);
    li.setAttribute("dir", "auto");
    ul.appendChild(li);
  });
  return ul;
}

function buildLanes() {
  var main = document.getElementById("lanes");
  main.textContent = "";
  state.lanes = {};
  LANES.forEach(function (lane) {
    var wrap = el("section", "lane");
    var head = el("div", "lane-head");
    head.appendChild(el("i", "dot " + lane.key));
    head.appendChild(el("span", "name", lane.label));
    var count = el("span", "count", "0");
    head.appendChild(count);
    var body = el("div", "lane-body");
    wrap.appendChild(head);
    wrap.appendChild(body);
    main.appendChild(wrap);
    state.lanes[lane.key] = { body: body, count: count };
  });
}

var TOOL_LABELS = {
  opencode: "OpenCode",
  claude: "Claude Code",
  freebuff: "Freebuff",
  antigravity: "Antigravity",
  codex: "Codex",
  copilot: "VS Code Copilot",
  devin: "Devin",
  zed: "Zed"
};
function toolLabel(id) {
  if (!id) return "تلقائي (OpenCode)";
  var found = (state.tools || []).filter(function (t) { return t.id === id; })[0];
  return (found && found.label) || TOOL_LABELS[id] || id;
}
function isRunnableTool(id) {
  if (!id || id === "auto" || id === "coder") return true;
  var found = (state.tools || []).filter(function (t) { return t.id === id; })[0];
  return Boolean(found && found.installed && (found.canRun || found.canDispatch));
}
function buildAppPrompt(t) {
  return "نفّذ المهمة " + t.id + " (" + t.title + ")" +
    (t.description ? "\\nالتفاصيل: " + t.description : "") +
    "\\nالمشروع: " + (state.project || "") +
    "\\nاستخدم أدوات agent-queue MCP: اقرأ المهمة بـ task_get، واستلمها بـ task_claim (agent: \\\"" + (t.assigned_agent || "coder") + "\\\")، وبعد ما تخلّص وتتحقق سلّمها بـ task_submit_for_review.";
}

function card(t) {
  var st = norm(t.status);
  var isPaused = Boolean(state.watcher && state.watcher.stopped && state.watcher.stopped[t.id]);
  var c = el("div", "card" + (state.openId === t.id ? " sel" : "") + (isPaused ? " paused" : ""));
  var top = el("div", "card-top");
  var tags = el("div", "tags");
  tags.style.marginBottom = "0";
  var assigned = t.assigned_agent || "";
  if (assigned) {
    tags.appendChild(el("span", "tag " + (isRunnableTool(assigned) ? "auto" : "app"), toolLabel(assigned)));
  } else {
    tags.appendChild(el("span", "tag auto", "تلقائي"));
  }
  if (st === "in_review" || st === "changes_requested" || st === "approved" || st === "closed") {
    tags.appendChild(el("span", "tag st-" + st, STATUS_AR[st] || st));
  }
  if (isPaused) {
    tags.appendChild(el("span", "tag st-paused", "متوقفة"));
  }
  if (t.role_tag) tags.appendChild(el("span", "tag", t.role_tag));
  top.appendChild(tags);
  top.appendChild(el("div", "id", t.id));
  c.appendChild(top);

  var title = el("div", "title", t.title);
  title.setAttribute("dir", "auto");
  c.appendChild(title);

  var foot = el("div", "card-foot");
  var meta = el("div", "meta");
  var owner = t.lease_owner || t.assigned_agent || t.assignee || "";
  var lastHandoff = (t.handoffs || [])[(t.handoffs || []).length - 1];
  var who;
  if (isPaused) {
    who = "متوقفة مؤقتًا";
  } else if (st === "open" && t.assigned_agent && !isRunnableTool(t.assigned_agent)) {
    who = (t.auto_fallback && t.fallback_agent)
      ? ("هتشتغل بالبديل: " + toolLabel(t.fallback_agent))
      : ("جاهزة في " + toolLabel(t.assigned_agent));
  } else if (st === "in_progress") {
    who = "شغّال: " + toolLabel(owner || "coder");
  } else if (st === "in_review" && lastHandoff) {
    who = "سلّمها " + toolLabel(lastHandoff.from);
  } else if (st === "changes_requested") {
    who = "محتاجة تعديل";
  } else if (st === "approved") {
    who = "معتمدة ✓";
  } else if (st === "closed") {
    who = "مغلقة";
  } else {
    who = "هتشتغل تلقائي";
  }
  meta.appendChild(el("span", "", who));
  meta.appendChild(el("span", "sep", "·"));
  meta.appendChild(el("span", "", rel(t.updated_at)));
  foot.appendChild(meta);

  var btns = el("div", "card-btns");
  if (st !== "approved" && st !== "closed") {
    if (isPaused) {
      var playBtn = el("button", "mini-btn play", "▶ تشغيل");
      playBtn.type = "button";
      playBtn.title = "تشغيل المهمة";
      playBtn.addEventListener("click", function (e) { e.stopPropagation(); resumeTask(t.id); });
      btns.appendChild(playBtn);
    } else {
      if (st === "open" || st === "changes_requested") {
        var nowBtn = el("button", "mini-btn play", "▶ نفّذ الآن");
        nowBtn.type = "button";
        nowBtn.title = "تنفيذ المهمة الآن";
        nowBtn.addEventListener("click", function (e) { e.stopPropagation(); runTaskNow(t.id); });
        btns.appendChild(nowBtn);
      }
      var pauseBtn = el("button", "mini-btn pause", "⏸ إيقاف");
      pauseBtn.type = "button";
      pauseBtn.title = "إيقاف المهمة مؤقتًا";
      pauseBtn.addEventListener("click", function (e) { e.stopPropagation(); pauseTask(t.id); });
      btns.appendChild(pauseBtn);
    }
  }
  var delBtn = el("button", "mini-btn del", "حذف");
  delBtn.type = "button";
  delBtn.title = "حذف المهمة";
  delBtn.addEventListener("click", function (e) { e.stopPropagation(); deleteTask(t.id); });
  btns.appendChild(delBtn);
  foot.appendChild(btns);
  c.appendChild(foot);

  var flags = el("div", "flags");
  if (st === "in_progress") {
    var left = leaseLeft(t);
    if (left) flags.appendChild(el("span", left === "انتهى الاستلام" ? "late" : "", left));
  }
  if (t.reclaimed_count) flags.appendChild(el("span", "ret", "رجع للطابور " + t.reclaimed_count + "×"));
  if (flags.childNodes.length) c.appendChild(flags);
  c.addEventListener("click", function () { state.openId = t.id; render(); });
  return c;
}

function render() {
  var tasks = state.tasks;
  var byLane = {};
  LANES.forEach(function (l) { byLane[l.key] = []; });
  tasks.forEach(function (t) {
    var k = LANE_BY_STATUS[norm(t.status)] || "todo";
    (byLane[k] || byLane.todo).push(t);
  });
  LANES.forEach(function (lane) {
    var box = state.lanes[lane.key];
    if (!box) return;
    var scrollTop = box.body.scrollTop;
    var list = byLane[lane.key].slice().sort(function (a, b) {
      if (lane.key === "done" && norm(a.status) !== norm(b.status)) {
        return norm(a.status) === "approved" ? -1 : 1;
      }
      return String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
    });
    box.body.textContent = "";
    box.count.textContent = String(list.length);
    if (!list.length) box.body.appendChild(el("div", "empty", "لا توجد مهام هنا"));
    list.forEach(function (t) { box.body.appendChild(card(t)); });
    box.body.scrollTop = scrollTop;
  });

  var done = tasks.filter(function (t) { return norm(t.status) === "approved" || norm(t.status) === "closed"; }).length;
  var flight = tasks.filter(function (t) { return norm(t.status) === "in_review" || norm(t.status) === "in_progress"; }).length;
  var who = {};
  tasks.forEach(function (t) {
    if (norm(t.status) !== "in_progress") return;
    if (t.lease_expires_at && Date.parse(t.lease_expires_at) <= Date.now()) return;
    var owner = t.lease_owner || t.assignee;
    if (owner) who[owner] = true;
  });
  var names = Object.keys(who);
  var active = state.watcher && state.watcher.active;
  if (active && active.taskId) {
    var roleAr = active.kind === "review" ? "المراجع" : "المنفّذ";
    names.unshift(roleAr + " · " + active.taskId);
  }
  document.getElementById("statTotal").textContent = String(tasks.length);
  document.getElementById("statDone").textContent = tasks.length ? Math.round((done / tasks.length) * 100) + "%" : "0%";
  document.getElementById("statFlight").textContent = String(flight);
  document.getElementById("statWho").textContent = names.length ? names.join("، ") : "لا أحد";

  drawDrawer();
}

function drawDrawer() {
  var drawer = document.getElementById("drawer");
  var backdrop = document.getElementById("backdrop");
  var t = state.tasks.filter(function (x) { return x.id === state.openId; })[0];
  if (!t) {
    drawer.className = "";
    backdrop.className = "backdrop";
    return;
  }
  drawer.className = "open";
  backdrop.className = "backdrop on";
  document.getElementById("dId").textContent = t.id;
  var titleNode = document.getElementById("dTitle");
  titleNode.textContent = t.title;
  titleNode.setAttribute("dir", "auto");
  var body = document.getElementById("dBody");
  body.textContent = "";

  body.appendChild(el("h3", "", "الحالة"));
  body.appendChild(el("span", "pill", STATUS_AR[norm(t.status)] || norm(t.status)));

  var stopReason = state.watcher && state.watcher.stopped && state.watcher.stopped[t.id];
  if (stopReason) {
    var pbox = el("div", "park-box");
    pbox.appendChild(el("div", "", "توقّف المراقب عن هذه المهمة: " + stopReason));
    body.appendChild(pbox);
  }
  var actions = el("div", "drawer-actions");
  var st = norm(t.status);
  if ((st === "open" || st === "changes_requested") && !stopReason) {
    var runNowDrawerBtn = el("button", "btn-sm primary", "▶ نفّذ الآن");
    runNowDrawerBtn.addEventListener("click", function () { runTaskNow(t.id); });
    actions.appendChild(runNowDrawerBtn);
  }
  var waitingInteractive = (st === "open" || st === "changes_requested") && t.assigned_agent && !isRunnableTool(t.assigned_agent);
  if (waitingInteractive) {
    var copyBtn = el("button", "btn-sm", "نسخ برومبت لـ " + toolLabel(t.assigned_agent));
    copyBtn.addEventListener("click", function () {
      var promptText = buildAppPrompt(t);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(promptText).then(function () { setHint("تم نسخ البرومبت جاهز للصق في " + toolLabel(t.assigned_agent)); });
      } else {
        setHint("انسخ رقم المهمة: " + t.id);
      }
    });
    actions.appendChild(copyBtn);
    var toolInfo = (state.tools || []).filter(function (x) { return x.id === t.assigned_agent; })[0];
    if (toolInfo && toolInfo.launchPath) {
      var openAppBtn = el("button", "btn-sm", "افتح " + toolLabel(t.assigned_agent));
      openAppBtn.addEventListener("click", function () { launchApp(t.assigned_agent); });
      actions.appendChild(openAppBtn);
    }
    var fbTarget = t.fallback_agent || "opencode";
    var fbBtn = el("button", "btn-sm primary", "شغّلها تلقائي بـ " + toolLabel(fbTarget));
    fbBtn.addEventListener("click", function () { reassignTask(t.id, fbTarget); });
    actions.appendChild(fbBtn);
  }
  if (st !== "approved" && st !== "closed") {
    if (stopReason) {
      var retryBtn = el("button", "btn-sm primary", "▶ تشغيل المهمة");
      retryBtn.addEventListener("click", function () { resumeTask(t.id); });
      actions.appendChild(retryBtn);
    } else {
      var pauseBtn = el("button", "btn-sm warn", "⏸ إيقاف مؤقت");
      pauseBtn.addEventListener("click", function () { pauseTask(t.id); });
      actions.appendChild(pauseBtn);
    }
  }
  if (st === "approved" || st === "closed") {
    var reopenBtn = el("button", "btn-sm", "↻ إعادة فتح");
    reopenBtn.addEventListener("click", function () { reopenTask(t.id); });
    actions.appendChild(reopenBtn);
  }
  if (st !== "closed") {
    var closeBtn = el("button", "btn-sm", "إغلاق");
    closeBtn.addEventListener("click", function () { closeTask(t.id); });
    actions.appendChild(closeBtn);
  }
  var delBtn = el("button", "btn-sm danger", "حذف المهمة");
  delBtn.addEventListener("click", function () { deleteTask(t.id); });
  actions.appendChild(delBtn);
  if (actions.childNodes.length) body.appendChild(actions);

  if (t.description) {
    body.appendChild(el("h3", "", "الوصف"));
    var p = el("p", "", t.description);
    p.setAttribute("dir", "auto");
    body.appendChild(p);
  }

  body.appendChild(el("h3", "", "التفاصيل"));
  var kv = el("dl", "kv");
  function row(k, v, cls) {
    kv.appendChild(el("dt", "", k));
    var dd = el("dd", cls || "", v);
    dd.setAttribute("dir", "auto");
    kv.appendChild(dd);
  }
  row("المسؤول", t.lease_owner || toolLabel(t.assigned_agent || t.assignee));
  if (t.role_tag) row("التخصص", t.role_tag);
  if (t.fallback_agent) row("البديل", toolLabel(t.fallback_agent));
  if (t.lease_expires_at) row("الاستلام", leaseLeft(t) + " (" + t.lease_expires_at.replace("T", " ").slice(11, 16) + ")",
    leaseLeft(t) === "انتهى الاستلام" ? "stale" : "");
  row("آخر تحديث", rel(t.updated_at));
  row("أُنشئت", rel(t.created_at) + " بواسطة " + (t.created_by || "?"));
  if (t.reclaimed_count) row("رجعت للطابور", String(t.reclaimed_count) + " مرة");
  body.appendChild(kv);

  if (t.files && t.files.length) {
    body.appendChild(el("h3", "", "الملفات"));
    body.appendChild(listBlock(t.files));
  }

  var h = (t.handoffs || [])[(t.handoffs || []).length - 1];
  if (h) {
    body.appendChild(el("h3", "", "آخر تسليم · " + h.from + " · " + rel(h.at)));
    var hp = el("p", "", h.summary);
    hp.setAttribute("dir", "auto");
    body.appendChild(hp);
    [["الملفات المتغيرة", h.files_changed], ["المطلوب مراجعته", h.needs_review], ["خطوات التحقق", h.how_to_verify], ["ملاحظات معروفة", h.known_gaps]].forEach(function (pair) {
      if (!pair[1] || !pair[1].length) return;
      body.appendChild(el("h3", "", pair[0]));
      body.appendChild(listBlock(pair[1]));
    });
  }

  var r = (t.reviews || [])[(t.reviews || []).length - 1];
  if (r) {
    var verdictAr = r.verdict === "approved" ? "اعتماد" : "طلب تعديلات";
    body.appendChild(el("h3", "", "آخر مراجعة · " + r.reviewer + " · " + verdictAr + " · " + rel(r.at)));
    var rp = el("p", "", r.summary);
    rp.setAttribute("dir", "auto");
    body.appendChild(rp);
    (r.findings || []).forEach(function (f) {
      var box = el("div", "finding");
      if (f.severity) box.appendChild(el("span", "sev " + f.severity, f.severity));
      box.appendChild(el("div", "loc", (f.file || "") + (f.line ? ":" + f.line : "")));
      var pr = el("div", "", f.problem || "");
      pr.setAttribute("dir", "auto");
      box.appendChild(pr);
      if (f.impact) { var im = el("div", "note", "الأثر: " + f.impact); im.setAttribute("dir", "auto"); box.appendChild(im); }
      if (f.fix) { var fx = el("div", "note", "المقترح: " + f.fix); fx.setAttribute("dir", "auto"); box.appendChild(fx); }
      body.appendChild(box);
    });
    if (r.unverified && r.unverified.length) {
      body.appendChild(el("h3", "", "لم يتم التحقق منه"));
      body.appendChild(listBlock(r.unverified));
    }
  }

  var hist = (t.history || []).slice().reverse();
  if (hist.length) {
    body.appendChild(el("h3", "", "السجل"));
    var tl = el("div", "timeline");
    hist.forEach(function (e) {
      var rowEl = el("div", "row");
      rowEl.appendChild(el("div", "when", rel(e.at)));
      var what = el("div", "what");
      var b = el("b", "", e.actor || "?");
      what.appendChild(b);
      what.appendChild(document.createTextNode(" " + (ACTION_AR[e.action] || String(e.action || "").replace(/_/g, " "))));
      rowEl.appendChild(what);
      if (e.note) {
        var n = el("div", "note", e.note);
        n.setAttribute("dir", "auto");
        rowEl.appendChild(n);
      }
      tl.appendChild(rowEl);
    });
    body.appendChild(tl);
  }

  if (state.logTail && state.logTail.lines && state.logTail.lines.length && (!state.logTail.taskId || state.logTail.taskId === t.id)) {
    body.appendChild(el("h3", "", "مخرجات التشغيل المباشرة (" + (state.logTail.file || "") + ")"));
    body.appendChild(el("pre", "log-box", state.logTail.lines.join("\\n")));
  }
}

var hintTimer = null;
function setHint(text, bad) {
  var h = document.getElementById("hint");
  h.textContent = text || "";
  h.className = bad ? "bad" : "";
  if (hintTimer) clearTimeout(hintTimer);
  if (text) hintTimer = setTimeout(function () { h.textContent = ""; }, 6000);
}

var ROLE_SHORT = {
  opencode: "خلفية تلقائية",
  claude: "كود تلقائي",
  freebuff: "واجهات · تطبيق",
  antigravity: "تخطيط وكود",
  codex: "كود",
  copilot: "اختبارات · فتح فوري",
  devin: "صعبة",
  zed: "محرر"
};

function selectAgent(id) {
  state.selectedAgent = id || "";
  var t = (state.tools || []).filter(function (x) { return x.id === state.selectedAgent; })[0];
  document.getElementById("fbWrap").style.display = (state.selectedAgent && (!t || (!t.canRun && !t.canDispatch))) ? "" : "none";
  renderAgentChips();
}

function renderAgentChips() {
  var wrap = document.getElementById("agentChips");
  if (!wrap) return;
  var installedAll = (state.tools || []).filter(function (t) { return t.installed; });
  var items = [{ id: "", label: "تلقائي", sub: "OpenCode في الخلفية" }];
  installedAll.forEach(function (t) {
    if (t.id === "opencode") return;
    var sub = ROLE_SHORT[t.id] || "";
    if (t.id === "antigravity") sub = t.canRun ? "تخطيط وكود · تلقائي" : "تخطيط وكود · تطبيق";
    items.push({ id: t.id, label: t.label, sub: sub });
  });
  wrap.textContent = "";
  items.forEach(function (item) {
    var b = el("button", "chip" + (state.selectedAgent === item.id ? " on" : ""), item.label);
    b.type = "button";
    if (item.sub) b.appendChild(el("small", "", item.sub));
    b.addEventListener("click", function () { selectAgent(item.id); });
    wrap.appendChild(b);
  });
}

function addTask() {
  var box = document.getElementById("taskInput");
  var raw = box.value.trim();
  if (!raw) { setHint("اكتب المهمة الأول", true); return; }
  var lines = raw.split("\\n");
  var title = lines[0].trim();
  var description = lines.slice(1).join("\\n").trim();
  var assignTo = state.selectedAgent || "";
  var toolObj = (state.tools || []).filter(function (x) { return x.id === assignTo; })[0];
  var roleTag = (toolObj && toolObj.defaultRole) || "";
  var autoFallback = Boolean(assignTo && (!toolObj || (!toolObj.canRun && !toolObj.canDispatch)) && document.getElementById("taskFallbackChk").checked);
  var fallbackTo = autoFallback ? "opencode" : "";
  var btn = document.getElementById("addBtn");
  btn.disabled = true;
  fetch("/api/tasks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: title, description: description, assign_to: assignTo, role_tag: roleTag, fallback_to: fallbackTo, auto_fallback: autoFallback })
  }).then(function (r) { return r.json(); }).then(function (d) {
    btn.disabled = false;
    if (!d.ok) { setHint(d.error || "تعذر إضافة المهمة", true); return; }
    box.value = "";
    box.focus();
    if (d.autoRun) {
      setHint("أُضيفت " + (d.id || "") + " وبدأ التنفيذ فورًا (" + (assignTo ? toolLabel(assignTo) : "OpenCode") + ")");
    } else if (assignTo) {
      var dummyTask = { id: d.id || "T-NEW", title: title, description: description, assigned_agent: assignTo };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(buildAppPrompt(dummyTask)).catch(function () {});
      }
      setHint("أُضيفت " + (d.id || "") + " ونُسخ البرومبت — اضغط ▶ نفّذ الآن لفتح " + toolLabel(assignTo));
    } else {
      setHint("أُضيفت " + (d.id || "") + " (تلقائي)");
    }
    tick();
  }).catch(function () {
    btn.disabled = false;
    setHint("السيرفر لا يستجيب", true);
  });
}

function optionsSignature(select) {
  return Array.prototype.map.call(select.options, function (o) { return o.value; }).join(",");
}

function fillModels(sel, models, current, visible) {
  sel.style.display = visible ? "" : "none";
  if (!visible) return;
  var list = models.slice();
  if (current && list.indexOf(current) === -1) list.unshift(current);
  var sig = list.join(",");
  if (optionsSignature(sel) !== sig) {
    sel.textContent = "";
    var autoOpt = document.createElement("option");
    autoOpt.value = "";
    autoOpt.textContent = "الموديل الافتراضي";
    sel.appendChild(autoOpt);
    list.forEach(function (m) {
      var opt = document.createElement("option");
      opt.value = m;
      opt.textContent = m;
      sel.appendChild(opt);
    });
  }
  if (document.activeElement !== sel) sel.value = current || "";
}

function fillTools(data) {
  var tools = data.tools || [];
  state.tools = tools;
  state.models = data.models || [];
  var runnable = tools.filter(function (t) { return t.installed && t.canRun; });
  var cfg = data.config || {};
  var wanted = [
    { sel: document.getElementById("coderTool"), modelSel: document.getElementById("coderModel"), value: cfg.coderTool, model: cfg.coderModel },
    { sel: document.getElementById("reviewerTool"), modelSel: document.getElementById("reviewerModel"), value: cfg.reviewerTool, model: cfg.reviewerModel }
  ];
  var note = document.getElementById("toolsNote");
  if (!runnable.length) {
    note.textContent = "لا توجد أداة متسطبة تنفّذ المهام — سطّب OpenCode";
    note.className = "note bad";
  } else {
    var clients = tools.filter(function (t) { return t.installed && !t.canRun; }).map(function (t) { return t.label; });
    note.textContent = "التنفيذ: " + runnable.map(function (t) { return t.label; }).join("، ") + (clients.length ? " · متصلة: " + clients.join("، ") : "");
    note.className = "note";
  }
  wanted.forEach(function (item) {
    var sel = item.sel;
    var signature = runnable.map(function (t) { return t.id; }).join(",");
    if (optionsSignature(sel) !== signature) {
      sel.textContent = "";
      runnable.forEach(function (t) {
        var opt = document.createElement("option");
        opt.value = t.id;
        opt.textContent = t.label;
        sel.appendChild(opt);
      });
    }
    if (document.activeElement !== sel && item.value && sel.value !== item.value) sel.value = item.value;
    sel.disabled = !runnable.length;
    fillModels(item.modelSel, state.models, item.model, (sel.value || item.value) === "opencode" && state.models.length > 0);
  });

  renderAgentChips();
}

function refreshControls(data) {
  var w = data.watcher || {};
  state.watcher = w;
  state.logTail = data.logTail || null;
  var btn = document.getElementById("watcherBtn");
  var text = document.getElementById("wText");
  var dot = document.getElementById("wDot");
  if (w.running) {
    text.textContent = w.active && w.active.taskId
      ? ((w.active.kind === "review" ? "بيراجع " : "بينفّذ ") + w.active.taskId)
      : "التلقائي شغّال";
    btn.textContent = "إيقاف";
    btn.disabled = false;
    dot.className = "dot in_progress";
  } else {
    text.textContent = "التلقائي متوقف";
    btn.textContent = "تشغيل";
    btn.disabled = false;
    dot.className = "dot";
  }
  var liveBar = document.getElementById("liveBar");
  var liveLine = document.getElementById("liveLine");
  var liveLabel = document.getElementById("liveLabel");
  var lines = (state.logTail && state.logTail.lines) || [];
  if (lines.length && w.active && w.active.taskId) {
    liveBar.className = "live-bar on";
    liveLabel.textContent = (w.active.kind === "review" ? "جاري مراجعة " : "جاري تنفيذ ") + w.active.taskId + ":";
    liveLine.textContent = lines[lines.length - 1];
  } else if (lines.length && w.lastEvent) {
    liveBar.className = "live-bar on";
    liveLabel.textContent = "آخر خطوة:";
    liveLine.textContent = lines[lines.length - 1];
  } else {
    liveBar.className = "live-bar";
  }
}

function saveTool(role, tool, model) {
  fetch("/api/config", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ role: role, tool: tool, model: model })
  }).then(function (r) { return r.json(); }).then(function (d) {
    setHint(d.ok ? "تم الحفظ في الإعدادات" : (d.error || "تعذر الحفظ"), !d.ok);
    tick();
  }).catch(function () { setHint("تعذر الحفظ", true); });
}

function postJson(url, payload, okMsg, cb) {
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload || {})
  }).then(function (r) { return r.json(); }).then(function (d) {
    setHint(d.ok ? okMsg : (d.error || "حدث خطأ"), !d.ok);
    if (d.ok && cb) cb(d);
    tick();
  }).catch(function () { setHint("تعذر الوصول للسيرفر", true); });
}

function pauseTask(id) {
  postJson("/api/tasks/pause", { id: id }, "تم إيقاف المهمة " + id + " مؤقتًا");
}

function resumeTask(id) {
  postJson("/api/tasks/resume", { id: id }, "تم تشغيل المهمة " + id);
}

function runTaskNow(id) {
  var t = state.tasks.filter(function (x) { return x.id === id; })[0];
  fetch("/api/tasks/run-now", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: id })
  }).then(function (r) { return r.json(); }).then(function (d) {
    if (!d.ok) { setHint(d.error || "تعذر تشغيل المهمة", true); return; }
    if (d.mode === "gui_launch" && t) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(buildAppPrompt(t)).catch(function () {});
      }
      setHint("تم فتح " + (d.label || "التطبيق") + " ونسخ البرومبت — اعمل Ctrl+V في التطبيق");
    } else if (d.mode === "copilot") {
      setHint("تم فتح VS Code Copilot وإرسال المهمة " + id);
    } else {
      setHint("بدأ تنفيذ المهمة " + id + " فورًا");
    }
    tick();
  }).catch(function () { setHint("تعذر الوصول للسيرفر", true); });
}

function retryTask(id) {
  resumeTask(id);
}

function closeTask(id) {
  postJson("/api/tasks/close", { id: id }, "أُغلقت المهمة " + id);
}

function reopenTask(id) {
  postJson("/api/tasks/reopen", { id: id }, "تمت إعادة فتح المهمة " + id);
}

function deleteTask(id) {
  postJson("/api/tasks/delete", { id: id }, "تم حذف المهمة " + id, function () {
    if (state.openId === id) state.openId = null;
  });
}

function reassignTask(id, target) {
  postJson("/api/tasks/reassign", { id: id, assign_to: target }, "تم التحويل إلى " + toolLabel(target));
}

function launchApp(tool) {
  fetch("/api/launch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tool: tool })
  }).then(function (r) { return r.json(); }).then(function (d) {
    setHint(d.ok ? "تم فتح " + toolLabel(tool) : (d.error || "تعذر فتح التطبيق"), !d.ok);
  }).catch(function () { setHint("تعذر الوصول للسيرفر", true); });
}

document.getElementById("settingsToggleBtn").addEventListener("click", function () {
  var bar = document.getElementById("settingsBar");
  bar.className = bar.className.indexOf("collapsed") === -1 ? "bar collapsed" : "bar";
});

function switchProject(dir) {
  fetch("/api/project", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: dir })
  }).then(function (r) { return r.json(); }).then(function (d) {
    if (!d.ok) { setHint(d.error || "تعذر تغيير المشروع", true); return; }
    document.getElementById("projEdit").className = "proj-edit";
    state.openId = null;
    setHint("تم التحويل إلى " + d.project);
    tick();
  }).catch(function () { setHint("تعذر الوصول للسيرفر", true); });
}

document.getElementById("addBtn").addEventListener("click", addTask);
document.getElementById("taskInput").addEventListener("keydown", function (e) {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); addTask(); }
});
document.getElementById("coderTool").addEventListener("change", function (e) {
  saveTool("coder", e.target.value, document.getElementById("coderModel").value);
});
document.getElementById("reviewerTool").addEventListener("change", function (e) {
  saveTool("review", e.target.value, document.getElementById("reviewerModel").value);
});
document.getElementById("coderModel").addEventListener("change", function (e) {
  saveTool("coder", document.getElementById("coderTool").value, e.target.value);
});
document.getElementById("reviewerModel").addEventListener("change", function (e) {
  saveTool("review", document.getElementById("reviewerTool").value, e.target.value);
});
document.getElementById("projToggleBtn").addEventListener("click", function () {
  var box = document.getElementById("projEdit");
  var open = box.className.indexOf("open") === -1;
  box.className = open ? "proj-edit open" : "proj-edit";
  if (open) {
    var inp = document.getElementById("projInput");
    inp.value = state.project || "";
    inp.focus();
  }
});
document.getElementById("projSaveBtn").addEventListener("click", function () {
  switchProject(document.getElementById("projInput").value.trim());
});
document.getElementById("projInput").addEventListener("keydown", function (e) {
  if (e.key === "Enter") { e.preventDefault(); switchProject(e.target.value.trim()); }
});
document.getElementById("projBrowseBtn").addEventListener("click", function () {
  var btn = document.getElementById("projBrowseBtn");
  btn.disabled = true;
  fetch("/api/browse", { method: "POST" }).then(function (r) { return r.json(); }).then(function (d) {
    btn.disabled = false;
    if (d.ok && d.path) {
      document.getElementById("projInput").value = d.path;
      switchProject(d.path);
    } else if (!d.canceled && d.error) {
      setHint(d.error, true);
    }
  }).catch(function () { btn.disabled = false; });
});
document.getElementById("watcherBtn").addEventListener("click", function () {
  var isStop = document.getElementById("watcherBtn").textContent === "إيقاف";
  fetch(isStop ? "/api/watcher/stop" : "/api/watcher/start", { method: "POST" })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      setHint(d.ok ? (isStop ? "تم إيقاف المراقب" : "المراقب يعمل الآن") : (d.error || ""), !d.ok);
      tick();
    })
    .catch(function () { setHint("تعذر الوصول للسيرفر", true); });
});
document.getElementById("dClose").addEventListener("click", function () { state.openId = null; drawDrawer(); });
document.getElementById("backdrop").addEventListener("click", function () { state.openId = null; drawDrawer(); });
document.addEventListener("keydown", function (e) { if (e.key === "Escape") { state.openId = null; drawDrawer(); } });

async function tick() {
  try {
    var res = await fetch("/api/queue", { cache: "no-store" });
    var data = await res.json();
    state.tasks = data.tasks || [];
    state.project = data.project || "";
    document.getElementById("queuePath").textContent = data.queue_file || "";
    fillTools(data);
    refreshControls(data);
    render();
  } catch (err) {
    document.getElementById("statWho").textContent = "غير متصل";
  }
}

var deep = new URLSearchParams(location.search).get("open");
if (deep) state.openId = deep;
buildLanes();
tick();
setInterval(tick, 2000);
</script>
</body>
</html>`;

function readLatestRunLog() {
  const runsDir = path.join(queueDir(), "watcher-runs");
  try {
    const files = fs.readdirSync(runsDir)
      .filter((f) => f.endsWith(".log"))
      .map((f) => ({ name: f, full: path.join(runsDir, f), mtime: fs.statSync(path.join(runsDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    if (!files.length) return null;
    const target = files[0];
    const st = fs.statSync(target.full);
    const start = Math.max(0, st.size - 16384);
    const fd = fs.openSync(target.full, "r");
    let raw = "";
    try {
      const buf = Buffer.alloc(st.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      raw = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
    const clean = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
    const idx = clean.indexOf("---- output ----");
    const body = idx !== -1 ? clean.slice(idx + 16) : clean;
    const lines = body.split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l && !/^----\s*exit\b/i.test(l.trim()))
      .slice(-40);
    const taskMatch = /task (T-\d+)/i.exec(clean);
    return { file: target.name, taskId: taskMatch ? taskMatch[1].toUpperCase() : null, lines };
  } catch {
    return null;
  }
}

function runQueueTool(toolName, payloadObj) {
  const cli = serverCli();
  if (!fs.existsSync(cli)) return { ok: false, status: 500, error: "server.mjs not found" };
  const qd = queueDir();
  fs.mkdirSync(qd, { recursive: true });
  const payloadFile = path.join(qd, "dashboard-tool-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6) + ".json");
  fs.writeFileSync(payloadFile, JSON.stringify(payloadObj || {}));
  const result = spawnSync(process.execPath, [cli, "call", toolName, "@" + payloadFile], {
    cwd: currentRepo,
    encoding: "utf8"
  });
  try { fs.unlinkSync(payloadFile); } catch { /* best effort */ }
  if (result.status !== 0) {
    return { ok: false, status: 500, error: String(result.stderr || toolName + " failed").trim().slice(0, 300) };
  }
  return { ok: true, stdout: result.stdout || "" };
}

function clearTaskWatcherState(id) {
  const stFile = watcherStateFile();
  const ws = readWatcherState();
  if (ws.stopped && ws.stopped[id]) delete ws.stopped[id];
  if (ws.dispatched) {
    for (const k of Object.keys(ws.dispatched)) {
      if (k === id || k.startsWith(id + "#")) delete ws.dispatched[k];
    }
  }
  if (ws.attempts) {
    for (const k of Object.keys(ws.attempts)) {
      if (k === id || k.startsWith(id + "#")) delete ws.attempts[k];
    }
  }
  if (ws.lastRunAt) {
    for (const k of Object.keys(ws.lastRunAt)) {
      if (k.includes(":" + id + "#")) delete ws.lastRunAt[k];
    }
  }
  fs.mkdirSync(queueDir(), { recursive: true });
  fs.writeFileSync(stFile, JSON.stringify(ws, null, 2) + "\n");
}

const server = http.createServer((req, res) => {
  const url = (req.url || "/").split("?")[0];
  if (url === "/" || url === "/index.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(PAGE);
    return;
  }
  if (url === "/api/queue") {
    const payload = readQueue();
    payload.generated_at = new Date().toISOString();
    payload.watcher = watcherStatus();
    const cfg = readConfig();
    payload.config = {
      file: configFile(),
      coderTool: toolOfEntry(cfg.coder),
      reviewerTool: toolOfEntry(cfg.review),
      coderModel: (cfg.coder && cfg.coder.model) || "",
      reviewerModel: (cfg.review && cfg.review.model) || "",
      coder: cfg.coder || null,
      review: cfg.review || null
    };
    payload.tools = detectTools();
    payload.models = cachedModels;
    payload.logTail = readLatestRunLog();
    sendJson(res, 200, payload);
    return;
  }

  if (url === "/api/tasks" && req.method === "POST") {
    readBody(req).then((body) => {
      let input = {};
      try { input = JSON.parse(body || "{}"); } catch { input = {}; }
      const title = String(input.title || "").trim().slice(0, 200);
      const description = String(input.description || "").trim().slice(0, 4000);
      const assign_to = String(input.assign_to || "").trim().slice(0, 60) || undefined;
      const fallback_to = String(input.fallback_to || "").trim().slice(0, 60) || undefined;
      const auto_fallback = Boolean(input.auto_fallback);
      const role_tag = String(input.role_tag || "").trim().slice(0, 60) || undefined;
      if (!title) { sendJson(res, 400, { ok: false, error: "العنوان مطلوب" }); return; }
      const r = runQueueTool("task_create", { title, description, assign_to, fallback_to, auto_fallback, role_tag, created_by: "user" });
      if (!r.ok) { sendJson(res, r.status, { ok: false, error: r.error }); return; }
      const id = (/\b(T-\d+)\b/.exec(r.stdout || "") || [])[1] || null;
      const tools = detectTools();
      const targetTool = assign_to ? tools.find((t) => t.id === assign_to) : null;
      const autoRun = Boolean(!assign_to || auto_fallback || (targetTool && (targetTool.canRun || targetTool.canDispatch)));
      if (autoRun && !watcherStatus().running) startWatcherChild();
      sendJson(res, 200, { ok: true, id, autoRun });
    }).catch((err) => sendJson(res, 400, { ok: false, error: String(err.message || err) }));
    return;
  }

  if (url === "/api/tasks/run-now" && req.method === "POST") {
    readBody(req).then((body) => {
      const input = JSON.parse(body || "{}");
      const id = String(input.id || "").trim().toUpperCase();
      if (!id) { sendJson(res, 400, { ok: false, error: "رقم المهمة مطلوب" }); return; }
      const task = readQueue().tasks.find((t) => t.id === id);
      if (!task) { sendJson(res, 404, { ok: false, error: "المهمة غير موجودة" }); return; }
      clearTaskWatcherState(id);
      const assigned = String(task.assigned_agent || "").trim().toLowerCase();
      const tools = detectTools();
      const targetTool = assigned ? tools.find((t) => t.id === assigned) : null;
      const canAuto = !assigned || Boolean(task.auto_fallback && task.fallback_agent) || Boolean(targetTool && (targetTool.canRun || targetTool.canDispatch));
      if (canAuto) {
        if (!watcherStatus().running) startWatcherChild();
        sendJson(res, 200, { ok: true, id, mode: assigned === "copilot" ? "copilot" : "watcher" });
        return;
      }
      if (targetTool && targetTool.launchPath) {
        const args = ["copilot", "antigravity", "zed", "devin"].includes(assigned) ? [currentRepo] : [];
        try {
          const child = spawn(targetTool.launchPath, args, {
            cwd: currentRepo,
            detached: true,
            stdio: "ignore",
            shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(targetTool.launchPath)
          });
          child.on("error", () => {});
          child.unref();
          sendJson(res, 200, { ok: true, id, mode: "gui_launch", label: targetTool.label });
          return;
        } catch (err) {
          sendJson(res, 500, { ok: false, error: String(err.message || err) });
          return;
        }
      }
      sendJson(res, 400, { ok: false, error: "الأداة لا تدعم التشغيل المباشر وليس لها مسار فتح" });
    }).catch((err) => sendJson(res, 400, { ok: false, error: String(err.message || err) }));
    return;
  }

  if (url === "/api/tasks/reassign" && req.method === "POST") {
    readBody(req).then((body) => {
      const input = JSON.parse(body || "{}");
      const id = String(input.id || "").trim().toUpperCase();
      const assign_to = String(input.assign_to || "").trim();
      if (!id) { sendJson(res, 400, { ok: false, error: "رقم المهمة مطلوب" }); return; }
      const r = runQueueTool("task_reassign", {
        id,
        assign_to,
        actor: "user",
        note: "تحويل المهمة إلى " + (assign_to || "auto")
      });
      if (!r.ok) { sendJson(res, r.status, { ok: false, error: r.error }); return; }
      clearTaskWatcherState(id);
      if ((!assign_to || assign_to === "opencode") && !watcherStatus().running) startWatcherChild();
      sendJson(res, 200, { ok: true, id, assign_to });
    }).catch((err) => sendJson(res, 400, { ok: false, error: String(err.message || err) }));
    return;
  }

  if (url === "/api/launch" && req.method === "POST") {
    readBody(req).then((body) => {
      const input = JSON.parse(body || "{}");
      const toolId = String(input.tool || "").trim();
      const tool = detectTools().find((t) => t.id === toolId);
      if (!tool || !tool.launchPath) {
        sendJson(res, 400, { ok: false, error: "لم يتم العثور على مسار تشغيل للأداة: " + toolId });
        return;
      }
      const args = ["copilot", "antigravity", "zed", "devin"].includes(toolId) ? [currentRepo] : [];
      try {
        const child = spawn(tool.launchPath, args, {
          cwd: currentRepo,
          detached: true,
          stdio: "ignore",
          shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(tool.launchPath)
        });
        child.on("error", () => {});
        child.unref();
        sendJson(res, 200, { ok: true, tool: toolId });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: String(err.message || err) });
      }
    }).catch((err) => sendJson(res, 400, { ok: false, error: String(err.message || err) }));
    return;
  }

  if (url === "/api/tasks/pause" && req.method === "POST") {
    readBody(req).then((body) => {
      const input = JSON.parse(body || "{}");
      const id = String(input.id || "").trim().toUpperCase();
      if (!id) { sendJson(res, 400, { ok: false, error: "رقم المهمة مطلوب" }); return; }
      const stFile = watcherStateFile();
      const ws = readWatcherState();
      ws.stopped = ws.stopped || {};
      ws.stopped[id] = "أوقفها المستخدم";
      fs.mkdirSync(queueDir(), { recursive: true });
      fs.writeFileSync(stFile, JSON.stringify(ws, null, 2) + "\n");
      const task = readQueue().tasks.find((t) => t.id === id);
      if (task && task.status === "in_progress") {
        runQueueTool("task_release", { id, agent: "user", note: "paused by user" });
      }
      sendJson(res, 200, { ok: true, id });
    }).catch((err) => sendJson(res, 400, { ok: false, error: String(err.message || err) }));
    return;
  }

  if ((url === "/api/tasks/resume" || url === "/api/tasks/retry") && req.method === "POST") {
    readBody(req).then((body) => {
      const input = JSON.parse(body || "{}");
      const id = String(input.id || "").trim().toUpperCase();
      if (!id) { sendJson(res, 400, { ok: false, error: "رقم المهمة مطلوب" }); return; }
      clearTaskWatcherState(id);
      if (!watcherStatus().running) startWatcherChild();
      sendJson(res, 200, { ok: true, id });
    }).catch((err) => sendJson(res, 400, { ok: false, error: String(err.message || err) }));
    return;
  }

  if (url === "/api/tasks/delete" && req.method === "POST") {
    readBody(req).then((body) => {
      const input = JSON.parse(body || "{}");
      const id = String(input.id || "").trim().toUpperCase();
      if (!id) { sendJson(res, 400, { ok: false, error: "رقم المهمة مطلوب" }); return; }
      const r = runQueueTool("task_delete", { id });
      if (!r.ok) { sendJson(res, r.status, { ok: false, error: r.error }); return; }
      clearTaskWatcherState(id);
      sendJson(res, 200, { ok: true, id });
    }).catch((err) => sendJson(res, 400, { ok: false, error: String(err.message || err) }));
    return;
  }

  if (url === "/api/tasks/reopen" && req.method === "POST") {
    readBody(req).then((body) => {
      const input = JSON.parse(body || "{}");
      const id = String(input.id || "").trim().toUpperCase();
      if (!id) { sendJson(res, 400, { ok: false, error: "رقم المهمة مطلوب" }); return; }
      const r = runQueueTool("task_reopen", { id, agent: "user", note: "reopened from dashboard" });
      if (!r.ok) { sendJson(res, r.status, { ok: false, error: r.error }); return; }
      clearTaskWatcherState(id);
      if (!watcherStatus().running) startWatcherChild();
      sendJson(res, 200, { ok: true, id });
    }).catch((err) => sendJson(res, 400, { ok: false, error: String(err.message || err) }));
    return;
  }

  if (url === "/api/tasks/close" && req.method === "POST") {
    readBody(req).then((body) => {
      const input = JSON.parse(body || "{}");
      const id = String(input.id || "").trim().toUpperCase();
      if (!id) { sendJson(res, 400, { ok: false, error: "رقم المهمة مطلوب" }); return; }
      const r = runQueueTool("task_close", { id, agent: "user", note: "closed from dashboard" });
      if (!r.ok) { sendJson(res, r.status, { ok: false, error: r.error }); return; }
      sendJson(res, 200, { ok: true, id });
    }).catch((err) => sendJson(res, 400, { ok: false, error: String(err.message || err) }));
    return;
  }

  if (url === "/api/config" && req.method === "POST") {
    readBody(req).then((body) => {
      const input = JSON.parse(body || "{}");
      const role = input.role === "review" ? "review" : input.role === "coder" ? "coder" : null;
      const tool = String(input.tool || "");
      const model = input.model !== undefined ? String(input.model || "").trim() : undefined;
      if (!role) { sendJson(res, 400, { ok: false, error: "role must be coder or review" }); return; }
      if (tool === "custom") { sendJson(res, 200, { ok: true, unchanged: true }); return; }
      const cfg = readConfig();
      const keptModel = model !== undefined ? (model || undefined) : (cfg[role] && cfg[role].model);
      const entry = entryFor(tool, tool === "opencode" ? keptModel : undefined);
      const installed = detectTools().find((t) => t.id === tool);
      if (!entry) { sendJson(res, 400, { ok: false, error: "أداة غير معروفة: " + tool }); return; }
      if (!installed || !installed.installed) {
        sendJson(res, 400, { ok: false, error: (installed ? installed.label : tool) + " غير متسطبة على الجهاز" });
        return;
      }
      if (!installed.canRun) {
        sendJson(res, 400, { ok: false, error: installed.label + " ماعندهاش تشغيل من غير تدخل، اختار أداة تانية" });
        return;
      }
      const file = configFile();
      cfg[role] = entry;
      cfg.queueCli = cfg.queueCli || "server.mjs";
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
      sendJson(res, 200, { ok: true, file });
    }).catch((err) => sendJson(res, 400, { ok: false, error: String(err.message || err) }));
    return;
  }

  if (url === "/api/project" && req.method === "POST") {
    readBody(req).then(async (body) => {
      const input = JSON.parse(body || "{}");
      const raw = String(input.path || "").trim().replace(/^"(.*)"$/, "$1");
      if (!raw) { sendJson(res, 400, { ok: false, error: "اكتب مسار مجلد المشروع" }); return; }
      const resolved = path.resolve(raw);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        sendJson(res, 400, { ok: false, error: "المجلد غير موجود: " + resolved });
        return;
      }
      const wasRunning = watcherStatus().running;
      if (wasRunning) await stopWatcherChild();
      currentRepo = findRepoRoot(resolved);
      try { fs.writeFileSync(path.join(HERE, "project.txt"), currentRepo + "\n"); } catch { /* ignore */ }
      repairConfig(configFile());
      if (wasRunning) startWatcherChild();
      sendJson(res, 200, { ok: true, project: currentRepo, queue_file: queueFile() });
    }).catch((err) => sendJson(res, 400, { ok: false, error: String(err.message || err) }));
    return;
  }

  if (url === "/api/browse" && req.method === "POST") {
    if (process.platform !== "win32") {
      sendJson(res, 400, { ok: false, error: "اختيار المجلد بالنافذة متاح على ويندوز فقط" });
      return;
    }
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "$f = New-Object System.Windows.Forms.Form;",
      "$f.TopMost = $true;",
      "$d = New-Object System.Windows.Forms.FolderBrowserDialog;",
      "$d.Description = 'اختيار مجلد المشروع';",
      "$d.SelectedPath = " + JSON.stringify(currentRepo) + ";",
      "if ($d.ShowDialog($f) -eq 'OK') { Write-Output $d.SelectedPath }",
      "$f.Dispose()"
    ].join(" ");
    const child = spawn("powershell", ["-NoProfile", "-STA", "-Command", ps], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true
    });
    let out = "";
    let done = false;
    const finish = (body) => {
      if (done) return;
      done = true;
      clearTimeout(tm);
      sendJson(res, 200, body);
    };
    const tm = setTimeout(() => { try { child.kill(); } catch {} finish({ ok: false, canceled: true }); }, 60000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => { out += d; });
    child.on("error", () => finish({ ok: false, error: "تعذر فتح نافذة اختيار المجلد" }));
    child.on("close", () => {
      const picked = out.trim();
      if (!picked) finish({ ok: false, canceled: true });
      else finish({ ok: true, path: picked });
    });
    return;
  }

  if (url === "/api/watcher/start" && req.method === "POST") {
    const status = watcherStatus();
    if (status.running && !status.mine) {
      sendJson(res, 200, { ok: false, error: "المراقب شغال بالفعل من نافذة تانية", watcher: status });
      return;
    }
    if (!fs.existsSync(WATCHER_SCRIPT)) {
      sendJson(res, 500, { ok: false, error: "watcher.mjs not found" });
      return;
    }
    const next = startWatcherChild();
    sendJson(res, 200, { ok: true, watcher: next });
    return;
  }

  if (url === "/api/watcher/stop" && req.method === "POST") {
    stopWatcherChild().then(() => {
      sendJson(res, 200, { ok: true, watcher: watcherStatus() });
    });
    return;
  }

  res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  res.end("not found");
});

function sendJson(res, code, body) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > 100000) { reject(new Error("body too large")); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

process.on("SIGINT", () => { if (watcherChild) watcherChild.kill("SIGTERM"); process.exit(0); });
process.on("SIGTERM", () => { if (watcherChild) watcherChild.kill("SIGTERM"); process.exit(0); });
process.on("exit", () => { if (watcherChild) { try { watcherChild.kill("SIGTERM"); } catch { /* gone */ } } });

function rememberPort(port) {
  try {
    fs.mkdirSync(queueDir(), { recursive: true });
    fs.writeFileSync(path.join(queueDir(), "dashboard.port"), String(port));
  } catch { /* the page is already up; the port file is a convenience */ }
}

// First free port from BASE_PORT upwards: an old dashboard still holding 7777 can
// never stop this one from starting, it just moves to 7778.
function listen(port, triesLeft) {
  const onError = (err) => {
    server.removeListener("error", onError);
    if (err.code === "EADDRINUSE" && triesLeft > 0) {
      listen(port + 1, triesLeft - 1);
      return;
    }
    console.error("dashboard could not start on port " + port + ": " + err.message);
    process.exit(1);
  };
  server.on("error", onError);
  server.listen(port, "127.0.0.1", () => {
    server.removeListener("error", onError);
    const bound = server.address().port;
    rememberPort(bound);
    console.log("agent queue dashboard: http://localhost:" + bound);
    console.log("queue file: " + queueFile());
    console.log("project: " + currentRepo);
    if (process.env.AGENT_QUEUE_AUTO_WATCHER === "1" || process.argv.includes("--watcher")) {
      startWatcherChild();
    }
  });
}

const repaired = repairConfig(configFile());
if (repaired.changes.length) console.log("watcher config fixed: " + repaired.changes.join("; "));
refreshModelsAsync();
listen(BASE_PORT, 40);
