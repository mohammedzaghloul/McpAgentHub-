#!/usr/bin/env node
/**
 * agent-queue — shared task queue between coding agents, exposed over MCP (stdio).
 * No dependencies. Node 18+.
 *
 * The queue file lives in <repo root>/.agent-queue/queue.json so every tool
 * (VS Code Copilot, Codex CLI, OpenCode, Freebuff) reads and writes the same file.
 *
 * Set AGENT_QUEUE_DIR to override the queue directory.
 */
import fs from "node:fs";
import path from "node:path";

const SERVER_NAME = "agent-queue";
const SERVER_VERSION = "1.0.0";
const DEFAULT_PROTOCOL = "2025-06-18";

const INSTRUCTIONS = [
  "Shared task queue for coding agents working in this repository.",
  "Start with task_next: it hands you the next task for your role and takes the lease in one call, so you never have to list and claim separately.",
  "Coder: task_next {role:'coder'} -> do the work -> task_submit_for_review with a summary, the files you changed, and exactly what the reviewer must check.",
  "Reviewer: task_next {role:'reviewer'} -> read the handoff -> task_review with a verdict.",
  "Deploy: task_next {role:'deploy'} -> commit and ship exactly what was approved -> task_deploy with the commit, branch, pushed and deployed flags.",
  "If task_next returns no task, say the queue is empty and stop. Do not invent work.",
  "A claim is a lease: call task_heartbeat every few minutes while you work. If the lease runs out with no heartbeat the task returns to the queue by itself and another agent can take it.",
  "Reviewer: task_list {status:'in_review'}, task_get the task, then task_review with verdict 'approved' or 'changes_requested'. Every finding names file, line, problem, impact and suggested fix.",
  "Never approve without calling task_review. Always pass your role name (coder / reviewer) as the actor field."
].join("\n");

/* ------------------------------------------------------------------ store */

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

const QUEUE_DIR = process.env.AGENT_QUEUE_DIR
  ? path.resolve(process.env.AGENT_QUEUE_DIR)
  : path.join(findRepoRoot(process.cwd()), ".agent-queue");
const QUEUE_FILE = path.join(QUEUE_DIR, "queue.json");
const LOCK_FILE = path.join(QUEUE_DIR, "queue.lock");

// Lease length in minutes. Override with AGENT_QUEUE_LEASE_MINUTES, or per call
// with lease_minutes on task_claim / task_heartbeat.
const DEFAULT_LEASE_MINUTES = 20;

function leaseMinutes(arg) {
  const raw = arg !== undefined && arg !== null && arg !== ""
    ? Number(arg)
    : Number(process.env.AGENT_QUEUE_LEASE_MINUTES || DEFAULT_LEASE_MINUTES);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_LEASE_MINUTES;
  return Math.min(Math.max(raw, 0.05), 1440);
}

function sleep(ms) {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
}

function ensureDir() {
  fs.mkdirSync(QUEUE_DIR, { recursive: true });
}

function readDb() {
  try {
    const raw = fs.readFileSync(QUEUE_FILE, "utf8");
    const db = JSON.parse(raw);
    if (!Array.isArray(db.tasks)) db.tasks = [];
    return db;
  } catch (err) {
    if (err.code === "ENOENT") return { version: 1, tasks: [] };
    throw new Error("queue file is not valid JSON: " + QUEUE_FILE + " (" + err.message + ")");
  }
}

function writeDb(db) {
  ensureDir();
  const tmp = QUEUE_FILE + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2) + "\n");
  fs.renameSync(tmp, QUEUE_FILE);
}

function withLock(fn) {
  ensureDir();
  const deadline = Date.now() + 8000;
  for (;;) {
    try {
      const fd = fs.openSync(LOCK_FILE, "wx");
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      try {
        const st = fs.statSync(LOCK_FILE);
        if (Date.now() - st.mtimeMs > 10000) fs.unlinkSync(LOCK_FILE);
      } catch { /* lock vanished, retry */ }
      if (Date.now() > deadline) throw new Error("timed out waiting for queue lock: " + LOCK_FILE);
      sleep(30);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.unlinkSync(LOCK_FILE); } catch { /* already gone */ }
  }
}

