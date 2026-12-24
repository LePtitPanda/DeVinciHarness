/** What android/server.mjs offers the server; undefined everywhere but in the Android app. */
export interface AndroidShell {
	/** Asks the app itself: "open-browser" { url }. */
	call(op: string, args?: Record<string, unknown>): Promise<unknown>;
}
export function androidShell(): AndroidShell | undefined {
	return (globalThis as { [key: symbol]: unknown })[Symbol.for("lh.android")] as AndroidShell | undefined;
}
