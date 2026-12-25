/**
 * Sync as the two apps run it. The tablet always starts it: shortly after it
 * opens, after a lesson's reply, every few minutes, or from "Sync now". The PC
 * only answers, over the paired connection (link-host.ts).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { AUTH_FILE, PATHS } from "../../../config.ts";
import packageJson from "../../../package.json";
import { seal, unseal } from "../../../electron/sealed.cjs";
import { extractionStatuses } from "../../agent/subagents/extraction.ts";
import { AUTH_PROVIDER_KEYS } from "../../core/auth-keys.ts";
import type { SyncState, SyncQuestion } from "../../core/contracts/link.ts";
import { emit, subscribe } from "../../core/events.ts";
import { CURRENT_CHAT_VERSION, CURRENT_GRAPH_FORMAT_VERSION } from "../../core/contracts.ts";
import { authStore } from "../../store/auth.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import { deleteIdleChatRecord, runningWorkBlocker } from "../chats.ts";
import { compactionInFlight } from "../compaction.ts";
import { deleteKey, isWritableAuthKey, saveKey } from "../keys.ts";
import { callPc, linkTabletState, LinkRefused, pairedPc } from "../link-tablet.ts";
import { getPluginHost } from "../plugins.ts";
import { stores } from "../stores.ts";
import { createItems, type Change, type Items, type Manifest, type Side } from "./items.ts";
import { syncDevices, waitingKey, type Answers, type Base } from "./sync.ts";

const EVERY_MS = 5 * 60_000, AFTER_START_MS = 15_000, AFTER_REPLY_MS = 10_000;
const folder = path.dirname(/* turbopackIgnore: true */ AUTH_FILE), STATE_FILE = path.join(/* turbopackIgnore: true */ folder, "sync-state.json");

interface Saved { base?: Base; last?: number; error?: string; waiting: SyncQuestion[]; answers: Answers }
interface Running { items?: Items; sync?: Promise<void>; started?: true }
/** Global: the start hook and the routes are separate bundles of one process. */
const running = (): Running => (globalThis as typeof globalThis & { __lhSync?: Running }).__lhSync ??= {};

function load(): Saved {
	try { return JSON.parse(unseal(fs.readFileSync(/* turbopackIgnore: true */ STATE_FILE, "utf8"))) as Saved; }
	catch (error) {
		// Without it the next sync is a first one: it only adds.
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("[sync] could not read the last state:", error);
		return { waiting: [], answers: {} };
	}
}
const store = (saved: Saved) => { writeFileAtomicSync(STATE_FILE, seal(JSON.stringify(saved)), { mode: 0o600 }); };

function localItems(): Items {
	return running().items ??= createItems({
		data: PATHS.data, backups: path.join(/* turbopackIgnore: true */ folder, "sync-backup"), keysFile: AUTH_FILE,
		version: `${packageJson.version} (${CURRENT_CHAT_VERSION}.${CURRENT_GRAPH_FORMAT_VERSION})`,
		keys: {
			all: () => Object.fromEntries(Object.entries(authStore.authVars()).filter(([name]) => isWritableAuthKey(name))),
			set(name, value) { const saved = saveKey(name, value); if (!saved.ok) throw new Error(`${AUTH_PROVIDER_KEYS.find(item => item.envVar === name)?.label ?? name}: ${saved.error}`); },
			remove: name => { deleteKey(name); },
		},
		plugin: async (id, operation, input) => (await getPluginHost()).call(id, operation, input),
		chatBusy: id => !!runningWorkBlocker(id) || compactionInFlight(id) || extractionStatuses().some(run => run.chatId === id)
			|| stores.jobStore.listJobs(id).some(job => job.delivery?.status === "pending"),
		deleteChat: id => deleteIdleChatRecord(id).ok,
		changed(kind, names) {
			if (kind === "chats") { emit("chats-changed", {}); for (const chatId of names) emit("record-changed", { chatId }); }
			else if (kind === "jobs") emit("jobs-changed", {});
			else emit("sources-changed", {});
		},
	});
}

