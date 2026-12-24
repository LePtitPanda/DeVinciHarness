"use strict";
/**
 * Encryption for the small private files (API keys, sign-ins) on Android,
 * where the shell hands the server a key kept by the Android Keystore; see
 * android/server.mjs. Everywhere else no key is set and text passes through
 * unchanged, as does a file written before there was a key.
 */
const { createCipheriv, createDecipheriv, randomBytes } = require("node:crypto");

/** Global, because the bundled server and the start script each load their own copy of this file. */
const KEY = Symbol.for("lh.sealKey");
const PREFIX = "lh-sealed-1:";

function seal(text) {
	const key = globalThis[KEY];
	if (!key) return text;
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
	return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

/** Throws when the text was sealed with another key or changed since. */
function unseal(text) {
	if (!text.startsWith(PREFIX)) return text;
	const key = globalThis[KEY];
	if (!key) throw new Error("No key to open this file.");
	const bytes = Buffer.from(text.slice(PREFIX.length), "base64");
	const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12), { authTagLength: 16 });
	decipher.setAuthTag(bytes.subarray(12, 28));
	return decipher.update(bytes.subarray(28), undefined, "utf8") + decipher.final("utf8");
}

module.exports = { KEY, PREFIX, seal, unseal };
