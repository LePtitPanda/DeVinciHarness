/**
 * One sync between two devices. Each list is compared with what both had after
 * the last sync, which tells "new here" from "deleted there". Every step is
 * complete in itself: a sync that is cut off is simply continued by the next.
 */
import { hashOf, type Change, type Entry, type Listing, type Manifest, type Side } from "./items.ts";

/** Fingerprints on this side and the other after the last sync; they may differ where both were left as they were. */
type Known = [here: string, there: string, parts?: Record<string, string>];
export interface Base { here: string; there: string; items: Record<string, Record<string, Known>> }
export interface Waiting { kind: string; id: string; title: string; /** The device that still has it. */ on: "here" | "there" }
export type Answers = Record<string, "delete" | "keep">;
export interface Result { base: Base; waiting: Waiting[]; answered: string[]; moved: number; later: number }

/** Deleting one of these on one device needs a yes on the other. */
const ASK = ["chats", "sources"];
/** Only ever added, never replaced or removed. */
const ADD_ONLY = ["courseFiles", "attachments"];
const BATCH_ITEMS = 200, BATCH_BYTES = 4_000_000;
export const waitingKey = (item: Pick<Waiting, "kind" | "id">) => `${item.kind}/${item.id}`;

type Json = Record<string, unknown>;
interface Extra { kind: string; name: string; value: unknown }
interface Merged { value: unknown; at: number; extra?: Extra[] }
interface Both { name: string; here: Entry; there: Entry; known?: Known; mine: unknown; theirs: unknown; names: { here: string; there: string } }

const list = (value: unknown): Json[] => Array.isArray(value) ? value as Json[] : [];
const union = (first: unknown, second: unknown, key: string): Json[] => { const seen = new Set(list(first).map(item => item[key])); return [...list(first), ...list(second).filter(item => !seen.has(item[key]))]; };

/** The longer one when it simply continues the other; else the newest stays and the other becomes a second lesson. */
export function mergeChat({ name, here, there, mine, theirs, names }: Both): Merged {
	const a = JSON.parse(String(mine)) as Json, b = JSON.parse(String(theirs)) as Json;
	const [long, short] = list(a.messages).length > list(b.messages).length || (list(a.messages).length === list(b.messages).length && here.at >= there.at) ? [a, b] : [b, a];
	const continues = list(short.messages).every((message, index) => JSON.stringify(message) === JSON.stringify(list(long.messages)[index]));
	if (continues) {
		const joined: Json = { ...long };
		for (const [field, key] of [["turns", "id"], ["extractions", "startedAt"], ["sideChats", "id"]] as const) if (long[field] || short[field]) joined[field] = union(long[field], short[field], key);
		if (long.imageSnapshots || short.imageSnapshots) joined.imageSnapshots = { ...short.imageSnapshots as Json, ...long.imageSnapshots as Json };
		return { value: JSON.stringify(joined, null, "\t"), at: Math.max(here.at, there.at) };
	}
	const mineStays = here.at >= there.at, [stays, other] = mineStays ? [mine, b] : [theirs, a];
	// Named after its content, so an interrupted sync does not make it twice.
	const id = `${name.split("_").slice(0, 2).join("_")}_${hashOf(mineStays ? theirs : mine).slice(0, 8)}`;
	return { value: stays, at: Math.max(here.at, there.at), extra: [{ kind: "chats", name: id, value: JSON.stringify({ ...other, id, title: `${String(other.title)} (from ${mineStays ? names.there : names.here})` }, null, "\t") }] };
}

