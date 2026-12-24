"use client";

/** Settings → General in the Android app: its version, updates, and backup. */
import { useEffect, useState } from "react";
import { BrailleSpinner } from "@/components/braille-spinner";
import { Button } from "@/components/ui/button";
import type { AndroidUpdateState } from "@/src/core";
import { SettingsRow } from "./controls.tsx";
import { APP_VERSION } from "./update-settings.tsx";

export function androidUpdateText(state: AndroidUpdateState | null): string {
	switch (state?.status) {
		case "checking": return "Checking for updates…";
		case "up-to-date": return "You have the newest version.";
		case "available": return `Version ${state.version} is available. Your lessons stay.`;
		case "downloading": return `Downloading version ${state.version}… ${state.percent}%`;
		case "installing": return "Opening the installer…";
		case "error": return state.error;
		default: return "Updates come from this app’s GitHub page. Android asks before it installs one.";
	}
}

async function post<T>(op: string): Promise<T> {
	const response = await fetch("/api/android", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op }) });
	const body = await response.json() as T & { error?: string };
	if (!response.ok) throw new Error(body.error);
	return body;
}

export function AndroidAppSettings() {
	const [update, setUpdate] = useState<AndroidUpdateState | null>(null);
	const [busy, setBusy] = useState<"check" | "update" | "backup" | "restore" | null>(null);
	const [confirming, setConfirming] = useState(false);
	const [message, setMessage] = useState("");
	const running = busy === "check" || busy === "update" || update?.status === "downloading";

	useEffect(() => {
		let live = true;
		const read = () => fetch("/api/android", { cache: "no-store" }).then(response => response.json()).then((state: AndroidUpdateState) => { if (live) setUpdate(state); }).catch(() => {});
		void read();
		const timer = running ? setInterval(read, 500) : undefined;
		return () => { live = false; clearInterval(timer); };
	}, [running]);

	const updateNow = async (op: "check" | "update") => {
		setBusy(op);
		try { setUpdate(await post<AndroidUpdateState>(op)); }
		catch { setUpdate({ status: "error", error: "Couldn’t reach the app. Close it and open it again." }); }
		setBusy(null);
	};
	const file = async (op: "backup" | "restore") => {
		setBusy(op);
		setConfirming(false);
		setMessage("");
		try {
			const { done } = await post<{ done: boolean }>(op);
			if (done) setMessage(op === "backup" ? "Backup saved." : "Restoring. The app restarts…");
		} catch (error) { setMessage((error as Error).message); }
		setBusy(null);
	};

	return <>
		<SettingsRow label={`Version ${APP_VERSION}`} testid="row-version" hint={<span role="status" data-testid="update-status">{androidUpdateText(update)}</span>}>
			{update?.status === "available"
				? <Button type="button" size="xs" disabled={busy !== null} data-testid="update-install" onClick={() => void updateNow("update")}>Update</Button>
				: <Button type="button" size="xs" variant="outline" disabled={busy !== null || running} data-testid="update-check" onClick={() => void updateNow("check")}>
					{running && <BrailleSpinner label="Working" />}Check for updates
				</Button>}
		</SettingsRow>
		<SettingsRow label="Backup" testid="row-backup" hint={<>
			<span className="block">{confirming
				? "Everything on this tablet is replaced by what is in the backup: lessons, pages, flashcards and settings. Keys and sign-ins stay."
				: "Lessons, pages, flashcards and settings in one file. Keys, sign-ins and community plugins are left out."}</span>
			{message && <span className="block text-foreground" role="status" data-testid="backup-status">{message}</span>}
		</>}>
			<span className="flex shrink-0 gap-2">
				{confirming ? <>
					<Button type="button" size="xs" variant="outline" onClick={() => setConfirming(false)}>Cancel</Button>
					<Button type="button" size="xs" data-testid="restore-confirm" onClick={() => void file("restore")}>Choose a backup</Button>
				</> : <>
					<Button type="button" size="xs" variant="outline" disabled={busy !== null} data-testid="restore" onClick={() => { setMessage(""); setConfirming(true); }}>Restore</Button>
					<Button type="button" size="xs" variant="outline" disabled={busy !== null} data-testid="backup" onClick={() => void file("backup")}>Back up</Button>
				</>}
			</span>
		</SettingsRow>
	</>;
}
