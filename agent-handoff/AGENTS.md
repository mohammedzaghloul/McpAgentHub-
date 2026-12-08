# Agent handoff contract

This is the reference for the queue formats. The rules that apply on every task
are in `.github/copilot-instructions.md`; read that first.

The queue is an MCP server named `agent-queue`. Every handoff goes through it, so a
Coder in one tool can hand work to a Reviewer in another tool and the next agent
sees the same history.

## Task states

`open` -> `in_progress` -> `in_review` -> `approved` | `changes_requested` -> `closed`

- `open`: created, nobody has started it. The worker role takes it.
- `in_progress`: a worker claimed it and holds a lease on it.
- `in_review`: the worker submitted a handoff; the verifier role takes it.
- `changes_requested`: the verifier found blockers; it goes back to the worker.
- `approved`: the verifier accepted the work; the deploy role takes it.
- `closed`: deployed, merged or abandoned.

## Roles and the pull loop

Three roles share the queue, and each one pulls work with one call. A task walks the
chain in order, and the handoff at the end of each step is what tells the next tool the
previous one finished.

| role | `task_next` returns | finish with |
| --- | --- | --- |
| `worker` | the next `open` or `changes_requested` task, leased to you | `task_submit_for_review` |
| `verifier` | the next `in_review` task, held with a review lease | `task_review` |
| `deploy` | the next `approved` task, held with a deploy lease | `task_deploy` |

`task_next` takes `{role, agent, tool}`. `agent` is the name of the tool doing the work
(`opencode`, `copilot`, `freebuff`, `codex`); `tool` is optional and prefers tasks
assigned to it. When nothing is waiting it returns `task: null` with a message saying so,
and the agent must stop instead of inventing work.

Two leases protect the same task from two tools at once: the worker lease (`task_claim`,
renewed with `task_heartbeat`) and the review/deploy lease (`task_next` sets it). A lease
that expires puts the task back in front of the next agent that looks.

`task_deploy` takes `{id, agent, summary, commit, branch, pushed, deployed, url, known_gaps}`
and closes the task. `pushed` and `deployed` are facts about what actually happened, not
intentions.

## Handoff fields (`task_submit_for_review`)

An empty field is a statement that there is nothing there, not an omission.

| field | content |
| --- | --- |
| `summary` | What you did, in plain language, two or three sentences. |
| `files_changed` | Every path you created or edited, one entry per file. No folders. |
| `needs_review` | The specific decisions or files the Reviewer must look at. |
| `how_to_verify` | The exact commands that prove the work: build, tests, manual steps. |
| `known_gaps` | What is unfinished, untested, or out of scope. |

## Review fields (`task_review`)

| field | content |
| --- | --- |
| `verdict` | `approved` or `changes_requested`. |
| `summary` | What you checked and what you concluded. |
| `findings` | One entry per problem: `file`, `line`, `severity` (`blocker` / `major` / `minor`), `problem`, `impact`, `fix`. |
| `unverified` | Anything you could not check, and why. |

Check the code, not the summary. A claim in the handoff that the code does not
support is a finding. The fix belongs to the Coder.

## Leases and failover

A claim is a lease, not a lock for ever. Default 20 minutes, set with
`AGENT_QUEUE_LEASE_MINUTES` or the `lease_minutes` argument.

- `task_heartbeat` extends the lease while you work.
- If the lease runs out with no heartbeat, the next agent to touch the queue finds the
  task back at `open`, with a `lease_expired` line in its history naming who held it.
- A second agent cannot claim a task whose lease is live; it gets the holder and the
  expiry time instead.
- If your task came back to the queue while you were still working, call `task_claim`
  again. If another agent holds it now, stop and take another task.

## Project conventions

- Keep a change scoped to its task. Unrelated edits belong in a new task.
- Add or update the tests that cover the changed behaviour.
- Do not commit, push, or open a pull request unless the task says so.
- The queue directory `.agent-queue/` is local state. Add it to `.gitignore`.
