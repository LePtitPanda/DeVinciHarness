/**
 * Starts the server inside the Android app. Server.java writes one JSON object
 * per line to our input: first the key for private files, then answers. We
 * write "[lh-android] call {id, op, args}" to ask it for what only an app can
 * do (open the browser, a sign-in window). When the app goes, so do we.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import devinci from "./electron/devinci.cjs";
import sealed from "./electron/sealed.cjs";

/** Read before anything else runs: the server opens the private files while it loads. */
function firstLine() {
	const bytes = [], one = Buffer.alloc(1);
	while (fs.readSync(0, one, 0, 1, null) === 1 && one[0] !== 10) bytes.push(one[0]);
	return JSON.parse(Buffer.from(bytes).toString("utf8"));
}

const { key, fresh } = firstLine();
globalThis[sealed.KEY] = Buffer.from(key, "hex");
const home = path.dirname(process.env.LH_AUTH_FILE);
// Android lost the old key (for example its secure storage was reset): what it locked can never be opened again.
if (fresh) for (const name of fs.readdirSync(home)) {
	const file = path.join(home, name);
	if (name.endsWith(".json") && fs.readFileSync(file, "utf8").startsWith(sealed.PREFIX)) fs.rmSync(file);
}

const waiting = new Map();
createInterface({ input: process.stdin }).on("line", line => {
	const { id, value, error } = JSON.parse(line);
	const call = waiting.get(id);
	waiting.delete(id);
	if (error) call?.reject(new Error(error)); else call?.resolve(value);
}).on("close", () => process.exit(0));

function call(op, args = {}) {
	return new Promise((resolve, reject) => {
		const id = randomUUID();
		waiting.set(id, { resolve, reject });
		process.stdout.write(`[lh-android] call ${JSON.stringify({ id, op, args })}\n`);
	});
}

globalThis[Symbol.for("lh.android")] = {
	call,
	devinci: devinci.createOperations(androidDevinci(home, args => call("sign-in", args))),
};
await import("./server.js");

/** The school sign-ins: the shell shows the school's page, everything it returns is kept sealed here. */
function androidDevinci(directory, signIn) {
	const secret = name => {
		const file = path.join(directory, name);
		return {
			read: () => { try { return JSON.parse(sealed.unseal(fs.readFileSync(file, "utf8"))).value; } catch { return null; } },
			write: value => fs.writeFileSync(file, sealed.seal(JSON.stringify({ value })), { mode: 0o600 }),
			remove: () => fs.rmSync(file, { force: true }),
		};
	};
	const token = secret("devinci-moodle.json"), leo = secret("devinci-leodata.json");
	return {
		readToken: token.read,
		writeToken: token.write,
		clear: async () => { token.remove(); leo.remove(); },
		openLogin: () => devinci.moodleLogin(url => signIn({ url, until: devinci.SCHEME }).then(result => result.url)),
		leoLogin: async () => {
			const { cookie } = await signIn({ url: `${devinci.LEO_SITE}/`, poll: devinci.LEO_ROOT });
			leo.write(cookie);
			return true;
		},
		leoFetch: async url => {
			const cookies = new Map((leo.read() ?? "").split("; ").filter(Boolean).map(pair => [pair.slice(0, pair.indexOf("=")), pair]));
			if (!cookies.size) return new Response(null, { status: 401 });
			const response = await fetch(url, { headers: { cookie: [...cookies.values()].join("; ") } });
			const renewed = response.headers.getSetCookie().map(line => line.split(";")[0]);
			for (const pair of renewed) cookies.set(pair.slice(0, pair.indexOf("=")), pair);
			if (renewed.length && response.ok) leo.write([...cookies.values()].join("; "));
			return response;
		},
	};
}
