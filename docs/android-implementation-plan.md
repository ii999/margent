# Android client implementation plan

The first Android release targets Android 13 and newer (`minSdk = 33`, `compileSdk = 36`, `targetSdk = 36`) and matches the feature scope of the [iOS shell](../apps/ios/README.md). Readers install a signed APK with a published SHA-256 checksum from GitHub Releases, without depending on Google Play Services. The application is a thin native shell written in Kotlin and Jetpack Compose that hosts the desktop's web core in Android System WebView over the [version 1 mobile service protocol](mobile-pairing-protocol.md). It holds no library and runs no agent.

Adapting reading controls to small screens and persisting mobile-local reading preferences belong to subsequent mobile reading work, matching the current boundary of the iOS client.

## Native shell, web core, and protocol responsibilities

| Owner | Responsibilities |
| --- | --- |
| Android shell in `apps/android` (Kotlin, Jetpack Compose, OkHttp, CameraX, bundled ML Kit Barcode Scanning, AndroidX WebKit) | Owns the welcome screen, QR code scanner, paired desktop list, full-screen connection states, TLS public-key pinning, encrypted credential storage, isolated WebView transport, Recents privacy protection, edge-to-edge system bar styling, system back handling, and external link dispatch. |
| Isolated reader in Android System WebView (`packages/web`) | Renders the library and document surface served by the paired desktop, composes patches in memory, manages scrolling and pagination, runs the event-stream reconnection loop, publishes its paper background via `<meta name="theme-color">`, and exposes **Settings › General › Computers › Manage…** to open the native desktop list. |
| Shared desktop service and protocol (`packages/protocol`, `packages/service`) | Owns the library, agent runtime, model credentials, TLS mobile listener, pairing code lifecycle, enrollment records, version negotiation, per-device reading positions, and desktop-only route enforcement on both macOS and Windows hosts. |

### Shared mobile bridge hook

