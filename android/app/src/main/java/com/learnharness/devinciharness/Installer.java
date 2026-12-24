package com.learnharness.devinciharness;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/** Hands a downloaded version to Android, which asks the user and refuses one not signed with this app's key. */
final class Installer {
	static final String RESULT = "com.learnharness.devinciharness.INSTALL_RESULT";

	static void install(Activity activity, File apk) throws IOException {
		PackageInstaller installer = activity.getPackageManager().getPackageInstaller();
		PackageInstaller.SessionParams wanted = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
		wanted.setAppPackageName(activity.getPackageName());
		try (PackageInstaller.Session session = installer.openSession(installer.createSession(wanted))) {
			try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("app", 0, apk.length())) {
				in.transferTo(out);
				session.fsync(out);
			}
			Intent result = new Intent(activity, MainActivity.class).setAction(RESULT);
			// Android fills in the answer, so this one must stay changeable.
			session.commit(PendingIntent.getActivity(activity, 1, result, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE).getIntentSender());
		}
	}
}
