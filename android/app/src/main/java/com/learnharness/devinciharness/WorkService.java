package com.learnharness.devinciharness;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

/** Keeps the app awake, with a notification, only while the AI answers or a course is imported. */
public class WorkService extends Service {
	private static final String CHANNEL = "work";
	/** Longer than any turn the server allows: a missed "done" cannot drain the battery. */
	private static final long LIMIT_MS = 45 * 60_000L;
	private PowerManager.WakeLock awake;

	static void set(Context context, boolean working) {
		Intent intent = new Intent(context, WorkService.class);
		if (!working) { context.stopService(intent); return; }
		// Android refuses when the app is already in the background; the work then just runs unprotected.
		try { context.startForegroundService(intent); }
		catch (IllegalStateException refused) { Log.i("DeVinciHarness", "no background work: " + refused.getMessage()); }
	}

	@Override public void onCreate() {
		NotificationManager notifications = getSystemService(NotificationManager.class);
		notifications.createNotificationChannel(new NotificationChannel(CHANNEL, getString(R.string.work_channel), NotificationManager.IMPORTANCE_LOW));
		PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
		Notification notification = new Notification.Builder(this, CHANNEL)
			.setSmallIcon(R.drawable.notification).setContentTitle(getString(R.string.working)).setContentIntent(open).setOngoing(true).build();
		startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
		awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DeVinciHarness:work");
		awake.acquire(LIMIT_MS);
	}

	@Override public int onStartCommand(Intent intent, int flags, int id) { return START_NOT_STICKY; }
	/** Android 15+ allows six hours a day of this kind of work. */
	@Override public void onTimeout(int id, int type) { stopSelf(); }
	@Override public void onDestroy() { if (awake != null && awake.isHeld()) awake.release(); }
	@Override public IBinder onBind(Intent intent) { return null; }
}
