package com.learnharness.devinciharness;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** The Android counterpart of electron/main.cjs: unpacks and runs the standalone Node server. */
final class Server {
	private static final String TAG = "DeVinciHarness";
	/** Fixed when free: the page's saved preferences belong to its address, port included. */
	private static final int PORT = 47615;
	private static final int LOG_LINES = 200;
	/** src/server/android.ts prints this, followed by 1 or 0. */
	private static final String CALL = "[lh-android] call ";
	private static final String WORKING = "[lh-android] working ";

	interface Listener {
		void onProgress(String message);
		void onReady();
		void onFailed(String message);
		/** The AI started answering, or an import started. */
		default void onWorking() {}
		/** The server stops and starts again: the pages it showed are gone. */
		default void onServerRestart() {}
		/** Does what the server asks for (android/server.mjs) and answers; false when this screen cannot. */
		default boolean onCall(String op, JSONObject args, Reply reply) { return false; }
	}

	/** Exactly one answer per call: a value, or what went wrong. */
	interface Reply { void send(Object value, String error); }

	final String secret = randomSecret();
	private final Context context;
	private final Handler main = new Handler(Looper.getMainLooper());
	private final List<Listener> listeners = new ArrayList<>();
	private final ArrayDeque<String> log = new ArrayDeque<>();
	private boolean starting;
	private volatile Process process;
	private volatile int port;
	private volatile boolean ready;
	private volatile boolean restarting;

	Server(Context context) { this.context = context; }

	String url() { return "http://127.0.0.1:" + port; }

	/** Main thread only, like every listener callback. */
	void start(Listener listener) {
		listeners.add(listener);
		if (ready && process.isAlive()) { listener.onReady(); return; }
		if (starting) return;
		starting = true;
		ready = false;
		new Thread(this::run, "server-start").start();
	}

	void remove(Listener listener) { listeners.remove(listener); }

	private void run() {
		try {
			File root = unpack();
			putRestoredInPlace();
			port = freePort();
			progress(context.getString(R.string.starting));
			process = node(root, "android.mjs").redirectErrorStream(true).start();
			Process current = process;
			Secrets secrets = Secrets.load(context);
			StringBuilder key = new StringBuilder();
			for (byte b : secrets.key) key.append(String.format("%02x", b));
			tell(current, new JSONObject().put("key", key.toString()).put("fresh", secrets.fresh));
			new Thread(() -> pump(current, this::log), "server-log").start();
			waitUntilUp(current);
			ready = true;
			main.post(() -> {
				starting = false;
				for (Listener listener : new ArrayList<>(listeners)) listener.onReady();
			});
			delete(before()); // the restored data opened fine
			int code = current.waitFor();
			ready = false;
			working(false);
			if (restarting) {
				restarting = false;
				run();
				return;
			}
			fail("The app's server stopped (code " + code + ").");
		} catch (Exception error) {
			Log.e(TAG, "server failed", error);
			if (process != null) process.destroyForcibly();
			fail(error.getMessage() == null ? error.toString() : error.getMessage());
		}
	}

	private File before() { return new File(context.getFilesDir(), "data-before-restore"); }
	File data() { return new File(context.getFilesDir(), "data"); }

	/** Main thread. Replaces the data with this folder once the server has stopped using it. */
	void restore(File unpacked) {
		if (!unpacked.renameTo(new File(context.getFilesDir(), "data-restored"))) throw new IllegalStateException("Could not prepare the backup.");
		starting = true;
		ready = false;
		restarting = true;
		for (Listener listener : new ArrayList<>(listeners)) listener.onServerRestart();
		process.destroy();
	}

	/** Also at the next start, should the app be closed halfway: data-restored is only ever a complete one. */
	private void putRestoredInPlace() throws IOException {
		File data = data(), before = before(), restored = new File(context.getFilesDir(), "data-restored");
		if (!restored.exists()) return;
		if (data.exists()) {
			delete(before);
			if (!data.renameTo(before)) throw new IOException("Could not replace the data.");
		}
		if (!restored.renameTo(data)) { before.renameTo(data); throw new IOException("Could not replace the data."); }
		// Added plugins are not part of a backup, so the ones here stay.
		new File(before, "plugins").renameTo(new File(data, "plugins"));
	}

