"use strict";
/**
 * Collector — turns the Codex session rollout into redacted, bounded turn
 * records.
 *
 * The pi extension buffered agent events in memory. Hooks are separate
 * short-lived processes with no memory between turns, so the rollout JSONL that
 * Codex already maintains under `~/.codex/sessions/` is the event source
 * instead: each `Stop` reads only the bytes appended since the previous cursor.
 * That is strictly more robust — a missed hook invocation is recovered on the
 * next one rather than losing a turn.
 *
 * Performs NO semantic judgment: deciding what is worth remembering is the
 * summarizer's job. Everything here is deterministic.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectSince = collectSince;
const node_fs_1 = require("node:fs");
const redact_1 = require("./redact");
const USER_EXCERPT_MAX = 2_000;
const ASSISTANT_EXCERPT_MAX = 2_000;
const TOOL_EXCERPT_MAX = 500;
const TOOL_ARGS_DIGEST_MAX = 160;
/** One turn may contain hundreds of tool results. Bound the durable record so a
 * single pathological turn never relies on prompt-level head/tail loss. */
const TURN_EXCERPTS_MAX = 12_000;
const CHANGED_FILES_MAX = 200;
/** Never read more than this much rollout in one pass. */
const MAX_READ_BYTES = 8 * 1024 * 1024;
/**
 * Codex prepends environment scaffolding (AGENTS.md, environment context) to
 * the first user message of a session. It is not something the user said, and
 * re-summarising it every session would crowd out real material.
 */
const PREAMBLE_MARKERS = ["# AGENTS.md instructions", "<environment_context>", "<user_instructions>"];
function truncate(text, max) {
    if (text.length <= max)
        return text;
    return text.slice(0, max) + `… [+${text.length - max} chars]`;
}
/**
 * Flatten a Codex content array to plain text.
 *
 * User messages carry `input_text`, assistant messages `output_text`, and tool
 * output can be either a bare string or the same block shape.
 */
function textParts(content) {
    if (typeof content === "string")
        return [content];
    if (!Array.isArray(content))
        return [];
    const out = [];
    for (const part of content) {
        if (!part || typeof part !== "object")
            continue;
        const block = part;
        if ((block.type === "input_text" || block.type === "output_text" || block.type === "text") && typeof block.text === "string") {
            out.push(block.text);
        }
    }
    return out;
}
/**
 * File paths an apply_patch-style payload claims to touch.
 *
 * The markers are matched without a line anchor on purpose: a patch reaches the
 * rollout either as raw text (real newlines) or embedded in a JSON-encoded
 * script argument (literal `\n`), and only the unanchored form catches both.
 */
function patchedPaths(input) {
    const paths = [];
    for (const match of input.matchAll(/\*\*\* (?:Add|Update|Delete) File: ([^\n\r]+)/g)) {
        const path = match[1].split("\\n")[0].trim();
        if (path)
            paths.push(path);
    }
    return paths;
}
/**
 * Read the bytes appended since `cursor`, returning whole JSONL lines only.
 *
 * A file that shrank (or whose recorded size no longer matches) is treated as
 * a new file and read from the start: re-reading is cheap and safe, whereas
 * trusting a stale offset would splice unrelated bytes.
 */
function readNewLines(path, cursor) {
    let size;
    try {
        size = (0, node_fs_1.statSync)(path).size;
    }
    catch {
        return null;
    }
    let start = cursor && cursor.offset <= size && cursor.size <= size ? cursor.offset : 0;
    if (size - start > MAX_READ_BYTES)
        start = size - MAX_READ_BYTES;
    if (start >= size)
        return { lines: [], next: { offset: size, size, seenAt: Date.now() } };
    let fd = null;
    let buf;
    try {
        fd = (0, node_fs_1.openSync)(path, "r");
        buf = Buffer.allocUnsafe(size - start);
        const read = (0, node_fs_1.readSync)(fd, buf, 0, buf.length, start);
        buf = buf.subarray(0, read);
    }
    catch {
        return null;
    }
    finally {
        if (fd !== null) {
            try {
                (0, node_fs_1.closeSync)(fd);
            }
            catch {
                /* ignore */
            }
        }
    }
    // Keep only complete lines; a partially-written tail is left for next time.
    const lastNewline = buf.lastIndexOf(0x0a);
    if (lastNewline < 0)
        return { lines: [], next: cursor ?? { offset: start, size, seenAt: Date.now() } };
    const consumed = lastNewline + 1;
    const text = buf.subarray(0, consumed).toString("utf8");
    return {
        lines: text.split("\n").filter((line) => line.trim().length > 0),
        next: { offset: start + consumed, size, seenAt: Date.now() },
    };
}
/**
 * Parse new rollout lines into one turn record.
 *
 * Tool calls are matched to their output by `call_id` so that only edits which
 * actually succeeded are reported as changed files.
 */
