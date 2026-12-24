import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { renderWithInteractionLayers as render } from "./interaction-layer-render.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { HandwritingContext, sessionShortcuts, TabletProvider } from "../components/tablet.tsx";
import { usePlugins } from "../components/plugins.tsx";
import type { ChatListItem, PluginFrontendContext } from "../src/core/index.ts";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "lh-tablet-"));
process.env.LH_DATA_DIR = data;
after(() => { fs.rmSync(data, { recursive: true, force: true }); });

const chat = (id: string, more: Partial<ChatListItem> = {}): ChatListItem => ({ id, title: id, createdAt: "", updatedAt: "", kind: "teach", messageCount: 1, phase: "teach", pendingQuestion: false, pendingProblem: false, busy: false, compacting: false, ...more });

describe("tablet home", () => {
	it("offers only what is waiting, newest first, never the same lesson twice", () => {
		assert.deepEqual(sessionShortcuts([chat("a")], () => {}), []);
		const opened: string[] = [];
		const found = sessionShortcuts([chat("a"), chat("p", { kind: "practice", pendingProblem: true, pendingQuestion: true }), chat("q", { pendingQuestion: true }), chat("p2", { kind: "practice", pendingProblem: true })], id => opened.push(id));
		assert.deepEqual(found.map(item => [item.key, item.title]), [["question", "p"], ["practice", "p2"]]);
		found[1]!.run();
		assert.deepEqual(opened, ["p2"]);
	});

	it("plugins add and remove home shortcuts; bad ones are refused", async () => {
		let context!: PluginFrontendContext, ids: string[] = [];
		function Probe() { ids = usePlugins().snapshot.plugins.flatMap(plugin => (plugin.homeShortcuts ?? []).map(item => item.id)); return null; }
		const f = await mountPluginChrome({ activate(ctx) { context = ctx; } }, <Probe />);
		try {
			const shortcut = { id: "due", load: async () => null, run() {} };
			let remove!: () => void;
			await act(async () => { remove = context.registerHomeShortcut(shortcut); });
			assert.deepEqual(ids, ["due"]);
			assert.throws(() => context.registerHomeShortcut(shortcut), /Duplicate/);
			assert.throws(() => context.registerHomeShortcut({ id: "x" } as never), /load and run/);
			await act(async () => { remove(); });
			assert.deepEqual(ids, []);
		} finally { await f.close(); }
	});
});

describe("tablet question card", () => {
	const card = (tablet: boolean, write?: () => void, text = "") => render(<TabletProvider value={tablet}><HandwritingContext.Provider value={write}>
		<QuestionDock toolName="recall" toolCallId="c1" input={{ question: "Why?", correctAnswer: "x" } as never} expanded onExpand={() => {}} onSubmit={() => {}}
			initialDraft={text ? { selection: { selected: new Set(), dontKnow: false, otherSelected: false }, thinking: "", other: "", text, confidenceIndex: 2 } : undefined} />
	</HandwritingContext.Provider></TabletProvider>);
	const field = (html: string) => html.match(/<div[^>]*data-testid="answer-field"[^>]*>/)![0];
	it("desktop keeps its text box and never shows the choice", () => {
		const html = card(false, () => {});
		assert.ok(!html.includes("write-or-type") && !field(html).includes("hidden"));
	});
	it("tablet offers Write and Type first, Type alone without the drawing page", () => {
		const both = card(true, () => {});
		assert.ok(both.includes("</svg>Write<") && both.includes("</svg>Type<") && field(both).includes("hidden"));
		const alone = card(true);
		assert.ok(!alone.includes("</svg>Write<") && alone.includes("</svg>Type<"));
	});
	it("a restored text answer opens straight in the text box", () => {
		const html = card(true, () => {}, "my answer");
		assert.ok(!html.includes("write-or-type") && !field(html).includes("hidden") && html.includes("Write instead"));
	});
});

describe("attachments route", () => {
	const post = async (files: File[]) => {
		const { POST } = await import("../app/api/attachments/route.ts");
		const form = new FormData();
		for (const file of files) form.append("files", file);
		return POST(new Request("http://127.0.0.1/api/attachments", { method: "POST", body: form }));
	};
	it("exists only in the Android app", async () => {
		delete process.env.LH_ANDROID;
		assert.equal((await post([new File(["x"], "a.txt")])).status, 404);
	});
	it("copies each file under the app's data and cannot be led outside", async () => {
		process.env.LH_ANDROID = "1";
		try {
			const reply = await post([new File(["one"], "../../evil.txt"), new File(["two"], "Cours é.pdf"), new File(["three"], "...")]);
			assert.equal(reply.status, 201);
			const { paths } = await reply.json() as { paths: string[] };
			assert.deepEqual(paths.map(file => fs.readFileSync(file, "utf8")), ["one", "two", "three"]);
			assert.ok(paths.every(file => file.startsWith(path.join(data, "attachments") + path.sep) && path.dirname(path.dirname(file)) === path.join(data, "attachments")));
			assert.equal(path.basename(paths[1]!), "Cours é.pdf");
			assert.equal((await post([])).status, 400);
		} finally { delete process.env.LH_ANDROID; }
	});
});

describe("working notification", () => {
	it("starts at once, ends once and only after the work stayed over", async () => {
		const { watchWork } = await import("../src/server/android.ts");
		const { emit } = await import("../src/core/events.ts");
		let working = false;
		const said: boolean[] = [];
		const stop = watchWork(now => said.push(now), () => working, 20);
		try {
			emit("activity-changed", {});
			assert.deepEqual(said, []);
			working = true; emit("turn-started", { chatId: "a" }); emit("activity-changed", {});
			assert.deepEqual(said, [true]);
			working = false; emit("turn-settled", { chatId: "a" });
			working = true; // the next step begins before the pause is over
			await new Promise(resolve => setTimeout(resolve, 50));
			assert.deepEqual(said, [true]);
			working = false;
			await new Promise(resolve => setTimeout(resolve, 50));
			assert.deepEqual(said, [true, false]);
		} finally { stop(); }
	});
});

describe("downloads route", () => {
	it("gives back the file just left there, by its name, on Android only", async () => {
		const { GET, POST } = await import("../app/api/downloads/route.ts");
		const send = () => POST(new Request("http://127.0.0.1/api/downloads?name=th%C3%A8me.json", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }));
		assert.equal((await send()).status, 404);
		process.env.LH_ANDROID = "1";
		try {
			const { url } = await (await send()).json() as { url: string };
			const reply = GET(new Request(`http://127.0.0.1${url}`));
			assert.equal(reply.headers.get("content-disposition"), "attachment; filename*=UTF-8''th%C3%A8me.json");
			assert.equal(await reply.text(), "{}");
			await send();
			assert.equal(GET(new Request(`http://127.0.0.1${url}`)).status, 404);
		} finally { delete process.env.LH_ANDROID; }
	});
});
