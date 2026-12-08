import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";

/**
 * Plan usage left, as the subscription reports it with each reply (Codex: the
 * x-codex-* response headers over HTTP, a "codex.rate_limits" event over WebSocket).
 * Saved to disk so the numbers survive a restart until the next reply refreshes them.
 */
import type { PlanUsage, UsageWindow } from "../core/prices.ts";

const FILE = path.join(/* turbopackIgnore: true */ PATHS.data, "subscription-usage.json");

function readAll(): Record<string, PlanUsage> {
	try { return JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ FILE, "utf8")) as Record<string, PlanUsage>; } catch { return {}; }
}

function save(label: string, windows: UsageWindow[]): void {
	if (windows.length === 0) return;
	const all = readAll();
	all[label] = { label, at: Date.now(), windows };
	try { fs.writeFileSync(/* turbopackIgnore: true */ FILE, JSON.stringify(all)); } catch { /* display-only data */ }
}

const num = (v: unknown): number | undefined => {
	const n = typeof v === "string" ? Number(v) : v;
	return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};
function windowOf(used: unknown, minutes: unknown, resetAt: unknown, resetAfter: unknown): UsageWindow | null {
	const usedPercent = num(used);
	if (usedPercent === undefined) return null;
	const at = num(resetAt), after = num(resetAfter);
	const resetsAt = at !== undefined ? at * 1000 : after !== undefined ? Date.now() + after * 1000 : undefined;
	return { usedPercent, ...(num(minutes) !== undefined ? { windowMinutes: num(minutes) } : {}), ...(resetsAt !== undefined ? { resetsAt } : {}) };
}

/** Codex over HTTP: x-codex-primary-used-percent, -window-minutes, -reset-at / -reset-after-seconds (and secondary-*). */
export function recordCodexHeaders(label: string, headers: Record<string, string>): void {
	const h = (k: string) => headers[k] ?? headers[k.toLowerCase()];
	save(label, ["primary", "secondary"].flatMap((w) => {
		const x = windowOf(h(`x-codex-${w}-used-percent`), h(`x-codex-${w}-window-minutes`), h(`x-codex-${w}-reset-at`), h(`x-codex-${w}-reset-after-seconds`));
		return x ? [x] : [];
	}));
}

/** Codex over WebSocket: a { type: "codex.rate_limits", rate_limits: { primary, secondary } } event. */
export function recordCodexEvent(label: string, event: unknown): void {
	const e = event as { type?: unknown; rate_limits?: Record<string, Record<string, unknown> | null> };
	if (e?.type !== "codex.rate_limits" || !e.rate_limits) return;
	save(label, ["primary", "secondary"].flatMap((w) => {
		const r = e.rate_limits![w];
		const x = r ? windowOf(r.used_percent, r.window_minutes, r.resets_at ?? r.reset_at, r.resets_in_seconds ?? r.reset_after_seconds) : null;
		return x ? [x] : [];
	}));
}

/** Every plan's last known usage, for display. */
export function planUsage(): PlanUsage[] {
	return Object.values(readAll());
}
