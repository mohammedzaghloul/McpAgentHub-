#!/usr/bin/env node
/**
 * start.mjs — dashboard + watcher in one window.
 *
 *   node start.mjs                  # work on the folder you are in
 *   node start.mjs C:\code\myrepo   # work on another folder
 *   node start.mjs --no-watcher     # dashboard only
 *   node start.mjs --no-open        # do not open the browser
 *
 * The tool config is checked first, so a config that names a CLI this machine does
 * not have is repaired before the watcher starts. The browser is opened on the port
 * the dashboard actually bound, not on 7777 blindly.
 */
import path from "node:path";
import fs from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flags = args.filter((a) => a.startsWith("--"));
const target = args.find((a) => !a.startsWith("--")) || process.cwd();
const cwd = path.resolve(target);

const wantDashboard = !flags.includes("--no-dashboard");
const wantWatcher = !flags.includes("--no-watcher");
const wantOpen = wantDashboard && !flags.includes("--no-open");

const children = [];
let closing = false;
let opened = false;

function openBrowser(url) {
  if (opened) return;
  opened = true;
  const cmd = process.platform === "win32"
    ? { file: "cmd", args: ["/c", "start", "", url] }
    : process.platform === "darwin"
      ? { file: "open", args: [url] }
      : { file: "xdg-open", args: [url] };
  try {
    const opener = spawn(cmd.file, cmd.args, { stdio: "ignore", detached: true, windowsHide: true });
    opener.on("error", () => {});
    opener.unref();
  } catch { /* no browser here; the URL is printed either way */ }
}

function shutdown(code) {
  if (closing) return;
  closing = true;
  for (const child of children) {
    try { child.kill("SIGTERM"); } catch { /* already gone */ }
  }
  setTimeout(() => process.exit(code), 150);
}

function run(name, script, extraEnv = {}) {
  const child = spawn(process.execPath, [path.join(HERE, script)], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...extraEnv }
  });
  const prefix = "[" + name + "] ";
  const forward = (stream) => {
    stream.setEncoding("utf8");
    let buf = "";
    stream.on("data", (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, idx).replace(/\r$/, "");
        buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        console.log(prefix + line);
        if (name === "dashboard" && wantOpen) {
          const match = /http:\/\/localhost:(\d+)/.exec(line);
          if (match) openBrowser("http://localhost:" + match[1] + "/");
        }
      }
    });
  };
  forward(child.stdout);
  forward(child.stderr);
  child.on("error", (err) => {
    console.log(prefix + "could not start: " + err.message);
    if (name === "dashboard") shutdown(1);
  });
  child.on("exit", (code) => {
    console.log(prefix + "exited (" + code + ")");
    // The dashboard is the window he watches; a watcher that stops (missing config,
    // missing CLI) should not take the page down with it.
    if (name === "watcher") {
      console.log("[watcher] stopped. The dashboard keeps running; fix the reason above and start it again from the page.");
      return;
    }
    shutdown(code || 0);
  });
  children.push(child);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
  console.error("project folder not found: " + cwd);
  process.exit(1);
}

const setTool = path.join(HERE, "set-tool.mjs");
if (fs.existsSync(setTool)) {
  const check = spawnSync(process.execPath, [setTool, "--auto", "--quiet"], { cwd: HERE, encoding: "utf8" });
  const line = String(check.stdout || "").trim();
  if (line) console.log(line);
  if (check.status !== 0) {
    console.log(String(check.stderr || "").trim());
    console.log("no background tool is installed; the dashboard still starts, but tasks will wait.");
  }
}

console.log("project: " + cwd);
console.log("pack:    " + HERE);
if (wantDashboard) run("dashboard", "dashboard.mjs", wantWatcher ? { AGENT_QUEUE_AUTO_WATCHER: "1" } : {});
else if (wantWatcher) run("watcher", "watcher.mjs");

if (wantOpen) {
  // Fallback: if the dashboard never printed a port, still try the default.
  setTimeout(() => openBrowser("http://localhost:" + Number(process.env.PORT || 7777) + "/"), 8000).unref();
}
