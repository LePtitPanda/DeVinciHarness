# DeVinciHarness for Android

A native shell around the same standalone server the desktop app runs. Node is
packaged as `libnode.so` and started as a child process on `127.0.0.1`; a WebView
shows the interface. Android 14 or later, 64-bit ARM.

## Build

Needs Node, a JDK 17+, the Android SDK (`ANDROID_HOME`), Gradle 8.13+, `dpkg-deb`,
`readelf`, `zip` and `curl`. From the repository root:

```bash
npm ci && npm run plugins:setup
npm run build && node scripts/build-server.mjs
node scripts/build-android.mjs
cd android && gradle assembleDebug   # app/build/outputs/apk/debug/app-debug.apk
```

The debug build installs as `com.learnharness.devinciharness.test` with two icons:
the app, and **DVH Check**, which runs `selftest.mjs` on the device and shows a
report to share. It contacts no AI provider. It cannot update itself.

## Release

Once: `node scripts/create-android-key.mjs` makes the signing key, stores it in the
repository's secrets and keeps a copy in your home folder. Android refuses updates
signed with any other key, so that copy matters.

Each version: raise `version` in `package.json`, then run **Actions → Android app**.
It puts `DeVinciHarness-<version>-android.apk` on that version's draft release, and
never publishes. If it had to make the draft, that draft is marked *pre-release*:
published like that, tablets see it and computers do not. When you add the computer
installers to the same release, untick *pre-release* before publishing.

The tablet's Settings → General → Check for updates reads this repository's public
releases (`src/server/android-app.ts`), compares the checksum GitHub gives, and hands
the file to Android, which asks the user.

## How it fits together

- `runtime.json` pins Node and its libraries (Termux builds for Android) by hash.
  Termux deletes old versions: if a download fails with 404, update the pins.
- `scripts/build-android.mjs` stages the libraries and `server.zip`. Library names
  are edited in place because Android only installs files named `lib*.so`.
- `Server.java` unpacks the server when its content changes, then runs it through
  `server.mjs` with the same environment as `electron/main.cjs`, plus `LH_ANDROID=1`.
- API keys and sign-ins are encrypted (`electron/sealed.cjs`). `Secrets.java` keeps
  their key, itself locked by a key in the Android Keystore, and hands it to
  `server.mjs` over its input. If Android loses it, the user signs in again.
- ChatGPT, Copilot and Grok sign in through the tablet's browser. Moodle and LeoData
  use `SignIn.java`, a window on the school's own page whose cookies are cleared after.
- The WebView cannot add the desktop secret header to every request, so the shell
  sets it as an `HttpOnly` cookie; see `src/server/desktop-access.ts`. Other apps on
  the device get a 403.
- The server and the shell talk over the server's output and input. Lines starting
  with `[lh-android]` are messages, everything else is log.
- `WorkService` shows "Working on your lesson" and keeps the server alive while
  `src/server/android.ts` says something runs, never otherwise.
- Files, photos, dictation and saving go through `MainActivity`. The WebView can
  only save what the server sends, so pages use `app/api/downloads` for their own files.
- Backup and restore (`Backup.java`) are one zip of the server's data folder. A restore
  is unpacked beside it and put in place while the server is stopped.
- Back first asks the page (`window.lhBack`) to close its top menu or panel.

## Known limits

- `@resvg/resvg-js` ships a library aligned for 4 KB memory pages only. Devices
  using 16 KB pages need a rebuilt one or its WebAssembly version.
- C# exercises need the .NET SDK, which does not exist for Android: they are hidden.
- Claude Code needs a computer; it will come with the PC connection.
- With no work running, Android may pause or stop the server while the app is off screen.
