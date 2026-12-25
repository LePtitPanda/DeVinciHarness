/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
		(await import("./src/server/link-host.ts")).linkHost(); // Opens the tablet's port only when the learner turned it on.
		if (process.env.LH_ANDROID === "1") {
			(await import("./src/server/android.ts")).reportWorkToAndroid();
			(await import("./src/server/sync/service.ts")).startSync(); // Waits until a PC is paired.
		}
	}
}
