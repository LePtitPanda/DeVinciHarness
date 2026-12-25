/**
 * What the tablet and the PC sync, as named items with a fingerprint. Both
 * devices run this same code over their own data folder; sync.ts compares the
 * two lists. See docs/pc-connection-plan.md.
 */
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseSourceOrganization, type SourceOrganization } from "../../core/source-organization.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";

export interface Entry {
	hash: string;
	/** Last change, to pick the latest when both sides changed. */
	at: number;
	size: number;
	/** In use right now: leave it for the next sync. */
	busy?: true;
	/** Lessons and sources this belongs to: it stays while one of them waits for an answer. */
	refs?: string[];
	/** Shown when asking about a deletion. */
	title?: string;
	/** Fingerprints of the sheets of a drawing. */
	parts?: Record<string, string>;
}
export type Listing = Record<string, Entry>;
/** A null value deletes. `expected`: the fingerprint this change was decided on, null for "not there". */
export interface Change { name: string; value: unknown; expected: string | null; at?: number }
export interface Manifest { version: string; /** Changes when the data folder is replaced. */ dataId: string; kinds: Record<string, Listing> }
export interface Side {
	manifest(): Promise<Manifest>;
	read(kind: string, names: string[]): Promise<unknown[]>;
	/** False for each change refused because the item is in use or changed meanwhile. */
	write(kind: string, changes: Change[], run: string): Promise<boolean[]>;
}

export interface ItemDeps {
	data: string;
	/** Copies of what a sync replaces, kept for 30 days. */
	backups: string;
	version: string;
	keysFile?: string;
	keys: { all(): Record<string, string>; set(name: string, value: string): void; remove(name: string): void };
	/** Runs an operation inside a plugin that keeps its data in memory. */
	plugin(id: string, operation: string, input?: unknown): Promise<unknown>;
	chatBusy(id: string): boolean;
	deleteChat(id: string): boolean;
	/** Tells open windows. */
	changed(kind: string, names: string[]): void;
}
interface Kind {
	list(): Listing | Promise<Listing>;
	read(name: string): unknown;
	write(changes: Change[]): void | Promise<void>;
	/** Files that hold these items, copied before a change. */
	files(names: string[]): string[];
}

