---
name: Agent queue
description: Shared task queue rules that apply to every project on this machine
applyTo: "**"
---

# Task queue rules

Every project uses the same task queue, provided by the MCP server `agent-queue`
(tools start with `task_`). Do not hand work off in chat text only.

Three roles share the queue, and each one pulls with one call:

| role | pulls | finishes with |
| --- | --- | --- |
| worker | `open` / `changes_requested` | `task_submit_for_review` |
| verifier | `in_review` | `task_review` |
| deploy | `approved` | `task_deploy` |

Pulling work:
1. `task_next` with your role and your tool name, e.g. `{"role":"worker","agent":"copilot"}`.
   It returns the task already leased to you, plus the next steps.
2. `task: null` means nothing is waiting for your role. Say so and stop. Never invent work.
3. `task_heartbeat` every few minutes while you work, so the lease does not expire.
4. Do the work, then call the tool for your role. That call is the handoff: it is how the
   next tool learns you finished.

Do not set a status by hand, do not review your own work, and do not deploy anything the
verifier did not approve. Field formats: `AGENTS.md` in the project.