/*
 * Failover: a claimed task holds a lease. Any tool call first sweeps the queue
 * and returns tasks whose lease ran out to `open`, so a Coder that quit or
 * crashed never leaves a task stuck. No daemon is needed: the next agent to
 * touch the queue triggers the sweep.
 */
function sweepExpiredLeases(db) {
  const now = Date.now();
  let reclaimed = 0;
  for (const task of db.tasks) {
    if (task.status !== "in_progress") continue;
    const minutes = task.lease_minutes || leaseMinutes(null);
    const basis = task.lease_expires_at
      ? Date.parse(task.lease_expires_at)
      : Date.parse(task.updated_at || task.created_at || new Date().toISOString()) + minutes * 60000;
    if (!Number.isFinite(basis) || basis > now) continue;
    const owner = task.lease_owner || task.assignee || "unknown";
    task.status = "open";
    task.assignee = null;
    task.lease_owner = null;
    task.lease_expires_at = null;
    task.reclaimed_count = (task.reclaimed_count || 0) + 1;
    task.updated_at = nowIso();
    logEntry(task, "system", "lease_expired",
      "returned to the queue: no heartbeat for " + minutes + " min (was held by " + owner + ")");
    reclaimed += 1;
  }
  return reclaimed;
}

function loadFresh() {
  return withLock(() => {
    const db = readDb();
    if (sweepExpiredLeases(db) > 0) writeDb(db);
    return db;
  });
}

function mutate(fn) {
  return withLock(() => {
    const db = readDb();
    sweepExpiredLeases(db);
    const result = fn(db);
    writeDb(db);
    return result;
  });
}

function nowIso() { return new Date().toISOString(); }

function nextId(db) {
  let max = 0;
  for (const t of db.tasks) {
    const m = /^T-(\d+)$/.exec(t.id || "");
    if (m) max = Math.max(max, Number(m[1]));
  }
  return "T-" + String(max + 1).padStart(4, "0");
}

function findTask(db, id) {
  const wanted = String(id || "").trim().toUpperCase();
  const t = db.tasks.find((x) => x.id.toUpperCase() === wanted);
  if (!t) throw new Error("no task with id " + id + " (use task_list to see ids)");
  return t;
}

function logEntry(task, actor, action, note) {
  task.history.push({ at: nowIso(), actor, action, note: note || "" });
}

/* ------------------------------------------------------------------ tools */

