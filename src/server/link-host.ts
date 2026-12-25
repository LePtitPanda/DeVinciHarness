/**
 * The PC's end of the link: one extra encrypted port that knows exactly one
 * tablet. The app's own server stays on 127.0.0.1 and is not reachable here.
 * Off until the learner turns it on in Settings → Tablet.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import * as https from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import * as os from "node:os";
import type { Socket } from "node:net";
import type { LinkHostState } from "../core/contracts/link.ts";
import { claudeCodeAvailable } from "./claude-code-config.ts";
import { CODE_ALPHABET, CODE_LENGTH, LINK_PORT, LINK_TLS, PAIRED, PAIRING, pairingKey } from "./link.ts";

const CODE_MS = 5 * 60_000, CODE_TRIES = 5, BODY_LIMIT = 4096, SYNC_LIMIT = 200 * 1024 * 1024;

interface Saved { on: boolean; tablet?: { name: string; key: string; seenAt: number } }
/** Where the PC keeps the tablet's key: encrypted, by the desktop shell. */
export interface LinkStorage {
	read(): Promise<string | null>;
	write(text: string): Promise<void>;
	/** Whether closing the window should leave the app running. */
	resident(value: boolean): void;
}

/** Adapters of VirtualBox, VMware and Hyper-V: Windows may call them just "Ethernet 2". */
const VIRTUAL_MAC = /^(0a:00:27|00:50:56|00:15:5d)/i;

/** This PC's addresses on real networks, without those of virtual machines. */
export function lanAddresses(interfaces = os.networkInterfaces()): string[] {
	return Object.entries(interfaces).flatMap(([name, entries]) => /vEthernet|WSL|VirtualBox|VMware|Docker/i.test(name) ? []
		: (entries ?? []).filter(entry => entry.family === "IPv4" && !entry.internal && !entry.address.startsWith("169.254.") && !VIRTUAL_MAC.test(entry.mac)).map(entry => entry.address));
}

async function readJson(request: IncomingMessage, limit = BODY_LIMIT): Promise<Record<string, unknown>> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request as AsyncIterable<Buffer>) { if ((size += chunk.length) > limit) throw new Error("Too large."); chunks.push(chunk); }
	return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

