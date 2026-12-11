// Runs against the compiled output: `npm run build && npm test`.
const test = require("node:test");
const assert = require("node:assert");
const { mkdtempSync, writeFileSync, appendFileSync, statSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { collectSince } = require("../dist/transcript.js");

const item = (payload) => `${JSON.stringify({ type: "response_item", payload })}\n`;
const tmp = () => join(mkdtempSync(join(tmpdir(), "handoff-test-")), "rollout.jsonl");
const msg = (role, text) => item({ type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] });

test("collects user/assistant text and tool calls; ignores non response_item lines", () => {
	const p = tmp();
	writeFileSync(p, `${JSON.stringify({ type: "event_msg", payload: { type: "token_count" } })}\n${msg("user", "fix the bug")}${msg("assistant", "On it.")}`);
	const r = collectSince(p, undefined);
	assert.ok(r.turn.any);
	assert.deepStrictEqual(r.turn.excerpts.map((e) => [e.role, e.text]), [["user", "fix the bug"], ["assistant", "On it."]]);
});

test("a failed tool call is marked and its writes are not reported", () => {
	const p = tmp();
	writeFileSync(
		p,
		item({ type: "function_call", name: "shell", call_id: "c1", arguments: "{}" }) +
			item({ type: "function_call_output", call_id: "c1", output: "Error: denied" }),
	);
	const r = collectSince(p, undefined);
	assert.ok(r.turn.excerpts.some((e) => e.role === "tool" && e.text.startsWith("[error]")));
	assert.deepStrictEqual(r.turn.changedFiles, []);
});

test("cursor makes the next read incremental; partial tail is left alone", () => {
	const p = tmp();
	writeFileSync(p, msg("user", "one"));
	const first = collectSince(p, undefined);
	assert.strictEqual(collectSince(p, first.next).turn.any, false);
	appendFileSync(p, `${msg("user", "two")}{"partial":`);
	const second = collectSince(p, first.next);
	assert.deepStrictEqual(second.turn.excerpts.map((e) => e.text), ["two"]);
	assert.ok(second.next.offset < statSync(p).size);
});

test("secrets are redacted and corrupt lines skipped", () => {
	const p = tmp();
	writeFileSync(p, `not json\n${msg("user", "key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789")}`);
	const r = collectSince(p, undefined);
	assert.strictEqual(r.turn.excerpts.length, 1);
	assert.ok(!r.turn.excerpts[0].text.includes("abcdefghijklmnopqrstuvwxyz0123456789"));
});

test("a missing rollout yields null", () => {
	assert.strictEqual(collectSince("/nonexistent/x.jsonl", undefined), null);
});