const TOOLS = [
  {
    name: "task_create",
    description: "Create a task in the shared queue. Coder usually creates the task it is about to work on, or the user creates one for a feature.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short task title" },
        description: { type: "string", description: "What has to be built or fixed, and the acceptance criteria" },
        files: { type: "array", items: { type: "string" }, description: "Files or folders the task is expected to touch" },
        created_by: { type: "string", description: "Who creates it: coder / reviewer / user (default: coder)" },
        assign_to: { type: "string", description: "Optional assigned tool/agent: opencode, freebuff, antigravity, codex, copilot, devin" },
        fallback_to: { type: "string", description: "Optional fallback agent if primary hits limit, e.g. opencode" },
        auto_fallback: { type: "boolean", description: "If true, watcher runs fallback_to automatically when primary cannot execute unattended" },
        role_tag: { type: "string", description: "Optional specialty label, e.g. Frontend, Design & Planning, Code, Testing" },
        role: { type: "string", description: "Which role owns it first: worker (default, builds), verifier (checks it), deploy (git + deploy)" }
      },
      required: ["title"]
    }
  },
  {
    name: "task_list",
    description: "List tasks. Filter by status: open, in_progress, in_review, changes_requested, approved, closed, or any.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", description: "Status filter, default in_review. Use 'any' for all." },
        assignee: { type: "string", description: "Only tasks owned by this agent name" },
        limit: { type: "number", description: "Max rows, default 20" }
      }
    }
  },
  {
    name: "task_get",
    description: "Read one task in full: description, history, handoffs and reviews.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }
  },
  {
    name: "task_next",
    description: "Pull the next task for your role and lease it in one call. The open tool (VS Code Copilot, OpenCode, Freebuff, Codex) calls this first, does the work, then hands it off. Returns {task: null} when nothing is waiting.",
    inputSchema: {
      type: "object",
      properties: {
        role: { type: "string", description: "coder (default) takes the next open task; reviewer takes the next task waiting in review" },
        agent: { type: "string", description: "Your name, e.g. opencode, copilot, freebuff, codex, claude. Defaults to the role." },
        tool: { type: "string", description: "Optional: prefer tasks assigned to this tool and skip tasks assigned to a different one" },
        lease_minutes: { type: "number", description: "Optional lease length, default 20 minutes" }
      }
    }
  },
  {
    name: "task_claim",
    description: "Take one specific open task by id and mark it in_progress. Prefer task_next when you just want the next task.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, agent: { type: "string", description: "Who takes it, e.g. coder" } },
      required: ["id", "agent"]
    }
  },
  {
    name: "task_heartbeat",
    description: "Renew the lease on a task you are working on, so it does not return to the queue while you are still active. Call it every few minutes.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        agent: { type: "string", description: "The agent that holds the lease" },
        lease_minutes: { type: "number", description: "Optional lease length from now, default 20 minutes" }
      },
      required: ["id", "agent"]
    }
  },
  {
    name: "task_submit_for_review",
    description: "Coder hands the finished work to the reviewer. Moves the task to in_review and records what changed and what to check.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        agent: { type: "string", description: "Usually coder" },
        summary: { type: "string", description: "What was done, in plain language" },
        files_changed: { type: "array", items: { type: "string" }, description: "Paths of every file created or edited" },
        needs_review: { type: "array", items: { type: "string" }, description: "Specific questions for the reviewer" },
        how_to_verify: { type: "array", items: { type: "string" }, description: "Commands or steps that prove the work" },
        known_gaps: { type: "array", items: { type: "string" }, description: "What is not done or not tested" }
      },
      required: ["id", "agent", "summary"]
    }
  },
  {
    name: "task_review",
    description: "Reviewer returns the verdict on a task in review: approved, or changes_requested with findings.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        reviewer: { type: "string", description: "Usually reviewer" },
        verdict: { type: "string", enum: ["approved", "changes_requested"], description: "approved or changes_requested" },
        summary: { type: "string", description: "One short paragraph: what you checked and what you concluded" },
        findings: {
          type: "array",
          description: "One entry per problem found. Empty when approved.",
          items: {
            type: "object",
            properties: {
              file: { type: "string" },
              line: { type: "string" },
              severity: { type: "string", description: "blocker / major / minor" },
              problem: { type: "string" },
              impact: { type: "string" },
              fix: { type: "string" }
            },
            required: ["problem"]
          }
        },
        unverified: { type: "array", items: { type: "string" }, description: "What you could not check" }
      },
      required: ["id", "reviewer", "verdict", "summary"]
    }
  },
  {
    name: "task_comment",
    description: "Add a note to a task without changing its status.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, author: { type: "string" }, text: { type: "string" } },
      required: ["id", "author", "text"]
    }
  },
  {
    name: "task_deploy",
    description: "The deploy role reports the git and deploy step for an approved task: what was committed, pushed and deployed. Moves the task to closed and ends the chain.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        agent: { type: "string", description: "Who deployed, e.g. deploy / codex" },
        summary: { type: "string", description: "What you did: commit, push, deploy target" },
        commit: { type: "string", description: "Commit sha, if you made one" },
        branch: { type: "string", description: "Branch pushed to" },
        pushed: { type: "boolean", description: "True only if the push actually succeeded" },
        deployed: { type: "boolean", description: "True only if the deploy actually succeeded" },
        url: { type: "string", description: "Live URL, if there is one" },
        known_gaps: { type: "array", items: { type: "string" }, description: "Anything left undone" }
      },
      required: ["id", "agent", "summary"]
    }
  },
  {
    name: "task_close",
    description: "Close a task after the work is merged or abandoned.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, agent: { type: "string" }, note: { type: "string" } },
      required: ["id", "agent"]
    }
  },
  {
    name: "task_release",
    description: "Give a claimed task back to the queue without finishing it, so another run (or agent) can pick it up immediately instead of waiting for the lease to expire.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        agent: { type: "string", description: "The agent that holds the lease" },
        note: { type: "string", description: "Why it goes back" }
      },
      required: ["id", "agent"]
    }
  },
  {
    name: "task_reassign",
    description: "Assign or switch a task to a specific agent/tool (e.g. freebuff -> opencode fallback).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        assign_to: { type: "string", description: "Target agent id (or empty for automatic)" },
        fallback_to: { type: "string", description: "Optional fallback agent id" },
        auto_fallback: { type: "boolean", description: "Whether watcher should automatically run fallback_to" },
        role_tag: { type: "string", description: "Optional specialty label" },
        actor: { type: "string", description: "Who reassigned it (default: user)" },
        note: { type: "string", description: "Optional reason" }
      },
      required: ["id"]
    }
  },
  {
    name: "task_delete",
    description: "Remove a task permanently from the queue.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"]
    }
  },
  {
    name: "task_reopen",
    description: "Return a closed or approved task back to open so it can be worked on again.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, agent: { type: "string" }, note: { type: "string" } },
      required: ["id"]
    }
  }
];