/** Sheet by sheet; a sheet drawn on at both ends is kept twice. */
export function mergeDrawing({ here, there, known, mine, theirs }: Both): Merged {
	type Drawing = { doc: Json & { pages: Json[] }; pages: Record<string, Json> };
	const a = mine as Drawing, b = theirs as Drawing, [newer, older, newParts, oldParts] = here.at >= there.at ? [a, b, here.parts!, there.parts!] : [b, a, there.parts!, here.parts!];
	const pages = { ...newer.pages }, order = [...newer.doc.pages], had = known?.[2] ?? {};
	const sheet = (id: string) => older.doc.pages.find(page => page.id === id)!;
	for (const { id: raw } of older.doc.pages) {
		const id = String(raw);
		if (!older.pages[id] || newParts[id] === oldParts[id]) { if (!order.some(page => page.id === id)) order.push(sheet(id)); continue; }
		if (!newParts[id]) { if (!order.some(page => page.id === id)) order.push(sheet(id)); pages[id] = older.pages[id]; continue; }
		if (oldParts[id] === had[id]) continue; // Only the newer one changed.
		if (newParts[id] === had[id]) { pages[id] = older.pages[id]; order[order.findIndex(page => page.id === id)] = sheet(id); continue; }
		const copy = hashOf(older.pages[id]);
		pages[copy] = { ...older.pages[id], id: copy };
		if (!order.some(page => page.id === copy)) order.splice(order.findIndex(page => page.id === id) + 1, 0, { ...sheet(id), id: copy });
	}
	const at = Math.max(here.at, there.at);
	return { value: { doc: { ...newer.doc, pages: order, updatedAt: at }, pages }, at };
}

/** Cards from both sides; the next date follows the latest review. */
export function mergeCards({ name, here, there, mine, theirs }: Both): Merged {
	const a = mine as Json, b = theirs as Json, at = Math.max(here.at, there.at), newest = here.at >= there.at ? a : b;
	if (name.startsWith("deck/")) return { value: { ...newest, propositionIds: [...new Set([...a.propositionIds as string[], ...b.propositionIds as string[]])] }, at };
	if (!name.startsWith("card/")) return { value: newest, at };
	const reviewed = (card: Json) => Math.max(0, ...list(card.cues).map(cue => Number(cue.lastReviewedAt) || 0));
	const edited = Number(a.version) >= Number(b.version) ? a : b, studied = reviewed(a) >= reviewed(b) ? a : b, other = edited === a ? b : a;
	const cues = union(edited.cues, other.cues, "id").map(cue => {
		const twin = list(other.cues).find(item => item.id === cue.id);
		return twin && Number(twin.lastReviewedAt ?? 0) > Number(cue.lastReviewedAt ?? 0) ? { ...cue, lastReviewedAt: twin.lastReviewedAt, latestRating: twin.latestRating } : cue;
	});
	const first = [a, b].map(card => card.firstReviewedAt).filter((value): value is number => typeof value === "number");
	return { value: { ...edited, cues, schedule: studied.schedule, learningCueId: studied.learningCueId, firstReviewedAt: first.length ? Math.min(...first) : null, version: Math.max(Number(a.version), Number(b.version)) + 1 }, at };
}
const MERGE: Record<string, (both: Both) => Merged> = { chats: mergeChat, drawings: mergeDrawing, cards: mergeCards };

