import type { PluginSessionControl } from "@/src/core";

/** Private per-window registry behind the plugin API's `ctx.sessions`. */
let active: PluginSessionControl | undefined;
const listeners = new Set<(session: PluginSessionControl) => void>();

export function activateSessionControl(session: PluginSessionControl): () => void {
	active = session;
	for (const listener of [...listeners]) listener(session);
	return () => { if (active === session) active = undefined; };
}
export const currentSessionControl = () => active && !active.signal.aborted ? active : undefined;
export function onSessionControl(listener: (session: PluginSessionControl) => void): () => void {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}
