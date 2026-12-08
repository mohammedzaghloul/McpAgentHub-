---
name: Agent queue
description: Shared task queue rules that apply to every project on this machine
applyTo: "**"
---

# Task queue rules

Every project uses the same task queue, provided by the MCP server `agent-queue`
(tools start with `task_`). Do not hand work off in chat text only.

Every code change:
1. `task_create` first, unless `task_list` already shows a task for it.
2. `task_claim` it with `agent: "coder"` before you edit a file.
3. `task_heartbeat` every few minutes while you work.
4. `task_submit_for_review` when done, with all five fields: `summary`, `files_changed`, `needs_review`, `how_to_verify`, `known_gaps`.

Every review request:
1. `task_list` with status `in_review`.
2. `task_get` for the handoff.
3. `task_review` with `verdict`, `summary`, `findings`, `unverified`.

Rules: never set a status by hand, never approve your own work, and say what you
could not verify instead of leaving it out.
