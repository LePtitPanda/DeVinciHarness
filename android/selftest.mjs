/**
 * Proves on a real device that the packaged runtime can do what the app needs.
 * Prints one JSON line per check. No AI provider is contacted.
 * Usage: node selftest.mjs <server url> [WebView devtools socket]
 */
import { spawnSync } from "node:child_process";
import * as net from "node:net";
import * as tls from "node:tls";

const [base, devtools] = process.argv.slice(2);
const headers = { "x-learnharness-desktop": process.env.LH_DESKTOP_API_SECRET ?? "" };

async function check(name, run) {
	const start = performance.now();
	let ok = true, detail;
	try { detail = await run(); }
	catch (error) { ok = false; detail = String(error?.stack ?? error).split("\n").slice(0, 3).join(" | "); }
	console.log(JSON.stringify({ name, ok, ms: Math.round(performance.now() - start), detail: String(detail ?? "") }));
}
const need = (condition, message) => { if (!condition) throw new Error(message); };

await check("Node", () => `${process.version} ${process.platform} ${process.arch}, page size ${spawnSync("getconf", ["PAGE_SIZE"], { encoding: "utf8" }).stdout?.trim() || "unknown"}`);

await check("Server and pages", async () => {
	const page = await fetch(base);
	need(page.status === 200, `home page returned ${page.status}`);
	const chats = await fetch(`${base}/api/chats`, { headers });
	need(chats.status === 200, `chats returned ${chats.status}`);
	const refused = await fetch(`${base}/api/chats`);
	need(refused.status === 403, `an app without the key got ${refused.status}`);
	return "pages load, and other apps are refused";
});

// Idle, this channel only sends a ping every 25 seconds, so it runs beside the other checks.
const streaming = check("Live streaming", async () => {
	const response = await fetch(`${base}/api/events`, { headers, signal: AbortSignal.timeout(40000) });
	need(response.status === 200, `events returned ${response.status}`);
	const reader = response.body.getReader();
	const first = await reader.read();
	await reader.cancel();
	need(first.value?.length, "the stream closed without data");
	return "stream stayed open and delivered";
});

await check("Core plugins", async () => {
	const response = await fetch(`${base}/api/plugins`, { headers });
	need(response.status === 200, `plugins returned ${response.status}`);
	const { plugins } = await response.json();
	const broken = plugins.filter((plugin) => plugin.error);
	need(plugins.length && !broken.length, broken.map((plugin) => `${plugin.id}: ${plugin.error}`).join("; ") || "none found");
	return plugins.map((plugin) => plugin.id ?? plugin.manifest?.id).join(", ");
});

await check("PDF text and page image", async () => {
	const objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
		"<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
		"<</Length 40>>stream\nBT /F1 24 Tf 20 40 Td (Integral) Tj ET  \nendstream", "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
	let pdf = "%PDF-1.4\n";
	const offsets = objects.map((body, i) => { const at = pdf.length; pdf += `${i + 1} 0 obj${body}endobj\n`; return at; });
	const xref = pdf.length;
	pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
	const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const { createCanvas } = await import("@napi-rs/canvas");
	const document = await getDocument({ data: new Uint8Array(Buffer.from(pdf, "latin1")), standardFontDataUrl: `${import.meta.dirname}/node_modules/pdfjs-dist/standard_fonts/` }).promise;
	const page = await document.getPage(1);
	const text = (await page.getTextContent()).items.map((item) => item.str).join("");
	need(text === "Integral", `read "${text}"`);
	const canvas = createCanvas(200, 100);
	await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport: page.getViewport({ scale: 1 }) }).promise;
	const pixels = canvas.getContext("2d").getImageData(0, 0, 200, 100).data;
	let dark = 0;
	for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 128 && pixels[i + 3]) dark++;
	need(dark > 50, "the page rendered blank");
	return `text read, ${dark} dark pixels drawn`;
});

await check("Drawing visuals (SVG)", async () => {
	const { Resvg } = await import("@resvg/resvg-js");
	const png = new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"/></svg>').render().asPng();
	need(png.length > 50, "empty image");
	return `${png.length} byte image`;
});

await check("Resizing drawings and photos", async () => {
	const { createCanvas } = await import("@napi-rs/canvas");
	const { PhotonImage, resize, SamplingFilter } = (await import("@silvia-odwyer/photon-node")).default;
	const source = PhotonImage.new_from_byteslice(new Uint8Array(createCanvas(400, 200).toBuffer("image/png")));
	const small = resize(source, 100, 50, SamplingFilter.Lanczos3);
	need(small.get_width() === 100, "wrong size");
	return "400×200 to 100×50";
});

await check("SQL exercises", () => {
	// Same shape as the De Vinci plugin: a separate Node process running node:sqlite.
	const source = "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(':memory:');d.exec('create table t(a);insert into t values(1),(2)');console.log(d.prepare('select sum(a) s from t').get().s)";
	const run = spawnSync(process.execPath, ["-e", source], { encoding: "utf8", timeout: 20000 });
	need(run.stdout?.trim() === "3", run.error?.message || run.stderr || `got ${run.stdout}`);
	return "query ran in its own process";
});

await check("Secure internet connection", async () => {
	const response = await fetch("https://registry.npmjs.org/-/ping", { signal: AbortSignal.timeout(20000) });
	need(response.ok, `status ${response.status}`);
	return `${tls.getCACertificates("default").length} trusted certificates`;
});

await check("Testing AI demos (optional)", () => new Promise((resolve, reject) => {
	if (!devtools) return reject(new Error("no WebView to test"));
	const socket = net.connect(`\0${devtools}`);
	let reply = "";
	socket.setTimeout(8000, () => socket.destroy(new Error("WebView did not answer")));
	socket.on("connect", () => socket.write("GET /json/version HTTP/1.1\r\nHost: localhost\r\n\r\n"));
	socket.on("data", (data) => {
		reply += data;
		const version = /"Browser":\s*"([^"]+)"/.exec(reply)?.[1];
		if (version) { socket.destroy(); resolve(version); }
	});
	socket.on("error", reject);
	socket.on("close", () => reject(new Error(`connection closed: ${reply.slice(0, 80)}`)));
}));

await streaming;