`packages/web/src/connection.ts` and `packages/web/src/shell.ts` currently detect a mobile shell through `window.webkit?.messageHandlers?.margentConnection`. Extend both files to check a platform-neutral `window.__margentMobile` handle first while retaining `window.webkit?.messageHandlers?.margentConnection` as a fallback, matching the existing `window.__margentWindows` pattern in [shell.ts](../packages/web/src/shell.ts). The handle supports the five connection events (`authorize`, `offline`, `live`, `revoked`, `computers`, returning `Promise<boolean>`) plus an `openExternal(url)` action so [shell.ts](../packages/web/src/shell.ts#L528-L535) can hand external `http`, `https`, and `mailto` links directly to the Android shell instead of relying on `window.open`.

To remain compatible with desktop hosts serving an earlier v1 web core bundle, the Android document-start script exposes `window.__margentMobile` and aliases `window.webkit.messageHandlers.margentConnection` to the same native handler. The protocol versions remain `pairing = 1`, `service = { min: 1, max: 1 }`, and `bridge = { min: 1, max: 1 }` as defined in [mobile.ts](../packages/protocol/src/mobile.ts).

## Isolated reader transport and security boundary

Every pairing secret, device credential, API write, image load, and event-stream upgrade must authenticate the paired desktop's host, port, and TLS public key before transmitting data, and the web view must never receive the credential or the desktop's endpoint. On Android, `WebViewClient.shouldInterceptRequest` does not expose HTTP request bodies for write methods (`POST`, `PUT`, `PATCH`, `DELETE`), does not receive WebSocket handshakes, and non-HTTPS custom schemes lose Chromium secure-context guarantees (`crypto.randomUUID()`, ES module loading, and standard Content Security Policy behavior). The Android transport addresses these constraints without opening a local `127.0.0.1` proxy port that other apps on the device could reach. This transport design remains provisional until it passes the physical Android hardware checks in Phase 4 (`Mobile connection infrastructure` step 1).

### Virtual reader origin, CSP rewriting, and resource interception

- **Isolated HTTPS origin.** WebView loads `https://reader.margent.internal/` (a synthetic origin with no DNS resolution) and appends the saved opaque route fragment `#/read/...` when reopening a document.
- **Fail-closed `shouldInterceptRequest`.** `shouldInterceptRequest` **never returns `null`**. Only `GET` and `HEAD` requests targeting `https://reader.margent.internal` (HTML, JavaScript bundles, stylesheets, fonts, imported assets under `/api/sources/.../assets/...`, and agent-fetched images under `/api/sources/.../fetched/...`) are fulfilled over the session's pinned `OkHttpClient` with `Authorization: Bearer <credential>`. Every other request—including non-`GET`/`HEAD` requests to `https://reader.margent.internal` (such as form posts, `XMLHttpRequest`, or beacons) and every request to another origin or scheme (`http`, `https`, `ftp`, `file`, `content`)—returns an immediate empty error `WebResourceResponse` without touching the network.
- **Response headers and CSP rewriting.** Every intercepted response sets `Cache-Control: no-store` and preserves `Content-Type`, `X-Content-Type-Options`, and `Referrer-Policy`. Because [transport.ts](../packages/service/src/transport.ts#L486-L499) sends both the HTTPS and WSS desktop origins in `connect-src`, the shell rewrites `https://<host>:<port>` to `https://reader.margent.internal` and **strips `wss://<host>:<port>` from `connect-src` entirely**, leaving only `connect-src https://reader.margent.internal`. Omitting the desktop `wss://` origin prevents leaking the desktop endpoint into WebView and blocks raw WebSocket handshakes at Chromium's CSP layer. `WebResourceResponse` sets an explicit MIME type without parameters, a separate character encoding for text responses (`null` for binary assets), the HTTP status code, and a non-empty reason phrase.
- **Redirects and revocation.** HTTP 3xx redirects from the desktop are refused without following. An HTTP 401 response from the pinned host fails the WebView request and triggers session revocation rather than passing an unauthenticated state to the page.
- **Service Worker lockdown.** Because `https://reader.margent.internal` is an HTTPS secure context, the shell configures `ServiceWorkerControllerCompat` with `WebSettings.LOAD_NO_CACHE`, `allowFileAccess = false`, `allowContentAccess = false`, and a `ServiceWorkerClientCompat.shouldInterceptRequest` implementation that fails closed on every request.

### Native API `fetch` and event-stream bridges

- **Document-start injection and origin-locked messaging.** Using AndroidX WebKit (`WebViewCompat.addDocumentStartJavaScript` and `WebViewCompat.addWebMessageListener`), the shell attaches its bridge strictly to the single allowed origin `https://reader.margent.internal` and accepts messages only from the main frame. On teardown, the shell calls `WebViewCompat.removeWebMessageListener` and ensures retired `JavaScriptReplyProxy` handles ignore late callbacks.
- **Defense-in-depth page confinement.** Alongside the stripped CSP `connect-src`, `assets/reader-bridge.js` disables direct `window.WebSocket`, `window.EventSource`, and `navigator.sendBeacon` calls so the page reaches the desktop solely through the bridged API and event-stream interfaces.
- **API `fetch` forwarding.** Every service API call in the web core goes through `fetch` in [api.ts](../packages/web/src/api.ts) with JSON or empty bodies. `reader-bridge.js` wraps same-origin `/api/*` `fetch` calls and sends method (`GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`), path and query, forwarded headers (`Content-Type`, `Accept`, `X-Margent-Client`), UTF-8 body, and `AbortSignal` cancellations across the `WebMessageListener` to the session's pinned `OkHttpClient`. The **native side** independently validates that the requested path normalizes under `/api/` (rejecting scheme, host, or path-traversal overrides), enforces the allowed method set and 2 MiB body cap, refuses HTTP 3xx redirects without following them, and triggers `onRevoked` on HTTP 401 without exposing an unauthenticated state to the page. In `reader-bridge.js`, HTTP `204 No Content` responses are reconstructed with a `null` body (`new Response(null, { status: 204 })`). Non-origin `fetch` calls reject immediately.
- **Reading-position flush tracking.** The native transport recognizes `PUT /api/sources/<sourceId>/position` requests and tracks pending, saved, and failed state so desktop switching can wait up to 3 seconds after invoking `window.margent?.prepareToClose?.()` for the desktop to acknowledge the write before disposing of the session.
- **Event-stream bridge.** `reader-bridge.js` defines `window.margentOpenEventSocket` (the same contract consumed by [connection.ts](../packages/web/src/connection.ts) and implemented on iOS in [ReaderSocket.js](../apps/ios/Margent/ReaderSocket.js)), backed by `OkHttpClient.newWebSocket` on the session's pinned client. The native side accepts only `/events` upgrades on the paired endpoint and forwards text frames and WebSocket close codes. Receiving close code `4001` does not discard credentials by itself; the session confirms revocation with an authenticated HTTPS `POST /mobile/session` check (matching [ReaderSession.swift](../apps/ios/Margent/ReaderSession.swift#L289-L291)). An HTTP `401` on the WebSocket upgrade handshake also triggers revocation confirmation.
- **Fail-closed WebView feature check.** Before loading a reader, the shell checks `WebViewFeature.isFeatureSupported` for `WEB_MESSAGE_LISTENER` and `DOCUMENT_START_SCRIPT`. If Android System WebView lacks either capability, the session enters an explicit `Failed` state instructing the reader to update Android System WebView rather than falling back to a weaker transport.
- **External links, navigation, and SSL errors.** Document link clicks in `packages/web` call `shell.openExternal(url)`, which routes through `window.__margentMobile.openExternal(url)` to native `ACTION_VIEW` after verifying an `http`, `https`, or `mailto` scheme. For compatibility with earlier v1 web core bundles where `shell.openExternal` falls back to `window.open(url, "_blank", "noopener,noreferrer")`, the shell sets `setSupportMultipleWindows(false)`, returns `false` from `WebChromeClient.onCreateWindow`, intercepts user-activated external `window.open` calls in `reader-bridge.js` to dispatch the same `openExternal` bridge call, and restricts `shouldOverrideUrlLoading` to main-frame navigation within `https://reader.margent.internal` (opening user-activated `http`/`https`/`mailto` links via `ACTION_VIEW` and cancelling all other navigation). `onReceivedSslError` unconditionally calls `handler.cancel()`.

### TLS public-key pinning (`PinnedConnection`)

Each `ReaderSession` and pairing exchange creates a dedicated `OkHttpClient` (plus a derived WebSocket client sharing its connection configuration with `readTimeout(0)` so idle event streams are not closed by HTTP read timeouts) configured with:

- `cache(null)`, `cookieJar(CookieJar.NO_COOKIES)`, `followRedirects(false)`, `followSslRedirects(false)`, and an 8-second timeout for HTTP requests.
- **URL-level confinement before connecting.** An OkHttp interceptor and `contains(url)` validator verify that every request and upgrade targets `https` (or `wss`), the pairing's exact canonical host (IPv4 literal or bare IPv6 address without brackets), the exact port (`1024..65535`), and carries no userinfo.
- **Peer-aware `X509ExtendedTrustManager`.** Uses `X509ExtendedTrustManager` (inspecting the `Socket` or `SSLEngine` peer host and port) to verify that the connected peer matches the pinned host and port and that the leaf certificate carries an `ECPublicKey` on P-256 (`secp256r1`) whose 65-byte uncompressed X9.63 encoding (`0x04 || X(32B) || Y(32B)`) hashes with SHA-256 to `pin`. A renewed certificate generated for the same P-256 key continues to match. A thread-safe mismatch counter increments only when the key fails to match so `HostClient` distinguishes `identityChanged` from `unreachable`.
- **Strict `HostnameVerifier`.** Confirms that the negotiated hostname matches the exact canonical host (bare IPv6 without brackets) and `session.peerPort == expectedPort`.

The application manifest references a `network_security_config.xml` that disables cleartext traffic globally (`cleartextTrafficPermitted="false"`).

### Credential storage and WebView non-persistence

- **Encrypted pairings.** Paired desktop records (`pin`, `endpoint`, `name`, `deviceId`, `credential`), indexed by `pin`, are encrypted with an app-specific `AndroidKeyStore` AES-256-GCM key (`PURPOSE_ENCRYPT | PURPOSE_DECRYPT`, `BLOCK_MODE_GCM`, `ENCRYPTION_PADDING_NONE`) using a fresh random 12-byte IV per write, a 128-bit authentication tag, and associated data (AAD) binding the storage schema version, then written atomically to app-private files. Decryption or I/O failures surface an explicit storage-error notice without silently wiping saved pairings. Deprecated `EncryptedSharedPreferences` is not used.
- **Backup exclusion.** The manifest sets `android:allowBackup="false"` and declares `android:dataExtractionRules` and `android:fullBackupContent` rules excluding pairing and route storage from cloud backup and device-to-device transfer.
- **Opaque route persistence.** Separate unencrypted preferences store only the last opened desktop `pin` and per-desktop `/read/<sourceId>...` route fragments, containing no document text or credentials, so relaunch reopens the same document only after a fresh authenticated `POST /mobile/session`.
- **No offline library recovery.** Because Android WebView does not provide an ephemeral `WKWebsiteDataStore` equivalent, each reader configures `WebSettings.LOAD_NO_CACHE`, `domStorageEnabled = false`, `databaseEnabled = false`, `allowFileAccess = false`, `allowContentAccess = false`, and disables cookies globally via `CookieManager.getInstance().setAcceptCookie(false)`. On session creation and teardown, the shell clears WebView cache, history, form data, cookies, and `WebStorage`. The Activity never calls `WebView.saveState`, and process death or Activity recreation always starts behind a native placeholder until `POST /mobile/session` succeeds.

## Application surfaces and Android system behavior

The user interface follows the iOS shell's state machine and screen hierarchy while adopting native Android patterns:

- **Welcome screen.** Displayed when no desktop is paired, explaining that the library lives on the desktop computer and offering **Pair a Computer** (matching `desktops.pair` in [Localizable.xcstrings](../apps/ios/Margent/Localizable.xcstrings)).
- **Edge-to-edge reader.** Once the authenticated event stream reports `live`, WebView fills the screen with no native top bar. `reader-bridge.js` watches `<meta name="theme-color">` via `MutationObserver` and reports the paper color to the Activity so `WindowInsetsControllerCompat` updates status and navigation bar contrast for Light, Sepia, Dark, and OLED themes. Safe-area clearance is verified against `env(safe-area-inset-*)` in System WebView. If any target WebView reports `0px` insets, `WindowInsetsCompat` (`systemBars() or displayCutout()`) values are bridged into CSS fallback custom properties consumed by `:root[data-mobile-client] #root` and the mobile connection notice (in [styles.css](../packages/web/src/styles.css#L538-L544) and [App.tsx](../packages/web/src/App.tsx#L242), or via a scoped style override in `reader-bridge.js` for earlier desktop bundles), keeping dialogs full-screen while `#root` stays clear of cutouts and gesture bars.
- **Full-screen connection states.** While the reader cannot display (`checking`, `loading`, `unreachable`, `incompatible(phone | desktop | both)`, `identityChanged`, `failed`), a native full-screen state replaces it with an explicit retry or update action and a top-end **Computers** button. During a transient outage after the reader is live, WebView stays visible with the current passage and loaded images while the web core displays its nonblocking reconnecting notice.
- **Computers modal bottom sheet.** Opened from web core **Settings › General › Computers › Manage…** or from any connection screen. Lists paired desktops sorted by name, marks the active desktop, switches desktops (hiding the current view, flushing the reading position for up to 3 seconds, retiring the old session so late callbacks are ignored, and reporting an unconfirmed save), launches QR pairing, renames a desktop, and forgets a desktop after confirmation.
- **QR scanner and permissions.** Built with **CameraX** and **bundled ML Kit Barcode Scanning** (`com.google.mlkit:barcode-scanning`, requiring no Google Play Services). Requests `CAMERA` permission on demand and provides denial guidance with an **Open Settings** action (`ACTION_APPLICATION_DETAILS_SETTINGS`). The welcome screen and **Computers** sheet offer **Paste pairing code** without opening the camera. The scanner also accepts pasted codes.
- **Pairing rules.** `PairingCode.decode` validates `version` before inspecting v1 fields or opening any network connection, reporting whether the phone or desktop needs an update. The device name sent to `POST /mobile/pair` is trimmed and sanitized to 1–100 non-control characters ([mobile.ts](../packages/protocol/src/mobile.ts#L73)), falling back to `"Android"`. Scanning an address already saved under a different `pin` requires explicit confirmation and never sends the earlier credential. Scanning a new address for a saved `pin` verifies the saved credential with `POST /mobile/session` at the new pinned endpoint first, sending it as bearer proof on `200`, discarding it on `401`, retaining it on `409`, and retrying on network failure.
- **Local network access.** Declares `INTERNET` and prepares permission handling and denial recovery for Android 16+ local-network access controls (`ACCESS_LOCAL_NETWORK`), surfacing an actionable **Open Settings** prompt when local-network access blocks LAN pairing or reconnection.
- **Recents privacy.** Calls `Activity.setRecentsScreenshotEnabled(false)` (native on API 33+) so Android Recents does not capture library text or images while leaving intentional user screenshots and `adb screencap` diagnostics functional.
- **System back navigation.** Predictive back is enabled on API 36, which requires `OnBackPressedCallback.isEnabled` to be known synchronously before a back gesture starts. `reader-bridge.js` pushes modal-open state and hash route changes (`#/read/...` vs `#/`) to native state so back navigation operates deterministically in priority order: dismiss an open native scanner or Computers sheet, dismiss an open web core dialog via `Escape`, navigate from `#/read/...` back to the library `#/`, and disable the callback at the root library screen with no open modal so the system exits cleanly.
- **Bilingual copy and lint.** All native copy lives in `apps/android/app/src/main/res/values/strings.xml` (English) and `apps/android/app/src/main/res/values-zh-rCN/strings.xml` (Simplified Chinese). [check-messages.mjs](../scripts/check-messages.mjs) is extended so `pnpm lint` fails when any Android string key or format placeholder diverges between English and Simplified Chinese.

## Module layout

```text
apps/android/
  build.gradle.kts
  settings.gradle.kts
  gradle.properties
  gradle/libs.versions.toml
  README.md
  app/
    build.gradle.kts
    src/main/
      AndroidManifest.xml
      assets/reader-bridge.js
      res/
        values/strings.xml
        values-zh-rCN/strings.xml
        xml/network_security_config.xml
        xml/data_extraction_rules.xml
        xml/backup_rules.xml
      java/app/margent/android/
        MainActivity.kt
        protocol/
          MobileVersions.kt
          PairingCode.kt
          PinnedConnection.kt
          HostClient.kt
        storage/
          PairedDesktop.kt
          PairedDesktopStore.kt
          ReaderPlaceStore.kt
        reader/
          ReaderTransport.kt
          ReaderSession.kt
        ui/
          AppViewModel.kt
          MargentRoot.kt
          WelcomeScreen.kt
          ReaderScreen.kt
          ComputersSheet.kt
          PairingScannerScreen.kt
          ConnectionScreens.kt
    src/test/java/app/margent/android/
      ... (JVM unit tests and real-service protocol integration tests)
```

## Implementation phases

Phases 1 through 3 deliver a complete Android client verified on JVM tests and the Android Emulator against a local Margent desktop host (Windows or macOS). Phase 4 completes physical Android hardware qualification against both Windows and macOS hosts, updates the architecture and decisions documents, completes independent security review, and delivers the signed Release APK.

### 1. Project scaffold, shared bridge hook, and protocol core

**Reuse.** Follow the v1 wire contract in [mobile-pairing-protocol.md](mobile-pairing-protocol.md), the schemas in [mobile.ts](../packages/protocol/src/mobile.ts), and the state semantics of [PairingCode.swift](../apps/ios/Margent/PairingCode.swift), [PinnedConnection.swift](../apps/ios/Margent/PinnedConnection.swift), [HostClient.swift](../apps/ios/Margent/HostClient.swift), and [PairedDesktops.swift](../apps/ios/Margent/PairedDesktops.swift).

**Work.** Create the Gradle Kotlin DSL and Jetpack Compose project in `apps/android` targeting `minSdk = 33`, `compileSdk = 36`, and `targetSdk = 36`. Add `window.__margentMobile` (including `openExternal`) in [connection.ts](../packages/web/src/connection.ts) and [shell.ts](../packages/web/src/shell.ts) while keeping WebKit compatibility. Add English and Simplified Chinese `strings.xml` files and extend [check-messages.mjs](../scripts/check-messages.mjs) to validate them. Implement `PairingCode`, `MobileVersions`, `PinnedConnection`, `HostClient`, `PairedDesktopStore` (Android Keystore AES-GCM with fresh 12-byte IV, 128-bit tag, and schema AAD), and `ReaderPlaceStore`.

**Acceptance.** `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `./gradlew testDebugUnitTest` pass. Automated JVM tests against a live local Node.js Margent service confirm:

- QR payloads with a newer or older `version` classify the update target without sending a request or mutating saved pairings.
- Pairing and session checks work over both IPv4 and bracketed IPv6 (`https://[...]:port`) endpoints, reject a mismatched TLS public key before transmitting any secret or credential, accept a renewed certificate carrying the same P-256 key, refuse 3xx redirects, and reject an alternate port carrying the same key.
- Single-use code redemption, bare `403` refusal on reuse or expiry, re-pairing at a new address with bearer proof preserving `deviceId`, `401` revocation, and `409` version incompatibility (`phone`, `desktop`, `both`) match the protocol contract.

### 2. Isolated WebView transport and emulator validation

**Reuse.** Preserve the desktop web core's `api.ts`, `connection.ts`, and `ReaderSocket` behavior without modifying desktop routes or opening a loopback proxy.

**Work.** Implement `assets/reader-bridge.js`, `ReaderTransport` (fail-closed `shouldInterceptRequest` for `GET`/`HEAD` on `https://reader.margent.internal`, CSP rewriting stripping desktop `wss://`, `ServiceWorkerControllerCompat` lockdown, `WebMessageListener` for `/api/*` `fetch` and `/events` WSS with native path/method/size validation and `PUT /api/sources/:id/position` tracking, external link dispatch via `openExternal` and `shouldOverrideUrlLoading`, fatal SSL error handling, and WebView storage lockdown), and `ReaderSession` (lifecycle phases, 20-second startup bound, 3-second pre-load retry loop, and retirement isolation).

**Acceptance.** Running on an Android Emulator (API 36) paired with a local Margent desktop host (Windows or macOS) via the Debug Paste action:

- Open a document containing both imported and agent-fetched images, scroll to a new passage, and confirm the normal `PUT /api/sources/:id/position` write succeeds with HTTP 204 over the bridge.
- Destroy the reader, create a fresh reader with empty state, reauthenticate, and confirm the host returns the newly saved passage.
- Apply an edit on the desktop and verify it arrives live in the phone reader over the bridged WSS stream.
- Tap an external link in a document and verify it opens in the system browser without navigating the reader WebView.
- Open one document on two enrolled clients sharing the same `clientId`, save distinct passages on each, start and reply in a conversation omitting positions, and verify each turn uses its initiating device's passage and routes `navigate` and `conversationPopover` only to the initiating window.
- Force-stop the Android process (`am force-stop`), disconnect the desktop, and relaunch: confirm the app starts behind a native placeholder and cannot restore any library page, image, cookie, or history offline.
- Confirm that non-origin HTTP, WSS, file, and non-`GET`/`HEAD` requests from the page fail closed, that the delivered CSP never contains the desktop `wss://` or `https://` endpoint, and that replacing the host TLS key or redirecting to an alternate port transmits zero credentials.

### 3. Complete native UI, lifecycle, and emulator acceptance

**Reuse.** Follow the user flows, alerts, and state transitions in [AppModel.swift](../apps/ios/Margent/AppModel.swift), [RootView.swift](../apps/ios/Margent/RootView.swift), and [Scanner.swift](../apps/ios/Margent/Scanner.swift).

**Work.** Build `AppViewModel`, `WelcomeScreen`, `ReaderScreen`, `ConnectionScreens`, `ComputersSheet`, `PairingScannerScreen` (CameraX + bundled ML Kit + Debug Paste), identity-change confirmation, 3-second position flush before desktop switching, `Activity.setRecentsScreenshotEnabled(false)`, edge-to-edge safe-area handling, `<meta name="theme-color">` status bar synchronization, and synchronous predictive back handling via `OnBackPressedDispatcher`. Complete all English and Simplified Chinese copy.

**Acceptance.** Exercised on the Android Emulator against a local Margent desktop application (and a second local desktop instance for multi-host checks):

- Switch between two paired desktops (including an unreachable desktop whose position save times out after 3 seconds and reports an unconfirmed save), and verify late responses or close events from a retired session never affect the active desktop's view or pairing state. Verify that reusing desktop A's former address for desktop B prompts for explicit pairing and never sends A's credential to B.
- Verify overlapping protocol version ranges reopen the saved passage without rescanning, and incompatible version responses (`409`) conceal the reader, issue zero library requests, retain the pairing, and recover after compatible versions return.
- Verify online revocation (close code `4001` confirmed by HTTPS `POST /mobile/session`) and offline revocation (`401` on foreground return) discard the affected desktop's reader and credential and report removal.
- Verify transient outages—both host unavailability and dropping only the document event stream—retain the current passage and loaded images under the nonblocking reconnecting notice and automatically recover when the desktop returns. Also verify automatic reconnection after a desktop service restart without rescanning, and backgrounding/foregrounding the emulator during an outage while checking Recents privacy and return transitions.
- Verify system bar contrast follows Light, Sepia, Dark, and OLED paper themes, predictive back moves cleanly across sheets, web dialogs, reader, and library, and `pnpm lint` passes with complete English and Simplified Chinese translations.

### 4. Physical device qualification, macOS pairing, security review, and APK release

**Reuse.** Follow the hardware qualification checks from step 1 and the production pairing matrix in [Mobile connection infrastructure](implementation-plan.md#mobile-connection-infrastructure).

**Work.** Run the step 1 hardware transport checks and full pairing matrix on a physical Android phone (Android 13–16) paired with both the installed Windows desktop application and the signed macOS desktop application. Exercise a system-trusted replacement certificate (established first by an unpinned, credential-free control request returning HTTP 200) across native pairing, top-level navigation, a subresource, and WSS with connection reuse and TLS session resumption disabled, confirming zero credentials reach the replacement key. Exercise bracketed IPv6 pairing and reading, real camera QR scanning, camera and local-network permission denial and recovery (including Android 16's opt-in `RESTRICT_LOCAL_NETWORK` compat toggle where applicable), physical host sleep and Wi-Fi interruption with measured notice and recovery timings, background/foreground transitions during outages, and real process death. Record the qualified Android transport, pinning, and credential mechanism in [directions.md](directions.md#connection-between-mobile-and-desktop) and [architecture.md](architecture.md#service-and-clients). Complete an independent security review of `PinnedConnection`, `PairedDesktopStore`, `ReaderTransport`, `reader-bridge.js`, and the shared mobile boundary. Document local build, emulator, and release signing steps in `apps/android/README.md`, and produce a signed Release APK and SHA-256 checksum for GitHub Releases.

**Acceptance.**

- Both Android rows (`macOS × Android` and `Windows × Android`) of the [pairing matrix](implementation-plan.md#mobile-connection-infrastructure) pass on physical hardware, recording the Android OS, `targetSdk`, Android System WebView, and desktop versions along with accepted outage notice and recovery bounds.
- The system-trusted replacement-certificate negative control transmits zero secrets or credentials across all four pinned paths on first use and reconnect.
- [directions.md](directions.md#connection-between-mobile-and-desktop) and [architecture.md](architecture.md#service-and-clients) record the qualified Android transport, pinning, and credential mechanism.
- Independent security review of the Android transport, pinning, credential storage, and route isolation passes with no unresolved blocking findings.
- The signed Release APK installs and pairs on a physical Android phone without Google Play Services, passes SHA-256 checksum verification, and passes all desktop-only route refusal and path-redaction checks.

## Risks and mitigations

| Risk | Consequence | Mitigation |
| --- | --- | --- |
| Android System WebView reports `0px` for `env(safe-area-inset-*)` on some versions or OEM builds. | Reader content or floating controls sit behind the status bar, display cutout, or navigation gesture bar. | Verify `env(safe-area-inset-*)` in Phase 2 on the emulator and in Phase 4 on hardware; inject `WindowInsetsCompat` values into CSS fallback properties consumed by `styles.css`/`App.tsx` (or via a scoped override in `reader-bridge.js`) if any target WebView omits them. |
| Android 16+ local-network permission (`ACCESS_LOCAL_NETWORK`) silently drops LAN packets when denied. | Pairing or reconnection fails as a generic timeout without guiding the reader to re-enable access. | Target API 36, test with Android 16's `adb shell am compat enable RESTRICT_LOCAL_NETWORK <package>` flag, inspect permission state when available on the device OS, and surface an **Open Settings** recovery path verified in Phase 4. |
| WebView persists HTTP cache, cookies, Service Worker caches, or navigation history across process death. | Library content remains viewable offline after revocation or process termination. | Disable disk cache, cookies, DOM storage, and file/content access; lock down `ServiceWorkerControllerCompat`; clear all WebView data on session start and teardown; never save WebView state; verify after `am force-stop` in Phase 2. |
| Older Android System WebView lacks `WEB_MESSAGE_LISTENER` or `DOCUMENT_START_SCRIPT`. | The isolated `fetch` and WSS bridges cannot initialize. | Require API 33+ and check `WebViewFeature.isFeatureSupported` upfront; fail closed with an update-WebView prompt rather than weakening isolation. |
| Camera QR scanning depends on Google Play Services. | Devices without Play Services cannot scan pairing codes. | Bundle ML Kit Barcode Scanning (`com.google.mlkit:barcode-scanning`) with CameraX inside the APK so scanning runs fully on-device without Play Services. |
