package com.learnharness.devinciharness;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;

/** Lends the camera app one private file at a time to put a photo in. Not exported: only granted addresses work. */
public class PhotoProvider extends ContentProvider {
	private static File folder(Context context) { return new File(context.getCacheDir(), "photos"); }

	static Uri next(Context context) {
		File folder = folder(context);
		folder.mkdirs();
		File[] old = folder.listFiles();
		if (old != null) for (File file : old) file.delete();
		return Uri.parse("content://" + context.getPackageName() + ".photos/Photo-" + System.currentTimeMillis() + ".jpg");
	}

	private File file(Uri uri) throws FileNotFoundException {
		String name = uri.getLastPathSegment();
		if (name == null || !name.matches("Photo-\\d+\\.jpg")) throw new FileNotFoundException();
		return new File(folder(getContext()), name);
	}

	@Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
		return ParcelFileDescriptor.open(file(uri), ParcelFileDescriptor.parseMode(mode));
	}
	@Override public Cursor query(Uri uri, String[] wanted, String selection, String[] arguments, String order) {
		String[] columns = wanted != null ? wanted : new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE };
		Object[] row = new Object[columns.length];
		try {
			for (int i = 0; i < columns.length; i++) {
				if (OpenableColumns.DISPLAY_NAME.equals(columns[i])) row[i] = file(uri).getName();
				else if (OpenableColumns.SIZE.equals(columns[i])) row[i] = file(uri).length();
			}
		} catch (FileNotFoundException unknown) { return null; }
		MatrixCursor cursor = new MatrixCursor(columns, 1);
		cursor.addRow(row);
		return cursor;
	}
	@Override public boolean onCreate() { return true; }
	@Override public String getType(Uri uri) { return "image/jpeg"; }
	@Override public Uri insert(Uri uri, ContentValues values) { return null; }
	@Override public int delete(Uri uri, String selection, String[] arguments) { return 0; }
	@Override public int update(Uri uri, ContentValues values, String selection, String[] arguments) { return 0; }
}
