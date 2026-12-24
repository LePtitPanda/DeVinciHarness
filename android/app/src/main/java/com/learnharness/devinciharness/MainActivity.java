package com.learnharness.devinciharness;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import java.util.Set;

/** Shows the app's own local pages; every other link opens in the browser. */
public class MainActivity extends Activity implements Server.Listener {
	private static final Set<String> EXTERNAL = Set.of("http", "https", "mailto");
	private Server server;
	private FrameLayout root;
	private TextView status;
	private WebView web;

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
		status.setText("Starting…");
		root.addView(status);
		setContentView(root);
		getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::back);
		server = ((App) getApplication()).server();
		server.start(this);
	}

	@Override protected void onDestroy() {
		server.remove(this);
		if (web != null) web.destroy();
		super.onDestroy();
	}

	@Override public void onProgress(String message) { status.setText(message); }

	@Override public void onFailed(String message) {
		if (web != null) { root.removeView(web); web.destroy(); web = null; }
		status.setText(message + "\n\nClose and reopen the app to try again.");
		status.setVisibility(View.VISIBLE);
	}

	@Override public void onReady() {
		if (web != null) return;
		String origin = server.url();
		CookieManager cookies = CookieManager.getInstance();
		cookies.setCookie(origin, "lh-app=" + server.secret + "; Path=/api; HttpOnly; SameSite=Strict");
		web = new WebView(this);
		WebSettings settings = web.getSettings();
		settings.setJavaScriptEnabled(true);
		settings.setDomStorageEnabled(true);
		settings.setAllowFileAccess(false);
		settings.setAllowContentAccess(false);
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
			@Override public void onPageFinished(WebView view, String url) { status.setVisibility(View.GONE); }
		});
		root.addView(web);
		web.loadUrl(origin);
	}

	private void back() {
		if (web != null && web.canGoBack()) web.goBack();
		else moveTaskToBack(true);
	}
}
