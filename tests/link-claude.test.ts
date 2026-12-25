/** Claude on the tablet: a real encrypted connection to a PC end that runs a synthetic Claude Code. */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { Api, AssistantMessage, AssistantMessageEvent, Message, Model, TranscriptContext } from "@earendil-works/pi-ai";
import type { RunClaude } from "../src/agent/claude-code/stream.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-link-claude-"));
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.LH_DATA_DIR = path.join(root, "data");
const { createClaudeCodeStreamFunction } = await import("../src/agent/claude-code/stream.ts");
const { CLAUDE_CODE_MODELS } = await import("../src/agent/claude-code/provider.ts");
const { PC_CLAUDE_ERROR } = await import("../src/core/contracts/link.ts");
const { answerClaude, streamClaudeOnPc } = await import("../src/server/link-claude.ts");
const { createLinkHost } = await import("../src/server/link-host.ts");
const { forgetPc, linkTabletState, pairWithPc, pcOffersClaude } = await import("../src/server/link-tablet.ts");

const FAKE = fileURLToPath(new URL("./fixtures/claude-code/fake-claude.mjs", import.meta.url));
const model = CLAUDE_CODE_MODELS[0] as Model<Api>;
const children: ChildProcess[] = [], closers: (() => Promise<void>)[] = [];
afterEach(async () => { forgetPc(); for (const child of children.splice(0)) child.kill(); for (const close of closers.splice(0)) await close(); });
after(() => { fs.rmSync(root, { recursive: true, force: true }); });

const event = (value: object) => JSON.stringify({ type: "stream_event", event: value });
const text = (value: string, end = true) => [
	event({ type: "message_start", message: { usage: { input_tokens: 5 } } }),
	event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
	...value.split("").map(letter => event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: letter } })),
	...(end ? [event({ type: "content_block_stop", index: 0 }), event({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 7 } }), event({ type: "message_stop" })] : [JSON.stringify({ fake: "hold" })]),
];
const ask = [
	event({ type: "message_start", message: { usage: {} } }),
	event({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "mcp__learnharness__ask", input: {} } }),
	event({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"question":"Why?"}' } }),
	event({ type: "content_block_stop", index: 0 }),
	event({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: {} }),
	event({ type: "message_stop" }),
	JSON.stringify({ fake: "call", id: "toolu_1", name: "ask", arguments: { question: "Why?" } }),
	JSON.stringify({ fake: "reply" }),
];

async function pc(scenario: string[], offered = { on: true }) {
	const file = path.join(root, `scenario-${children.length}.jsonl`);
	fs.writeFileSync(file, `${scenario.join("\n")}\n`);
	const run: RunClaude = (args, options) => {
		const child = spawn(process.execPath, [FAKE, ...args], { cwd: options.cwd, env: { ...options.env, FAKE_CLAUDE_SCENARIO: file }, stdio: ["pipe", "pipe", "pipe", "ipc"] });
		children.push(child);
		return child as unknown as ReturnType<RunClaude> extends infer R ? Awaited<R> : never;
	};
	const claude = createClaudeCodeStreamFunction(run);
	const host = createLinkHost({ port: 0, version: "1", storage: { read: async () => null, write: async () => {}, resident: () => {} },
		claude: { offered: () => offered.on, answer: (body, response) => answerClaude(body, response, claude, () => offered.on) } });
	closers.push(host.close);
	await host.turn(true);
	await pairWithPc(`127.0.0.1:${host.port()}`, (await host.state()).code!.text, "Tablet");
	return host;
}
const tool = { name: "ask", description: "Ask", parameters: { type: "object", properties: { question: { type: "string" } }, required: ["question"] } };
const context = (...more: Message[]) => ({ messages: [{ role: "system", content: "Teach.", toolsAdded: [tool], timestamp: 1 }, { role: "user", content: "Hello", timestamp: 1 }, ...more] }) as unknown as TranscriptContext;
async function listen(input: TranscriptContext, signal?: AbortSignal, seen?: (item: AssistantMessageEvent) => void) {
	const events: AssistantMessageEvent[] = [];
	for await (const item of streamClaudeOnPc(model, input, { sessionId: "lesson", signal })) { events.push(item); seen?.(item); }
	const last = events.at(-1)!;
	return { events, message: (last.type === "done" ? last.message : last.type === "error" ? last.error : undefined) as AssistantMessage };
}

it("streams an answer, letter by letter, exactly once", async () => {
	await pc(text("Bonjour"));
	assert.equal(pcOffersClaude(), true);
	const { events, message } = await listen(context());
	assert.deepEqual(message.content, [{ type: "text", text: "Bonjour" }]);
	assert.equal(message.stopReason, "stop");
	assert.equal(message.usage.output, 7);
	assert.equal(events.filter(item => item.type === "text_delta").map(item => item.delta).join(""), "Bonjour");
	assert.ok(Math.abs(message.timestamp - Date.now()) < 60_000, "the tablet's own clock");
});
it("carries a question to the tablet, and the answer back to the same Claude", async () => {
	await pc(ask);
	const { message } = await listen(context());
	assert.equal(message.stopReason, "toolUse", message.errorMessage);
	assert.deepEqual(message.content, [{ type: "toolCall", id: "toolu_1", name: "ask", arguments: { question: "Why?" } }]);
	const next = await listen(context(message, { role: "toolResult", toolCallId: "toolu_1", toolName: "ask", content: [{ type: "text", text: "Because" }], isError: false, timestamp: 2 }));
	assert.match(JSON.stringify(next.message.content), /Because/);
	assert.equal(children.length, 1, "the waiting process went on");
});
it("Stop on the tablet ends Claude on the PC", async () => {
	await pc(text("Bon", false));
	const stop = new AbortController();
	const { message } = await listen(context(), stop.signal, item => { if (item.type === "text_delta") stop.abort(); });
	assert.equal(message.stopReason, "aborted");
	if (children[0]!.exitCode === null && children[0]!.signalCode === null) await once(children[0]!, "exit");
});
it("says why when the PC has Claude off, disappears, or cannot be reached", async () => {
	const offered = { on: true }, host = await pc(text("Bon", false), offered);
	const lost = await listen(context(), undefined, item => { if (item.type === "text_delta") void host.close(); });
	assert.equal(lost.message.errorMessage, PC_CLAUDE_ERROR.lost);
	assert.equal((await listen(context())).message.errorMessage, PC_CLAUDE_ERROR.unreachable);
	assert.equal(pcOffersClaude(), true, "still listed, so the lesson can say why");
	offered.on = false;
	await pc(text("x"), offered);
	assert.equal((await listen(context())).message.errorMessage, PC_CLAUDE_ERROR.off);
	await linkTabletState();
	assert.equal(pcOffersClaude(), false);
	forgetPc();
	assert.equal((await listen(context())).message.errorMessage, PC_CLAUDE_ERROR.refused);
});
