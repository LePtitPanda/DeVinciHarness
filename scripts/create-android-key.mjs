/**
 * create-android-key.mjs — run once, on your own computer:
 *   node scripts/create-android-key.mjs
 *
 * Android only updates an app when the new version is signed with the same key.
 * This makes that key, gives it to the GitHub workflow that builds the app
 * (as two repository secrets), and keeps your copy outside the repository.
 * Run again later, it sends the same key again; it never makes a second one.
 */
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import forge from "node-forge";

const REPOSITORY = "LePtitPanda/DeVinciHarness";
const folder = path.join(os.homedir(), "DeVinciHarness Android key");
const keyFile = path.join(folder, "devinciharness-android.p12");
const passwordFile = path.join(folder, "password.txt");

function create() {
	const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 4096, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs1", format: "pem" } });
	const key = forge.pki.privateKeyFromPem(privateKey);
	const certificate = forge.pki.createCertificate();
	certificate.publicKey = forge.pki.publicKeyFromPem(publicKey);
	certificate.serialNumber = `01${randomBytes(15).toString("hex")}`;
	certificate.validity.notBefore = new Date();
	certificate.validity.notAfter = new Date();
	certificate.validity.notAfter.setFullYear(certificate.validity.notBefore.getFullYear() + 50);
	const name = [{ name: "commonName", value: "DeVinciHarness" }];
	certificate.setSubject(name);
	certificate.setIssuer(name);
	certificate.sign(key, forge.md.sha256.create());
	const password = randomBytes(24).toString("hex");
	const store = forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(key, [certificate], password, { friendlyName: "app", algorithm: "aes256" })).getBytes();
	fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
	fs.writeFileSync(passwordFile, password, { mode: 0o600, flag: "wx" });
	fs.writeFileSync(keyFile, Buffer.from(store, "binary"), { mode: 0o600, flag: "wx" });
}

if (fs.existsSync(keyFile) && fs.existsSync(passwordFile)) console.log("Using the key you already have.");
else create();

const secrets = {
	ANDROID_KEY: fs.readFileSync(keyFile).toString("base64"),
	ANDROID_KEY_PASSWORD: fs.readFileSync(passwordFile, "utf8").trim(),
};
const sent = Object.entries(secrets).every(([name, value]) => spawnSync("gh", ["secret", "set", name, "--repo", REPOSITORY], { input: value, stdio: ["pipe", "ignore", "inherit"] }).status === 0);
if (sent) console.log("The key is stored in the repository's secrets.");
else {
	const values = path.join(folder, "secrets to paste.txt");
	fs.writeFileSync(values, Object.entries(secrets).map(([name, value]) => `${name}\n${value}\n`).join("\n"), { mode: 0o600 });
	console.log(`GitHub's "gh" program is missing or not signed in, so add the two secrets by hand:
  1. Open https://github.com/${REPOSITORY}/settings/secrets/actions
  2. "New repository secret", twice, with the names and values in:
     ${values}
  3. Delete that file.`);
}
console.log(`\nYour copy is in: ${folder}
Keep it somewhere safe too, such as a USB stick. Without it, a new version could never update the app already on your tablet. Never share it.`);
