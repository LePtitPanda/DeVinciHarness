"use client";

/** The touch layout of the Android app. The server marks <html data-lh-tablet>
 * and passes the same flag here, so the first frame is already right. Desktop
 * and browser windows never see any of this. Sizes live in app/tablet.css. */
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { KeyboardIcon, PenLineIcon, WaypointsIcon } from "lucide-react";
import type { ChatListItem } from "@/src/core";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { useInteractionLayers } from "@/components/interaction-layers";
import { usePlugins } from "@/components/plugins";
import { useServerEvent } from "@/components/server-events";

const TabletContext = createContext(false);
export function TabletProvider({ value, children }: { value: boolean; children: ReactNode }) {
	return <TabletContext.Provider value={value}>{children}</TabletContext.Provider>;
}
export const useTablet = () => useContext(TabletContext);

declare global {
	interface Window {
		/** Android's back gesture: close the top menu, panel or page. False = nothing was open. */
		lhBack?: () => boolean;
	}
}
export function TabletBack() {
	const tablet = useTablet();
	const layers = useInteractionLayers();
	useEffect(() => {
		if (!tablet) return;
		const back = () => {
			const top = layers.getTopLayer();
			if (!top) return false;
			layers.requestClose(top.id, "escape");
			return true;
		};
		window.lhBack = back;
		return () => { if (window.lhBack === back) delete window.lhBack; };
	}, [tablet, layers]);
	return null;
}

/* ── Slots: the page's one model picker and microphone move to where the
 * current screen has room for them (header, composer or question card). ── */
type SlotName = "header" | "mic";
interface Slots { nodes: Record<SlotName, HTMLElement[]>; add: (name: SlotName, node: HTMLElement) => () => void }
const SlotsContext = createContext<Slots | null>(null);
export function TabletSlots({ children }: { children: ReactNode }) {
	const [nodes, setNodes] = useState<Slots["nodes"]>({ header: [], mic: [] });
	const [add] = useState(() => (name: SlotName, node: HTMLElement) => {
		setNodes(all => ({ ...all, [name]: [...all[name], node] }));
		return () => { setNodes(all => ({ ...all, [name]: all[name].filter(item => item !== node) })); };
	});
	return <SlotsContext.Provider value={{ nodes, add }}>{children}</SlotsContext.Provider>;
}
export function TabletSlot({ name }: { name: SlotName }) {
	const tablet = useTablet();
	const add = useContext(SlotsContext)?.add;
	const [node, setNode] = useState<HTMLElement | null>(null);
	useEffect(() => (node && add ? add(name, node) : undefined), [node, add, name]);
	return tablet ? <span ref={setNode} data-tablet-slot={name} className="flex shrink-0 items-center gap-2 empty:hidden" /> : null;
}
/** The newest mounted slot wins: a question card's over the composer behind it. */
export function useTabletSlot(name: SlotName): HTMLElement | null {
	return useContext(SlotsContext)?.nodes[name].at(-1) ?? null;
}

/* ── Write by hand ── */
export const HANDWRITING_PLUGIN = "drawing-pad";
/** The session page provides how to open its drawing page; undefined without the plugin. */
export const HandwritingContext = createContext<(() => void) | undefined>(undefined);
export function handwritingAction(plugins: readonly FrontendPlugin[]) {
	const plugin = plugins.find(item => item.info.id === HANDWRITING_PLUGIN && item.info.enabled && item.phase === "active");
	return plugin?.actions.find(action => action.id === "draw");
}
export function WriteIconButton() {
	const tablet = useTablet();
	const write = useContext(HandwritingContext);
	if (!tablet || !write) return null;
	return <button type="button" aria-label="Write by hand" onClick={write} className="grid size-10 shrink-0 place-items-center rounded-[10px] text-muted-foreground hover:bg-accent"><PenLineIcon className="size-5" /></button>;
}
/** The two equal ways to answer. `quiet` is the optional-thinking size. */
export function WriteOrType({ onType, quiet = false }: { onType: () => void; quiet?: boolean }) {
	const write = useContext(HandwritingContext);
	const choice = quiet ? "lh-choice-quiet" : "lh-choice";
	return <div className={quiet ? "flex gap-2" : "grid grid-flow-col auto-cols-fr gap-3 p-3"} data-testid="write-or-type">
		{write && <button type="button" onClick={write} className={choice}><PenLineIcon aria-hidden="true" />Write</button>}
		<button type="button" onClick={onType} className={choice}><KeyboardIcon aria-hidden="true" />Type</button>
	</div>;
}

