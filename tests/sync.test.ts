/** Sync between two real data folders, each with its own copy of the item code. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import { createItems, type Side } from "../src/server/sync/items.ts";
import { syncDevices, type Answers, type Base } from "../src/server/sync/sync.ts";

const { syncItems, applySyncItems } = createRequire(import.meta.url)("../plugins/flashcards/src/sync.cjs");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
let made = 0, clock = Date.parse("2026-12-01T10:00:00Z");
type Json = Record<string, unknown>;

function device(name: string) {
	const home = path.join(root, `${++made}-${name}`), data = path.join(home, "data"), busy = new Set<string>(), keys: Record<string, string> = {};
	const library = { settings: { retention: 0.9 }, propositions: {} as Json, decks: [] as Json[], reviews: [] as Json[], fileSources: {} as Json };
	const file = (name: string) => path.join(data, name);
	const items = createItems({ data, backups: path.join(home, "backup"), version: "1", keys: { all: () => ({ ...keys }), set: (id, value) => { keys[id] = value; }, remove: id => { delete keys[id]; } },
		async plugin(_id, operation, input) {
			if (operation === "sync-list") return { items: structuredClone(syncItems(library, () => "text")), busy: false, at: clock };
			if (operation === "sync-write") applySyncItems(library, structuredClone((input as { changes: unknown }).changes));
			return null;
		},
		chatBusy: id => busy.has(id), deleteChat: id => { fs.rmSync(file(`chats/${id}.json`)); return true; }, changed() {} });
	const write = (name: string, text: string) => { fs.mkdirSync(path.dirname(file(name)), { recursive: true }); fs.writeFileSync(file(name), text); fs.utimesSync(file(name), clock / 1000, clock / 1000); };
	return {
		name, home, data, busy, keys, library, items, write,
		side: { manifest: items.manifest, read: items.read, write: items.write } as Side,
		json: (name: string) => JSON.parse(fs.readFileSync(file(name), "utf8")) as Json,
		lines: (name: string) => { try { return fs.readFileSync(file(`graph/${name}.jsonl`), "utf8").split("\n").filter(Boolean).sort(); } catch { return []; } },
		chat(id: string, messages: string[], more: Json = {}) { clock += 60_000; write(`chats/${id}.json`, JSON.stringify({ id, title: `Lesson ${id}`, updatedAt: new Date(clock).toISOString(), messages: messages.map(id => ({ id, role: "user", content: id })), version: 2, ...more }, null, "\t")); },
		chats: () => { try { return fs.readdirSync(file("chats")).filter(name => name.endsWith(".json")).map(name => name.slice(0, -5)).sort(); } catch { return []; } },
		remove: (name: string) => { fs.rmSync(file(name), { recursive: true }); },
	};
}
type Device = ReturnType<typeof device>;
function pair() {
	const tablet = device("tablet"), pc = device("pc");
	let base: Base | null = null;
	return { tablet, pc, base: () => base, async sync(answers: Answers = {}, there: Side = pc.side) { const result = await syncDevices(tablet.side, there, base, answers, new Date(clock += 60_000).toISOString().slice(0, 19).replaceAll(":", "-")); base = result.base; return result; } };
}
const node = (id: string, chats: string[]) => JSON.stringify({ id, name: id, statement: id, aliases: [], createdAt: "2026", provenance: chats.map(chatId => ({ chatId, messageId: "m" })) });
const same = (a: Device, b: Device) => {
	assert.deepEqual(a.chats(), b.chats());
	for (const id of a.chats()) assert.deepEqual(a.json(`chats/${id}.json`), b.json(`chats/${id}.json`));
	for (const name of ["nodes", "chains", "coverage"]) assert.deepEqual(a.lines(name), b.lines(name));
};

it("the first sync adds from both sides, deletes nothing and leaves differing settings alone", async () => {
	const { tablet, pc, sync } = pair();
	tablet.chat("chat_a_1", ["1"]); pc.chat("chat_b_1", ["1", "2"]);
	tablet.write("graph/nodes.jsonl", `${node("n1", ["chat_a_1"])}\n`); pc.write("graph/nodes.jsonl", `${node("n2", ["chat_b_1"])}\n`);
	tablet.write("settings.json", JSON.stringify({ version: 1, models: { strong: { model: "nemotron" } } }));
	pc.write("settings.json", JSON.stringify({ version: 1, claudeCode: { enabled: true }, models: { strong: { model: "opus" }, cheap: { model: "small" } }, agent: { fileAccess: { restricted: true, folders: [] } } }));
	tablet.keys.NVIDIA_API_KEY = "secret";
	pc.write("core-plugin-data/devinci/files/ab-course.pdf", "pdf\u0000bytes"); pc.write("attachments/not-an-id/x.txt", "stays");
	await sync();
	same(tablet, pc);
	assert.deepEqual([tablet.chats(), tablet.lines("nodes").length], [["chat_a_1", "chat_b_1"], 2]);
	assert.deepEqual(tablet.json("settings.json").models, { strong: { model: "nemotron" }, cheap: { model: "small" } });
	assert.deepEqual(pc.json("settings.json").models, { strong: { model: "opus" }, cheap: { model: "small" } });
	assert.equal(tablet.json("settings.json").claudeCode, undefined, "each device's own switches stay its own");
	assert.equal(tablet.json("settings.json").agent, undefined);
	assert.equal(pc.keys.NVIDIA_API_KEY, "secret");
	assert.equal(fs.readFileSync(path.join(tablet.data, "core-plugin-data/devinci/files/ab-course.pdf"), "utf8"), "pdf\u0000bytes");
	assert.equal((await sync()).moved, 0, "nothing is left to do");
	// From now on a change on one side counts for both.
	clock += 60_000; pc.write("settings.json", JSON.stringify({ ...pc.json("settings.json"), models: { strong: { model: "sonnet" }, cheap: { model: "small" } } }));
	await sync();
	assert.deepEqual(tablet.json("settings.json").models, { strong: { model: "sonnet" }, cheap: { model: "small" } });
});

it("a longer lesson wins; different continuations are both kept, once, with their graph rows and drawings", async () => {
	const { tablet, pc, sync } = pair(), id = "chat_x_1";
	tablet.chat(id, ["1"]); await sync();
	pc.chat(id, ["1", "2"]); await sync();
	assert.equal((tablet.json(`chats/${id}.json`).messages as unknown[]).length, 2);
	tablet.chat(id, ["1", "2", "t"]); pc.chat(id, ["1", "2", "p", "q"]);
	tablet.write("graph/coverage.jsonl", `${JSON.stringify({ chatId: id, fp: "f", tokens: 1, foldedAt: "2026" })}\n`);
	const doc = { id: "d".repeat(32), sessionId: id, updatedAt: 5, question: { occurrence: { messageId: "t" } }, pages: [{ id: "a".repeat(32), paper: "grid", ink: true }] };
	tablet.write(`core-plugin-data/drawing-pad/pages/${doc.id}/${"a".repeat(32)}.json`, JSON.stringify({ id: "a".repeat(32), strokes: [1] }));
	tablet.write(`core-plugin-data/drawing-pad/pages/${doc.id}/doc.json`, JSON.stringify(doc));
	await sync();
	same(tablet, pc);
	const second = tablet.chats().find(name => name !== id)!;
	assert.equal(tablet.chats().length, 2);
	assert.equal(tablet.json(`chats/${second}.json`).title, "Lesson chat_x_1 (from tablet)");
	assert.deepEqual((tablet.json(`chats/${id}.json`).messages as Json[]).map(message => message.id), ["1", "2", "p", "q"], "the newest stays the lesson");
	assert.equal(pc.lines("coverage").length, 2);
	for (const side of [tablet, pc]) assert.equal(side.json(`core-plugin-data/drawing-pad/pages/${doc.id}/doc.json`).sessionId, second);
	await sync();
	assert.equal(tablet.chats().length, 2, "it is not split again");
});

it("a deleted lesson waits for an answer, graph included, whatever the side", async () => {
	for (const [gone, answer] of [["tablet", "keep"], ["pc", "keep"], ["tablet", "delete"], ["pc", "delete"]] as const) {
		const { tablet, pc, sync } = pair(), id = "chat_x_1", from = gone === "tablet" ? tablet : pc, other = gone === "tablet" ? pc : tablet;
		tablet.chat(id, ["1"]); tablet.chat("chat_y_1", ["1"]);
		tablet.write("graph/nodes.jsonl", `${node("only", [id])}\n${node("both", [id, "chat_y_1"])}\n`);
		tablet.write("graph/source-organization.json", JSON.stringify({ version: 1, folders: [{ id: "f", name: "F", parentId: null, createdAt: "2026" }], placements: { [id]: { folderId: "f" } } }));
		await sync();
		from.remove(`chats/${id}.json`); from.write("graph/nodes.jsonl", `${node("both", ["chat_y_1"])}\n`);
		from.write("graph/source-organization.json", JSON.stringify({ version: 1, folders: [{ id: "f", name: "F", parentId: null, createdAt: "2026" }], placements: {} }));
		for (let i = 0; i < 2; i++) {
			const { waiting } = await sync();
			assert.deepEqual(waiting, [{ kind: "chats", id, title: `Lesson ${id}`, on: gone === "tablet" ? "there" : "here" }]);
			assert.ok(other.chats().includes(id)); assert.ok(other.lines("nodes").includes(node("only", [id])));
		}
		assert.deepEqual((await sync({ [`chats/${id}`]: answer })).answered, [`chats/${id}`]);
		same(tablet, pc);
		assert.equal(from.chats().includes(id), answer === "keep");
		assert.equal(from.lines("nodes").includes(node("only", [id])), answer === "keep");
		assert.equal(!!(from.json("graph/source-organization.json").placements as Json)[id], answer === "keep");
		assert.ok(other.lines("nodes").includes(node("both", ["chat_y_1"])));
		assert.deepEqual((await sync()).waiting, []);
		if (answer === "delete") assert.ok(fs.readdirSync(path.join(other.home, "backup")).some(run => fs.existsSync(path.join(other.home, "backup", run, "chats", `${id}.json`))), "a copy is kept");
	}
});

it("a sync cut off at any step loses nothing and the next one finishes it", async () => {
	for (let limit = 0; limit < 14; limit++) {
		const { tablet, pc, sync } = pair(), id = "chat_x_1";
		tablet.chat(id, ["1"]); await sync();
		tablet.chat(id, ["1", "t"]); pc.chat(id, ["1", "p"]); tablet.chat("chat_new_1", ["1"]); pc.write("graph/nodes.jsonl", `${node("n", [id])}\n`);
		let calls = 0;
		const cut = <T extends unknown[], R>(run: (...input: T) => Promise<R>) => async (...input: T): Promise<R> => { if (calls++ >= limit) throw new Error("Wi-Fi gone"); const value = await run(...input); if (calls++ >= limit) throw new Error("Wi-Fi gone"); return value; };
		await sync({}, { manifest: cut(pc.side.manifest), read: cut(pc.side.read), write: cut(pc.side.write) }).catch((error: Error) => { assert.equal(error.message, "Wi-Fi gone"); });
		await sync(); await sync();
		same(tablet, pc);
		assert.equal(tablet.chats().length, 3, `cut after ${limit}`);
		const said = tablet.chats().flatMap(name => (tablet.json(`chats/${name}.json`).messages as Json[]).map(message => message.id));
		assert.ok(said.includes("t") && said.includes("p"));
	}
});

it("skips a lesson in use, a change made meanwhile, other versions, and a plugin that is off", async () => {
	const { tablet, pc, sync } = pair();
	tablet.chat("chat_a_1", ["1"]); await sync();
	tablet.chat("chat_a_1", ["1", "2"]); pc.busy.add("chat_a_1"); await sync();
	assert.equal((pc.json("chats/chat_a_1.json").messages as unknown[]).length, 1);
	pc.busy.clear();
	await sync({}, { ...pc.side, manifest: async () => { const value = await pc.side.manifest(); pc.chat("chat_a_1", ["1", "z"]); return value; } });
	assert.deepEqual((pc.json("chats/chat_a_1.json").messages as Json[]).map(message => message.id), ["1", "z"], "not overwritten");
	await sync();
	assert.equal(pc.chats().length, 2);
	await assert.rejects(sync({}, { ...pc.side, manifest: async () => ({ ...await pc.side.manifest(), version: "2" }) }), /tablet 1, PC 2/);
	tablet.library.propositions.c = { id: "c", version: 1, cues: [] }; await sync();
	await sync({}, { ...pc.side, manifest: async () => { const value = await pc.side.manifest(); delete value.kinds.cards; return value; } });
	assert.ok(tablet.library.propositions.c, "missing plugin is not a deletion");
});

it("a replaced or damaged data folder never deletes on the other side", async () => {
	const { tablet, pc, sync } = pair();
	tablet.chat("chat_a_1", ["1"]); tablet.keys.OPENAI_API_KEY = "k"; tablet.write("graph/nodes.jsonl", `${node("n", ["chat_a_1"])}\n`); await sync();
	pc.write("chats/chat_bad_1.json", "{ damaged"); pc.chat("chat_b_1", ["1"]);
	pc.write("graph/node-subjects.json", "{ damaged"); tablet.write("graph/node-subjects.json", "{\"n\":\"maths\"}"); await sync();
	assert.equal(tablet.json("graph/node-subjects.json").n, "maths");
	assert.deepEqual(tablet.chats(), ["chat_a_1", "chat_b_1"], "one damaged lesson does not hold up the others");
	fs.rmSync(pc.data, { recursive: true }); delete pc.keys.OPENAI_API_KEY;
	assert.deepEqual((await sync()).waiting, []);
	same(tablet, pc);
	assert.equal(tablet.keys.OPENAI_API_KEY, "k");
});

it("joins cards, reviews and drawn sheets changed on both sides", async () => {
	const { tablet, pc, sync } = pair(), card = (more: Json) => ({ id: "c", version: 1, firstReviewedAt: null, learningCueId: null, schedule: { due: 1 }, cues: [{ id: "q", question: "old", latestRating: null }], ...more });
	tablet.library.propositions.c = card({}); tablet.library.decks.push({ id: "d", name: "D", propositionIds: ["c"] });
	const page = (id: string, ink: number) => ({ id: id.repeat(32), strokes: [ink] }), folder = `core-plugin-data/drawing-pad/pages/${"d".repeat(32)}`;
	const draw = (side: Device, updatedAt: number, ...pages: { id: string }[]) => { for (const item of pages) side.write(`${folder}/${item.id}.json`, JSON.stringify(item)); side.write(`${folder}/doc.json`, JSON.stringify({ id: "d".repeat(32), sessionId: "s", updatedAt, pages: pages.map(item => ({ id: item.id, paper: "grid", ink: true })) })); };
	draw(tablet, 1, page("a", 1), page("b", 1)); await sync();
	tablet.library.propositions.c = card({ version: 2, schedule: { due: 50 }, firstReviewedAt: 10, cues: [{ id: "q", question: "old", lastReviewedAt: 10, latestRating: 3 }] }); tablet.library.reviews.push({ id: "r1", at: 10 });
	pc.library.propositions.c = card({ version: 3, cues: [{ id: "q", question: "better", latestRating: null }, { id: "q2", question: "new" }] }); pc.library.propositions.e = card({ id: "e" }); (pc.library.decks[0]!.propositionIds as string[]).push("e"); pc.library.reviews.push({ id: "r2", at: 5 });
	draw(tablet, 20, page("a", 2), page("b", 2), page("c", 1)); draw(pc, 10, page("a", 1), page("b", 3)); await sync();
	assert.deepEqual(tablet.library, pc.library);
	const joined = pc.library.propositions.c as Json;
	assert.deepEqual([joined.schedule, joined.firstReviewedAt, (joined.cues as Json[]).map(cue => cue.question)], [{ due: 50 }, 10, ["better", "new"]]);
	assert.deepEqual([pc.library.reviews.map(review => review.id), pc.library.decks[0]!.propositionIds], [["r2", "r1"], ["c", "e"]]);
	const pages = tablet.json(`${folder}/doc.json`).pages as { id: string }[];
	assert.deepEqual(pages.map(item => (pc.json(`${folder}/${item.id}.json`).strokes as number[])[0]), [2, 2, 3, 1], "b was drawn on at both ends: both sheets are there");
	await sync(); await sync();
	assert.equal((tablet.json(`${folder}/doc.json`).pages as unknown[]).length, 4);
	delete tablet.library.propositions.e; tablet.library.decks[0]!.propositionIds = ["c"]; await sync();
	assert.equal(pc.library.propositions.e, undefined);
});

it("refuses names that would leave their folder", async () => {
	const { pc } = pair();
	for (const [kind, name] of [["chats", "../../x"], ["courseFiles", ".."], ["courseFiles", "a/b"], ["attachments", "../x"], ["drawings", "../x"], ["instructions", "../x"]] as const)
		await assert.rejects(async () => pc.items.write(kind, [{ name, value: "eA==", expected: null }], "2026-12-01T10-00-00"), /Invalid item name/, `${kind} ${name}`);
	await assert.rejects(pc.items.write("nope", [], "2026-12-01T10-00-00"), /Unknown kind/);
	await assert.rejects(pc.items.write("chats", [{ name: "x", value: "{}", expected: null }], "../../x"), /Invalid sync name/);
});
