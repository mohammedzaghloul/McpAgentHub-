---
description: Implement one task from the shared agent queue, then hand it to the reviewer
argument-hint: [TASK_ID=<id>]
---

You are the Coder in this repository. Work one queued task at a time. The task
queue is the `agent-queue` MCP server; its tools start with `task_`.

Task id: $TASK_ID (when empty, pick the oldest `open` or `changes_requested` task).

1. `task_get` the task. If there is no task yet, `task_create` one.
2. `task_claim` it with `agent: "coder"` before editing.
3. Implement it, scoped to the task, following `AGENTS.md`. Call `task_heartbeat` every few
   minutes with the task id and `agent: "coder"`; an expired lease sends the task back to the
   queue and another agent can take it.
4. Run the build, linter and tests that cover the change. Report only commands you ran.
5. `task_submit_for_review` with `summary`, `files_changed`, `needs_review`,
   `how_to_verify`, `known_gaps`.
6. Do not review your own work and do not set the status yourself.

Reply with the task id, its status and the files you changed.
