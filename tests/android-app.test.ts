import assert from "node:assert/strict";
import { createHash, X509Certificate } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { androidUpdateState, checkAndroidUpdate, installAndroidUpdate, pickUpdate } from "../src/server/android-app.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-android-app-"));
process.env.TMPDIR = root;
after(() => fs.rmSync(root, { recursive: true, force: true }));

const apk = Buffer.from("a new version"), digest = `sha256:${createHash("sha256").update(apk).digest("hex")}`;
const release = (version: string, more: object = {}, asset: object = {}) => ({ draft: false, prerelease: false, ...more, assets: [
	{ name: `DeVinciHarness-${version}-x64-setup.exe`, digest, size: 1, browser_download_url: "https://github.com/x" },
	{ name: `DeVinciHarness-${version}-android.apk`, digest, size: apk.length, browser_download_url: `https://github.com/LePtitPanda/DeVinciHarness/releases/download/v${version}/DeVinciHarness-${version}-android.apk`, ...asset },
] });

describe("choosing an update", () => {
	it("takes the newest public Android file, pre-releases included", () => {
		assert.equal(pickUpdate([release("0.9.9"), release("0.10.2", { prerelease: true }), release("0.11.0", { draft: true })], "0.6.5")?.version, "0.10.2");
	});
	it("ignores the same or an older version, computer-only releases, other places and files without a checksum", () => {
		assert.equal(pickUpdate([release("0.6.5"), release("0.6.4")], "0.6.5"), null);
		assert.equal(pickUpdate([{ draft: false, assets: release("0.7.0").assets.slice(0, 1) }], "0.6.5"), null);
		assert.equal(pickUpdate([release("0.7.0", {}, { browser_download_url: "https://evil.example/a.apk" })], "0.6.5"), null);
		assert.equal(pickUpdate([release("0.7.0", {}, { digest: null })], "0.6.5"), null);
		assert.equal(pickUpdate({ message: "rate limited" }, "0.6.5"), null);
	});
});

describe("installing an update", () => {
	const realFetch = globalThis.fetch, shell = Symbol.for("lh.android"), scope = globalThis as unknown as Record<symbol, unknown>;
	afterEach(() => { globalThis.fetch = realFetch; delete scope[shell]; });
	it("downloads once, checks it, and hands the file to Android", async () => {
		const asked: string[] = [], installed: string[] = [];
		globalThis.fetch = (async (url: string) => { asked.push(url); return url.includes("api.github.com") ? Response.json([release("0.7.0")]) : new Response(apk); }) as typeof fetch;
		scope[shell] = { call: async (op: string, args: { path: string }) => { assert.equal(op, "install"); installed.push(fs.readFileSync(args.path, "utf8")); return false; } };
		assert.deepEqual(await checkAndroidUpdate("0.6.5"), { status: "available", version: "0.7.0" });
		assert.deepEqual(await installAndroidUpdate(), { status: "available", version: "0.7.0" });
		await installAndroidUpdate();
		assert.deepEqual(installed, ["a new version", "a new version"]);
		assert.equal(asked.length, 2, "the second try reuses the download");
	});
	it("never offers a damaged download to Android", async () => {
		fs.rmSync(path.join(root, "update.apk"), { force: true });
		globalThis.fetch = (async () => new Response("a bad version")) as typeof fetch;
		scope[shell] = { call: async () => assert.fail("installed") };
		assert.equal((await installAndroidUpdate()).status, "error");
		assert.equal(fs.existsSync(path.join(root, "update.apk")), false);
		assert.equal(androidUpdateState().status, "error");
	});
});

it("the key script makes one key, keeps it, and explains the manual way without gh", { skip: spawnSync("openssl", ["version"]).status !== 0 }, () => {
	const home = path.join(root, "home");
	fs.mkdirSync(home);
	const run = () => spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../scripts/create-android-key.mjs")], { encoding: "utf8", env: { NODE_ENV: "test", HOME: home, USERPROFILE: home, PATH: "" } });
	const first = run();
	assert.equal(first.status, 0, first.stderr);
	assert.match(first.stdout, /add the two secrets by hand/);
	const folder = path.join(home, "DeVinciHarness Android key"), file = path.join(folder, "devinciharness-android.p12"), before = fs.readFileSync(file);
	const pem = spawnSync("openssl", ["pkcs12", "-in", file, "-nokeys", "-passin", `file:${path.join(folder, "password.txt")}`], { encoding: "utf8" });
	const certificate = new X509Certificate(pem.stdout);
	assert.ok(certificate.verify(certificate.publicKey) && new Date(certificate.validTo).getFullYear() > 2060);
	assert.match(run().stdout, /already have/);
	assert.deepEqual(fs.readFileSync(file), before);
	assert.ok(fs.readFileSync(path.join(folder, "secrets to paste.txt"), "utf8").includes(before.toString("base64")));
});
