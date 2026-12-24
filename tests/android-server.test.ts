import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { after, afterEach, describe, it } from "node:test";
import { KEY, PREFIX, seal, unseal } from "../electron/sealed.cjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-android-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const holder = globalThis as unknown as Record<symbol, unknown>;
const key = Buffer.alloc(32, 7);

describe("sealed files", () => {
	afterEach(() => { delete holder[KEY]; });
	it("pass through untouched without a key", () => {
		assert.equal(seal("{}"), "{}");
		assert.equal(unseal("{}"), "{}");
	});
	it("hide the text, open again, and refuse another key or a changed file", () => {
		holder[KEY] = key;
		const text = JSON.stringify({ OPENAI_API_KEY: "sk-é" }), sealed = seal(text);
		assert.ok(sealed.startsWith(PREFIX) && !Buffer.from(sealed.slice(PREFIX.length), "base64").includes("OPENAI"));
		assert.equal(unseal(`${sealed}\n`), text);
		assert.equal(unseal("{}"), "{}", "a file from before is still read");
		assert.throws(() => unseal(PREFIX + Buffer.from(sealed.slice(PREFIX.length), "base64").fill(0, 30, 31).toString("base64")));
		holder[KEY] = Buffer.alloc(32, 8);
		assert.throws(() => unseal(sealed));
	});
});

/** The payload as build-android.mjs lays it out, with a small server.js that runs one operation. */
function start(home: string, first: object, body: string) {
	const app = fs.mkdtempSync(path.join(root, "app-"));
	fs.mkdirSync(path.join(app, "electron"));
	for (const [from, to] of [["android/server.mjs", "android.mjs"], ["electron/devinci.cjs", "electron/devinci.cjs"], ["electron/sealed.cjs", "electron/sealed.cjs"]]) fs.copyFileSync(path.join(ROOT, from!), path.join(app, to!));
	fs.writeFileSync(path.join(app, "package.json"), '{"type":"module"}');
	fs.writeFileSync(path.join(app, "server.js"), `const shell = globalThis[Symbol.for("lh.android")];\ntry { console.log("OUT " + JSON.stringify(await (async () => { ${body} })())); } catch (e) { console.log("OUT " + JSON.stringify({ error: e.message })); }`);
	const child = spawn(process.execPath, ["android.mjs"], { cwd: app, env: { ...process.env, LH_AUTH_FILE: path.join(home, "auth.json") }, stdio: ["pipe", "pipe", "inherit"] });
	child.stdin.write(`${JSON.stringify(first)}\n`);
	return child;
}
async function run(home: string, first: object, body: string, answer: (call: { op: string; args: Record<string, string> }) => object = () => ({ error: "unexpected" })) {
	const child = start(home, first, body);
	const exit = new Promise(resolve => child.once("exit", resolve));
	let out: unknown;
	for await (const line of createInterface({ input: child.stdout })) {
		if (line.startsWith("[lh-android] call ")) { const call = JSON.parse(line.slice(18)); child.stdin.write(`${JSON.stringify({ id: call.id, ...answer(call) })}\n`); }
		if (line.startsWith("OUT ")) { out = JSON.parse(line.slice(4)); child.stdin.end(); } // the app is gone
	}
	assert.equal(await exit, 0, "it stops with the app");
	return out;
}
const first = { key: key.toString("hex"), fresh: false };

describe("android start script", () => {
	it("signs in to Moodle through the app's window and keeps the token sealed", async () => {
		const home = fs.mkdtempSync(path.join(root, "home-")), token = "a1".repeat(16);
		const answer = (forged: boolean) => ({ args }: { args: Record<string, string> }) => {
			const passport = new URL(args.url!).searchParams.get("passport");
			const signature = createHash("md5").update(`https://learning.devinci.fr${forged ? "x" : passport}`).digest("hex");
			return { value: { url: `${args.until}token=${Buffer.from(`${signature}:::${token}`).toString("base64")}` } };
		};
		assert.match(JSON.stringify(await run(home, first, "return shell.devinci.login();", answer(true))), /could not be verified/);
		assert.deepEqual(await run(home, first, "return shell.devinci.login();", answer(false)), { token });
		assert.ok(!fs.readFileSync(path.join(home, "devinci-moodle.json"), "utf8").includes(token));
		assert.deepEqual(await run(home, first, "return shell.devinci.token();"), { token });
		assert.deepEqual(await run(home, first, "await shell.devinci.logout(); return shell.devinci.token();"), { token: null });
	});

	it("uses and renews the LeoData session, sealed", async () => {
		const home = fs.mkdtempSync(path.join(root, "home-")), seen: (string | undefined)[] = [];
		const site = http.createServer((request, reply) => { seen.push(request.headers.cookie); reply.setHeader("set-cookie", "sid=two; Path=/; HttpOnly"); reply.end("{}"); });
		await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
		try {
			const here = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
			const out = await run(home, first, `const real = fetch; globalThis.fetch = (url, init) => real(url.replace("https://leolearning.fr", "${here}"), init);
				const before = await shell.devinci["leo-status"](); const login = await shell.devinci["leo-login"]();
				return [before, login, await shell.devinci["leo-status"](), await shell.devinci["leo-status"]()];`, () => ({ value: { cookie: "sid=one; lang=fr=x" } }));
			assert.deepEqual(out, [{ connected: false }, { connected: true }, { connected: true }, { connected: true }]);
			assert.deepEqual(seen, ["sid=one; lang=fr=x", "sid=two; lang=fr=x"]);
			assert.ok(fs.readFileSync(path.join(home, "devinci-leodata.json"), "utf8").startsWith(PREFIX));
		} finally { site.close(); }
	});

	it("forgets what an old key locked, and nothing else", async () => {
		const home = fs.mkdtempSync(path.join(root, "home-"));
		fs.writeFileSync(path.join(home, "auth.json"), `${PREFIX}AAAA`);
		fs.writeFileSync(path.join(home, "other.json"), "{}");
		await run(home, { ...first, fresh: true }, "return 1;");
		assert.deepEqual(fs.readdirSync(home), ["other.json"]);
	});
});
