"use strict";
/**
 * The shell's part of the tablet link (src/server/link-host.ts): keeps the
 * tablet's key encrypted by the OS, and keeps the app running as an icon near
 * the clock while a tablet is paired, so the tablet can still reach this PC.
 */
const fs = require("node:fs");
const path = require("node:path");

const CHANNEL = "lh:tablet-link";

function createTabletLink({ directory, electron, icon, name, open }) {
	const file = path.join(directory, "tablet-link.bin");
	let tray = null;
	const ops = {
		read: () => fs.existsSync(file) ? electron.safeStorage.decryptString(fs.readFileSync(file)) : null,
		write: (text) => {
			if (!electron.safeStorage.isEncryptionAvailable()) throw new Error("Windows could not encrypt the connection key, so nothing was saved.");
			// Rename, so a crash never leaves half a key.
			fs.writeFileSync(`${file}.tmp`, electron.safeStorage.encryptString(String(text)), { mode: 0o600 });
			fs.renameSync(`${file}.tmp`, file);
			return null;
		},
		resident: (value) => {
			if (value === true && !tray) {
				tray = new electron.Tray(icon);
				tray.setToolTip(name);
				tray.setContextMenu(electron.Menu.buildFromTemplate([
					{ label: `Open ${name}`, click: open },
					{ type: "separator" },
					{ label: "Quit", click: () => electron.app.quit() },
				]));
				tray.on("click", open);
			} else if (value === false && tray) {
				tray.destroy();
				tray = null;
			}
			return null;
		},
	};
	return {
		/** True while closing the last window must not quit the app. */
		resident: () => tray !== null,
		attach(child) {
			child.on("message", (message) => {
				if (message?.channel !== CHANNEL || typeof message.id !== "string" || !Object.hasOwn(ops, message.op)) return;
				let packet;
				try { packet = { ok: true, value: ops[message.op](message.value) }; }
				catch (error) { packet = { ok: false, error: error?.message ?? "The connection key could not be used." }; }
				if (child.connected) child.send({ channel: CHANNEL, id: message.id, ...packet }, () => {});
			});
		},
	};
}

module.exports = { createTabletLink };