/* --------------------------------------------------------------- handlers */

/* ------------------------------------------------------- roles and handoff */

/*
 * Three roles share one queue. A task walks the chain in order:
 *   worker  builds it        -> task_submit_for_review -> in_review
 *   verifier checks it       -> task_review approved   -> approved
 *   deploy  commits + ships  -> task_deploy            -> closed
 * A rejected review goes back to the worker as changes_requested.
 * "coder" and "reviewer" are kept as aliases so older instructions still work.
 */
const ROLE_ALIASES = {
  worker: "worker", coder: "worker", build: "worker", builder: "worker", frontend: "worker",
  verifier: "verifier", reviewer: "verifier", review: "verifier", check: "verifier", qa: "verifier",
  deploy: "deploy", deployer: "deploy", git: "deploy", release: "deploy", ship: "deploy"
};

function normalizeRole(value) {
  const key = String(value || "").trim().toLowerCase();
  return ROLE_ALIASES[key] || "worker";
}

function leaseLive(iso) {
  if (!iso) return false;
  const at = Date.parse(iso);
  return Number.isFinite(at) && at > Date.now();
}

function takeRoleLease(task, field, agent, minutes) {
  task[field + "_lease_owner"] = agent;
  task[field + "_lease_expires_at"] = new Date(Date.now() + minutes * 60000).toISOString();
}

function claimTask(db, task, agent, minutes) {
  if (task.status === "closed") throw new Error(task.id + " is closed");
  if (task.status === "approved") throw new Error(task.id + " is approved; the deploy role owns it now");
  if (task.status === "in_review") throw new Error(task.id + " is waiting for a verifier, not for a worker");
  if (task.status === "in_progress" && task.lease_owner && task.lease_owner !== agent) {
    throw new Error(task.id + " is held by " + task.lease_owner + " until " + task.lease_expires_at +
      "; wait for the lease to run out, or take another task");
  }
  const renew = task.status === "in_progress" && task.lease_owner === agent;
  task.status = "in_progress";
  task.assignee = agent;
  task.lease_owner = agent;
  task.lease_minutes = minutes;
  task.lease_expires_at = new Date(Date.now() + minutes * 60000).toISOString();
  task.updated_at = nowIso();
  logEntry(task, agent, renew ? "lease_renewed" : "claimed",
    "lease " + minutes + " min, expires " + task.lease_expires_at);
  return task;
}

function emptyFor(role) {
  return {
    task: null,
    role,
    message: "Nothing is waiting for the " + role + " role. Tell the user the queue is empty for you and stop. " +
      "Do not invent work, and do not pick up a task belonging to another role."
  };
}

