---
name: write-handoff
description: Inspect, refresh, or hand off the persistent branch handoff and shared project knowledge. Use when the user asks for handoff status, wants the handoff refreshed or cleared, wants recording paused or resumed, wants to pin a project rule, wants to review project-knowledge suggestions, or asks for a summary so another session can continue.
---

This project has a persistent, automatically maintained memory: one handoff document per git branch, plus reviewed project-wide knowledge and pinned rules. It lives **outside the repository**, under `~/.agent/agent-handoff/`, keyed by the project root's absolute path and the current branch.

The plugin owns those files. Never edit `handoff.md`, `project.md`, or anything else in the store directly — drive them through the command below.

## Controlling it

Run the bundled command (from the plugin root; `$PLUGIN_ROOT` is set for plugin processes):

```bash
node "$PLUGIN_ROOT/dist/main.js" <command>
```

| Command | Purpose |
|---|---|
| `status` | Current branch, store path, pending events, review queue |
| `show` | Print the current handoff, project knowledge, and pins |
| `flush` | Fold pending events into `handoff.md` now |
| `clear` | Start a fresh handoff for a new task |
| `pause` / `resume` | Stop and restart recording for this session. Only run these when the USER asks; while paused nothing is collected, and the existing documents keep being injected |
| `pin <rule>` | Add a hard rule automated summaries may never rewrite |
| `unpin <text>` | Remove a pinned rule |
| `project` | Review pending project-knowledge suggestions |
| `project refresh [--all]` | Mine changed branch handoffs for suggestions |
| `project accept <n\|id>` / `project reject <n\|id>` | Decide one suggestion |
| `project add [section] <statement>` / `project forget <text>` | Edit project knowledge directly |

Relay the command's output to the user rather than paraphrasing it. Project knowledge is never written silently: when suggestions are pending, summarise them and ask which to accept before running `project accept`.

## Writing a handoff by hand

If the user wants a handoff document written out, read the automatic one first (`show`). If it is already accurate, say so and stop; otherwise run `flush` to bring it up to date, or write a manual version to a path the user chooses.

Do not duplicate content already captured elsewhere (specs, plans, ADRs, issues, commits, diffs) — reference it by path or URL.

Standing, branch-independent rules and preferences ("deploys go through ops/deploy.sh", "the staging DB is read-only") belong in `pin`, not in the handoff: pins survive a clear and apply on every branch. Never pin task progress; the handoff document records that.

Redact any sensitive information — API keys, passwords, personally identifiable information.
