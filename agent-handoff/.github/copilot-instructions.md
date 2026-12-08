# Working rules for this repository

The task queue is an MCP server named `agent-queue`. Its tools start with `task_`.

Three roles share one queue. Each one pulls work with a single call and hands it on:

| role | pulls | finishes with | the task then goes to |
| --- | --- | --- | --- |
| worker | `open` / `changes_requested` | `task_submit_for_review` | the verifier |
| verifier | `in_review` | `task_review` | deploy when approved, worker when changes are requested |
| deploy | `approved` | `task_deploy` | closed |

## Pulling work

1. `task_next` with your role and your tool name. It returns the task already leased to you, plus the exact next steps.
2. If it returns `task: null`, the queue is empty for you. Say so and stop. Never invent work, and never take a task belonging to another role.
3. `task_heartbeat` every few minutes while you work. A lease that runs out sends the task back to the queue for someone else.
4. Do the work, then finish with the call for your role. That call is the handoff: it is how the next tool learns that you are done.

Do not set a status by hand. Do not review your own work. Do not deploy something that was not approved.

Field formats for every handoff and review are in `AGENTS.md`.