/* What the agent needs to do next, handed over with the task so it never has to go looking. */
function nextResult(task, role, agent) {
  const steps = role === "verifier"
    ? [
      "Read the task and every handoff in it (task_get already returned them).",
      "Check the code, not the summary. A claim the code does not support is a finding.",
      "Call task_review {id, reviewer: \"" + agent + "\", verdict, summary, findings, unverified}.",
      "approved hands the task to the deploy role; changes_requested sends it back to the worker.",
      "Do not edit the code yourself and do not close the task."
    ]
    : role === "deploy"
      ? [
        "The verifier approved this. Commit and ship exactly what was reviewed; nothing else.",
        "If the push or the deploy fails, call task_release and report it. Never report success you did not see.",
        "Finish with task_deploy {id, agent: \"" + agent + "\", summary, commit, branch, pushed, deployed, url}."
      ]
      : [
        "Read the task, then the code around it, before you change anything.",
        "Keep the change scoped to the task. Call task_heartbeat {id, agent: \"" + agent + "\"} every few minutes.",
        "Run the build or tests that cover the change and report what they printed.",
        "Hand off with task_submit_for_review {id, agent: \"" + agent + "\", summary, files_changed, needs_review, how_to_verify, known_gaps}.",
        "If a review comes back changes_requested, fix the findings and submit again on the same id."
      ];
  return { task, role, agent, next: steps, queue_file: QUEUE_FILE };
}

