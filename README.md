# codex-handoff

Persistent working memory for [Codex](https://developers.openai.com/codex): one automatically maintained handoff per git branch, plus shared project knowledge available on every branch.

The plugin records each turn, periodically folds the accumulation into concise Markdown with a background model call, and injects the result into future sessions. Nothing is written into your repository.

This is a port of [`pi-handoff`](https://github.com/FleetingEcho/pi-handoff) and uses the same on-disk format, so a handoff written by pi, OpenCode, or Claude Code is readable here and vice versa.

## Install

```bash
codex plugin marketplace add FleetingEcho/codex-handoff
codex plugin add codex-handoff@codex-handoff
```

Restart Codex. On the first launch after installing, Codex shows a hook review prompt — **you must trust the hooks or the plugin does nothing at all.** Codex marks them `New hook - review required` and skips every one until you approve; it will ask again whenever `hooks/hooks.json` changes (`Modified since last trusted`). Review the five entries, trust them, then ask Codex for "handoff status" to confirm it is live.

For non-interactive runs (`codex exec` in scripts or CI), there is no prompt to answer, so hooks stay disabled unless you pass `--dangerously-bypass-hook-trust`.

There is no build step: the compiled entry point ships in the repository, so the marketplace install is everything.

**Requirements**

- Codex 0.147 or newer (verified on 0.175), with the `hooks` feature enabled — `codex features list` should show `hooks … stable … true`.
- Node 18 or newer, on the `PATH` that hook processes inherit.
- The `codex` CLI itself — background summaries run through `codex exec`, reusing your existing login. No API key, no extra configuration. If `codex` is not on the hooks' `PATH`, set `CODEX_HANDOFF_CLI` to its absolute path.

**Update**

```bash
codex plugin marketplace upgrade
```

Restart Codex to apply.

**Uninstall**

```bash
codex plugin remove codex-handoff
codex plugin marketplace remove codex-handoff
```

Your handoffs are not deleted — they live outside the plugin, under `~/.agent/agent-handoff/`. Remove that directory too if you want them gone.

**From source**

```bash
git clone git@github.com:FleetingEcho/codex-handoff.git
cd codex-handoff && npm install && npm run build
codex plugin marketplace add ./           # or the absolute path
codex plugin add codex-handoff@codex-handoff
```

**Without the plugin system**

The hooks work standalone. Copy `hooks/hooks.json` into `~/.codex/hooks.json` (or `<repo>/.codex/hooks.json`) and replace `${PLUGIN_ROOT}` with the absolute path to your clone. You lose the bundled skill, so drive it through `node <clone>/dist/main.js <command>` directly.


## Health, history, transfer and housekeeping

All of these are subcommands of `node dist/main.js` (also available through the bundled skill):

- `doctor [--live]` — checks the store, the `codex` binary, the hook declarations, a real hook run and the last background refresh. A failed refresh is recorded and shown in `status`; after two in a row a notice appears at session start.
- `history`, `diff [n]`, `restore <n>` — every rewrite keeps the previous handoff; list, compare and bring one back (the replaced version is kept, so a restore is undoable). `status` also shows roughly how many tokens the next session start injects.
- `export [file] [--branch-only]`, `import <file> [--dry-run] [--branch-only]` — move a branch handoff (and optionally project knowledge and pins) between machines or hosts. Bundles are shared with claude-handoff.
- `prune [--days=30] [--apply]` — archives (never deletes) stores of git branches that no longer exist. Once a day a background refresh does this automatically and mines handoffs of branches already merged into the default branch for project-knowledge suggestions; set `CODEX_HANDOFF_AUTOPRUNE=0` to disable the automatic part.
- If `~/.agent/agent-handoff` (or `CODEX_HANDOFF_DIR`) cannot be written, a private temp directory is used and you are told, instead of the plugin silently doing nothing.

## How memory is organized

Three kinds of memory with different lifetimes:

| Memory | Scope | Purpose |
|---|---|---|
| `handoff.md` | Current branch | Goal, progress, decisions, active files, and next steps |
| Project knowledge | Every branch | Reviewed architecture, conventions, workflows, reusable decisions, and pitfalls |
| Pinned rules | Every branch | Hard rules and explicit preferences that automated summaries must never rewrite |

Each git branch has an independent `handoff.md`, so `main`, `feature/auth`, and `fix/payment` never contaminate each other's task state. Switching branches switches handoffs automatically. Project knowledge and pins live in `project.md` and are injected on every branch. Outside a git repository, one `default` branch is used.

Everything lives outside the repo:

```text
~/.agent/agent-handoff/<project>/
├── project.md
├── project-candidates.json
├── project-meta.json
└── <branch>/
    ├── handoff.md
    ├── events.jsonl
    ├── meta.json
    └── agent-state.json
```

`pause.json` appears next to `project.md` while recording is paused.

The project is keyed by its git repository root, so launching from any subdirectory reaches the same store. The root is found by walking up to the nearest `.git` (a directory, or the file used by worktrees and submodules); `git rev-parse` is only a fallback, so detection still works when git is absent or refuses the directory as dubiously owned. Outside a repository the working directory itself is the key.

If older stores keyed to a subdirectory of the current repo are still on disk — from launches predating repo-root keying, or from a period when git detection was failing — `node dist/main.js status` lists them. Nothing is moved or deleted automatically: copy anything worth keeping across with `node dist/main.js project add`, then remove those directories yourself.

## Everyday use

Normally, just work. Every turn is recorded; a background refresh runs roughly every three turns, sooner when a large amount of material accumulates, and again before context compaction. Buffered events are durable on disk, so quitting never has to wait for a model call.

On the next session, start with "keep going" or "what's left?" — the previous branch handoff is already in context.

Codex plugins do not contribute slash commands, so control runs through the bundled `write-handoff` skill: ask naturally — "show handoff status", "refresh the handoff now", "review project knowledge suggestions" — and the agent invokes the command for you. The same surface is available directly:

```text
node dist/main.js status                     current branch, pending events, review queue
node dist/main.js show                       print the handoff, project knowledge, and pins
node dist/main.js flush                      fold pending events into handoff.md now
node dist/main.js clear                      start a fresh handoff for a new task
node dist/main.js pause                      stop recording this session; the gap is never written
node dist/main.js resume                     start recording again
node dist/main.js pin <rule>                 add a hard rule summaries may never rewrite
node dist/main.js unpin <text>               remove a pinned rule
node dist/main.js project                    review pending project-knowledge suggestions
node dist/main.js project refresh [--all]    mine changed branch handoffs for suggestions
node dist/main.js project show               print reviewed project knowledge
node dist/main.js project accept <n|id>      apply a suggestion to project.md
node dist/main.js project reject <n|id>      discard a suggestion
node dist/main.js project add [section] <s>  add project knowledge directly
node dist/main.js project forget <text>      remove a project-knowledge fact
```

### Pausing

`node dist/main.js pause` stops the plugin from recording the conversation: no turns are collected and no refresh runs, so the paused stretch leaves nothing behind — there is no gap content to filter out afterwards. Work buffered *before* the pause is kept and folds into `handoff.md` after `node dist/main.js resume`.

Injection keeps working while paused, so the agent still reads the existing `handoff.md` and `project.md`. Pins, `project add`, and an explicit `node dist/main.js flush` also still work — pausing suppresses automatic recording, not deliberate commands.

The pause is scoped to the current session. Because every hook runs as its own process, the flag lives in `pause.json` in the project store rather than in memory: the first hook that sees it stamps its session id, and a hook from any other session clears it. Starting a new session therefore always resumes recording, so a pause can never silently mute a project forever.

## Shared project knowledge

Ask the agent to refresh project knowledge, then to review the suggestions. Refresh only calls the model for branch handoffs that changed since the last scan, works in bounded batches, and checkpoints each batch — an interrupted scan resumes instead of re-paying. Deleted and archived branch stores are skipped unless you pass `--all`.

Review shows the exact change, the evidence, the source branches, and a stable id before anything is applied. Project knowledge is never written silently; `handoff.md` is.

Sections available to `project add`: `Project Overview`, `Architecture`, `Conventions`, `Workflows`, `Decisions`, `Pitfalls`.

## Pins vs. project knowledge

Project knowledge is maintainable, ordinary project fact ("tests run with `bun test`", "auth is centralised in `lib/authz.ts`"). Pinned rules are hard constraints that no automated summary may touch ("never edit generated files", "the staging DB is read-only").

> Project knowledge is *how this project usually works*.
> Pinned rules are *what must be true regardless*.

## Configuration

All optional, read from the environment of the Codex process:

| Variable | Default | Effect |
|---|---|---|
| `AGENT_HANDOFF_DIR` | `~/.agent/agent-handoff` | Store root, shared with the other handoff ports |
| `CODEX_HANDOFF_MODEL` | the CLI's default | Model used for background summaries |
| `CODEX_HANDOFF_CLI` | `codex` | Absolute path to the CLI, when it is not on the hooks' `PATH` |
| `CODEX_HANDOFF_THRESHOLD_TURNS` | `20` | Turns of material before an automatic refresh |
| `CODEX_HANDOFF_THRESHOLD_CHARS` | `24000` | Character safety valve for unusually large turns |
| `CODEX_HANDOFF_TIMEOUT_MS` | `180000` | Timeout for one summarization call |
| `CODEX_HANDOFF_DEBUG` | unset | Log hook and refresh activity to stderr |
| `CODEX_HANDOFF_ALLOW_NON_GIT` | unset | Also record in directories that are not inside a git repo (skipped by default) |

## How it works

Codex hooks are separate short-lived processes, so this port differs from the in-process pi extension in three places. Everything else — the store, the document contract, the summarizer prompts, the review workflow — is the original code.

**Collection.** Instead of buffering agent events in memory, the `Stop` hook reads the session rollout JSONL that Codex already maintains under `~/.codex/sessions/`, from a byte cursor, and appends one redacted, bounded event per turn. Tool calls are matched to their output by `call_id`, and `apply_patch` payloads are parsed for the files they touch, so only edits that actually succeeded are recorded as changed files. The environment preamble Codex prepends to the first user message (AGENTS.md, environment context) is filtered out rather than summarized every session.

**Summarization.** There is no session model handle to borrow, so refreshes shell out to `codex exec --sandbox read-only`, capturing the answer through `--output-last-message`. The read-only sandbox is the important part: a background summarization can never touch your working tree, whatever the prompt or the model does. The child gets `CODEX_HANDOFF_CHILD=1` in its environment and every hook exits immediately when it sees that, so a summarization never records or summarizes itself.

**Scheduling.** pi serialized refreshes in an in-process queue; here the queue is a lock file in the branch store with PID and age-based staleness detection. Refreshes run in a detached background process, so no hook ever blocks a turn, compaction, or quit. Events stay durable in `events.jsonl` regardless, so a skipped or failed refresh only delays a fold — it never loses material.

**Injection.** pi rewrote the message array on every request; hook context is *appended* to the conversation permanently instead, so it must be injected sparingly. The documents are supplied at `SessionStart`, and on a prompt only when this session carries no injection marker. `PostCompact` does not re-inject directly — it clears that marker, so the next prompt re-injects through `UserPromptSubmit`, the path Codex definitely reads back as context. Re-injecting on every change was measured at ~94k tokens of duplicated context across a 60-turn session, which then forces the very compaction that triggers more refreshes.

There is no status line integration: Codex's status line exists but exposes only a fixed set of built-in items (model, cwd, branch, context usage, and so on) with no plugin-contributed slot. The pi extension did not use one either.

## Reliability

Carried over from pi-handoff unchanged:

- Files are replaced atomically; a partial write cannot corrupt a document.
- Short-lived file locks coordinate writers across processes.
- A refresh that lands on a document another session already updated is discarded rather than overwriting it; its events stay pending.
- The refresh cursor advances only over events actually handed to the model.
- Corrupt JSON is recovered where possible; a corrupt rollout line is skipped, not fatal.
- Secrets are filtered on write, before every model call, and again on the model's output.
- Every persisted file is capped and trimmed: `events.jsonl` at 1,000 lines or 4 MB, the handoff at 16,000 characters (compressed section by section, so "Next Steps" is never the part that gets cut).

Hooks are best-effort by construction: any failure is swallowed and the process exits 0. This plugin will never be the reason a session breaks.

## License

MIT
