/**
 * build-android.mjs — stage what the Android project packages.
 *
 * Run after `next build` and build-server.mjs. Produces, under
 * android/app/build/staged/:
 *   jniLibs/arm64-v8a/  Node itself (libnode.so) and its shared libraries.
 *                       Android only lets an app execute files the installer
 *                       unpacked from here, and only unpacks lib*.so names.
 *   assets/server.zip   the standalone server with Android natives.
 *   assets/server.id    content hash: the app re-extracts when it changes.
 *
 * Versions and hashes are pinned in android/runtime.json. The Termux
 * repository drops old versions, so a 404 there means: update the pins.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const STANDALONE = path.join(ROOT, ".next", "standalone");
const CACHE = path.join(ROOT, "android", ".cache");
const STAGED = path.join(ROOT, "android", "app", "build", "staged");
const pins = JSON.parse(fs.readFileSync(path.join(ROOT, "android", "runtime.json"), "utf8"));
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8")).packages;

if (!fs.existsSync(path.join(STANDALONE, "core-plugins"))) {
	console.error("[build-android] server payload missing — run `npm run build && node scripts/build-server.mjs` first.");
	process.exit(1);
}

/** Fetch once, verify every time. curl honours the proxy settings of the machine. */
function download(url, algorithm, encoding, expected) {
	const file = path.join(CACHE, path.basename(url).replace(/[^\w.+-]/g, "_"));
	if (!fs.existsSync(file)) {
		fs.mkdirSync(CACHE, { recursive: true });
		execFileSync("curl", ["-fsSL", "--retry", "3", "-o", `${file}.part`, url], { stdio: "inherit" });
		fs.renameSync(`${file}.part`, file);
	}
	const actual = createHash(algorithm).update(fs.readFileSync(file)).digest(encoding);
	if (actual !== expected) {
		fs.rmSync(file);
		throw new Error(`${url}: expected ${algorithm} ${expected}, got ${actual}`);
	}
	return file;
}

/** Same-length edits inside .dynstr, so no offset or page alignment moves. */
function renameLibraries(file) {
	const bytes = fs.readFileSync(file);
	for (const [from, to] of Object.entries(pins.libraries)) {
		if (from === to) continue;
		if (from.length !== to.length) throw new Error(`${from} and ${to} must have the same length`);
		const needle = Buffer.from(`${from}\0`);
		for (let at = bytes.indexOf(needle); at !== -1; at = bytes.indexOf(needle, at + 1)) bytes.write(to, at, "latin1");
	}
	fs.writeFileSync(file, bytes);
}

fs.rmSync(STAGED, { recursive: true, force: true });
const libs = path.join(STAGED, "jniLibs", "arm64-v8a");
const assets = path.join(STAGED, "assets");
const unpacked = path.join(STAGED, "termux");
for (const dir of [libs, assets, unpacked]) fs.mkdirSync(dir, { recursive: true });

for (const pkg of pins.packages) execFileSync("dpkg-deb", ["-x", download(`${pins.repository}/${pkg.file}`, "sha256", "hex", pkg.sha256), unpacked]);
const prefix = path.join(unpacked, "data", "data", "com.termux", "files", "usr");
fs.copyFileSync(path.join(prefix, "bin", "node"), path.join(libs, "libnode.so"));
for (const [from, to] of Object.entries(pins.libraries)) fs.copyFileSync(path.join(prefix, "lib", from), path.join(libs, to));
for (const name of fs.readdirSync(libs)) renameLibraries(path.join(libs, name));

// Every library Node asks for must be one we ship or one Android provides.
const system = new Set(["libc.so", "libm.so", "libdl.so", "liblog.so"]);
for (const name of fs.readdirSync(libs)) {
	const dynamic = execFileSync("readelf", ["-d", path.join(libs, name)], { encoding: "utf8" });
	for (const [, needed] of dynamic.matchAll(/\(NEEDED\).*\[(.+)\]/g)) {
		if (!system.has(needed) && !fs.existsSync(path.join(libs, needed))) throw new Error(`${name} needs ${needed}, which is not packaged`);
	}
}

const server = path.join(STAGED, "server");
fs.cpSync(STANDALONE, server, { recursive: true, verbatimSymlinks: true });
// Natives for the build machine; sharp only serves Next's image optimizer, which the app does not use.
fs.rmSync(path.join(server, "node_modules", "@img"), { recursive: true, force: true });
for (const [scope, prefixName] of [["@napi-rs", "canvas-"], ["@resvg", "resvg-js-"]]) {
	const dir = path.join(server, "node_modules", scope);
	for (const name of fs.readdirSync(dir)) if (name.startsWith(prefixName)) fs.rmSync(path.join(dir, name), { recursive: true });
}
for (const name of pins.nativePackages) {
	const entry = lock[`node_modules/${name}`];
	const [algorithm, digest] = entry.integrity.split(/-(.*)/);
	const target = path.join(server, "node_modules", name);
	fs.mkdirSync(target, { recursive: true });
	execFileSync("tar", ["-xzf", download(entry.resolved, algorithm, "base64", digest), "-C", target, "--strip-components=1"]);
}
for (const [from, to] of [["android/selftest.mjs", "selftest.mjs"], ["android/server.mjs", "android.mjs"], ["electron/devinci.cjs", "electron/devinci.cjs"], ["electron/sealed.cjs", "electron/sealed.cjs"]]) {
	fs.cpSync(path.join(ROOT, from), path.join(server, to));
}

// Zip has no portable symlinks: list them for the app to recreate.
const links = [];
const files = [];
(function walk(dir) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
		const file = path.join(dir, entry.name);
		const relative = path.relative(server, file);
		if (entry.isSymbolicLink()) {
			const real = path.resolve(path.dirname(file), fs.readlinkSync(file));
			// Next writes links into the standalone tree; anything else would dangle on the device.
			const inside = [server, STANDALONE].find((root) => real.startsWith(root + path.sep));
			const target = inside && path.join(server, path.relative(inside, real));
			if (!target || !fs.existsSync(target)) throw new Error(`${relative} links outside the payload: ${real}`);
			links.push([relative, path.relative(path.dirname(file), target)]);
			fs.rmSync(file);
		} else if (entry.isDirectory()) walk(file);
		else files.push(file);
	}
})(server);
fs.writeFileSync(path.join(server, "links.json"), JSON.stringify(links));
const hash = createHash("sha256");
for (const file of [...files, path.join(server, "links.json")]) hash.update(path.relative(server, file)).update("\0").update(fs.readFileSync(file)).update("\0");
execFileSync("zip", ["-q", "-r", "-X", "-6", path.join(assets, "server.zip"), "."], { cwd: server });
fs.writeFileSync(path.join(assets, "server.id"), hash.digest("hex").slice(0, 16));

fs.rmSync(unpacked, { recursive: true });
fs.rmSync(server, { recursive: true });
console.log(`[build-android] ${files.length} server files, ${links.length} links, server.zip ${(fs.statSync(path.join(assets, "server.zip")).size / 1e6).toFixed(0)} MB`);
