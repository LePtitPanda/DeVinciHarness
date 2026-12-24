/**
 * What the Android shell needs to hear from the server. Android stops an app
 * that is off screen unless it shows a "working" notification, so the shell
 * shows one exactly while something runs. It reads the server's output:
 * Server.java watches for WORKING_LINE followed by 1 or 0.
 */
import { subscribe } from "../core/events.ts";
import { chatStore } from "../store/chats.ts";
import { compactionInFlight } from "./compaction.ts";
import { activityFeed } from "./observability.ts";
import { isTurnRunning } from "./turn-liveness.ts";

export const WORKING_LINE = "[lh-android] working ";

/** A lesson's reply, an import or any other background job. */
function serverWorking(): boolean {
	const feed = activityFeed();
	return feed.jobs.length + feed.pluginWorkers.length + feed.extractions.length > 0
		|| chatStore.listChats().some(chat => isTurnRunning(chat.id) || compactionInFlight(chat.id));
}

/** Reports each change. Steps of one job follow each other closely, so the end is reported a little late. */
export function watchWork(report: (working: boolean) => void, isWorking = serverWorking, settleMs = 3000): () => void {
	let shown = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const check = (settled: boolean) => {
		clearTimeout(timer);
		timer = undefined;
		const now = isWorking();
		if (now && !shown) report(shown = true);
		else if (!now && shown && settled) report(shown = false);
		// Not every end announces itself (a stale turn just expires): look again while it matters.
		if (shown) { timer = setTimeout(() => check(true), settleMs); timer.unref?.(); }
	};
	const unsubscribe = subscribe(() => { if (!shown) check(false); });
	return () => { unsubscribe(); clearTimeout(timer); };
}

export function reportWorkToAndroid(): void {
	const g = globalThis as typeof globalThis & { __lhAndroidWork?: () => void };
	g.__lhAndroidWork ??= watchWork(working => process.stdout.write(`${WORKING_LINE}${working ? 1 : 0}\n`));
}