export const hashOf = (value: unknown): string => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value) ?? "").digest("hex").slice(0, 32);
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const names = (directory: string): string[] => { try { return fs.readdirSync(/* turbopackIgnore: true */ directory); } catch (error) { if (missing(error)) return []; throw error; } };
/** Undefined only when there is no file: a damaged one must stop the sync, never read as "deleted". */
const readText = (file: string): string | undefined => { try { return fs.readFileSync(/* turbopackIgnore: true */ file, "utf8"); } catch (error) { if (missing(error)) return undefined; throw error; } };
type Json = Record<string, unknown>;
function readObject(file: string): Json {
	const text = readText(file);
	if (text === undefined) return {};
	const value: unknown = JSON.parse(text);
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${path.basename(file)} is damaged.`);
	return value as Json;
}
const timeOf = (file: string): number => { try { return fs.statSync(/* turbopackIgnore: true */ file).mtimeMs; } catch { return 0; } };
const own = <T>(value: Record<string, T>, key: string): T | undefined => Object.hasOwn(value, key) ? value[key] : undefined;

/** Fingerprints survive between syncs while a file keeps its time and size. */
function remember<T>(make: (text: string) => T) {
	const known = new Map<string, { stamp: string; value: T }>();
	return (file: string): T => {
		const stat = fs.statSync(/* turbopackIgnore: true */ file), stamp = `${stat.mtimeMs}:${stat.size}`, old = known.get(file);
		if (old?.stamp === stamp) return old.value;
		const value = make(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8"));
		known.set(file, { stamp, value });
		return value;
	};
}

const SAFE = /^[A-Za-z0-9_-]+$/;
export function createItems(deps: ItemDeps) {
	const inData = (...parts: string[]) => path.join(/* turbopackIgnore: true */ deps.data, ...parts);
	const save = (file: string, text: string, at?: number) => {
		fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(/* turbopackIgnore: true */ file), { recursive: true });
		writeFileAtomicSync(file, text, { mode: 0o600, allowInPlaceFallback: true });
		if (at) fs.utimesSync(/* turbopackIgnore: true */ file, at / 1000, at / 1000); // The change is as old as on the other device.
	};

	/** One text file per item. */
	function texts(directory: string, extension: string, allowed: RegExp, describe: (text: string, name: string) => Partial<Entry> | null = () => ({}), live: (name: string) => Partial<Entry> = () => ({}), remove?: (name: string) => void): Kind {
		const file = (name: string) => { if (!allowed.test(name)) throw new Error("Invalid item name."); return path.join(/* turbopackIgnore: true */ directory, ...`${name}${extension}`.split("/")); };
		const entry = remember(text => ({ text: hashOf(text), size: text.length }));
		const details = new Map<string, { hash: string; value: Partial<Entry> | null }>();
		// A damaged file stays where it is, without holding up the others.
		const read = (name: string) => { try { return describe(fs.readFileSync(/* turbopackIgnore: true */ file(name), "utf8"), name); } catch (error) { console.error(`[sync] ${name} cannot be read:`, error); return null; } };
		const walk = (folder: string, prefix: string): string[] => names(folder).flatMap(name => {
			if (name.endsWith(extension)) { const id = prefix + name.slice(0, -extension.length); return allowed.test(id) ? [id] : []; }
			return fs.statSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ folder, name)).isDirectory() ? walk(path.join(/* turbopackIgnore: true */ folder, name), `${prefix}${name}/`) : [];
		});
		return {
			list() {
				const out: Listing = {};
				for (const name of walk(directory, "")) {
					const { text: hash, size } = entry(file(name));
					let known = details.get(name);
					if (known?.hash !== hash) details.set(name, known = { hash, value: read(name) });
					// Null: not ready to travel, but it exists.
					out[name] = known.value ? { hash, size, at: timeOf(file(name)), ...known.value, ...live(name) } : { hash, size, at: 0, busy: true };
				}
				return out;
			},
			read: name => readText(file(name)),
			write(changes) {
				for (const { name, value, at } of changes) {
					if (value !== null) save(file(name), String(value), at);
					else if (remove) remove(name);
					else fs.rmSync(/* turbopackIgnore: true */ file(name), { force: true });
				}
			},
			files: list => list.map(file),
		};
	}

	/** Files that are only ever added: course files and attachments. */
	function copies(directory: string, allowed: RegExp): Kind {
		const file = (name: string) => { if (!allowed.test(name) || name.includes("..")) throw new Error("Invalid item name."); return path.join(/* turbopackIgnore: true */ directory, ...name.split("/")); };
		const walk = (folder: string, prefix: string): string[] => names(folder).flatMap(name => fs.statSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ folder, name)).isDirectory() ? walk(path.join(/* turbopackIgnore: true */ folder, name), `${prefix}${name}/`) : [prefix + name]);
		return {
			list: () => Object.fromEntries(walk(directory, "").filter(name => allowed.test(name) && !name.includes("..")).map(name => { const { size, mtimeMs } = fs.statSync(/* turbopackIgnore: true */ file(name)); return [name, { hash: String(size), size, at: mtimeMs }]; })),
			read: name => fs.readFileSync(/* turbopackIgnore: true */ file(name)).toString("base64"),
			write(changes) {
				for (const { name, value } of changes) {
					if (typeof value !== "string" || fs.existsSync(/* turbopackIgnore: true */ file(name))) continue;
					fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(/* turbopackIgnore: true */ file(name)), { recursive: true });
					const temporary = path.join(/* turbopackIgnore: true */ directory, `.${randomUUID()}.tmp`);
					try { fs.writeFileSync(/* turbopackIgnore: true */ temporary, Buffer.from(value, "base64"), { mode: 0o600 }); fs.renameSync(/* turbopackIgnore: true */ temporary, file(name)); }
					finally { fs.rmSync(/* turbopackIgnore: true */ temporary, { force: true }); }
				}
			},
			files: () => [],
		};
	}

	const stampGraph = () => { if (!fs.existsSync(/* turbopackIgnore: true */ inData("graph", "format.json"))) save(inData("graph", "format.json"), `${JSON.stringify({ version: 1 }, null, "\t")}\n`); };
	/** A ledger is a set of lines; readers merge lines of one node, so order does not matter. */
	function ledger(name: string): Kind {
		const file = inData("graph", `${name}.jsonl`);
		const lines = () => (readText(file) ?? "").split("\n").map(line => line.trim()).filter(Boolean);
		return {
			list() {
				const out: Listing = {};
				for (const line of lines()) {
					let row: Json;
					try { row = JSON.parse(line) as Json; } catch { continue; } // A torn line: readers skip it too.
					const from = Array.isArray(row.provenance) ? (row.provenance as Json[]).map(point => point?.chatId) : [row.chatId];
					const hash = hashOf(line);
					out[hash] = { hash, at: 0, size: line.length, refs: [...new Set(from.filter(id => typeof id === "string"))] };
				}
				return out;
			},
			read: hash => lines().find(line => hashOf(line) === hash),
			write(changes) {
				stampGraph();
				const gone = new Set(changes.filter(change => change.value === null).map(change => change.name));
				const added = changes.filter(change => change.value !== null).map(change => String(change.value));
				for (const line of added) { if (line.includes("\n")) throw new Error("Invalid graph line."); JSON.parse(line); }
				if (gone.size) save(file, [...lines().filter(line => !gone.has(hashOf(line))), ...added].map(line => `${line}\n`).join(""));
				else if (added.length) { const old = readText(file) ?? ""; save(file, old + (old && !old.endsWith("\n") ? "\n" : "") + added.map(line => `${line}\n`).join("")); }
			},
			files: () => [file],
		};
	}

	/** Items inside one JSON file. */
	function inside(file: string, open: (root: Json) => Record<string, unknown>, close: (items: Record<string, unknown>, root: Json) => unknown, describe: (name: string, value: unknown) => Partial<Entry> = () => ({})): Kind {
		return {
			list() {
				const at = timeOf(file);
				return Object.fromEntries(Object.entries(open(readObject(file))).filter(([, value]) => value !== undefined)
					.map(([name, value]) => { const text = JSON.stringify(value); return [name, { hash: hashOf(text), size: text.length, at, ...describe(name, value) }]; }));
			},
			read: name => own(open(readObject(file)), name),
			write(changes) {
				const root = readObject(file), items = { ...open(root) };
				for (const { name, value } of changes) {
					if (["__proto__", "constructor", "prototype"].includes(name)) throw new Error("Invalid item name.");
					if (value === null) delete items[name]; else items[name] = value;
				}
				stampGraph();
				// The newest of the changes, so "latest wins" keeps meaning the learner's own change.
				save(file, JSON.stringify(close(items, root), null, "\t"), Math.max(0, ...changes.map(change => change.at ?? 0)) || undefined);
			},
			files: () => [file],
		};
	}
	const whole = (root: Json) => root, SETTINGS = ["models", "appearance"] as const;

	const drawings = inData("core-plugin-data", "drawing-pad", "pages");
	const folderOf = (name: string) => { if (!/^[a-z0-9]{8,40}$/.test(name)) throw new Error("Invalid item name."); return path.join(/* turbopackIgnore: true */ drawings, name); };
	const drawing: Kind = {
		list() {
			const out: Listing = {};
			for (const name of names(drawings).filter(name => /^[a-z0-9]{8,40}$/.test(name))) {
				const value = drawing.read(name) as { doc: Json; pages: Json } | undefined;
				if (!value) continue;
				const parts = Object.fromEntries(Object.entries(value.pages).map(([id, page]) => [id, hashOf(page)]));
				out[name] = { hash: hashOf(value), size: JSON.stringify(value).length, at: Number(value.doc.updatedAt) || 0, parts };
			}
			return out;
		},
		read(name) {
			const folder = folderOf(name), doc = readText(path.join(/* turbopackIgnore: true */ folder, "doc.json"));
			if (doc === undefined) return undefined;
			const value = JSON.parse(doc) as { pages: { id: string }[] }, pages: Json = {};
			for (const { id } of value.pages) { const page = SAFE.test(id) ? readText(path.join(/* turbopackIgnore: true */ folder, `${id}.json`)) : undefined; if (page !== undefined) pages[id] = JSON.parse(page); }
			return { doc: value, pages };
		},
		write(changes) {
			for (const { name, value } of changes) {
				const folder = folderOf(name);
				if (value === null) { fs.rmSync(/* turbopackIgnore: true */ folder, { recursive: true, force: true }); continue; }
				const { doc, pages } = value as { doc: Json; pages: Json };
				for (const [id, page] of Object.entries(pages)) { if (!SAFE.test(id)) throw new Error("Invalid page name."); save(path.join(/* turbopackIgnore: true */ folder, `${id}.json`), JSON.stringify(page)); }
				save(path.join(/* turbopackIgnore: true */ folder, "doc.json"), JSON.stringify(doc)); // Last, so it never names a missing sheet.
			}
		},
		files: list => list.map(folderOf),
	};

	const cards: Kind = {
		async list() {
			const { items, busy, at } = await deps.plugin("flashcards", "sync-list") as { items: Record<string, unknown>; busy: boolean; at: number };
			return Object.fromEntries(Object.entries(items).map(([name, value]) => { const text = JSON.stringify(value); return [name, { hash: hashOf(text), size: text.length, at, ...(busy ? { busy: true as const } : {}) }]; }));
		},
		read: async name => ((await deps.plugin("flashcards", "sync-list")) as { items: Record<string, unknown> }).items[name],
		write: async changes => { await deps.plugin("flashcards", "sync-write", { changes: changes.map(({ name, value }) => ({ name, value })) }); },
		files: () => [inData("core-plugin-data", "flashcards", "flashcards.json")],
	};

	const timetable = inData("core-plugin-data", "devinci", "state.json");
	const kinds: Record<string, Kind> = {
		// The graph comes before the lessons: a copied lesson needs its rows.
		nodes: ledger("nodes"), chains: ledger("chains"), sessions: ledger("sessions"), coverage: ledger("coverage"),
		sources: inside(inData("graph", "sources.json"), whole, items => items, (name, value) => ({ refs: [name], title: String((value as Json).filePath ?? name).split("/").at(-1)! })),
		chats: texts(inData("chats"), ".json", SAFE, text => { const chat = JSON.parse(text) as Json; return { title: String(chat.title ?? ""), at: Date.parse(String(chat.updatedAt)) || 0 }; },
			name => ({ refs: [name], ...(deps.chatBusy(name) ? { busy: true as const } : {}) }), name => { if (!deps.deleteChat(name)) throw new Error("The lesson could not be deleted."); }),
		// Unfinished work and undelivered answers belong to the device that runs them.
		jobs: texts(inData("jobs"), ".json", SAFE, text => {
			const job = JSON.parse(text) as { status: string; chatId: string; updatedAt: string; delivery?: { status: string } };
			return job.status === "running" || job.delivery?.status === "pending" ? null : { refs: [job.chatId], at: Date.parse(job.updatedAt) || 0 };
		}),
		folders: inside(inData("graph", "source-organization.json"), root => {
			const { folders = [], placements = {} } = root as Partial<SourceOrganization>;
			return Object.fromEntries([...folders.map(folder => [`folder:${folder.id}`, folder] as const), ...Object.entries(placements).map(([id, place]) => [`place:${id}`, place] as const)]);
		}, items => {
			const pick = (prefix: string) => Object.entries(items).filter(([name]) => name.startsWith(prefix));
			const folders = pick("folder:").map(([, folder]) => folder as SourceOrganization["folders"][number]), known = new Map(folders.map(folder => [folder.id, folder]));
			// Two sets of moves can leave a folder without its parent, or two inside each other: those go to the top.
			for (const folder of folders) {
				const seen = new Set([folder.id]);
				for (let up = folder.parentId; up !== null; up = known.get(up)!.parentId) if (seen.has(up) || !known.has(up)) { folder.parentId = null; break; } else seen.add(up);
			}
			const placements = Object.fromEntries(pick("place:").map(([name, place]) => { const { folderId, ...rest } = place as { folderId: string | null }; return [name.slice(6), { ...rest, folderId: folderId && known.has(folderId) ? folderId : null }]; }));
			return parseSourceOrganization({ version: 1, folders, placements });
		}, name => name.startsWith("place:") ? { refs: [name.slice(6)] } : {}),
		subjects: inside(inData("graph", "node-subjects.json"), whole, items => items),
		// As a whole: places taken from two different layouts would overlap.
		layout: inside(inData("graph", "positions.json"), root => Object.keys(root).length ? { all: root } : {}, items => items.all ?? {}),
		graphLook: inside(inData("graph", "render-settings.json"), root => Object.keys(root).length ? { all: root } : {}, items => items.all ?? {}),
		settings: inside(inData("settings.json"), root => ({
			...Object.fromEntries(SETTINGS.flatMap(section => Object.entries((root[section] ?? {}) as Json).map(([key, value]) => [`${section}/${key}`, value]))),
			roleModels: (root.agent as Json | undefined)?.models, promptSwitches: (root.agent as Json | undefined)?.prompts,
		}), (items, root) => {
			const next: Json = { version: 1, ...root };
			for (const section of SETTINGS) next[section] = Object.fromEntries(Object.entries(items).filter(([name]) => name.startsWith(`${section}/`)).map(([name, value]) => [name.slice(section.length + 1), value]));
			const { models: _models, prompts: _prompts, ...agent } = (root.agent ?? {}) as Json;
			if (items.roleModels) agent.models = items.roleModels;
			if (items.promptSwitches) agent.prompts = items.promptSwitches;
			if (root.agent || Object.keys(agent).length) next.agent = agent;
			return next;
		}),
		instructions: texts(inData("prompts"), ".md", /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/),
		themes: texts(inData("themes"), ".json", SAFE),
		keys: {
			list: () => { const at = deps.keysFile ? timeOf(deps.keysFile) : 0; return Object.fromEntries(Object.entries(deps.keys.all()).map(([name, value]) => [name, { hash: hashOf(value), size: value.length, at }])); },
			read: name => own(deps.keys.all(), name),
			write: changes => { for (const { name, value } of changes) if (value === null) deps.keys.remove(name); else deps.keys.set(name, String(value)); },
			files: () => deps.keysFile ? [deps.keysFile] : [],
		},
		cards, drawings: drawing,
		courseFiles: copies(inData("core-plugin-data", "devinci", "files"), /^[^/\\:]+$/),
		attachments: copies(inData("attachments"), /^[0-9a-f-]{36}\/[^/\\:]+$/),
		timetable: {
			list: (): Listing => { const link = readObject(timetable).icsUrl; return link ? { link: { hash: hashOf(link), size: 200, at: timeOf(timetable) } } : {}; },
			read: () => readObject(timetable).icsUrl,
			write: async changes => { for (const { value } of changes) await deps.plugin("devinci", "set-ics-url", { url: value ?? "" }); },
			files: () => [timetable],
		},
	};

	function dataId(): string {
		const file = inData("sync-id"), known = readText(file)?.trim();
		if (known) return known;
		const id = randomUUID();
		save(file, id);
		return id;
	}
	function backup(kind: string, changes: Change[], run: string): void {
		if (!/^[\dT-]{10,30}$/.test(run)) throw new Error("Invalid sync name.");
		for (const source of kinds[kind]!.files(changes.filter(change => change.expected !== null || kind !== "chats").map(change => change.name))) {
			const relative = path.relative(/* turbopackIgnore: true */ deps.data, source), target = path.join(/* turbopackIgnore: true */ deps.backups, run, relative.startsWith("..") ? path.basename(source) : relative);
			if (fs.existsSync(/* turbopackIgnore: true */ source) && !fs.existsSync(/* turbopackIgnore: true */ target)) fs.cpSync(/* turbopackIgnore: true */ source, target, { recursive: true, preserveTimestamps: true });
		}
	}
	const kindOf = (kind: string): Kind => own(kinds, kind) ?? (() => { throw new Error("Unknown kind."); })();

	return {
		async manifest(): Promise<Manifest> {
			const out: Manifest = { version: deps.version, dataId: dataId(), kinds: {} };
			for (const [name, kind] of Object.entries(kinds)) {
				// A plugin that is switched off has nothing to say: leaving it out must not read as "all deleted".
				try { out.kinds[name] = await kind.list(); } catch (error) { console.error(`[sync] ${name} is left out:`, error); }
			}
			return out;
		},
		read: (kind: string, list: string[]) => Promise.all(list.map(name => kindOf(kind).read(name))),
		async write(kind: string, changes: Change[], run: string): Promise<boolean[]> {
			const target = kindOf(kind), now = await target.list();
			const fine = changes.map(change => { const entry = own(now, change.name); return !entry?.busy && (entry?.hash ?? null) === change.expected; });
			const apply = changes.filter((_, index) => fine[index]);
			if (!apply.length) return fine;
			backup(kind, apply, run);
			await target.write(apply);
			deps.changed(kind, apply.map(change => change.name));
			return fine;
		},
		/** Removes copies older than 30 days. */
		tidy(now = Date.now()): void {
			for (const name of names(deps.backups)) {
				const at = /^(\d{4}-\d\d-\d\d)T/.exec(name)?.[1];
				if (at && now - Date.parse(at) > 30 * 86400e3) fs.rmSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ deps.backups, name), { recursive: true, force: true });
			}
		},
	};
}
export type Items = ReturnType<typeof createItems>;
