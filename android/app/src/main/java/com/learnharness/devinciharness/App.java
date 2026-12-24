package com.learnharness.devinciharness;

import android.app.Application;

/** Owns the server for the life of the process, so rotating or leaving a screen never restarts it. */
public class App extends Application {
	private Server server;

	@Override public void onCreate() {
		super.onCreate();
		server = new Server(this);
	}

	Server server() { return server; }
}
