"use client";

/** The two ends of the PC–tablet connection: Settings → Tablet on the PC, Settings → PC on the tablet. */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import type { LinkHostState, LinkState, LinkTabletState, SyncState } from "@/src/core";
import { notifySettingsSaved } from "@/components/settings-signal";
import { SettingsRow, Toggle } from "./controls.tsx";

const POLL_MS = 3000;

function useLink<T extends LinkState>() {
	const [state, setState] = useState<T | null>(null);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		if (busy) return; // The answer to a click is newer than any check.
		let live = true, timer: ReturnType<typeof setTimeout>;
		const read = async () => {
			try {
				const next = await (await fetch("/api/link", { cache: "no-store" })).json() as T;
				if (live) setState(next);
			} catch { /* the app is restarting: the next check answers */ }
			if (live) timer = setTimeout(() => void read(), POLL_MS);
		};
		void read();
		return () => { live = false; clearTimeout(timer); };
	}, [busy]);
	const act = useCallback(async (op: string, more: object = {}): Promise<boolean> => {
		setBusy(true);
		setError("");
		try {
			const response = await fetch("/api/link", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op, ...more }) });
			const body = await response.json() as T & { error?: string };
			if (!response.ok) throw new Error(body.error);
			setState(body);
			return true;
		} catch (reason) { setError((reason as Error).message || "That did not work. Try again."); return false; }
		finally { setBusy(false); }
	}, []);
	return { state, error, busy, act };
}

function Problem({ text }: { text?: string }) {
	return text ? <p role="alert" data-testid="link-error" className="text-xs text-error">{text}</p> : null;
}