const HANDLERS = {
  task_create(args) {
    return mutate((db) => {
      const id = nextId(db);
      const assigned = args.assign_to ? String(args.assign_to).trim() : null;
      const fallback = args.fallback_to ? String(args.fallback_to).trim() : null;
      const roleTag = args.role_tag ? String(args.role_tag).trim() : null;
      const task = {
        id,
        title: args.title,
        description: args.description || "",
        status: "open",
        role: normalizeRole(args.role),
        created_by: args.created_by || "coder",
        assignee: assigned,
        assigned_agent: assigned,
        fallback_agent: fallback,
        auto_fallback: Boolean(args.auto_fallback),
        role_tag: roleTag,
        files: args.files || [],
        created_at: nowIso(),
        updated_at: nowIso(),
        history: [],
        handoffs: [],
        reviews: []
      };
      const meta = [assigned ? "→ " + assigned : "", roleTag ? "[" + roleTag + "]" : ""].filter(Boolean).join(" ");
      logEntry(task, task.created_by, "created", meta ? task.title + " (" + meta + ")" : task.title);
      db.tasks.push(task);
      return { task };
    });
  },

  task_list(args) {
    const db = loadFresh();
    const status = (args.status || "in_review").toLowerCase();
    const limit = Number(args.limit || 20);
    let rows = db.tasks.slice();
    if (status !== "any" && status !== "all") rows = rows.filter((t) => t.status === status);
    if (args.assignee) rows = rows.filter((t) => (t.assigned_agent || t.assignee || "") === args.assignee);
    rows.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
    return {
      count: rows.length,
      queue_file: QUEUE_FILE,
      tasks: rows.slice(0, limit).map((t) => ({
        id: t.id,
        status: t.status,
        role: t.role || "worker",
        title: t.title,
        assignee: t.assignee,
        assigned_agent: t.assigned_agent || null,
        fallback_agent: t.fallback_agent || null,
        role_tag: t.role_tag || null,
        review_lease_owner: t.review_lease_owner || null,
        deploy_lease_owner: t.deploy_lease_owner || null,
        lease_expires_at: t.lease_expires_at || null,
        updated_at: t.updated_at
      }))
    };
  },

  task_get(args) {
    const db = loadFresh();
    return { task: findTask(db, args.id), queue_file: QUEUE_FILE };
  },

  task_claim(args) {
    return mutate((db) => {
      const task = findTask(db, args.id);
      const agent = String(args.agent || "").trim() || "unknown";
      const minutes = leaseMinutes(args.lease_minutes);
      claimTask(db, task, agent, minutes);
      return { task };
    });
  },

  /*
   * One call for an open tool: "give me the next thing my role should do".
   * worker  -> the next open / changes_requested task, claimed with a lease
   * verifier-> the next in_review task, held with a review lease
   * deploy  -> the next approved task, held with a deploy lease
   */
  task_next(args) {
    const role = normalizeRole(args.role || (args.agent && /review/i.test(args.agent) ? "verifier" : "worker"));
    const agent = String(args.agent || role).trim() || role;
    const tool = args.tool ? String(args.tool).trim().toLowerCase() : null;
    const minutes = leaseMinutes(args.lease_minutes);
    return mutate((db) => {
      const oldestFirst = (a, b) => (String(a.created_at || a.updated_at) < String(b.created_at || b.updated_at) ? -1 : 1);
      const mine = (t) => {
        const assigned = String(t.assigned_agent || "").trim().toLowerCase();
        if (!assigned || assigned === "auto" || assigned === "coder") return 1;
        if (tool && assigned === tool) return 0;
        if (tool && assigned !== tool) return -1;
        return 1;
      };

      if (role === "verifier") {
        const cand = db.tasks
          .filter((t) => t.status === "in_review" && !leaseLive(t.review_lease_expires_at))
          .sort((a, b) => mine(b) - mine(a) || oldestFirst(a, b))[0];
        if (!cand) return emptyFor("verifier");
        takeRoleLease(cand, "review", agent, minutes);
        cand.updated_at = nowIso();
        logEntry(cand, agent, "review_claimed", "review lease " + minutes + " min");
        return nextResult(cand, "verifier", agent);
      }

      if (role === "deploy") {
        const cand = db.tasks
          .filter((t) => t.status === "approved" && !leaseLive(t.deploy_lease_expires_at))
          .sort((a, b) => mine(b) - mine(a) || oldestFirst(a, b))[0];
        if (!cand) return emptyFor("deploy");
        takeRoleLease(cand, "deploy", agent, minutes);
        cand.updated_at = nowIso();
        logEntry(cand, agent, "deploy_claimed", "deploy lease " + minutes + " min");
        return nextResult(cand, "deploy", agent);
      }

      const cand = db.tasks
        .filter((t) => t.status === "open" || t.status === "changes_requested")
        .sort((a, b) => mine(b) - mine(a) || oldestFirst(a, b))[0];
      if (!cand) return emptyFor("worker");
      claimTask(db, cand, agent, minutes);
      return nextResult(cand, "worker", agent);
    });
  },

  task_deploy(args) {
    return mutate((db) => {
      const task = findTask(db, args.id);
      const agent = String(args.agent || "deploy").trim() || "deploy";
      const record = {
        at: nowIso(),
        agent,
        summary: args.summary || "",
        commit: args.commit || null,
        branch: args.branch || null,
        pushed: Boolean(args.pushed),
        deployed: Boolean(args.deployed),
        url: args.url || null,
        known_gaps: args.known_gaps || []
      };
      task.deploys = task.deploys || [];
      task.deploys.push(record);
      task.deploy_lease_owner = null;
      task.deploy_lease_expires_at = null;
      task.status = "closed";
      task.updated_at = nowIso();
      const bits = [record.commit ? "commit " + record.commit : "", record.branch ? "branch " + record.branch : "",
        record.pushed ? "pushed" : "", record.deployed ? "deployed" : "", record.url || ""].filter(Boolean);
      logEntry(task, agent, "deployed", bits.length ? bits.join(", ") : record.summary);
      return { task, deploy: record };
    });
  },

  task_heartbeat(args) {
    return mutate((db) => {
      const task = findTask(db, args.id);
      const agent = String(args.agent || "").trim();
      const minutes = leaseMinutes(args.lease_minutes);
      if (task.status !== "in_progress") {
        throw new Error(task.id + " is " + task.status + ", not in_progress. If the lease ran out, call task_claim again.");
      }
      if (task.lease_owner && agent && agent !== "user" && agent !== "system" && task.lease_owner !== agent) {
        throw new Error(task.id + " is held by " + task.lease_owner + ", not " + agent);
      }
      task.lease_owner = agent || task.lease_owner || "unknown";
      task.lease_minutes = minutes;
      task.lease_expires_at = new Date(Date.now() + minutes * 60000).toISOString();
      task.updated_at = nowIso();
      logEntry(task, task.lease_owner, "heartbeat", "lease extended to " + task.lease_expires_at);
      return { task };
    });
  },

  task_release(args) {
    return mutate((db) => {
      const task = findTask(db, args.id);
      const agent = String(args.agent || "").trim();
      if (task.status !== "in_progress") {
        throw new Error(task.id + " is " + task.status + ", not in_progress; nothing to release");
      }
      if (task.lease_owner && agent && agent !== "user" && agent !== "system" && task.lease_owner !== agent) {
        throw new Error(task.id + " is held by " + task.lease_owner + ", not " + agent);
      }
      task.status = "open";
      task.assignee = null;
      task.lease_owner = null;
      task.lease_expires_at = null;
      task.updated_at = nowIso();
      logEntry(task, agent || "system", "released", args.note || "returned to the queue");
      return { task };
    });
  },

  task_submit_for_review(args) {
    return mutate((db) => {
      const task = findTask(db, args.id);
      const handoff = {
        at: nowIso(),
        from: args.agent,
        to: "reviewer",
        summary: args.summary,
        files_changed: args.files_changed || [],
        needs_review: args.needs_review || [],
        how_to_verify: args.how_to_verify || [],
        known_gaps: args.known_gaps || []
      };
      task.handoffs.push(handoff);
      task.status = "in_review";
      task.assignee = null;
      task.lease_owner = null;
      task.lease_expires_at = null;
      task.review_lease_owner = null;
      task.review_lease_expires_at = null;
      task.updated_at = nowIso();
      logEntry(task, args.agent, "submitted_for_review", args.summary);
      return { task };
    });
  },

  task_review(args) {
    const verdict = String(args.verdict || "").toLowerCase();
    if (verdict !== "approved" && verdict !== "changes_requested") {
      throw new Error("verdict must be 'approved' or 'changes_requested'");
    }
    return mutate((db) => {
      const task = findTask(db, args.id);
      const review = {
        at: nowIso(),
        reviewer: args.reviewer,
        verdict,
        summary: args.summary,
        findings: args.findings || [],
        unverified: args.unverified || []
      };
      task.reviews.push(review);
      task.status = verdict === "approved" ? "approved" : "changes_requested";
      task.assignee = null;
      task.lease_owner = null;
      task.lease_expires_at = null;
      task.review_lease_owner = null;
      task.review_lease_expires_at = null;
      task.updated_at = nowIso();
      logEntry(task, args.reviewer, verdict, args.summary);
      const nextRole = verdict === "approved" ? "deploy" : "worker";
      return { task, next_role: nextRole };
    });
  },

  task_comment(args) {
    return mutate((db) => {
      const task = findTask(db, args.id);
      task.updated_at = nowIso();
      logEntry(task, args.author, "comment", args.text);
      return { task };
    });
  },

  task_close(args) {
    return mutate((db) => {
      const task = findTask(db, args.id);
      task.status = "closed";
      task.assignee = null;
      task.lease_owner = null;
      task.lease_expires_at = null;
      task.updated_at = nowIso();
      logEntry(task, args.agent, "closed", args.note || "");
      return { task };
    });
  },

  task_reassign(args) {
    return mutate((db) => {
      const task = findTask(db, args.id);
      if (args.assign_to !== undefined) {
        const next = args.assign_to ? String(args.assign_to).trim() : null;
        task.assigned_agent = next;
        task.assignee = next;
      }
      if (args.fallback_to !== undefined) {
        task.fallback_agent = args.fallback_to ? String(args.fallback_to).trim() : null;
      }
      if (args.auto_fallback !== undefined) {
        task.auto_fallback = Boolean(args.auto_fallback);
      }
      if (args.role_tag !== undefined) {
        task.role_tag = args.role_tag ? String(args.role_tag).trim() : null;
      }
      task.updated_at = nowIso();
      logEntry(task, args.actor || "user", "reassigned",
        args.note || ("→ " + (task.assigned_agent || "auto")));
      return { task };
    });
  },

  task_delete(args) {
    return mutate((db) => {
      const wanted = String(args.id || "").trim().toUpperCase();
      const idx = db.tasks.findIndex((x) => x.id.toUpperCase() === wanted);
      if (idx === -1) throw new Error("no task with id " + args.id);
      const [removed] = db.tasks.splice(idx, 1);
      return { deleted: removed.id };
    });
  },

  task_reopen(args) {
    return mutate((db) => {
      const task = findTask(db, args.id);
      task.status = "open";
      task.assignee = task.assigned_agent || null;
      task.lease_owner = null;
      task.lease_expires_at = null;
      task.updated_at = nowIso();
      logEntry(task, args.agent || "user", "reopened", args.note || "returned to open");
      return { task };
    });
  }
};

