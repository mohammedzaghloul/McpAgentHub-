# Agent handoff contract

This is the reference for the queue formats. The rules that apply on every task
are in `.github/copilot-instructions.md`; read that first.

The queue is an MCP server named `agent-queue`. Every handoff goes through it, so a
Coder in one tool can hand work to a Reviewer in another tool and the next agent
sees the same history.

## Task states

`open` -> `in_progress` -> `in_review` -> `approved` | `changes_requested` -> `closed`

- `open`: created, nobody has started it.
- `in_progress`: a Coder claimed it and holds a lease on it.
- `in_review`: the Coder submitted a handoff; it waits for the Reviewer.
- `changes_requested`: the Reviewer found blockers; it goes back to the Coder.
- `approved`: the Reviewer accepted the work.
- `closed`: merged or abandoned.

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
