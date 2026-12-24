# DeVinciHarness for Android

A native shell around the same standalone server the desktop app runs. Node is
packaged as `libnode.so` and started as a child process on `127.0.0.1`; a WebView
shows the interface. Android 14 or later, 64-bit ARM.

Status: test build. It proves the runtime works. Account sign-ins, file picking,
the microphone and the touch layout are not there yet.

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
report to share. It contacts no AI provider.

## How it fits together

- `runtime.json` pins Node and its libraries (Termux builds for Android) by hash.
  Termux deletes old versions: if a download fails with 404, update the pins.
- `scripts/build-android.mjs` stages the libraries and `server.zip`. Library names
  are edited in place because Android only installs files named `lib*.so`.
- `Server.java` unpacks the server when its content changes, then runs it with the
  same environment as `electron/main.cjs`, plus `LH_ANDROID=1`.
- The WebView cannot add the desktop secret header to every request, so the shell
  sets it as an `HttpOnly` cookie; see `src/server/desktop-access.ts`. Other apps on
  the device get a 403.

## Known limits

- `@resvg/resvg-js` ships a library aligned for 4 KB memory pages only. Devices
  using 16 KB pages need a rebuilt one or its WebAssembly version.
- C# exercises need the .NET SDK, which does not exist for Android.
- Android may stop the server while the app is in the background.
