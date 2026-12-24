package com.learnharness.devinciharness;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Log;
import java.io.File;
import java.nio.file.Files;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * The key for the server's private files (API keys, sign-ins). It is stored only
 * wrapped by a second key that never leaves the tablet's secure hardware.
 */
final class Secrets {
	private static final String NAME = "private-files";
	private static final int IV = 12;

	final byte[] key;
	/** True when a new key was made, so nothing locked before can be opened. */
	final boolean fresh;

	private Secrets(byte[] key, boolean fresh) { this.key = key; this.fresh = fresh; }

	static Secrets load(Context context) throws Exception {
		File file = new File(context.getNoBackupFilesDir(), "private-files.key");
		if (file.exists()) {
			try {
				byte[] wrapped = Files.readAllBytes(file.toPath());
				Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
				cipher.init(Cipher.DECRYPT_MODE, wrapper(), new GCMParameterSpec(128, wrapped, 0, IV));
				return new Secrets(cipher.doFinal(wrapped, IV, wrapped.length - IV), false);
			} catch (Exception lost) { Log.w("DeVinciHarness", "The key for private files is gone; making a new one.", lost); }
		}
		byte[] key = new byte[32];
		new SecureRandom().nextBytes(key);
		Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
		cipher.init(Cipher.ENCRYPT_MODE, wrapper());
		byte[] body = cipher.doFinal(key);
		byte[] wrapped = Arrays.copyOf(cipher.getIV(), IV + body.length);
		System.arraycopy(body, 0, wrapped, IV, body.length);
		File temporary = new File(file.getPath() + ".new");
		Files.write(temporary.toPath(), wrapped);
		if (!temporary.renameTo(file)) throw new java.io.IOException("Could not save the key for private files.");
		return new Secrets(key, true);
	}

	private static SecretKey wrapper() throws Exception {
		KeyStore store = KeyStore.getInstance("AndroidKeyStore");
		store.load(null);
		if (store.getKey(NAME, null) instanceof SecretKey existing) return existing;
		KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
		generator.init(new KeyGenParameterSpec.Builder(NAME, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
			.setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build());
		return generator.generateKey();
	}
}