function collectSince(transcriptPath, cursor) {
    const read = readNewLines(transcriptPath, cursor);
    if (!read)
        return null;
    const excerpts = [];
    const pendingWrites = new Map(); // call_id -> claimed paths
    const toolNames = new Map(); // call_id -> tool name
    const changed = new Set();
    for (const line of read.lines) {
        let entry;
        try {
            entry = JSON.parse(line);
        }
        catch {
            continue; // a corrupt line must not abort the whole turn
        }
        if (entry?.type !== "response_item")
            continue; // event_msg/token_count/etc. add nothing
        const payload = entry.payload;
        if (!payload || typeof payload !== "object")
            continue;
        switch (payload.type) {
            case "message": {
                if (payload.role === "user") {
                    const text = (0, redact_1.redact)(textParts(payload.content).join("\n").trim());
                    if (!text)
                        break;
                    if (PREAMBLE_MARKERS.some((marker) => text.includes(marker)))
                        break;
                    excerpts.push({ role: "user", text: truncate(text, USER_EXCERPT_MAX) });
                }
                else if (payload.role === "assistant") {
                    for (const part of textParts(payload.content)) {
                        const red = (0, redact_1.redact)(part.trim());
                        if (red)
                            excerpts.push({ role: "assistant", text: truncate(red, ASSISTANT_EXCERPT_MAX) });
                    }
                }
                break;
            }
            case "custom_tool_call":
            case "function_call": {
                const name = typeof payload.name === "string" ? payload.name : "tool";
                const rawInput = typeof payload.input === "string" ? payload.input : JSON.stringify(payload.arguments ?? payload.input ?? {});
                excerpts.push({ role: "assistant", text: `→ ${name} ${truncate((0, redact_1.redact)(rawInput), TOOL_ARGS_DIGEST_MAX)}` });
                if (payload.call_id) {
                    toolNames.set(payload.call_id, name);
                    const paths = patchedPaths(rawInput);
                    if (paths.length)
                        pendingWrites.set(payload.call_id, paths);
                }
                break;
            }
            case "custom_tool_call_output":
            case "function_call_output": {
                const flat = textParts(payload.output).join("\n").trim() || (typeof payload.output === "string" ? payload.output : "");
                const isError = payload.status === "failed" || /^\s*(error|failed)\b/i.test(flat);
                const body = truncate((0, redact_1.redact)(flat || "(no text output)"), TOOL_EXCERPT_MAX);
                excerpts.push({
                    role: "tool",
                    toolName: toolNames.get(payload.call_id) ?? "tool",
                    text: isError ? `[error] ${body}` : body,
                });
                if (!isError)
                    for (const path of pendingWrites.get(payload.call_id) ?? [])
                        changed.add(path);
                pendingWrites.delete(payload.call_id);
                toolNames.delete(payload.call_id);
                break;
            }
            default:
                break; // reasoning and anything else carries no durable material
        }
    }
    // Bound the durable record itself, not just the prompt built from it.
    let kept = 0;
    const bounded = [];
    for (const excerpt of excerpts) {
        const remaining = TURN_EXCERPTS_MAX - kept;
        if (remaining <= 0)
            break;
        const marker = "… [turn excerpt capped]";
        const text = excerpt.text.length <= remaining
            ? excerpt.text
            : remaining > marker.length
                ? excerpt.text.slice(0, remaining - marker.length) + marker
                : excerpt.text.slice(0, remaining);
        bounded.push({ ...excerpt, text });
        kept += text.length;
    }
    if (bounded.length < excerpts.length) {
        bounded.push({
            role: "tool",
            toolName: "codex-handoff",
            text: `[${excerpts.length - bounded.length} additional excerpts omitted from this turn]`,
        });
    }
    return {
        turn: { excerpts: bounded, changedFiles: [...changed].slice(0, CHANGED_FILES_MAX), any: bounded.length > 0 },
        next: read.next,
    };
}
