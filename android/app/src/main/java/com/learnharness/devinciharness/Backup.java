package com.learnharness.devinciharness;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

/**
 * One zip with everything in the server's data folder: lessons, pages,
 * flashcards, settings. Keys and sign-ins live outside that folder, so they are
 * never in it. Added plugins are programs and are left out too.
 */
final class Backup {
	static final class Refused extends IOException {
		final boolean newer;
		Refused(boolean newer) { super(newer ? "Made by a newer version." : "Not a backup of this app."); this.newer = newer; }
	}

	private static final String MARK = "devinciharness-backup.json";
	private static final Set<String> LEFT_OUT = Set.of("plugins", "debug", "sync-id");

	static void write(File data, int appVersion, OutputStream target) throws IOException {
		try (ZipOutputStream zip = new ZipOutputStream(target)) {
			zip.putNextEntry(new ZipEntry(MARK));
			zip.write(("{\"app\":" + appVersion + "}").getBytes(StandardCharsets.UTF_8));
			File[] top = data.listFiles((dir, name) -> !LEFT_OUT.contains(name));
			if (top != null) for (File file : top) add(zip, file, "data/" + file.getName());
		}
	}

	private static void add(ZipOutputStream zip, File file, String name) throws IOException {
		if (Files.isSymbolicLink(file.toPath()) || name.contains(".tmp-")) return;
		if (file.isDirectory()) {
			File[] children = file.listFiles();
			Arrays.sort(children);
			for (File child : children) add(zip, child, name + "/" + child.getName());
			return;
		}
		// Work may go on while this runs: a file that has just been removed is not an error.
		try (InputStream in = new FileInputStream(file)) {
			zip.putNextEntry(new ZipEntry(name));
			in.transferTo(zip);
		} catch (FileNotFoundException gone) { /* skip it */ }
	}

	/** Unpacks into an empty folder. The caller puts it in place only once all of it was read. */
	static void read(InputStream source, int appVersion, File target) throws IOException {
		try (ZipInputStream zip = new ZipInputStream(source)) {
			ZipEntry first = zip.getNextEntry();
			if (first == null || !first.getName().equals(MARK)) throw new Refused(false);
			Matcher made = Pattern.compile("\"app\":(\\d{1,9})").matcher(new String(zip.readNBytes(1000), StandardCharsets.UTF_8));
			if (!made.find()) throw new Refused(false);
			if (Integer.parseInt(made.group(1)) > appVersion) throw new Refused(true);
			String root = target.getCanonicalPath() + File.separator;
			target.mkdirs();
			for (ZipEntry entry; (entry = zip.getNextEntry()) != null; ) {
				String name = entry.getName();
				if (!name.startsWith("data/") || entry.isDirectory()) continue;
				name = name.substring(5);
				File file = new File(target, name);
				if (!file.getCanonicalPath().startsWith(root)) throw new Refused(false);
				if (LEFT_OUT.contains(name.split("/", 2)[0])) continue;
				file.getParentFile().mkdirs();
				try (OutputStream out = new FileOutputStream(file)) { zip.transferTo(out); }
			}
		}
	}
}
