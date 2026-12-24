package com.learnharness.devinciharness;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONException;
import org.json.JSONObject;

/** Test builds only: runs android/selftest.mjs on the device and shows a report to share. */
public class CheckActivity extends Activity implements Server.Listener {
	private final StringBuilder report = new StringBuilder();
	private Server server;
	private TextView text;
	private Button share;
	private WebView web;
	private boolean ran;

	@Override protected void onCreate(Bundle state) {
		super.onCreate(state);
		LinearLayout column = new LinearLayout(this);
		column.setOrientation(LinearLayout.VERTICAL);
		column.setOnApplyWindowInsetsListener((view, insets) -> {
			Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
			view.setPadding(bars.left + 32, bars.top + 32, bars.right + 32, bars.bottom + 32);
			return WindowInsets.CONSUMED;
		});
		text = new TextView(this);
		text.setTextIsSelectable(true);
		ScrollView scroll = new ScrollView(this);
		scroll.addView(text);
		share = new Button(this);
		share.setText("Share report");
		share.setEnabled(false);
		share.setOnClickListener(view -> startActivity(Intent.createChooser(
			new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, report.toString()), null)));
		column.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
		column.addView(share);
		setContentView(column);

		// Creating a WebView is what opens the debugging socket the last check looks for.
		WebView.setWebContentsDebuggingEnabled(true);
		web = new WebView(this);
		web.loadUrl("about:blank");
		add(Build.MANUFACTURER + " " + Build.MODEL + ", Android " + Build.VERSION.RELEASE + ", WebView " + WebView.getCurrentWebViewPackage().versionName);
		server = ((App) getApplication()).server();
		server.start(this);
	}

	@Override protected void onDestroy() {
		server.remove(this);
		web.destroy();
		super.onDestroy();
	}

	private void add(String line) {
		report.append(line).append('\n');
		text.setText(report);
	}

	@Override public void onProgress(String message) { text.setText(report + message); }

	@Override public void onFailed(String message) { add("FAILED: " + message); share.setEnabled(true); }

	@Override public void onReady() {
		if (ran) return;
		ran = true;
		text.setText(report + "Checking… this takes about 30 seconds.");
		new Thread(() -> {
			try {
				Process process = server.node(server.installed(), "selftest.mjs", server.url(), "webview_devtools_remote_" + android.os.Process.myPid())
					.redirectErrorStream(true).start();
				Server.pump(process, line -> runOnUiThread(() -> add(describe(line))));
				int code = process.waitFor();
				runOnUiThread(() -> { add(code == 0 ? "Finished." : "Checks stopped early (code " + code + ")."); share.setEnabled(true); });
			} catch (Exception error) {
				runOnUiThread(() -> { add("FAILED: " + error); share.setEnabled(true); });
			}
		}, "checks").start();
	}

	private static String describe(String line) {
		try {
			JSONObject result = new JSONObject(line);
			return (result.getBoolean("ok") ? "✅ " : "❌ ") + result.getString("name") + " (" + result.getInt("ms") + " ms)\n     " + result.getString("detail");
		} catch (JSONException plain) {
			return line;
		}
	}
}