export function createLinkHost(options: { storage: LinkStorage; version: string; port?: number; codeMs?: number; /** Answers the paired tablet's sync requests; undefined for an unknown one. */ sync?: (route: string, body: Record<string, unknown>) => Promise<object | undefined>; claude?: { offered(): boolean; answer(body: Record<string, unknown>, response: ServerResponse): Promise<void> } }) {
	const { storage, version, port = LINK_PORT, codeMs = CODE_MS } = options;
	let saved: Saved = { on: false }, server: https.Server | undefined, error: string | undefined;
	let code: { text: string; key: string; expiresAt: number; tries: number } | undefined;
	/** The key each connection was opened with: an old one must not pass for the current one. */
	const callers = new WeakMap<Socket, { identity: string; key: string }>();

	let writing: Promise<void> = Promise.resolve();
	/** One after another, each from the latest state: a "last seen" must not bring back a removed tablet. */
	const change = (update: (now: Saved) => Saved): Promise<void> => {
		const done = writing.then(async () => {
			const next = update(saved);
			await storage.write(JSON.stringify(next));
			saved = next;
			storage.resident(next.on && !!next.tablet);
		});
		writing = done.catch(() => {});
		return done;
	};
	const liveCode = () => code && code.expiresAt > Date.now() && code.tries > 0 ? code : undefined;

	const pskCallback = (socket: Socket, identity: string) => {
		const live = identity === PAIRING ? liveCode() : undefined;
		const key = identity === PAIRED ? saved.tablet?.key : live?.key;
		if (!key) return null;
		if (live) live.tries--; // Every attempt counts: a wrong key only shows after this.
		callers.set(socket, { identity, key });
		return Buffer.from(key, "hex");
	};

	async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
		const reply = (status: number, body: object) => { response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body)); };
		const caller = callers.get(request.socket), route = `${request.method} ${request.url}`;
		if (caller?.identity === PAIRING && caller.key === code?.key && route === "POST /pair") {
			code = undefined; // Once only, even when what follows fails.
			const name = String((await readJson(request)).name ?? "").trim().slice(0, 60) || "Tablet";
			const key = randomBytes(32).toString("hex");
			await change(now => ({ ...now, tablet: { name, key, seenAt: Date.now() } }));
			return reply(200, { key, pc: os.hostname(), version, claude: options.claude?.offered() });
		}
		if (caller?.identity !== PAIRED || caller.key !== saved.tablet?.key) return reply(403, { error: "Not paired." });
		if (options.sync && route.startsWith("POST /sync/")) {
			try { const result = await options.sync(route, await readJson(request, SYNC_LIMIT)); return result ? reply(200, result) : reply(404, { error: "Unknown request." }); }
			catch (reason) { console.error("[link] sync request failed:", reason); return reply(500, { error: (reason as Error).message }); }
		}
		if (options.claude && route === "POST /claude") return options.claude.answer(await readJson(request, SYNC_LIMIT), response);
		if (route !== "GET /hello") return reply(404, { error: "Unknown request." });
		const now = Date.now();
		// Often enough for "last seen", without a disk write per check.
		if (now - saved.tablet.seenAt > 60_000) await change(latest => latest.tablet ? { ...latest, tablet: { ...latest.tablet, seenAt: now } } : latest);
		reply(200, { pc: os.hostname(), version, claude: options.claude?.offered() });
	}

	async function listen(): Promise<void> {
		if (server) return;
		error = undefined;
		const next = https.createServer({ ...LINK_TLS, pskCallback, handshakeTimeout: 10_000, requestTimeout: 120_000 }, (request, response) => {
			answer(request, response).catch((reason: unknown) => {
				console.error("[link] request failed:", reason);
				if (!response.headersSent) response.writeHead(500);
				response.end();
			});
		});
		next.maxConnections = 20;
		// One request per connection, so removing a tablet takes effect at once.
		next.maxRequestsPerSocket = 1;
		try {
			await new Promise<void>((resolve, reject) => { next.once("error", reject); next.listen(port, "0.0.0.0", () => { next.off("error", reject); resolve(); }); });
			next.on("error", reason => { console.error("[link]", reason); });
			server = next;
		} catch (reason) {
			console.error("[link] could not open the port:", reason);
			error = (reason as NodeJS.ErrnoException).code === "EADDRINUSE" ? `Another program is using port ${port}. Close it, then turn this off and on.` : "The connection could not be opened.";
		}
	}
	async function close(): Promise<void> {
		const old = server;
		server = undefined;
		code = undefined;
		if (!old) return;
		old.closeAllConnections();
		await new Promise(resolve => { old.close(resolve); });
	}
	async function newCode(): Promise<void> {
		const text = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
		const key = (await pairingKey(text)).toString("hex");
		code = { text, key, expiresAt: Date.now() + codeMs, tries: CODE_TRIES };
	}

	const ready = (async () => {
		try {
			const text = await storage.read();
			if (text) saved = JSON.parse(text) as Saved;
		} catch (reason) {
			console.error("[link] could not read the saved tablet:", reason);
			error = "The saved tablet could not be read. Pair it again.";
		}
		storage.resident(saved.on && !!saved.tablet);
		if (saved.on) await listen();
	})();

	return {
		/** For tests: the port the system chose. */
		port: () => (server?.address() as { port: number } | null)?.port,
		async state(): Promise<LinkHostState> {
			await ready;
			const live = server && liveCode();
			return {
				role: "pc", available: true, on: saved.on, error, addresses: lanAddresses(),
				code: live && { text: `${live.text.slice(0, 5)}-${live.text.slice(5)}`, expiresAt: live.expiresAt },
				tablet: saved.tablet && { name: saved.tablet.name, seenAt: saved.tablet.seenAt },
			};
		},
		async turn(on: boolean): Promise<void> {
			await ready;
			await change(now => ({ ...now, on }));
			if (!on) { await close(); error = undefined; return; }
			await listen();
			if (server && !saved.tablet) await newCode();
		},
		async newCode(): Promise<void> { await ready; if (server) await newCode(); },
		async remove(): Promise<void> { await ready; await change(now => ({ on: now.on })); server?.closeAllConnections(); },
		close,
	};
}
export type LinkHost = ReturnType<typeof createLinkHost>;

/** The desktop shell answers over the server's private channel; see electron/tablet-link.cjs. */
const CHANNEL = "lh:tablet-link";
function shellStorage(): LinkStorage {
	const call = (op: string, value?: unknown) => new Promise<string | null>((resolve, reject) => {
		const id = randomUUID();
		const done = (finish: () => void) => { clearTimeout(timer); process.off("message", listener); finish(); };
		const listener = (raw: unknown) => {
			const message = raw as { channel?: string; id?: string; ok?: boolean; value?: string | null; error?: string } | null;
			if (message?.channel !== CHANNEL || message.id !== id) return;
			done(() => { if (message.ok) resolve(message.value ?? null); else reject(new Error(message.error)); });
		};
		const timer = setTimeout(() => { done(() => { reject(new Error("The desktop app did not answer.")); }); }, 10_000);
		process.on("message", listener);
		process.send!({ channel: CHANNEL, id, op, value });
	});
	return {
		read: () => call("read"),
		write: async text => { await call("write", text); },
		resident: value => { call("resident", value).catch((reason: unknown) => { console.error("[link]", reason); }); },
	};
}

/** Global: the start hook and the routes are separate bundles of one process. Undefined outside the desktop app. */
export function linkHost(): LinkHost | undefined {
	const held = globalThis as typeof globalThis & { __lhLinkHost?: LinkHost };
	if (process.env.LH_DESKTOP_SERVER !== "1" || process.env.LH_ANDROID === "1" || !process.send) return undefined;
	return held.__lhLinkHost ??= createLinkHost({ storage: shellStorage(), version: process.env.LH_VERSION!,
		sync: async (route, body) => (await import("./sync/service.ts")).answerSync(route, body),
		claude: { offered: claudeCodeAvailable, answer: async (body, response) => (await import("./link-claude.ts")).answerClaude(body, response) } });
}
