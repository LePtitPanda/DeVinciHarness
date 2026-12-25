/**
 * /api/link — the PC–tablet connection behind Settings → Tablet (on the PC)
 * and Settings → PC (on the tablet). GET → LinkState; on the tablet that asks
 * the PC. POST { op } → the next LinkState, or { error } to show.
 * PC: "on" | "off" | "code" | "remove". Tablet: "pair" { address, code } | "forget" | "sync".
 * Both: "answer" { key, answer: "delete" | "keep" }, for a lesson deleted on the other device.
 */
import type { LinkState } from "@/src/core";
import { answerQuestion, forgetPc, linkHost, linkTabletState, pairWithPc, syncNow, syncState } from "@/src/server";

export const dynamic = "force-dynamic";

const onTablet = () => process.env.LH_ANDROID === "1";
async function state(): Promise<LinkState> {
	if (onTablet()) return { ...await linkTabletState(), sync: syncState() };
	const host = await linkHost()?.state();
	return host ? { ...host, sync: syncState() } : { role: "pc", available: false, on: false, addresses: [] };
}

export async function GET() { return Response.json(await state()); }

export async function POST(request: Request) {
	const { op, address, code, key, answer } = await request.json().catch(() => ({})) as Record<string, unknown>;
	const host = linkHost();
	try {
		if (onTablet() && op === "pair") await pairWithPc(String(address ?? ""), String(code ?? ""), process.env.LH_DEVICE_NAME ?? "Tablet");
		else if (onTablet() && op === "forget") forgetPc();
		else if (onTablet() && op === "sync") void syncNow(); // The page follows it through "running".
		else if (op === "answer") { answerQuestion(String(key), answer); if (onTablet()) void syncNow(); }
		else if (host && (op === "on" || op === "off")) await host.turn(op === "on");
		else if (host && op === "code") await host.newCode();
		else if (host && op === "remove") await host.remove();
		else return Response.json({ error: "Unknown operation." }, { status: 400 });
	} catch (error) { return Response.json({ error: (error as Error).message }, { status: 500 }); }
	return Response.json(await state());
}