function callTool(name, args) {
  const handler = HANDLERS[name];
  if (!handler) throw new Error("unknown tool: " + name);
  const result = handler(args || {});
  const text = render(name, result);
  return { content: [{ type: "text", text }], structuredContent: result, isError: false };
}

function render(name, result) {
  if (result && result.task) {
    const t = result.task;
    const lines = ["# " + t.id + " [" + t.status + "] " + t.title];
    if (t.description) lines.push(t.description);
    if (t.assignee) lines.push("assignee: " + t.assignee);
    if (t.lease_expires_at) lines.push("lease until: " + t.lease_expires_at + " (heartbeat to extend)");
    if (t.reclaimed_count) lines.push("returned to the queue " + t.reclaimed_count + " time(s) after a lost lease");
    if (t.handoffs.length) {
      const h = t.handoffs[t.handoffs.length - 1];
      lines.push("last handoff by " + h.from + ": " + h.summary);
      if (h.needs_review.length) lines.push("needs review: " + h.needs_review.join("; "));
    }
    if (t.reviews.length) {
      const r = t.reviews[t.reviews.length - 1];
      lines.push("last review (" + r.verdict + "): " + r.summary);
    }
    return lines.join("\n") + "\n\n" + JSON.stringify(result, null, 2);
  }
  return JSON.stringify(result, null, 2);
}

