package com.learnharness.devinciharness;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Log;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import org.json.JSONObject;

/** Shows the app's own local pages; every other link opens in the browser. */
public class MainActivity extends Activity implements Server.Listener {
	private static final Set<String> EXTERNAL = Set.of("http", "https", "mailto");
	private static final int PICK = 1, SAVE = 2, MICROPHONE = 3, NOTIFICATIONS = 4, BACKUP = 5, RESTORE = 6, ALLOW_INSTALLS = 7;
	private static final String TAG = "DeVinciHarness";
	private Server server;
	private FrameLayout root;
	private TextView status;
	private WebView web;
	private ValueCallback<Uri[]> picking;
	private Uri photo;
	private String saving;
	private PermissionRequest listening;
	private SignIn signIn;
	private Server.Reply pending;

	@Override protected void onCreate(Bundle state) {
		super.onCreate(state);
		root = new FrameLayout(this);
		// Android 15+ draws apps behind the system bars and keyboard.
		root.setOnApplyWindowInsetsListener((view, insets) -> {
			Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
			view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
			return WindowInsets.CONSUMED;
		});
		status = new TextView(this);
		status.setGravity(Gravity.CENTER);
		status.setTextIsSelectable(true);
		int space = (int) (24 * getResources().getDisplayMetrics().density);
		status.setPadding(space, space, space, space);
		status.setText(R.string.starting);
		root.addView(status);
		setContentView(root);
		getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::back);
		server = ((App) getApplication()).server();
		server.start(this);
	}

	/** WebView keeps a pen with its button held for selecting text; pages only hear about it as the pen's eraser end. */
	private static MotionEvent asEraser(MotionEvent event) {
		int count = event.getPointerCount(), history = event.getHistorySize();
		MotionEvent.PointerProperties[] pointers = new MotionEvent.PointerProperties[count];
		for (int i = 0; i < count; i++) {
			event.getPointerProperties(i, pointers[i] = new MotionEvent.PointerProperties());
			if (pointers[i].toolType == MotionEvent.TOOL_TYPE_STYLUS) pointers[i].toolType = MotionEvent.TOOL_TYPE_ERASER;
		}
		MotionEvent eraser = null;
		for (int at = 0; at <= history; at++) {
			MotionEvent.PointerCoords[] spots = new MotionEvent.PointerCoords[count];
			for (int i = 0; i < count; i++) {
				spots[i] = new MotionEvent.PointerCoords();
				if (at < history) event.getHistoricalPointerCoords(i, at, spots[i]); else event.getPointerCoords(i, spots[i]);
			}
			long time = at < history ? event.getHistoricalEventTime(at) : event.getEventTime();
			if (eraser == null) eraser = MotionEvent.obtain(event.getDownTime(), time, event.getAction(), count, pointers, spots, event.getMetaState(), 0,
				event.getXPrecision(), event.getYPrecision(), event.getDeviceId(), event.getEdgeFlags(), event.getSource(), event.getFlags());
			else eraser.addBatch(time, spots, event.getMetaState());
		}
		return eraser;
	}

	private boolean ours(Uri address) { return address != null && (address + "/").startsWith(server.url() + "/"); }

	@Override protected void onDestroy() {
		if (signIn != null) signIn.dismiss();
		server.remove(this);
		if (web != null) web.destroy();
		super.onDestroy();
	}

	@Override public void onProgress(String message) { status.setText(message); }

	@Override public void onServerRestart() {
		if (web != null) { root.removeView(web); web.destroy(); web = null; }
		status.setText(R.string.starting);
		status.setVisibility(View.VISIBLE);
	}

	@Override public void onFailed(String message) {
		onServerRestart();
		status.setText(message + "\n\n" + getString(R.string.reopen));
		status.setVisibility(View.VISIBLE);
	}

	@Override public void onReady() {
		if (web != null) return;
		String origin = server.url();
		web = new WebView(this) {
			private boolean erasing;
			@Override public boolean onTouchEvent(MotionEvent event) {
				if (event.getActionMasked() == MotionEvent.ACTION_DOWN) erasing = event.getToolType(0) == MotionEvent.TOOL_TYPE_STYLUS && event.isButtonPressed(MotionEvent.BUTTON_STYLUS_PRIMARY);
				if (!erasing) return super.onTouchEvent(event);
				MotionEvent eraser = asEraser(event);
				try { return super.onTouchEvent(eraser); } finally { eraser.recycle(); }
			}
		};
		WebSettings settings = web.getSettings();
		settings.setJavaScriptEnabled(true);
		settings.setDomStorageEnabled(true);
		settings.setAllowFileAccess(false);
		settings.setAllowContentAccess(false);
		// The whole interface at 75%: at the size Android suggests, too little fits on the screen.
		web.setInitialScale((int) (75 * getResources().getDisplayMetrics().density));
		web.setWebViewClient(new WebViewClient() {
			@Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
				Uri target = request.getUrl();
				if (!request.isForMainFrame() || target.toString().startsWith(origin + "/")) return false;
				if (EXTERNAL.contains(target.getScheme())) {
					try { startActivity(new Intent(Intent.ACTION_VIEW, target)); }
					catch (ActivityNotFoundException noBrowser) { /* nothing can open it */ }
				}
				return true;
			}
			/** Android may end the page's process to free memory; the server and everything saved are still there. */
			@Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
				root.removeView(view);
				view.destroy();
				if (web == view) { web = null; onReady(); }
				return true;
			}
			@Override public void onPageFinished(WebView view, String url) { status.setVisibility(View.GONE); }
		});
		web.setWebChromeClient(new WebChromeClient() {
			@Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams wanted) {
				if (picking != null) picking.onReceiveValue(null);
				picking = callback;
				return pick(wanted);
			}
			/** Only dictation asks for something, and only the app's own pages may. */
			@Override public void onPermissionRequest(PermissionRequest request) {
				if (!ours(request.getOrigin()) || !List.of(request.getResources()).contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) { request.deny(); return; }
				if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) { allowMicrophone(request); return; }
				listening = request;
				requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, MICROPHONE);
			}
		});
		web.setDownloadListener((url, agent, disposition, type, length) -> {
			if (!ours(Uri.parse(url))) return;
			saving = url;
			Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
				.setType(type == null || type.isEmpty() ? "application/octet-stream" : type.split(";")[0].trim())
				.putExtra(Intent.EXTRA_TITLE, fileName(url, disposition));
			open(save, SAVE);
		});
		root.addView(web);
		WebView page = web;
		resetCookies(() -> { if (web == page) page.loadUrl(origin); });
	}

	/** Leaves only the one that lets this app's pages use its server: no school session stays in the browser part. */
	private void resetCookies(Runnable then) {
		CookieManager cookies = CookieManager.getInstance();
		cookies.removeAllCookies(removed -> cookies.setCookie(server.url(), "lh-app=" + server.secret + "; Path=/api; HttpOnly; SameSite=Strict", set -> {
			cookies.flush();
			then.run();
		}));
	}

	@Override public boolean onCall(String op, JSONObject args, Server.Reply reply) {
		switch (op) {
			case "open-browser" -> {
				Uri target = Uri.parse(args.optString("url"));
				if (!"https".equals(target.getScheme())) { reply.send(null, "Not a web page."); return true; }
				try { startActivity(new Intent(Intent.ACTION_VIEW, target)); reply.send(true, null); }
				catch (ActivityNotFoundException none) { say(R.string.no_app); reply.send(null, getString(R.string.no_app)); }
				return true;
			}
			case "sign-in" -> {
				if (signIn != null) signIn.dismiss();
				signIn = new SignIn(this, args, result -> {
					signIn = null;
					resetCookies(() -> reply.send(result, result == null ? getString(R.string.sign_in_closed) : null));
				});
				signIn.show();
				return true;
			}
			case "backup" -> {
				if (!claim(reply)) return true;
				String name = "DeVinciHarness " + LocalDate.now() + ".zip";
				if (!open(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/zip").putExtra(Intent.EXTRA_TITLE, name), BACKUP)) answer(null, null);
				return true;
			}
			case "restore" -> {
				if (!claim(reply)) return true;
				if (!open(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/zip"), RESTORE)) answer(null, null);
				return true;
			}
			case "install" -> {
				if (!getPackageManager().canRequestPackageInstalls()) {
					say(R.string.allow_installs);
					open(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())), ALLOW_INSTALLS);
					reply.send(false, null);
					return true;
				}
				new Thread(() -> {
					try { Installer.install(this, new File(args.optString("path"))); reply.send(true, null); }
					catch (IOException | RuntimeException failed) { Log.e(TAG, "could not install", failed); reply.send(null, getString(R.string.not_installed)); }
				}, "install").start();
				return true;
			}
			default -> { return false; }
		}
	}

	/** Backing up and restoring wait for a file to be chosen: one at a time. */
	private boolean claim(Server.Reply reply) {
		if (pending != null) { reply.send(null, getString(R.string.busy)); return false; }
		pending = reply;
		return true;
	}

	private void answer(Object value, String error) {
		Server.Reply reply = pending;
		pending = null;
		if (reply != null) reply.send(value, error);
	}

	private void backUp(Uri target) {
		new Thread(() -> {
			String error = null;
			try { Backup.write(server.data(), version(), getContentResolver().openOutputStream(target, "wt")); }
			catch (IOException | RuntimeException failed) { Log.e(TAG, "could not back up", failed); error = getString(R.string.not_saved); }
			String result = error;
			runOnUiThread(() -> answer(result == null ? true : null, result));
		}, "backup").start();
	}

	private void restore(Uri source) {
		new Thread(() -> {
			File unpacked = new File(getFilesDir(), "data-unpacking");
			String error = null;
			try {
				Server.delete(unpacked);
				Server.delete(new File(getFilesDir(), "data-restored"));
				Backup.read(getContentResolver().openInputStream(source), version(), unpacked);
			} catch (IOException | RuntimeException failed) {
				Log.e(TAG, "could not restore", failed);
				Server.delete(unpacked);
				error = getString(failed instanceof Backup.Refused refused && refused.newer ? R.string.backup_newer : R.string.backup_unreadable);
			}
			String result = error;
			runOnUiThread(() -> { answer(result == null ? true : null, result); if (result == null) server.restore(unpacked); });
		}, "restore").start();
	}

	private int version() {
		try { return (int) getPackageManager().getPackageInfo(getPackageName(), 0).getLongVersionCode(); }
		catch (PackageManager.NameNotFoundException impossible) { throw new IllegalStateException(impossible); }
	}

	/** Android's answer about an update: first a question for the user, then only failures (success ends this app). */
	@Override protected void onNewIntent(Intent intent) {
		super.onNewIntent(intent);
		if (!Installer.RESULT.equals(intent.getAction())) return;
		int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
		if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) startActivity(intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class));
		else if (status != PackageInstaller.STATUS_SUCCESS && status != PackageInstaller.STATUS_FAILURE_ABORTED) {
			Log.e(TAG, "update refused: " + intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
			say(R.string.not_installed);
		}
	}

	private static void allowMicrophone(PermissionRequest request) { request.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE }); }

	@Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
		if (code != MICROPHONE || listening == null) return;
		if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) allowMicrophone(listening); else listening.deny();
		listening = null;
	}

	private boolean pick(WebChromeClient.FileChooserParams wanted) {
		photo = null;
		if (wanted.isCaptureEnabled()) {
			photo = PhotoProvider.next(this);
			Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, photo)
				.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
			camera.setClipData(ClipData.newRawUri("", photo));
			return open(camera, PICK);
		}
		// A page may ask for ".md"; Android only knows types, and an unknown one must not hide the file.
		Set<String> types = new LinkedHashSet<>();
		for (String accept : wanted.getAcceptTypes()) for (String one : accept.split(",")) {
			String type = one.trim();
			if (type.startsWith(".")) type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.substring(1).toLowerCase(Locale.ROOT));
			types.add(type == null || type.isEmpty() ? "*/*" : type);
		}
		Intent files = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
			.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, wanted.getMode() != WebChromeClient.FileChooserParams.MODE_OPEN);
		if (!types.isEmpty() && !types.contains("*/*")) files.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
		return open(files, PICK);
	}

	/** Opens another app's screen, and says so when nothing on the tablet can. */
	private boolean open(Intent intent, int code) {
		try { startActivityForResult(intent, code); return true; }
		catch (ActivityNotFoundException none) {
			if (code == PICK) picking = null;
			say(R.string.no_app);
			return false;
		}
	}

	@Override protected void onActivityResult(int code, int result, Intent data) {
		if (code == SAVE) {
			if (result == RESULT_OK && data != null && data.getData() != null) save(saving, data.getData());
			return;
		}
		if (code == BACKUP || code == RESTORE) {
			Uri chosen = result == RESULT_OK && data != null ? data.getData() : null;
			if (chosen == null) answer(null, null); else if (code == BACKUP) backUp(chosen); else restore(chosen);
			return;
		}
		if (code != PICK || picking == null) return;
		List<Uri> found = new ArrayList<>();
		if (result == RESULT_OK && photo != null) found.add(photo);
		else if (result == RESULT_OK && data != null && data.getClipData() != null) for (int i = 0; i < data.getClipData().getItemCount(); i++) found.add(data.getClipData().getItemAt(i).getUri());
		else if (result == RESULT_OK && data != null && data.getData() != null) found.add(data.getData());
		picking.onReceiveValue(found.isEmpty() ? null : found.toArray(new Uri[0]));
		picking = null;
	}

	/** The server names its files with RFC 5987, which Android's own helper does not read. */
	private static String fileName(String url, String disposition) {
		if (disposition != null) for (String part : disposition.split(";")) {
			String value = part.trim();
			if (value.toLowerCase(Locale.ROOT).startsWith("filename*=utf-8''")) return Uri.decode(value.substring(17));
		}
		return URLUtil.guessFileName(url, disposition, null);
	}

	private void save(String url, Uri target) {
		new Thread(() -> {
			int message = R.string.saved;
			try {
				HttpURLConnection connection = server.request(url);
				if (connection.getResponseCode() != 200) throw new IOException("HTTP " + connection.getResponseCode());
				try (InputStream in = connection.getInputStream(); OutputStream out = getContentResolver().openOutputStream(target, "wt")) { in.transferTo(out); }
			} catch (IOException | RuntimeException error) {
				Log.e("DeVinciHarness", "could not save", error);
				message = R.string.not_saved;
			}
			int result = message;
			runOnUiThread(() -> say(result));
		}, "save").start();
	}

	private void say(int message) { Toast.makeText(this, message, Toast.LENGTH_LONG).show(); }

	/** Android 13+ shows the "working" notification only with permission: asked once, when it first matters. */
	@Override public void onWorking() {
		SharedPreferences asked = getPreferences(MODE_PRIVATE);
		if (asked.getBoolean("notifications", false) || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
		asked.edit().putBoolean("notifications", true).apply();
		requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, NOTIFICATIONS);
	}

	/** An open menu, panel or drawing page closes first; then one screen back; then the app steps aside. */
	private void back() {
		if (web == null) { moveTaskToBack(true); return; }
		web.evaluateJavascript("window.lhBack ? window.lhBack() : false", closed -> {
			if ("true".equals(closed) || web == null) return;
			if (web.canGoBack()) web.goBack();
			else moveTaskToBack(true);
		});
	}
}
