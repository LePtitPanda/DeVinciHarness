/**
 * POST /api/attachments — the Android app only. A file picked there has no
 * path this server may read, so a copy goes into the app's private storage and
 * the reply names it; from then on it behaves like a file dropped on desktop.
 * Multipart, field "files" → 201 { paths: string[] } in the same order.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PATHS } from "@/config";
import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data.ts";
import { MAX_IMPORT_BODY_BYTES } from "@/lib/notes-import-limits.ts";

export const dynamic = "force-dynamic";

/** Keep the learner's file name readable, never a path or a hidden file. */
function safeName(name: string): string {
	const clean = name.normalize("NFC").replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "_").replace(/^\.+/, "").trim();
	const extension = path.extname(clean).slice(0, 16);
	return (clean.slice(0, clean.length - path.extname(clean).length).slice(0, 80) || "file") + extension;
}

export async function POST(request: Request) {
	if (process.env.LH_ANDROID !== "1") return Response.json({ error: "Not available here." }, { status: 404 });
	let form: FormData;
	try { form = await readBoundedFormData(request, MAX_IMPORT_BODY_BYTES); }
	catch (error) {
		return error instanceof FormBodyLimitError
			? Response.json({ error: "These files are too large to attach together." }, { status: 413 })
			: Response.json({ error: "The files could not be read." }, { status: 400 });
	}
	const files = form.getAll("files").filter((item): item is File => item instanceof File);
	if (!files.length) return Response.json({ error: "No files were sent." }, { status: 400 });
	const paths: string[] = [];
	for (const file of files) {
		const directory = path.join(/* turbopackIgnore: true */ PATHS.data, "attachments", randomUUID());
		await mkdir(directory, { recursive: true, mode: 0o700 });
		const target = path.join(directory, safeName(file.name));
		await writeFile(target, new Uint8Array(await file.arrayBuffer()), { mode: 0o600 });
		paths.push(target);
	}
	return Response.json({ paths }, { status: 201 });
}