/* ------------------------------------------------------------------- MCP */

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function handle(message) {
  const { id, method, params } = message;
  const isRequest = id !== undefined && id !== null;

  if (!method) {
    if (isRequest) replyError(id, -32600, "invalid request");
    return;
  }

  if (method === "initialize") {
    const requested = params && params.protocolVersion;
    reply(id, {
      protocolVersion: requested || DEFAULT_PROTOCOL,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      instructions: INSTRUCTIONS
    });
    return;
  }

  if (method === "notifications/initialized" || method === "initialized") return;

  if (method === "ping") { if (isRequest) reply(id, {}); return; }

  if (method === "tools/list") {
    if (isRequest) reply(id, { tools: TOOLS });
    return;
  }

  if (method === "tools/call") {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    try {
      const result = callTool(name, args);
      if (isRequest) reply(id, result);
    } catch (err) {
      if (isRequest) {
        reply(id, { content: [{ type: "text", text: String(err.message || err) }], isError: true });
      }
    }
    return;
  }

  if (method === "resources/list") { if (isRequest) reply(id, { resources: [] }); return; }
  if (method === "resources/templates/list") { if (isRequest) reply(id, { resourceTemplates: [] }); return; }
  if (method === "prompts/list") { if (isRequest) reply(id, { prompts: [] }); return; }
  if (method === "logging/setLevel") { if (isRequest) reply(id, {}); return; }

  if (isRequest) replyError(id, -32601, "method not found: " + method);
}

/* --------------------------------------------------------------- CLI mode */

function cli(argv) {
  const cmd = argv[0];
  if (cmd === "list") {
    console.log(render("task_list", HANDLERS.task_list({ status: argv[1] || "any", limit: 50 })));
    return;
  }
  if (cmd === "show") {
    console.log(render("task_get", HANDLERS.task_get({ id: argv[1] })));
    return;
  }
  if (cmd === "call") {
    const name = argv[1];
    const raw = argv[2];
    const args = !raw
      ? {}
      : raw.startsWith("@")
        ? JSON.parse(fs.readFileSync(path.resolve(raw.slice(1)), "utf8"))
        : JSON.parse(raw);
    if (!HANDLERS[name]) throw new Error("unknown tool: " + name);
    console.log(render(name, HANDLERS[name](args)));
    return;
  }
  if (cmd === "where") {
    console.log(QUEUE_FILE);
    return;
  }
  console.error("usage: node server.mjs list [status] | show <id> | call <tool> '<json>' | call <tool> @file.json | where");
  process.exitCode = 2;
}

if (process.argv[2] && process.argv[2] !== "--stdio") {
  cli(process.argv.slice(2));
} else {
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      try {
        handle(message);
      } catch (err) {
        process.stderr.write("agent-queue error: " + (err && err.stack ? err.stack : err) + "\n");
      }
    }
  });
  process.stdin.on("end", () => process.exit(0));
  process.stderr.write("agent-queue ready; queue file: " + QUEUE_FILE + "\n");
}