	private void progress(String message) {
		main.post(() -> { for (Listener listener : new ArrayList<>(listeners)) listener.onProgress(message); });
	}

	private void fail(String message) {
		String full = message + "\n\n" + recentLog();
		main.post(() -> {
			starting = false;
			for (Listener listener : new ArrayList<>(listeners)) listener.onFailed(full);
		});
	}

	/** Runs a script from the server folder with the same environment as the server. */
	ProcessBuilder node(File root, String script, String... arguments) {
		File home = context.getFilesDir();
		List<String> command = new ArrayList<>(List.of(new File(context.getApplicationInfo().nativeLibraryDir, "libnode.so").getPath(), new File(root, script).getPath()));
		command.addAll(List.of(arguments));
		ProcessBuilder builder = new ProcessBuilder(command).directory(root);
		Map<String, String> env = builder.environment();
		env.put("LD_LIBRARY_PATH", context.getApplicationInfo().nativeLibraryDir);
		env.put("HOME", home.getPath());
		env.put("TMPDIR", context.getCacheDir().getPath());
		env.put("NODE_ENV", "production");
		// Android keeps its certificate authorities here, one file each.
		env.put("NODE_USE_SYSTEM_CA", "1");
		env.put("SSL_CERT_DIR", "/apex/com.android.conscrypt/cacerts");
		// Termux builds Node to look authorities up by file name, and Android names those files differently: load them all instead.
		env.put("NODE_OPTIONS", "--use-bundled-ca");
		env.put("NODE_COMPILE_CACHE", new File(context.getCacheDir(), "node-compile").getPath());
		env.put("PORT", String.valueOf(port));
		env.put("HOSTNAME", "127.0.0.1");
		env.put("LH_DATA_DIR", new File(home, "data").getPath());
		env.put("LH_AUTH_FILE", new File(home, "auth.json").getPath());
		env.put("LH_DESKTOP_SERVER", "1");
		env.put("LH_DESKTOP_API_SECRET", secret);
		env.put("LH_ANDROID", "1");
		env.put("LH_DEVICE_NAME", android.os.Build.MODEL);
		return builder;
	}

	File installed() throws IOException {
		try (InputStream in = context.getAssets().open("server.id")) {
			return new File(context.getNoBackupFilesDir(), "server-" + new String(in.readAllBytes(), StandardCharsets.UTF_8).trim());
		}
	}

	/** Unpacks into a temporary folder and renames it, so an interrupted first start leaves nothing half-installed. */
	private File unpack() throws Exception {
		File target = installed();
		if (target.isDirectory()) return target;
		File parent = target.getParentFile();
		File[] old = parent.listFiles((dir, name) -> name.startsWith("server-"));
		if (old != null) for (File dir : old) delete(dir);
		File temporary = new File(parent, "server-unpacking");
		String root = temporary.getCanonicalPath() + File.separator;
		byte[] buffer = new byte[1 << 16];
		int count = 0;
		try (ZipInputStream zip = new ZipInputStream(context.getAssets().open("server.zip"))) {
			for (ZipEntry entry; (entry = zip.getNextEntry()) != null; ) {
				File file = new File(temporary, entry.getName());
				if (!(file.getCanonicalPath() + File.separator).startsWith(root)) throw new IOException("Bad path in the app package.");
				if (entry.isDirectory()) { file.mkdirs(); continue; }
				file.getParentFile().mkdirs();
				try (OutputStream out = new FileOutputStream(file)) {
					for (int n; (n = zip.read(buffer)) > 0; ) out.write(buffer, 0, n);
				}
				if (++count % 250 == 0) progress(context.getString(R.string.first_start, count));
			}
		}
		JSONArray links = new JSONArray(new String(Files.readAllBytes(new File(temporary, "links.json").toPath()), StandardCharsets.UTF_8));
		for (int i = 0; i < links.length(); i++) {
			Path link = new File(temporary, links.getJSONArray(i).getString(0)).toPath();
			Files.createDirectories(link.getParent());
			Files.createSymbolicLink(link, Path.of(links.getJSONArray(i).getString(1)));
		}
		if (!temporary.renameTo(target)) throw new IOException("Could not finish setting up the app.");
		return target;
	}