export function lastSeen(at: number, now = Date.now()): string {
	const minutes = Math.floor((now - at) / 60_000);
	return minutes < 2 ? "Seen just now" : `Last seen ${new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;
}

/** Lessons deleted on one device. Nothing happens to the other copy without an answer; both devices show the same list. */
function SyncQuestions({ sync, busy, act, here }: { sync?: SyncState; busy: boolean; act: (op: string, more: object) => Promise<boolean>; here: "pc" | "tablet" }) {
	if (!sync?.waiting.length) return null;
	return <section data-testid="sync-questions" className="flex flex-col gap-2">
		<h3 className="text-sm text-foreground">Waiting for you</h3>
		{sync.waiting.map(item => {
			const kept = item.keptOn === here ? "this device" : here === "pc" ? "the tablet" : "your PC", gone = item.keptOn === here ? (here === "pc" ? "the tablet" : "your PC") : "this device";
			return <SettingsRow key={item.key} label={item.title} testid="sync-question" hint={item.answer ? `${item.answer === "delete" ? "Will be deleted" : "Will be kept on both"} at the next sync.` : `Deleted on ${gone}, still on ${kept}.`}>
				<span className="flex gap-2">
					<Button type="button" size="xs" variant="outline" disabled={busy || item.answer === "keep"} data-testid="sync-keep" onClick={() => void act("answer", { key: item.key, answer: "keep" })}>Keep</Button>
					<Button type="button" size="xs" variant="outline" disabled={busy || item.answer === "delete"} data-testid="sync-delete" onClick={() => void act("answer", { key: item.key, answer: "delete" })}>Delete</Button>
				</span>
			</SettingsRow>;
		})}
	</section>;
}
const lastSync = (at?: number) => at ? `Last sync ${new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.` : "Not synced yet.";

export function TabletLinkSettings() {
	const { state, error, busy, act } = useLink<LinkHostState>();
	if (!state) return <p className="text-xs text-muted-foreground/70">Loading…</p>;
	if (!state.available) return <p className="text-xs text-muted-foreground">Connecting a tablet works in the DeVinciHarness app on your PC, not in a browser.</p>;
	const minutes = state.code && Math.max(1, Math.ceil((state.code.expiresAt - Date.now()) / 60_000));
	return <>
		<SettingsRow label="Let a tablet connect" testid="row-link-on" hint="Only a tablet you pair can connect, over an encrypted connection. Windows may ask you to allow it: private networks are enough if your Wi-Fi is set to Private in Windows.">
			<Toggle label="Let a tablet connect" checked={state.on} disabled={busy} onChange={on => void act(on ? "on" : "off")} />
		</SettingsRow>
		<Problem text={error || state.error} />
		{state.tablet && <SettingsRow label={state.tablet.name} testid="row-link-tablet" hint={`${lastSeen(state.tablet.seenAt)}. ${lastSync(state.sync?.last)} While it is paired, closing the window leaves the app running near the clock.`}>
			<Button type="button" size="xs" variant="outline" disabled={busy} data-testid="link-remove" onClick={() => void act("remove")}>Remove tablet</Button>
		</SettingsRow>}
		<Problem text={state.tablet && state.sync?.error} />
		<SyncQuestions sync={state.sync} busy={busy} act={act} here="pc" />
		{state.on && !state.error && (state.code ? <div data-testid="link-code" className="rounded-md border border-border p-4">
			<p className="text-xs text-muted-foreground">On the tablet, open Settings → PC and type:</p>
			<dl className="mt-3 grid grid-cols-[auto_1fr] items-baseline gap-x-6 gap-y-2">
				<dt className="text-xs text-muted-foreground">Address</dt>
				<dd className="select-text font-mono text-lg">{state.addresses.join(" or ") || "This PC is not on a network"}</dd>
				<dt className="text-xs text-muted-foreground">Code</dt>
				<dd className="select-text font-mono text-2xl tracking-widest">{state.code.text}</dd>
			</dl>
			<p className="mt-3 text-xs text-muted-foreground">Works once, for {minutes === 1 ? "1 more minute" : `${minutes} more minutes`}.{state.tablet && ` It replaces ${state.tablet.name}.`}</p>
		</div> : <SettingsRow label={state.tablet ? "Pair another tablet" : "Pair a tablet"} testid="row-link-pair" hint={state.tablet ? "It replaces the one above." : "The last code was used, expired, or was typed wrong too often."}>
			<Button type="button" size="xs" variant="outline" disabled={busy} data-testid="link-new-code" onClick={() => void act("code")}>New code</Button>
		</SettingsRow>)}
	</>;
}

const STATUS: Record<LinkTabletState["status"], string> = {
	unpaired: "",
	connected: "Connected",
	unreachable: "PC not reachable. It must be on, awake, with DeVinciHarness running, and on the same Wi-Fi.",
	refused: "This PC no longer knows this tablet. Forget it, then pair again.",
};
const FIELD = "h-9 w-full rounded-sm border border-border bg-background px-2 font-mono text-foreground outline-none placeholder:text-muted-foreground/60 focus:ring-1 focus:ring-ring";

export function PcLinkSettings() {
	const { state, error, busy, act } = useLink<LinkTabletState>();
	const [address, setAddress] = useState("");
	const [code, setCode] = useState("");
	const claude = state?.claude;
	useEffect(() => { if (claude !== undefined) notifySettingsSaved("claudeCode"); }, [claude]); // The model list gains or loses Claude.
	if (!state) return <p className="text-xs text-muted-foreground/70">Loading…</p>;
	if (state.pc) return <>
		<SettingsRow label={state.pc.name} testid="row-link-pc" hint={<span role="status" data-testid="link-status">{STATUS[state.status]}{state.status === "connected" && (state.claude ? ". Claude runs there." : ". Claude Code is off there.")}</span>}>
			<Button type="button" size="xs" variant="outline" disabled={busy} data-testid="link-forget" onClick={() => void act("forget")}>Forget PC</Button>
		</SettingsRow>
		<SettingsRow label="Sync" testid="row-sync" hint={`${lastSync(state.sync?.last)} It runs by itself while this app is open.`}>
			<Button type="button" size="xs" variant="outline" disabled={busy || state.sync?.running} data-testid="sync-now" onClick={() => void act("sync")}>{state.sync?.running ? "Syncing…" : "Sync now"}</Button>
		</SettingsRow>
		<Problem text={error || state.sync?.error} />
		<SyncQuestions sync={state.sync} busy={busy} act={act} here="tablet" />
	</>;
	const pair = (event: FormEvent) => {
		event.preventDefault();
		void act("pair", { address, code }).then(done => { if (done) setCode(""); });
	};
	return <form onSubmit={pair} className="flex flex-col gap-4" data-testid="link-pair">
		<p className="text-xs text-muted-foreground">On your PC, open DeVinciHarness → Settings → Tablet and turn it on. Then type here what it shows.</p>
		<label className="flex flex-col gap-1 text-xs text-muted-foreground">Address
			<input className={FIELD} data-testid="link-address" value={address} onChange={event => setAddress(event.target.value)} placeholder="192.168.1.20" autoComplete="off" autoCapitalize="none" spellCheck={false} />
		</label>
		<label className="flex flex-col gap-1 text-xs text-muted-foreground">Code
			<input className={FIELD} data-testid="link-code-input" value={code} onChange={event => setCode(event.target.value)} placeholder="ABCDE-FGHJK" autoComplete="off" autoCapitalize="characters" spellCheck={false} />
		</label>
		<Problem text={error} />
		<Button type="submit" size="sm" className="self-start" disabled={busy || !address.trim() || !code.trim()} data-testid="link-connect">{busy ? "Connecting…" : "Connect"}</Button>
	</form>;
}
