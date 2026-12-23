# Margent for Android

The Android application is a native Kotlin and Jetpack Compose shell that reads from a Margent desktop directly by IP on the local network or through an [HTTPS domain](../../docs/mobile-pairing-protocol.md#https-domain-setup). The desktop manages the library and runs the agent. The phone keeps private copies for offline reading. The paired desktop serves its web core, library, and event stream over the [mobile protocol](../../docs/mobile-pairing-protocol.md), and the shell hosts that web core in Android System WebView behind an isolated native transport. [Android client implementation plan](../../docs/android-implementation-plan.md) describes the architecture and qualification stages.

## Requirements

- Android 13 or newer (`minSdk = 33`, `compileSdk = 36`, `targetSdk = 36`).
- JDK 21 and the Android SDK (`platforms/android-36`, `build-tools/36.1.0`).
- Node.js 22.19 or newer and pnpm at the repository root (used to build the desktop service and web core for protocol integration tests).
- A Margent desktop (macOS or Windows) with mobile access turned on in **Settings › Mobile**.

## Building and testing

From the repository root, build the workspace service and web core once:

```sh
pnpm build
```

Then run the Android JVM unit tests and live-service TLS protocol integration tests, and build the Debug APK:

```sh
cd apps/android
./gradlew testDebugUnitTest assembleDebug
```

On Windows PowerShell, invoke `.\gradlew.bat testDebugUnitTest assembleDebug` from `apps\android`.

To install and run on a connected Android device or emulator:

```sh
adb install -r apps/android/app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n app.margent.android/.MainActivity
```

To pair without a camera, open **Settings › Mobile** on the computer and show a code. Choose **Copy pairing code** on Windows or **Copy code** on the Mac. Transfer the complete text privately to your Android device and copy it there. Tap **Paste pairing code** on the welcome screen or in **Computers**. The scanner also offers **Paste**. The code works once and expires after two minutes.

Debug builds also accept a pairing payload directly on launch for emulator testing:

```sh
adb shell am start -S -n app.margent.android/.MainActivity --es pairing_code '<json>'
```

## Gestures and foldable layouts

The Android app handles window changes, toolbars and panels. The paired desktop serves the touch handlers for the library and document, so build and deploy the matching web core along with the APK.

- Pull down from the top of the library to refresh. **More Tools › Refresh Library** remains available.
- In **Pages**, swipe left to advance or right to go back. The page follows the drag using the selected transition. **None** turns on release. A tap on prose toggles the tools, and a long press selects text. Links, annotations and horizontally scrolling code keep their own gestures.
- In **Appearance**, choose **Pages** and switch on **Two pages** for a wide landscape window. A book-style fold places one page on each side of the hinge when both fit. Opening a panel temporarily returns the document to one pane. In tabletop posture the document stays above the fold.
- In **Appearance**, swipe between Reading, Text and Styles, or tap a tab. Font and color rows scroll independently.
- Compact windows use bottom sheets. A flat window with space for a 300 dp panel and a 360 dp document opens tools alongside the live reader or library. Both panes share the same paper color across all four themes. Close the panel with **Done** or Back. A separating hinge places tools on the left in book posture or below the document in tabletop posture. The contents filter moves above the keyboard while typing in tabletop posture.

For device checks, run `./gradlew connectedDebugAndroidTest` on an emulator. With a paired desktop, open a book on the cover display, unfold with Contents or Appearance open, then rotate in half-open posture. Check that the current passage remains visible, controls avoid the hinge and the contents filter stays usable with the keyboard open. The web gesture tests run from the repository root with `pnpm --filter @margent/web exec playwright test android-interactions.spec.ts mobile-small-screen.spec.ts --browser chromium`.

## Reading offline

Update both apps and connect to your paired computer once. Margent saves books you open and the five most recent additions automatically. You can reopen downloaded chapters after a restart, search saved content, turn pages and change appearance. The phone saves your place locally, then syncs it when the computer reconnects. Agent actions, edits and computer settings resume automatically.

The app encrypts the native cache with a separate Android Keystore key in private no-backup storage. Each enrollment has a separate directory. Forgetting the computer or receiving a confirmed revocation clears that directory and any unsynced positions. [Offline reading](../../docs/mobile-pairing-protocol.md#offline-reading) explains what happens when only part of a book has downloaded.

## What the shell does

- **[Live voice](../../docs/architecture.md#voice).** WebView asks for microphone access only for the local reader. The shell checks that the same document is still visible when Android returns the permission result. The app declares `MODIFY_AUDIO_SETTINGS` so [Chromium can select the recording device](https://chromium.googlesource.com/chromium/src/media/+/refs/heads/main/base/android/java/src/org/chromium/media/AudioManagerAndroid.java) after the reader grants `RECORD_AUDIO`. A call requires a connected desktop and ends when the reader goes into the background.
- **The application is the reader.** Before any computer is paired, a welcome screen explains where the library lives and offers pairing. Afterwards, every launch opens the last-used computer (or the first one paired) and checks `POST /mobile/session` while the saved reader opens. The web core fills the screen edge to edge. `<meta name="theme-color">` synchronizes the status and navigation bar contrast with Light, Sepia, Dark, and OLED paper themes. The shell overlays native Jetpack Compose floating toolbars, bottom library search and reader pagination capsules, dropdown menus, and bottom sheets for Contents/Files, Appearance, and Display Options synchronized with the web core's paper theme, accent palette (including Android Material You system accent colors), language, and reading state over `__margentMobileChrome`. Documents open with the tools and system bars hidden. Tap the text to show the reading controls, or swipe from the edge to reveal the system bars temporarily. Predictive back moves cleanly across native sheets, web dialogs and chat, active library search, and the reader before exiting.
- **Computers in Settings.** The General tab of the web core's Settings has a **Computers** row whose **Manage…** action opens a native modal bottom sheet listing paired computers, marking the active computer, switching computers, pairing another, renaming, and forgetting. Full-screen connection states (`checking`, `loading`, `unreachable`, `incompatible`, `identityChanged`, `failed`) keep a **Computers** button in the top corner.
- **Encrypted pairings.** Paired desktops are encrypted with an app-specific `AndroidKeyStore` AES-256-GCM key (fresh 12-byte random IV, 128-bit authentication tag, schema-bound AAD) and written atomically to private `noBackupFilesDir` storage, excluded from cloud backup and device-to-device transfer (`android:allowBackup="false"`, `data_extraction_rules.xml`, and `backup_rules.xml`). Separate unencrypted preferences store only the last desktop pin and opaque `/read/...` route fragments.
- **HTTPS domain.** A version 2 code stores the HTTPS origin. The domain can resolve locally or publicly. For each HTTPS and WSS connection, the native shell forwards pinned TLS through a separate WebSocket with system trust. The temporary loopback endpoint is never saved. The authenticated session supplies the current LAN and domain addresses. Reconnects prefer local HTTPS and fall back to the domain.
- **Automatic discovery.** Android NSD looks for `_margent._tcp` on the local network when a paired desktop moves. The app verifies the original TLS key before sending the saved credential and updates the endpoint only after the session succeeds.
- **Pairing and TLS pinning.** `PairingCode.decode` checks `version` before inspecting transport-specific fields or making network calls. `PinnedConnection` enforces endpoint confinement before connecting, verifies peer host/port and the leaf certificate's 65-byte uncompressed X9.63 P-256 public-key SHA-256 pin in `X509ExtendedTrustManager`, and rechecks the canonical bare host, peer port, and pin in `HostnameVerifier`. Re-pairing a saved pin at a new address verifies the saved credential via `POST /mobile/session` first and sends it as bearer proof on HTTP 200; scanning an existing address with a different pin asks for explicit confirmation and omits the previous credential.
- **Isolated reader transport.** WebView loads the synthetic origin `https://reader.margent.internal/` with disk cache, cookies, DOM storage, file access, content access, and multiple windows disabled, and locks down `ServiceWorkerControllerCompat`. `shouldInterceptRequest` never returns `null`: it serves saved resources or sends `GET`/`HEAD` requests for `https://reader.margent.internal` over the pinned `OkHttpClient`, sets `Cache-Control: no-store`, rewrites the HTTPS origin in `Content-Security-Policy`, and strips the desktop `wss://` origin completely. `assets/reader-bridge.js` bridges reading records, `/api/*` `fetch` calls, `/events` WebSockets, `openExternal`, theme color, and modal/route state over an origin-locked `WebMessageListener` while disabling raw `WebSocket`, `EventSource`, and `navigator.sendBeacon`. SSL errors in WebView are unconditionally fatal.
- **Recents privacy and lifecycle.** `MainActivity` sets `setRecentsScreenshotEnabled(false)` (native on API 33+), purges WebView data across cold starts and teardowns, flushes reading positions for up to 3 seconds when switching desktops, retires old sessions so late callbacks have no effect, and confirms revocation close code `4001` via HTTPS `POST /mobile/session` before discarding credentials.
- **Interface copy.** English copy lives in `app/src/main/res/values/strings.xml` and Simplified Chinese copy in `app/src/main/res/values-zh-rCN/strings.xml`. `node scripts/check-messages.mjs` (part of `pnpm lint`) fails when a key or placeholder differs between the two catalogs.
