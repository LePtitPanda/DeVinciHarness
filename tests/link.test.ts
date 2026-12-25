/** The PC–tablet link over a real encrypted connection on this machine. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import https from "node:https";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { createLinkHost, lanAddresses, type LinkHost } from "../src/server/link-host.ts";
import { LINK_TLS, normalizeCode, pairingKey } from "../src/server/link.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-link-"));
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
const { forgetPc, linkTabletState, pairWithPc, parseAddress } = await import("../src/server/link-tablet.ts");
after(() => fs.rmSync(root, { recursive: true, force: true }));

const hosts: LinkHost[] = [];
function host(saved: { text: string | null } = { text: null }, codeMs?: number) {
	const resident: boolean[] = [];
	const made = createLinkHost({ port: 0, version: "0.6.5", codeMs, storage: { read: async () => saved.text, write: async text => { saved.text = text; }, resident: value => { resident.push(value); } } });
	hosts.push(made);
	return { host: made, saved, resident, address: () => `127.0.0.1:${made.port()}`, code: async () => (await made.state()).code!.text };
}
afterEach(async () => { forgetPc(); await Promise.all(hosts.splice(0).map(item => item.close())); });

/** One raw request, as an attacker or an old tablet would send it. */
function raw(address: string, identity: string, psk: Buffer, route = "/hello", method = "GET", body?: string): Promise<number | string> {
	const [hostname, port] = address.split(":");
	return new Promise(resolve => {
		const options = { ...LINK_TLS, host: hostname, port, method, path: route, agent: false, pskCallback: () => ({ psk, identity }), checkServerIdentity: () => undefined };
		https.request(options as https.RequestOptions, response => { response.resume(); resolve(response.statusCode!); }).on("error", (error: NodeJS.ErrnoException) => { resolve(error.code ?? "error"); }).end(body);
	});
}

describe("pairing", () => {
	it("is closed until turned on, then pairs with the code and stays connected after a restart", async () => {
		const pc = host();
		assert.equal((await pc.host.state()).on, false);
		assert.equal(pc.host.port(), undefined, "no port is open by default");
		await pc.host.turn(true);
		const code = await pc.code();
		await pairWithPc(pc.address(), code.toLowerCase().replace("-", " "), "My tablet");
		assert.equal((await linkTabletState()).status, "connected");
		const state = await pc.host.state();
		assert.equal(state.tablet?.name, "My tablet");
		assert.equal(state.code, undefined);
		assert.equal(pc.resident.at(-1), true);
		assert.doesNotMatch(JSON.stringify(state), /"key"/, "the page never sees the key");

		await pc.host.close();
		const again = host(pc.saved);
		await again.host.state();
		const key = Buffer.from((JSON.parse(pc.saved.text!) as { tablet: { key: string } }).tablet.key, "hex");
		assert.equal(await raw(again.address(), "tablet", key), 200);
		assert.equal(await raw(again.address(), "tablet", key, "/api/keys"), 404, "the app itself is not reachable here");
	});
	it("refuses a wrong code, and any code after five tries", async () => {
		const pc = host();
		await pc.host.turn(true);
		const code = await pc.code();
		for (let i = 0; i < 5; i++) await assert.rejects(pairWithPc(pc.address(), "AAAAAAAAAA", "x"), /refused this code/);
		assert.equal((await pc.host.state()).code, undefined);
		await assert.rejects(pairWithPc(pc.address(), code, "x"), /refused this code/);
		assert.equal((await pc.host.state()).tablet, undefined);
	});
	it("refuses an expired code and a code used before", async () => {
		const short = host({ text: null }, 500);
		await short.host.turn(true);
		const expired = await short.code();
		await new Promise(resolve => { setTimeout(resolve, 600); });
		assert.equal((await short.host.state()).code, undefined);
		await assert.rejects(pairWithPc(short.address(), expired, "x"), /refused this code/);

		const pc = host();
		await pc.host.turn(true);
		const code = await pc.code(), psk = await pairingKey(normalizeCode(code)!);
		assert.deepEqual((await Promise.all([1, 2].map(() => raw(pc.address(), "pair", psk, "/pair", "POST", "{}")))).filter(answer => answer === 200), [200]);
		await assert.rejects(pairWithPc(pc.address(), code, "x"), /refused this code/);
	});
	it("a code opens nothing but pairing", async () => {
		const pc = host();
		await pc.host.turn(true);
		assert.equal(await raw(pc.address(), "pair", await pairingKey(normalizeCode(await pc.code())!)), 403);
	});
});

