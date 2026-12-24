/**
 * /api/downloads — the Android app only. Its WebView cannot save a file made
 * inside the page, only one the server sends, so the page leaves the file here
 * and then opens it. One file at a time: the last one replaces the one before.
 * POST body = the file, ?name= its name → 201 { url }; GET that url sends it back.
 */
import { randomUUID } from "node:crypto";

export const dynamic = "force-dynamic";

const slot = globalThis as typeof globalThis & { __lhDownload?: { id: string; name: string; file: Blob } };

export async function POST(request: Request) {
	if (process.env.LH_ANDROID !== "1") return Response.json({ error: "Not available here." }, { status: 404 });
	const id = randomUUID();
	slot.__lhDownload = { id, name: new URL(request.url).searchParams.get("name") || "file", file: await request.blob() };
	return Response.json({ url: `/api/downloads?id=${id}` }, { status: 201 });
}

export function GET(request: Request) {
	const held = slot.__lhDownload;
	if (!held || held.id !== new URL(request.url).searchParams.get("id")) return Response.json({ error: "This file is no longer available." }, { status: 404 });
	return new Response(held.file, { headers: {
		"Content-Type": held.file.type || "application/octet-stream",
		"Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(held.name).replace(/'/g, "%27")}`,
		"Cache-Control": "no-store",
	} });
}
