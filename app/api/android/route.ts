/**
 * /api/android — the Android app only: Settings → General there.
 * GET → the update's state. POST { op: "check" | "update" } → its next state;
 * { op: "backup" | "restore" } → { done } once the user chose a file (false: they
 * did not). After a restore the app restarts its server and opens the page again.
 */
import { androidShell, androidUpdateState, checkAndroidUpdate, installAndroidUpdate } from "@/src/server";

export const dynamic = "force-dynamic";

const unavailable = () => Response.json({ error: "Not available here." }, { status: 404 });

export function GET() {
	return androidShell() ? Response.json(androidUpdateState()) : unavailable();
}

export async function POST(request: Request) {
	const shell = androidShell();
	if (!shell) return unavailable();
	const { op } = await request.json().catch(() => ({})) as { op?: unknown };
	if (op === "check") return Response.json(await checkAndroidUpdate(process.env.LH_VERSION!));
	if (op === "update") return Response.json(await installAndroidUpdate());
	if (op !== "backup" && op !== "restore") return Response.json({ error: "Unknown operation." }, { status: 400 });
	try { return Response.json({ done: await shell.call(op) === true }); }
	catch (error) { return Response.json({ error: (error as Error).message }, { status: 500 }); }
}