const text = (value: unknown): string => { if (typeof value !== "string") throw new Error("Expected text."); return value; };
/** The PC's answers to its paired tablet; undefined for anything else. */
export async function answerSync(route: string, body: Record<string, unknown>): Promise<object | undefined> {
	const items = localItems();
	if (route === "POST /sync/manifest") { items.tidy(); return { manifest: await items.manifest(), answers: load().answers }; }
	if (route === "POST /sync/read") return { values: (await items.read(text(body.kind), body.names as string[])).map(value => value ?? null) };
	if (route === "POST /sync/write") return { fine: await items.write(text(body.kind), body.changes as Change[], text(body.run)) };
	if (route === "POST /sync/done") {
		const { last, error, waiting, answered } = body as unknown as Saved & { answered: string[] }, saved = load();
		store({ last, error, waiting, answers: Object.fromEntries(Object.entries(saved.answers).filter(([key]) => !answered.includes(key))) });
		return {};
	}
	return undefined;
}

async function run(): Promise<void> {
	const saved = load();
	let next: Saved, answered: string[] = [];
	try {
		const first = await callPc("/sync/manifest", {}) as unknown as { manifest: Manifest; answers: Answers };
		let fresh: Manifest | undefined = first.manifest;
		const there: Side = {
			// The first list came with the answers.
			manifest: async () => { const known = fresh; fresh = undefined; return known ?? (await callPc("/sync/manifest", {}) as unknown as { manifest: Manifest }).manifest; },
			read: async (kind, names) => (await callPc("/sync/read", { kind, names })).values as unknown[],
			write: async (kind, changes, name) => (await callPc("/sync/write", { kind, changes, run: name })).fine as boolean[],
		};
		const items = localItems();
		items.tidy();
		const result = await syncDevices(items, there, saved.base ?? null, { ...first.answers, ...saved.answers }, new Date().toISOString().slice(0, 19).replaceAll(":", "-"));
		answered = result.answered;
		next = { base: result.base, last: Date.now(), waiting: result.waiting.map(item => ({ key: waitingKey(item), title: item.title, keptOn: item.on === "here" ? "tablet" : "pc" })), answers: {} };
		console.log(`[sync] done: ${result.moved} changes, ${result.later} left for the next sync, ${result.waiting.length} waiting for an answer`);
	} catch (reason) {
		if (!(reason instanceof LinkRefused)) console.error("[sync] failed:", reason);
		const code = (reason as NodeJS.ErrnoException).code ?? (reason as Error).name;
		next = { ...saved, error: reason instanceof LinkRefused ? "Your PC no longer knows this tablet." : /^E[A-Z]+$|TimeoutError|AbortError/.test(code) ? "Your PC could not be reached. It will try again by itself." : (reason as Error).message };
	}
	// An answer given while this ran is for the next one.
	const given = Object.entries(load().answers).filter(([key]) => !answered.includes(key));
	next.answers = Object.fromEntries(given);
	store(next);
	await callPc("/sync/done", { last: next.last, error: next.error, waiting: next.waiting, answered }).catch(() => {});
	if (!next.error) await linkTabletState(); // Also hears whether the PC still offers Claude.
}
/** One at a time; asking again while one runs waits for that one. */
export function syncNow(): Promise<void> {
	const state = running();
	if (!pairedPc()) return Promise.resolve();
	return state.sync ??= run().finally(() => { state.sync = undefined; });
}

export function syncState(): SyncState {
	const { last, error, waiting, answers } = load();
	return { last, error, running: !!running().sync, waiting: waiting.map(item => ({ ...item, answer: answers[item.key] })) };
}
export function answerQuestion(key: string, answer: unknown): void {
	const saved = load();
	if ((answer !== "delete" && answer !== "keep") || !saved.waiting.some(item => item.key === key)) throw new Error("This question is no longer open.");
	store({ ...saved, answers: { ...saved.answers, [key]: answer } });
}

export function startSync(): void {
	const state = running();
	if (state.started) return;
	state.started = true;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const soon = (ms: number) => {
		clearTimeout(timer);
		timer = setTimeout(() => { void syncNow().finally(() => { soon(EVERY_MS); }); }, ms);
		timer.unref?.();
	};
	soon(AFTER_START_MS);
	subscribe(event => { if (event.type === "turn-settled") soon(AFTER_REPLY_MS); });
}
