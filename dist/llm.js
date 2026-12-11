"use strict";
/**
 * Model access for a hook process, via Codex's own headless mode.
 *
 * A hook is a short-lived child process: there is no session model handle to
 * borrow and no API key to assume. `codex exec` reuses whatever login the user
 * already has, so the summarizer costs no extra configuration and follows the
 * account the user is actually working under.
 *
 * Recursion guard: the child is itself a Codex session and will fire this
 * plugin's hooks. `CODEX_HANDOFF_CHILD` is set in its environment and checked
 * first thing in hook.ts, so a summarization never collects or summarizes
 * itself.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.callLlm = exports.CHILD_ENV = void 0;
exports.isChildProcess = isChildProcess;
const node_child_process_1 = require("node:child_process");
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
/** Marks a process spawned by this plugin. Hooks no-op when it is set. */
exports.CHILD_ENV = "CODEX_HANDOFF_CHILD";
/** Optional override, e.g. CODEX_HANDOFF_MODEL=gpt-5.1-codex-mini. */
const CONFIGURED_MODEL = process.env.CODEX_HANDOFF_MODEL?.trim();
/** Binary to invoke; override when `codex` is not on PATH for hook processes. */
const CLI = process.env.CODEX_HANDOFF_CLI?.trim() || "codex";
function isChildProcess() {
    return !!process.env[exports.CHILD_ENV];
}
/**
 * One non-interactive completion.
 *
 * `--sandbox read-only` is the important flag: a background summarization must
 * never be able to touch the user's working tree, whatever the prompt or the
 * model does. `-o` captures just the final message, so the transcript chatter
 * `codex exec` prints on stdout never contaminates the document.
 */
const callLlm = (systemPrompt, userText, timeoutMs, abortSignal) => new Promise((resolve, reject) => {
    const dir = (0, node_fs_1.mkdtempSync)((0, node_path_1.join)((0, node_os_1.tmpdir)(), "codex-handoff-"));
    const outFile = (0, node_path_1.join)(dir, "last-message.txt");
    const cleanup = () => {
        try {
            (0, node_fs_1.rmSync)(dir, { recursive: true, force: true });
        }
        catch {
            /* best-effort */
        }
    };
    const args = [
        "exec",
        "--skip-git-repo-check",
        // Keep summarizer runs out of the user's session list and history.
        "--ephemeral",
        "--sandbox",
        "read-only",
        "--output-last-message",
        outFile,
    ];
    if (CONFIGURED_MODEL)
        args.push("--model", CONFIGURED_MODEL);
    args.push("-"); // read the prompt from stdin
    const child = (0, node_child_process_1.spawn)(CLI, args, {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, [exports.CHILD_ENV]: "1" },
    });
    let stderr = "";
    let settled = false;
    const finish = (fn) => {
        if (settled)
            return;
        settled = true;
        clearTimeout(timer);
        abortSignal?.removeEventListener("abort", onAbort);
        cleanup();
        fn();
    };
    const kill = () => {
        try {
            child.kill("SIGKILL");
        }
        catch {
            /* already gone */
        }
    };
    const onAbort = () => {
        kill();
        finish(() => reject(new Error("codex-handoff: summarizer aborted")));
    };
    const timer = setTimeout(() => {
        kill();
        finish(() => reject(new Error(`codex-handoff: summarizer timed out after ${timeoutMs}ms`)));
    }, timeoutMs);
    if (abortSignal) {
        if (abortSignal.aborted)
            return onAbort();
        abortSignal.addEventListener("abort", onAbort, { once: true });
    }
    // stdout is the run transcript, not the answer; drain it so the pipe
    // never fills and blocks the child, but read the answer from `outFile`.
    child.stdout.resume();
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
        stderr = (stderr + chunk).slice(-4_000);
    });
    child.on("error", (err) => finish(() => reject(new Error(`codex-handoff: could not run \`${CLI}\` (${err.code ?? err.message}); set CODEX_HANDOFF_CLI to its absolute path`))));
    child.on("close", (code) => {
        let text = "";
        try {
            text = (0, node_fs_1.readFileSync)(outFile, "utf8").trim();
        }
        catch {
            text = "";
        }
        finish(() => {
            if (code !== 0)
                return reject(new Error(`codex-handoff: ${CLI} exited ${code}${stderr ? `: ${stderr.trim()}` : ""}`));
            if (!text)
                return reject(new Error("codex-handoff: summarizer returned empty text"));
            resolve({ text, modelSource: CONFIGURED_MODEL ? `${CLI} --model ${CONFIGURED_MODEL}` : `${CLI} (default model)` });
        });
    });
    child.stdin.on("error", () => {
        /* the close handler reports the real failure */
    });
    // A system prompt is not a separate channel in `codex exec`, so it leads
    // the message; the summarizer prompts are written as standalone contracts.
    child.stdin.end(`${systemPrompt}\n\n---\n\n${userText}`);
});
exports.callLlm = callLlm;
