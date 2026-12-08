# Give a task to whichever tool is open

Paste the block for the role you want into the tool you already have open
(VS Code Copilot chat, OpenCode, Freebuff, Codex). Nothing else to set up: the
tool talks to the queue over the `agent-queue` MCP server.

## Worker (builds the task)

```
Use the agent-queue MCP server. Call task_next with {"role":"worker","agent":"<your-tool-name>"}.
If it returns a task, read it and the code around it, do the work, run the tests,
then call task_submit_for_review with summary, files_changed, needs_review, how_to_verify
and known_gaps. Call task_heartbeat every few minutes while you work.
If it returns task: null, say the queue is empty and stop.
```

## Verifier (checks the work)

```
Use the agent-queue MCP server. Call task_next with {"role":"verifier","agent":"<your-tool-name>"}.
If it returns a task, read the handoff and check the code itself, not the summary.
Then call task_review with verdict approved or changes_requested, a summary, findings
(file, line, severity, problem, impact, fix) and anything you could not verify.
If it returns task: null, say the queue is empty and stop. Do not edit the code.
```

## Deploy (git + deploy)

```
Use the agent-queue MCP server. Call task_next with {"role":"deploy","agent":"<your-tool-name>"}.
If it returns a task, commit and ship exactly what the verifier approved, nothing else.
Then call task_deploy with summary, commit, branch, pushed, deployed and the URL.
Never report a push or a deploy you did not see succeed.
If it returns task: null, say the queue is empty and stop.
```

## Arabic, same thing

```
شوف الطابور بتاع agent-queue واديني المهمة الجاية لدوري:
task_next {"role":"worker","agent":"opencode"}
نفّذها، وبعدين سلّمها بـ task_submit_for_review مع الملخص والملفات اللي غيرتها وإيه اللي
المُراجع لازم يتأكد منه. لو رجّع task: null يبقى مفيش شغل، قول كده واقف.
```

Use `worker` for building, `verifier` for checking, `deploy` for git and deploy.
One task at a time, and stop when the queue is empty for your role.
