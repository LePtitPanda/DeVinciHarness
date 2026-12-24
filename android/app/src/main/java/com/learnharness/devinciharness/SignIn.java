package com.learnharness.devinciharness;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Bitmap;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.ViewGroup.LayoutParams;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The school's own sign-in page over the app. The password never reaches our
 * code. It ends on an address with a given start ("until"), or once an address
 * answers with the page's cookies ("poll"). Nothing of the page is kept after.
 */
final class SignIn extends Dialog {
	interface Done { void accept(JSONObject result); }

	private final String url, until, poll;
	private final Done done;
	private final Set<String> visited = new HashSet<>();
	private WebView web;
	private volatile boolean open = true;
	private JSONObject result;

	/** done gets null when the window was closed without signing in. */
	SignIn(Activity activity, JSONObject request, Done done) {
		super(activity, R.style.App);
		url = request.optString("url");
		until = request.optString("until");
		poll = request.optString("poll");
		this.done = done;
	}

	@Override protected void onCreate(Bundle state) {
		super.onCreate(state);
		LinearLayout column = new LinearLayout(getContext());
		column.setOrientation(LinearLayout.VERTICAL);
		column.setOnApplyWindowInsetsListener((view, insets) -> {
			Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
			view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
			return WindowInsets.CONSUMED;
		});
		int space = (int) (16 * getContext().getResources().getDisplayMetrics().density);
		LinearLayout bar = new LinearLayout(getContext());
		bar.setGravity(Gravity.CENTER_VERTICAL);
		bar.setPadding(space, 0, 0, 0);
		// Always shows whose page this is, before anyone types a password in it.
		TextView site = new TextView(getContext());
		site.setText(Uri.parse(url).getHost());
		bar.addView(site, new LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1));
		Button close = new Button(getContext(), null, android.R.attr.borderlessButtonStyle);
		close.setText(R.string.close);
		close.setOnClickListener(view -> dismiss());
		bar.addView(close);
		column.addView(bar);

		web = new WebView(getContext());
		web.getSettings().setJavaScriptEnabled(true);
		web.getSettings().setDomStorageEnabled(true);
		web.getSettings().setAllowFileAccess(false);
		web.getSettings().setAllowContentAccess(false);
		CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
		web.setWebViewClient(new WebViewClient() {
			@Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
				return ended(request.getUrl().toString()) || !"https".equals(request.getUrl().getScheme());
			}
			@Override public void onPageStarted(WebView view, String address, Bitmap icon) {
				if (ended(address)) return;
				Uri page = Uri.parse(address);
				site.setText(page.getHost());
				visited.add(page.getScheme() + "://" + page.getHost());
			}
		});
		column.addView(web, new LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, 0, 1));
		setContentView(column);
		getWindow().setLayout(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT);
		getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, () -> { if (web.canGoBack()) web.goBack(); else dismiss(); });
		setOnDismissListener(dialog -> finish());
		web.loadUrl(url);
		if (!poll.isEmpty()) new Thread(this::watch, "sign-in").start();
	}

	private boolean ended(String address) {
		if (until.isEmpty() || !address.startsWith(until)) return false;
		end("url", address);
		return true;
	}

	private void end(String name, String value) {
		if (!open) return;
		try { result = new JSONObject().put(name, value); } catch (JSONException impossible) { throw new IllegalStateException(impossible); }
		dismiss();
	}

	private void watch() {
		while (open) {
			try {
				Thread.sleep(2000);
				String cookie = CookieManager.getInstance().getCookie(poll);
				if (cookie == null || !open) continue;
				HttpURLConnection connection = (HttpURLConnection) new URL(poll).openConnection();
				connection.setRequestProperty("Cookie", cookie);
				connection.setInstanceFollowRedirects(false);
				connection.setConnectTimeout(10000);
				connection.setReadTimeout(10000);
				int code = connection.getResponseCode();
				connection.disconnect();
				if (code == 200) { web.post(() -> end("cookie", cookie)); return; }
			} catch (IOException offline) { /* asks again */ }
			catch (InterruptedException stopped) { return; }
		}
	}

	private void finish() {
		open = false;
		web.destroy();
		for (String origin : visited) WebStorage.getInstance().deleteOrigin(origin);
		done.accept(result);
	}
}