describe("ending it", () => {
	it("a removed tablet is told so, and a check at the same moment does not bring it back", async () => {
		const pc = host();
		await pc.host.turn(true);
		await pairWithPc(pc.address(), await pc.code(), "x");
		const saved = JSON.parse(pc.saved.text!) as { tablet: { seenAt: number } };
		saved.tablet.seenAt = 0; // So the check writes "last seen".
		await pc.host.close();
		const again = host({ text: JSON.stringify(saved) });
		await again.host.state();
		const key = Buffer.from((saved.tablet as unknown as { key: string }).key, "hex");
		await Promise.all([raw(again.address(), "tablet", key), again.host.remove()]);
		assert.equal((await again.host.state()).tablet, undefined);
		assert.equal(await raw(again.address(), "tablet", key), "EPROTO");
		assert.equal(again.resident.at(-1), false);
	});
	it("a second tablet replaces the first, and off means unreachable", async () => {
		const pc = host();
		await pc.host.turn(true);
		await pairWithPc(pc.address(), await pc.code(), "first");
		const first = Buffer.from((JSON.parse(pc.saved.text!) as { tablet: { key: string } }).tablet.key, "hex");
		await pc.host.newCode();
		await pairWithPc(pc.address(), await pc.code(), "second");
		assert.equal((await pc.host.state()).tablet?.name, "second");
		assert.equal(await raw(pc.address(), "tablet", first), "EPROTO");
		await pc.host.turn(false);
		assert.equal((await linkTabletState()).status, "unreachable");
		assert.equal((await pc.host.state()).tablet?.name, "second", "turning it off keeps the pairing");
	});
});

it("reads what people type and lists only real networks", async () => {
	assert.equal(normalizeCode("abcde-fghjk"), "ABCDEFGHJK");
	assert.equal(normalizeCode("ABCDE-FGHJ0"), null);
	assert.deepEqual(parseAddress(" 192.168.1.20 "), { host: "192.168.1.20", port: 47620 });
	for (const bad of ["", "300.1.1.1", "example.com", "http://192.168.1.20", "192.168.1.20:99999"]) assert.equal(parseAddress(bad), null, bad);
	await assert.rejects(pairWithPc("127.0.0.1:9", "ABCDEFGHJK", "x"), /did not answer/);
	const entry = (address: string, internal = false, mac = "f4:3b:d8:00:00:01") => [{ address, internal, mac, family: "IPv4" }] as unknown as os.NetworkInterfaceInfo[];
	assert.deepEqual(lanAddresses({ "Wi-Fi": entry("192.168.1.20"), "vEthernet (WSL)": entry("172.20.0.1"), "Ethernet 2": entry("192.168.56.1", false, "0a:00:27:00:00:14"), lo: entry("127.0.0.1", true), Ethernet: entry("169.254.3.3") }), ["192.168.1.20"]);
});

it("the desktop shell encrypts the key and shows the icon only while a tablet is paired", () => {
	const { createTabletLink } = createRequire(import.meta.url)("../electron/tablet-link.cjs");
	let icons = 0;
	class Tray { constructor() { icons++; } setToolTip() {} setContextMenu() {} on() {} destroy() { icons--; } }
	const electron = { Tray, app: { quit() {} }, Menu: { buildFromTemplate: () => ({}) }, safeStorage: {
		isEncryptionAvailable: () => true, encryptString: (text: string) => Buffer.from(text).reverse(), decryptString: (bytes: Buffer) => Buffer.from(bytes).reverse().toString(),
	} };
	const link = createTabletLink({ directory: root, electron, icon: {}, name: "App", open() {} });
	const replies: { ok: boolean; value?: unknown }[] = [];
	const child = Object.assign(new EventEmitter(), { connected: true, send: (packet: { ok: boolean }) => { replies.push(packet); } });
	link.attach(child);
	const ask = (op: string, value?: unknown) => { child.emit("message", { channel: "lh:tablet-link", id: "1", op, value }); return replies.at(-1)!; };
	assert.equal(ask("read").value, null);
	ask("write", "secret key");
	assert.doesNotMatch(fs.readFileSync(path.join(root, "tablet-link.bin"), "utf8"), /secret key/);
	assert.equal(ask("read").value, "secret key");
	ask("resident", true); ask("resident", true);
	assert.deepEqual([icons, link.resident()], [1, true]);
	ask("resident", false);
	assert.deepEqual([icons, link.resident()], [0, false]);
	const before = replies.length;
	ask("constructor");
	assert.equal(replies.length, before, "only the known operations answer");
});