/** Under a text box: back to the pen, and the microphone. */
export function TypingTools({ canWrite = true }: { canWrite?: boolean }) {
	const write = useContext(HandwritingContext);
	return <span className="flex min-w-0 items-center gap-2">
		{canWrite && write && <button type="button" onClick={write} className="lh-choice-quiet"><PenLineIcon aria-hidden="true" />Write instead</button>}
		<TabletSlot name="mic" />
	</span>;
}

/* ── Home ── */
interface Shortcut { key: string; title: string; detail?: string; run: () => void }

/** Only sessions with something waiting; the list arrives newest first. */
export function sessionShortcuts(chats: readonly ChatListItem[], open: (id: string) => void): Shortcut[] {
	const waiting = chats.find(chat => chat.pendingQuestion);
	const practice = chats.find(chat => chat.kind === "practice" && chat.pendingProblem && chat.id !== waiting?.id);
	return [
		...(waiting ? [{ key: "question", title: waiting.title, detail: "A question is waiting", run: () => open(waiting.id) }] : []),
		...(practice ? [{ key: "practice", title: practice.title, detail: "An exercise is waiting", run: () => open(practice.id) }] : []),
	];
}

function usePluginShortcuts(): Shortcut[] {
	const { snapshot } = usePlugins();
	const [shortcuts, setShortcuts] = useState<Shortcut[]>([]);
	const sources = snapshot.plugins.flatMap(plugin => plugin.phase === "active" ? (plugin.homeShortcuts ?? []).map(item => ({ key: `${plugin.info.id}/${item.id}`, item })) : []);
	const signature = sources.map(source => source.key).join("|");
	useEffect(() => {
		const controller = new AbortController();
		void Promise.all(sources.map(async ({ key, item }) => {
			// One broken plugin must not empty the learner's home.
			try { const value = await item.load(controller.signal); return value ? [{ key, title: value.title, detail: value.detail, run: () => { item.run(); } }] : []; }
			catch (error) { console.error(`Home shortcut ${key}:`, error); return []; }
		})).then(found => { if (!controller.signal.aborted) setShortcuts(found.flat()); });
		return () => { controller.abort(); };
		// Registrations are identified by key; a plugin reload changes the snapshot's list.
	}, [signature]);
	return shortcuts;
}

export function TabletHome({ onGraph }: { onGraph: () => void }) {
	const router = useRouter();
	const [chats, setChats] = useState<ChatListItem[]>([]);
	const [revision, setRevision] = useState(0);
	useServerEvent("chats-changed", () => { setRevision(value => value + 1); });
	useServerEvent("turn-settled", () => { setRevision(value => value + 1); });
	useEffect(() => {
		let current = true;
		fetch("/api/chats", { cache: "no-store" }).then(reply => reply.json() as Promise<{ chats: ChatListItem[] }>)
			.then(body => { if (current) setChats(body.chats); }, () => { /* the lesson list still works */ });
		return () => { current = false; };
	}, [revision]);
	const shortcuts = [...sessionShortcuts(chats, id => { router.push(`/chat/${id}`); }), ...usePluginShortcuts()];
	return <div className="absolute inset-0 flex flex-col" data-testid="tablet-home">
		<header className="flex justify-end p-3"><button type="button" onClick={onGraph} className="lh-choice-quiet"><WaypointsIcon aria-hidden="true" />Knowledge graph</button></header>
		<div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pb-48">
			<h1 className="mt-auto mb-6 text-center font-title text-4xl">What do you want to learn?</h1>
			<div className="mb-auto grid w-full max-w-[44rem] grid-cols-2 gap-3">
				{shortcuts.map(item => <button key={item.key} type="button" onClick={item.run} className="rounded-2xl border bg-card px-5 py-4 text-left hover:bg-accent">
					<span className="line-clamp-2 font-medium">{item.title}</span>
					{item.detail && <span className="block text-sm text-muted-foreground">{item.detail}</span>}
				</button>)}
			</div>
		</div>
	</div>;
}