export async function syncDevices(here: Side, there: Side, last: Base | null, answers: Answers, run: string, names = { here: "tablet", there: "PC" }): Promise<Result> {
	const [mine, theirs] = await Promise.all([here.manifest(), there.manifest()]);
	if (mine.version !== theirs.version) throw new Error(`The apps have different versions: ${names.here} ${mine.version}, ${names.there} ${theirs.version}. Update the older one.`);
	// A new, restored or reset data folder: nothing missing from it was deleted on purpose.
	const base: Base = last && last.here === mine.dataId && last.there === theirs.dataId ? structuredClone(last) : { here: mine.dataId, there: theirs.dataId, items: {} };
	const result: Result = { base, waiting: [], answered: [], moved: 0, later: 0 };

	const of = (manifest: Manifest, kind: string): Listing => manifest.kinds[kind] ?? {};
	const shared = Object.keys(mine.kinds).filter(kind => theirs.kinds[kind]);
	const held = new Set<string>();
	for (const kind of ASK.filter(kind => shared.includes(kind))) {
		for (const id of Object.keys(base.items[kind] ?? {})) {
			const a = of(mine, kind)[id], b = of(theirs, kind)[id];
			if (!a === !b) continue;
			const item = { kind, id }, answer = answers[waitingKey(item)];
			if (answer === "keep") {
				// Forget that both had it: what one side misses is then simply new to it.
				for (const other of shared) for (const [name, entry] of Object.entries({ ...of(mine, other), ...of(theirs, other) })) if (entry.refs?.includes(id)) delete base.items[other]?.[name];
				result.answered.push(waitingKey(item));
			} else if (answer === "delete") {
				if ((a ?? b)!.busy) { held.add(id); result.later++; } else result.answered.push(waitingKey(item));
			} else {
				held.add(id);
				result.waiting.push({ ...item, title: (a ?? b)!.title || id, on: a ? "here" : "there" });
			}
		}
	}

	/** Writes to one side in batches and remembers what arrived. */
	const send = async (to: Side, kind: string, items: { change: Change; size: number; done: () => void }[]) => {
		while (items.length) {
			let bytes = 0;
			const batch = items.splice(0, Math.max(1, items.slice(0, BATCH_ITEMS).findIndex((item, index) => (bytes += item.size) > BATCH_BYTES && index > 0) + 1 || BATCH_ITEMS));
			const fine = await to.write(kind, batch.map(item => item.change), run);
			batch.forEach((item, index) => { if (fine[index]) { item.done(); result.moved++; } else result.later++; });
		}
	};
	/** Copies from one side to the other, a batch at a time. */
	const copy = async (from: Side, to: Side, kind: string, items: { name: string; entry: Entry; expected: string | null; done: () => void }[]) => {
		while (items.length) {
			let bytes = 0, count = 0;
			while (count < items.length && count < BATCH_ITEMS && (count === 0 || bytes + items[count]!.entry.size <= BATCH_BYTES)) bytes += items[count++]!.entry.size;
			const batch = items.splice(0, count), values = await from.read(kind, batch.map(item => item.name));
			await send(to, kind, batch.flatMap(({ name, entry, expected, done }, index) => values[index] === undefined || values[index] === null ? [] : [{ change: { name, value: values[index], expected, at: entry.at }, size: entry.size, done }]));
		}
	};

	const extra: Extra[] = [], split: { from: string; to: string; value: string; stays: string }[] = [];
	for (const kind of shared) {
		const a = of(mine, kind), b = of(theirs, kind), known = base.items[kind] ??= {};
		const push: Parameters<typeof copy>[3] = [], pull: Parameters<typeof copy>[3] = [], dropHere: Parameters<typeof send>[2] = [], dropThere: Parameters<typeof send>[2] = [], both: string[] = [];
		for (const name of new Set([...Object.keys(a), ...Object.keys(b), ...Object.keys(known)])) {
			const x = Object.hasOwn(a, name) ? a[name] : undefined, y = Object.hasOwn(b, name) ? b[name] : undefined, old = Object.hasOwn(known, name) ? known[name] : undefined;
			const settle = (entry: Entry) => () => { known[name] = [entry.hash, entry.hash, entry.parts]; };
			if (x?.busy || y?.busy) { result.later++; continue; }
			if (!x && !y) { delete known[name]; continue; }
			if (x && y) {
				if (x.hash === y.hash) settle(x)();
				else if (ADD_ONLY.includes(kind)) continue;
				else if (!old && !MERGE[kind]) known[name] = [x.hash, y.hash]; // The first sync only adds: each keeps its own until one changes.
				else if (old && x.hash === old[0] && y.hash === old[1]) continue;
				else if (old && x.hash === old[0]) pull.push({ name, entry: y, expected: x.hash, done: settle(y) });
				else if (old && y.hash === old[1]) push.push({ name, entry: x, expected: y.hash, done: settle(x) });
				else if (MERGE[kind]) both.push(name);
				else if (x.at >= y.at) push.push({ name, entry: x, expected: y.hash, done: settle(x) });
				else pull.push({ name, entry: y, expected: x.hash, done: settle(y) });
				continue;
			}
			const entry = (x ?? y)!, mineLeft = !!x;
			if (!old) { (mineLeft ? push : pull).push({ name, entry, expected: null, done: settle(entry) }); continue; }
			if (ADD_ONLY.includes(kind) || entry.refs?.some(id => held.has(id))) continue;
			// Changed since the other side deleted it: the change wins. A lesson was asked about, so its answer counts.
			if (!ASK.includes(kind) && entry.hash !== old[mineLeft ? 0 : 1]) { (mineLeft ? push : pull).push({ name, entry, expected: null, done: settle(entry) }); continue; }
			(mineLeft ? dropHere : dropThere).push({ change: { name, value: null, expected: entry.hash }, size: 100, done: () => { delete known[name]; } });
		}
		await copy(here, there, kind, push);
		await copy(there, here, kind, pull);
		await send(here, kind, dropHere);
		await send(there, kind, dropThere);
		for (const name of both) {
			const [[my], [their]] = await Promise.all([here.read(kind, [name]), there.read(kind, [name])]);
			if (my === undefined || their === undefined) { result.later++; continue; }
			const x = a[name]!, y = b[name]!, merged = MERGE[kind]!({ name, here: x, there: y, known: known[name], mine: my, theirs: their, names });
			// The second lesson first: until both have it, the original stays untouched.
			let safe = true;
			for (const item of merged.extra ?? []) for (const side of [here, there]) {
				const fine = await side.write(item.kind, [{ name: item.name, value: item.value, expected: null, at: merged.at }], run);
				// Refused when an interrupted sync already left it there.
				if (!fine[0] && (await side.read(item.kind, [item.name]))[0] !== item.value) safe = false;
			}
			if (!safe) { result.later++; continue; }
			for (const item of merged.extra ?? []) split.push({ from: name, to: item.name, value: String(item.value), stays: String(merged.value) });
			const size = JSON.stringify(merged.value).length;
			let done = 0;
			for (const [side, expected] of [[here, x.hash], [there, y.hash]] as const) await send(side, kind, [{ change: { name, value: merged.value, expected, at: merged.at }, size, done: () => { done++; } }]);
			// Equal now; the next sync takes its fingerprint. Until then an unfinished merge is simply repeated.
			if (done < 2) result.later++;
		}
	}
	await followSplit(split, extra, here);
	// One list per side: a long lesson brings hundreds of rows.
	if (extra.length) for (const side of [here, there]) {
		const { kinds } = await side.manifest();
		for (const kind of new Set(extra.map(item => item.kind))) {
			const rows = extra.filter(item => item.kind === kind);
			await side.write(kind, rows.map(({ name, value }) => ({ name, value, expected: kinds[kind]?.[name]?.hash ?? null })), run);
		}
	}
	return result;
}

