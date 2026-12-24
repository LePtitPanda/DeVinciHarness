/**
 * The Android app's own upkeep, behind Settings → General there: finding and
 * installing a newer version, and backup and restore. The shell does the parts
 * that need Android; see onCall in MainActivity.java.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AndroidUpdateState } from "../core/contracts/android.ts";
import { androidShell } from "./android-shell.ts";

const REPOSITORY = "LePtitPanda/DeVinciHarness";
const RELEASES = `https://api.github.com/repos/${REPOSITORY}/releases?per_page=30`;
const DOWNLOADS = `https://github.com/${REPOSITORY}/releases/download/`;

export interface AndroidUpdate { version: string; url: string; size: number; sha256: string }
/** "0.10.2" is after "0.9.9". */
function newer(a: string, b: string): boolean {
	const [left, right] = [a, b].map(version => version.split(".").map(Number));
	for (let i = 0; i < 3; i++) if (left![i] !== right![i]) return left![i]! > right![i]!;
	return false;
}

/** The newest public release with an Android file. Pre-releases count: a tablet-only version is one,
 * because the computer version would otherwise take it for its own update. */
export function pickUpdate(releases: unknown, current: string): AndroidUpdate | null {
	let best: AndroidUpdate | null = null;
	for (const release of Array.isArray(releases) ? releases : []) {
		if (release.draft) continue;
		for (const asset of release.assets ?? []) {
			const version = /^DeVinciHarness-(\d+\.\d+\.\d+)-android\.apk$/.exec(asset.name)?.[1];
			const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? "")?.[1];
			if (!version || !sha256 || !String(asset.browser_download_url).startsWith(DOWNLOADS)) continue;
			if (newer(version, best?.version ?? current)) best = { version, url: asset.browser_download_url, size: asset.size, sha256 };
		}
	}
	return best;
}

const held = globalThis as typeof globalThis & { __lhAndroidUpdate?: { state: AndroidUpdateState; found: AndroidUpdate | null } };
const update = () => held.__lhAndroidUpdate ??= { state: { status: "idle" }, found: null };
export const androidUpdateState = (): AndroidUpdateState => update().state;

export async function checkAndroidUpdate(current: string): Promise<AndroidUpdateState> {
	const now = update();
	if (["checking", "downloading"].includes(now.state.status)) return now.state;
	now.state = { status: "checking" };
	try {
		const response = await fetch(RELEASES, { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(20000) });
		if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status}`);
		now.found = pickUpdate(await response.json(), current);
		now.state = now.found ? { status: "available", version: now.found.version } : { status: "up-to-date" };
	} catch (error) {
		console.error("[android] update check failed:", error);
		now.state = { status: "error", error: "Couldn’t check for updates. Try again later." };
	}
	return now.state;
}

/** Downloads the version last found, then lets Android ask the user. The page follows along with GET. */
export async function installAndroidUpdate(): Promise<AndroidUpdateState> {
	const now = update(), { found } = now;
	if (!found || now.state.status === "downloading") return now.state;
	const file = path.join(os.tmpdir(), "update.apk");
	try {
		if (!await downloaded(file, found)) await download(file, found, percent => { now.state = { status: "downloading", version: found.version, percent }; });
		now.state = { status: "installing" };
		await androidShell()!.call("install", { path: file });
		// The user may still say no, or first have to allow installs: the button stays.
		now.state = { status: "available", version: found.version };
	} catch (error) {
		console.error("[android] update failed:", error);
		now.state = { status: "error", error: "The update could not be downloaded or installed. Try again later." };
	}
	return now.state;
}

async function downloaded(file: string, wanted: AndroidUpdate): Promise<boolean> {
	if (fs.statSync(file, { throwIfNoEntry: false })?.size !== wanted.size) return false;
	const hash = createHash("sha256");
	for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
	return hash.digest("hex") === wanted.sha256;
}

async function download(file: string, wanted: AndroidUpdate, progress: (percent: number) => void): Promise<void> {
	progress(0);
	const response = await fetch(wanted.url);
	if (!response.ok || !response.body) throw new Error(`The download answered HTTP ${response.status}`);
	const out = await fs.promises.open(file, "w");
	const hash = createHash("sha256");
	let size = 0;
	try {
		for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
			await out.writeFile(chunk);
			hash.update(chunk);
			size += chunk.length;
			if (size > wanted.size) break;
			progress(Math.floor(size / wanted.size * 100));
		}
	} finally { await out.close(); }
	if (size !== wanted.size || hash.digest("hex") !== wanted.sha256) {
		fs.rmSync(file, { force: true });
		throw new Error("The download was damaged.");
	}
}
