/** The tablet's end of the link: pairs once with a code, then calls the PC with the key it was given. */
import * as fs from "node:fs";
import type { IncomingMessage } from "node:http";
import * as https from "node:https";
import { isIPv4 } from "node:net";
import * as path from "node:path";
import type { ConnectionOptions } from "node:tls";
import { AUTH_FILE } from "../../config.ts";
import { seal, unseal } from "../../electron/sealed.cjs";
import type { LinkTabletState } from "../core/contracts/link.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { LINK_PORT, LINK_TLS, normalizeCode, PAIRED, PAIRING, pairingKey } from "./link.ts";

const CONNECT_MS = 6000;
const FILE = path.join(/* turbopackIgnore: true */ path.dirname(AUTH_FILE), "pc-link.json");
interface Saved { address: string; key: string; pc: string; /** The PC's last word on whether it offers Claude. */ claude?: boolean }

/** The PC answered, but not to this key; or it said why not. */
export class LinkRefused extends Error {}

function saved(): Saved | null {
	try { return JSON.parse(unseal(fs.readFileSync(/* turbopackIgnore: true */ FILE, "utf8"))) as Saved; }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("[link] could not read the saved PC:", error);
		return null;
	}
}

const store = (link: Saved): void => { writeFileAtomicSync(FILE, seal(JSON.stringify(link)), { mode: 0o600 }); };

/** "192.168.1.20", or with a port. Null when it is neither. */
export function parseAddress(text: string): { host: string; port: number } | null {
	const [, host, port] = /^([\d.]+)(?::(\d{1,5}))?$/.exec(text.trim()) ?? [];
	if (!host || !isIPv4(host) || Number(port ?? LINK_PORT) > 65535) return null;
	return { host, port: Number(port ?? LINK_PORT) };
}

function open(address: string, identity: string, psk: Buffer, method: string, route: string, body: object | undefined, signal: AbortSignal): Promise<IncomingMessage> {
	const target = parseAddress(address);
	if (!target) return Promise.reject(new Error("Not an address."));
	return new Promise((resolve, reject) => {
		const options: https.RequestOptions & ConnectionOptions = {
			...LINK_TLS, ...target, method, path: route, agent: false, signal,
			pskCallback: () => ({ psk, identity }),
			checkServerIdentity: () => undefined, // Nothing to check: only the PC holds the same key.
		};
		const request = https.request(options, resolve);
		// A PC that is off does not answer at all; without this Android waits minutes.
		const connecting = setTimeout(() => { request.destroy(Object.assign(new Error("The PC did not answer."), { code: "ETIMEDOUT" })); }, CONNECT_MS);
		request.on("socket", socket => { socket.once("secureConnect", () => { clearTimeout(connecting); }); }).on("close", () => { clearTimeout(connecting); });
		request.on("error", (error: NodeJS.ErrnoException) => { reject(error.code === "EPROTO" || error.code?.startsWith("ERR_SSL") ? new LinkRefused() : error); });
		request.end(body && JSON.stringify(body));
	});
}

async function call(address: string, identity: string, psk: Buffer, method: string, route: string, body?: object, patience = CONNECT_MS): Promise<Record<string, unknown>> {
	const response = await open(address, identity, psk, method, route, body, AbortSignal.timeout(patience));
	let text = "";
	for await (const chunk of response.setEncoding("utf8") as AsyncIterable<string>) text += chunk;
	if (response.statusCode === 403) throw new LinkRefused();
	if (response.statusCode !== 200) throw new Error(`The PC answered ${response.statusCode}.`);
	return JSON.parse(text) as Record<string, unknown>;
}

/** Whether a PC is paired, without asking it. */
export const pairedPc = (): boolean => saved() !== null;

/** Calls the paired PC. Long enough for a big file over slow Wi-Fi. */
export async function callPc(route: string, body: object): Promise<Record<string, unknown>> {
	const link = saved();
	if (!link) throw new Error("No PC is paired.");
	return call(link.address, PAIRED, Buffer.from(link.key, "hex"), "POST", route, body, 120_000);
}

/** An answer that arrives bit by bit. */
export async function openPc(route: string, body: object, signal: AbortSignal): Promise<IncomingMessage> {
	const link = saved();
	if (!link) throw new LinkRefused();
	const response = await open(link.address, PAIRED, Buffer.from(link.key, "hex"), "POST", route, body, signal);
	if (response.statusCode === 200) return response;
	let text = "";
	for await (const chunk of response.setEncoding("utf8") as AsyncIterable<string>) text += chunk;
	if (response.statusCode === 409) throw new LinkRefused((JSON.parse(text) as { error: string }).error);
	throw response.statusCode === 403 ? new LinkRefused() : new Error(`The PC answered ${response.statusCode}.`);
}

/** Whether Claude can be chosen here. It stays so while the PC is off: the lesson then says why it cannot answer. */
export const pcOffersClaude = (): boolean => saved()?.claude === true;

export async function linkTabletState(): Promise<LinkTabletState> {
	const link = saved();
	if (!link) return { role: "tablet", status: "unpaired" };
	const pc = { name: link.pc, address: link.address };
	try {
		const claude = (await call(link.address, PAIRED, Buffer.from(link.key, "hex"), "GET", "/hello")).claude === true;
		if (claude !== (link.claude === true) && saved()?.key === link.key) store({ ...link, claude });
		return { role: "tablet", pc, status: "connected", claude };
	} catch (error) { return { role: "tablet", pc, status: error instanceof LinkRefused ? "refused" : "unreachable", claude: link.claude === true }; }
}

/** Throws a message meant for the learner. */
export async function pairWithPc(address: string, typed: string, name: string): Promise<void> {
	if (!parseAddress(address)) throw new Error("Type the address the way your PC shows it, for example 192.168.1.20.");
	const code = normalizeCode(typed);
	if (!code) throw new Error("The code has 10 letters and digits. Check what your PC shows.");
	let answer: Record<string, unknown>;
	try { answer = await call(address, PAIRING, await pairingKey(code), "POST", "/pair", { name }); }
	catch (error) {
		if (error instanceof LinkRefused) throw new Error("The PC refused this code. It may be mistyped or expired: ask your PC for a new one.");
		console.error("[link] pairing failed:", error);
		throw new Error("Your PC did not answer. Check the address, that both are on the same Wi-Fi, and that the Windows firewall allows DeVinciHarness on that network.");
	}
	if (typeof answer.key !== "string" || !/^[0-9a-f]{64}$/.test(answer.key)) throw new Error("Your PC sent an answer this app does not understand. Update both apps.");
	store({ address: address.trim(), key: answer.key, pc: String(answer.pc), claude: answer.claude === true });
}

export function forgetPc(): void { fs.rmSync(/* turbopackIgnore: true */ FILE, { force: true }); }