	/** Never follows links. */
	static void delete(File file) {
		if (!Files.isSymbolicLink(file.toPath())) {
			File[] children = file.listFiles();
			if (children != null) for (File child : children) delete(child);
		}
		file.delete();
	}

	private static int freePort() throws IOException {
		InetAddress loopback = InetAddress.getByName("127.0.0.1");
		try (ServerSocket socket = new ServerSocket(PORT, 1, loopback)) {
			return socket.getLocalPort();
		} catch (IOException taken) {
			try (ServerSocket socket = new ServerSocket(0, 1, loopback)) { return socket.getLocalPort(); }
		}
	}

	private void waitUntilUp(Process current) throws Exception {
		for (int i = 0; i < 300; i++) {
			if (!current.isAlive()) throw new IOException("The app's server stopped while starting (code " + current.exitValue() + ").");
			try {
				HttpURLConnection connection = (HttpURLConnection) new URL(url()).openConnection();
				connection.setConnectTimeout(1000);
				connection.setReadTimeout(30000);
				connection.getResponseCode();
				connection.disconnect();
				return;
			} catch (IOException notYet) {
				Thread.sleep(200);
			}
		}
		throw new IOException("The app's server did not answer.");
	}

	static void pump(Process process, Consumer<String> line) {
		try (BufferedReader reader = new BufferedReader(new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8))) {
			for (String text; (text = reader.readLine()) != null; ) line.accept(text);
		} catch (IOException closed) {
			Log.i(TAG, "output closed");
		}
	}

	/** A call to the server made by the shell itself rather than by a page. */
	HttpURLConnection request(String address) throws IOException {
		HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
		connection.setRequestProperty("x-learnharness-desktop", secret);
		connection.setConnectTimeout(5000);
		connection.setReadTimeout(120000);
		return connection;
	}

	private void working(boolean now) {
		main.post(() -> {
			WorkService.set(context, now);
			if (now) for (Listener listener : new ArrayList<>(listeners)) listener.onWorking();
		});
	}

	/** One line on the server's input. */
	private void tell(Process to, JSONObject message) {
		try {
			OutputStream out = to.getOutputStream();
			synchronized (out) {
				out.write((message + "\n").getBytes(StandardCharsets.UTF_8));
				out.flush();
			}
		} catch (IOException gone) { Log.i(TAG, "the server is gone"); }
	}

	private void call(String text) {
		Process from = process;
		main.post(() -> {
			try {
				JSONObject call = new JSONObject(text);
				String id = call.getString("id");
				Reply reply = (value, error) -> {
					try {
						JSONObject answer = new JSONObject().put("id", id).put("value", value).put("error", error);
						new Thread(() -> tell(from, answer), "server-answer").start();
					} catch (JSONException impossible) { throw new IllegalStateException(impossible); }
				};
				for (Listener listener : new ArrayList<>(listeners)) if (listener.onCall(call.getString("op"), call.getJSONObject("args"), reply)) return;
				reply.send(null, "Open the app and try again.");
			} catch (JSONException broken) { Log.e(TAG, "unreadable call", broken); }
		});
	}

	private void log(String line) {
		if (line.startsWith(CALL)) { call(line.substring(CALL.length())); return; }
		if (line.startsWith(WORKING)) { working(line.endsWith("1")); return; }
		Log.i(TAG, line);
		synchronized (log) {
			log.add(line);
			if (log.size() > LOG_LINES) log.remove();
		}
	}

	String recentLog() { synchronized (log) { return String.join("\n", log); } }

	private static String randomSecret() {
		byte[] bytes = new byte[32];
		new SecureRandom().nextBytes(bytes);
		StringBuilder hex = new StringBuilder();
		for (byte b : bytes) hex.append(String.format("%02x", b));
		return hex.toString();
	}
}
