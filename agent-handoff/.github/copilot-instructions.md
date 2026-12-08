# Working rules for this repository

The task queue is an MCP server named `agent-queue`. Its tools start with `task_`.

Every code change:
1. `task_create` first, unless `task_list` already shows a task for it.
2. `task_claim` it with `agent: "coder"` before you edit a file.
3. `task_heartbeat` every few minutes while you work.
4. `task_submit_for_review` when done, with all five fields: `summary`, `files_changed`, `needs_review`, `how_to_verify`, `known_gaps`.

Every review request:
1. `task_list` with status `in_review`.
2. `task_get` for the handoff.
3. `task_review` with `verdict`, `summary`, `findings`, `unverified`.

Do not set a task status by hand, and do not review your own work. Field formats: `AGENTS.md`.
