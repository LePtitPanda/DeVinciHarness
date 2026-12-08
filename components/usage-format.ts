/**
 * Money/token presentation helpers (wave-4 observability UI) — shared by the
 * activity dock and the stats bar. Pure; exported for tests.
 */

import type { PlanUsage } from "@/src/core";
/** USD for cent-scale money: >= $1 keeps two decimals, smaller keeps four. */
export function formatUsd(c: number): string {
	return c >= 1 ? `$${c.toFixed(2)}` : `$${c.toFixed(4)}`;
}

export function planCostLabel(dollars: number | null, subscription: boolean | string | readonly string[] | undefined, format = formatUsd, usage: readonly PlanUsage[] = []): string {
	const plans = subscription === true ? ["ChatGPT"] : typeof subscription === "string" ? [subscription] : Array.isArray(subscription) ? [...subscription] : [];
	const labels = [...new Set([...plans, ...usage.map((u) => u.label)])].map((label) => {
		const u = usage.find((p) => p.label === label);
		return u ? `${label.replace(/^OpenAI /, "")} ${planLeft(u)}% left` : label;
	});
	// A subscription's usage left says more than "$0.00" of free calls.
	const money = dollars === null || (dollars === 0 && usage.length > 0) ? [] : [format(dollars)];
	return [...money, ...labels].join(" + ") || "—";
}

/** The tightest window decides: 100 − the highest used percent. */
export function planLeft(u: PlanUsage): number {
	return Math.max(0, Math.round(100 - Math.max(...u.windows.map((w) => w.usedPercent))));
}

/** One line per window: "5 h: 77% left, resets in 2 h 10 min". */
export function planWindows(u: PlanUsage, now = Date.now()): string[] {
	const span = (min: number) => (min >= 1440 ? `${Math.round(min / 1440)} d` : min >= 60 ? `${Math.round(min / 60)} h` : `${Math.round(min)} min`);
	return u.windows.map((w) => {
		const left = `${Math.max(0, Math.round(100 - w.usedPercent))}% left`;
		const reset = w.resetsAt === undefined ? "" : w.resetsAt <= now ? ", reset since" : `, resets in ${span((w.resetsAt - now) / 60000)}`;
		return `${w.windowMinutes ? `${span(w.windowMinutes)}: ` : ""}${left}${reset}`;
	});
}

/** 38000 → "38k", 1234567 → "1.2M" — trimmed, never "38.0k". */
export function formatTokens(n: number): string {
	if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
	if (n >= 1e3) return `${+(n / 1e3).toFixed(1)}k`;
	return String(n);
}

/** Split a provider-qualified stamp "provider:id" (the usage contracts'
 *  qualification, model-slots wave 2026-09-20) into its two coordinates.
 *  No colon = no provider qualification (a bare catalog id). */
export function splitQualified(id: string): { provider: string | null; id: string } {
	const colon = id.indexOf(":");
	if (colon === -1) return { provider: null, id };
	return { provider: id.slice(0, colon), id: id.slice(colon + 1) };
}

/** Model-only labels omit the vendor path, never versions, dates or variants.
 * Only usage callers pass `qualified`: a bare catalog id's colon belongs to
 * the model (e.g. :free), not a provider. Usage retains its provider suffix. */
export function prettyModel(id: string, qualified = false): string {
	const { provider, id: bare } = qualified ? splitQualified(id) : { provider: null, id };
	const short = bare.includes("/") ? bare.slice(bare.lastIndexOf("/") + 1) : bare;
	return provider ? `${short} · ${provider}` : short;
}