/** A second lesson takes along what the graph already learnt from it, and the drawings made in it. */
async function followSplit(split: { from: string; to: string; value: string; stays: string }[], extra: Extra[], here: Side): Promise<void> {
	if (!split.length) return;
	const { kinds } = await here.manifest();
	for (const { from, to, value, stays } of split) {
		const ids = (text: string) => new Set(list((JSON.parse(text) as Json).messages).map(message => String(message.id)));
		const kept = ids(stays), moved = ids(value);
		const rows = Object.entries(kinds.coverage ?? {}).filter(([, entry]) => entry.refs?.includes(from)).map(([name]) => name);
		for (const line of await here.read("coverage", rows)) { const copy = JSON.stringify({ ...JSON.parse(String(line)) as Json, chatId: to }); extra.push({ kind: "coverage", name: hashOf(copy), value: copy }); }
		const drawings = Object.keys(kinds.drawings ?? {});
		for (const [index, value] of (await here.read("drawings", drawings)).entries()) {
			const drawing = value as { doc: { sessionId: string; question?: { occurrence?: { messageId?: string } | null } } }, message = drawing.doc.question?.occurrence?.messageId;
			if (drawing.doc.sessionId === from && message && moved.has(message) && !kept.has(message)) extra.push({ kind: "drawings", name: drawings[index]!, value: { ...drawing, doc: { ...drawing.doc, sessionId: to } } });
		}
	}
}
