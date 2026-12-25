/**
 * Claude on the tablet: the lesson, its tools and its graph stay there; only
 * the question to Claude crosses the link, and the PC's own Claude Code answers.
 * One line per event, with a blank line now and then so silence means "gone".
 */
import type { ServerResponse } from "node:http";
import { createAssistantMessageEventStream, type Api, type AssistantMessage, type AssistantMessageEvent, type SimpleStreamOptions, type StreamFunction, type ThinkingLevel, type TranscriptContext } from "@earendil-works/pi-ai";
import { CLAUDE_CODE_MODELS } from "../agent/claude-code/provider.ts";
import { streamClaudeCode } from "../agent/claude-code/stream.ts";
import { PC_CLAUDE_ERROR } from "../core/contracts/link.ts";
import { claudeCodeAvailable } from "./claude-code-config.ts";
import { initAuthEnv } from "./keys.ts";
import { LinkRefused, openPc } from "./link-tablet.ts";

const BEAT_MS = 15_000, SILENCE_MS = 60_000;
type Claude = StreamFunction<Api, SimpleStreamOptions>;
type Line = { type: AssistantMessageEvent["type"]; contentIndex?: number; delta?: string; reason?: string; /** start, done, error */ message?: Partial<AssistantMessage>; /** toolcall_start */ call?: AssistantMessage["content"][number] };

/** Without the growing copy of the whole answer that every event carries. */
function toLine(event: AssistantMessageEvent): Line {
	const { type } = event;
	if (type === "start") return { type, message: { ...event.partial, content: [], timestamp: undefined } }; // Filled since: the events that follow bring it.
	if (type === "done") return { type, reason: event.reason, message: { ...event.message, timestamp: undefined } };
	if (type === "error") return { type, reason: event.reason, message: { ...event.error, timestamp: undefined } };
	return { type, contentIndex: event.contentIndex, ...("delta" in event ? { delta: event.delta } : {}), ...(type === "toolcall_start" ? { call: event.partial.content[event.contentIndex] } : {}) };
}
function fromLine(line: Line, message: AssistantMessage): AssistantMessageEvent {
	const { type, contentIndex = 0, delta = "" } = line;
	if (line.message) Object.assign(message, line.message);
	if (type === "start") return { type, partial: message };
	if (type === "done") return { type, reason: line.reason, message } as AssistantMessageEvent;
	if (type === "error") return { type, reason: line.reason, error: message } as AssistantMessageEvent;
	if (type === "text_start") message.content[contentIndex] = { type: "text", text: "" };
	if (type === "thinking_start") message.content[contentIndex] = { type: "thinking", thinking: "" };
	if (type === "toolcall_start") message.content[contentIndex] = line.call!;
	const block = message.content[contentIndex];
	if (type === "text_delta" && block?.type === "text") block.text += delta;
	if (type === "thinking_delta" && block?.type === "thinking") block.thinking += delta;
	const content = block?.type === "text" ? block.text : block?.type === "thinking" ? block.thinking : undefined;
	return { type, contentIndex, delta, content, toolCall: block, partial: message } as AssistantMessageEvent;
}

/** The PC's end. Closing the connection stops Claude. */
export async function answerClaude(body: Record<string, unknown>, response: ServerResponse, stream: Claude = streamClaudeCode, available = claudeCodeAvailable): Promise<void> {
	const refuse = (error: string) => { response.writeHead(409, { "content-type": "application/json" }).end(JSON.stringify({ error })); };
	if (!available()) return refuse(PC_CLAUDE_ERROR.off);
	const model = CLAUDE_CODE_MODELS.find(item => item.id === body.model);
	if (!model) return refuse("Your PC does not know this Claude model. Update both apps.");
	initAuthEnv();
	const gone = new AbortController();
	response.on("close", () => { if (!response.writableFinished) gone.abort(); });
	response.writeHead(200, { "content-type": "application/x-ndjson" });
	response.write("\n");
	const beat = setInterval(() => { response.write("\n"); }, BEAT_MS);
	try {
		const events = stream(model, body.context as TranscriptContext, {
			signal: gone.signal, reasoning: body.reasoning as ThinkingLevel | undefined,
			// A lesson on the PC may have the same id.
			sessionId: typeof body.sessionId === "string" ? `tablet:${body.sessionId}` : undefined,
		});
		for await (const event of events) response.write(`${JSON.stringify(toLine(event))}\n`);
	} finally { clearInterval(beat); response.end(); }
}

/** The tablet's end, in place of the local Claude Code. */
export const streamClaudeOnPc: Claude = (model, context, options) => {
	const stream = createAssistantMessageEventStream();
	const message: AssistantMessage = {
		role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, stopReason: "pending", timestamp: Date.now(),
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	};
	const silent = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined, started = false;
	const heard = () => { clearTimeout(timer); timer = setTimeout(() => { silent.abort(); }, SILENCE_MS); };
	const run = async () => {
		heard();
		const response = await openPc("/claude", { model: model.id, context, reasoning: options?.reasoning, sessionId: options?.sessionId }, AbortSignal.any([silent.signal, ...(options?.signal ? [options.signal] : [])]));
		started = true;
		let rest = "";
		for await (const chunk of response.setEncoding("utf8") as AsyncIterable<string>) {
			heard();
			const lines = (rest + chunk).split("\n");
			rest = lines.pop()!;
			for (const line of lines) {
				if (!line) continue;
				const event = fromLine(JSON.parse(line) as Line, message);
				stream.push(event);
				if (event.type === "done" || event.type === "error") return;
			}
		}
		throw new Error("The answer ended early.");
	};
	run().catch((error: unknown) => {
		const reason = options?.signal?.aborted ? "aborted" : "error";
		if (reason === "error") console.error("[link] Claude on the PC failed:", error);
		message.stopReason = reason;
		message.errorMessage = reason === "aborted" ? "Request was aborted" : error instanceof LinkRefused ? error.message || PC_CLAUDE_ERROR.refused : started ? PC_CLAUDE_ERROR.lost : PC_CLAUDE_ERROR.unreachable;
		stream.push({ type: "error", reason, error: message });
	}).finally(() => { clearTimeout(timer); stream.end(); });
	return stream;
};
