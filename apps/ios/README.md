# Margent for iOS

The iOS application is a native shell that reads from a Margent desktop directly by IP on the local network or through an [HTTPS domain](../../docs/mobile-pairing-protocol.md#https-domain-setup). It holds no library and runs no agent. The paired desktop serves its web core, library and event stream over the [mobile protocol](../../docs/mobile-pairing-protocol.md), and the shell shows that web core in a `WKWebView`. [Service and clients](../../docs/architecture.md#service-and-clients) in the architecture describes the roles of the desktop service and its clients.

## Requirements

- Xcode 27 or newer.
- iOS 17 or newer on the phone or simulator. Scanning a pairing code needs a camera that supports `DataScannerViewController`, which the simulator lacks.
- A Margent desktop (macOS or Windows) with mobile access turned on in **Settings › Mobile**.

## Building and running

Build for the simulator from the repository root:

```sh
xcodebuild -project apps/ios/Margent.xcodeproj -scheme Margent -configuration Debug \
  -destination 'platform=iOS Simulator,name=iPhone 17' -derivedDataPath apps/ios/build/DerivedData build
```

To run on an iPhone, create `apps/ios/BuildSupport/Local.xcconfig`, which Git ignores, with the development team that signs the application:

```
DEVELOPMENT_TEAM = ABCDE12345
```

Then select the iPhone in Xcode and run the `Margent` scheme. The application icon is the macOS application's `AppIcon.icon`, which the project references from `apps/macos/Margent`.

To pair without a camera, open **Settings › Mobile** on the computer and show a code. Choose **Copy pairing code** on Windows or **Copy code** on the Mac. Transfer the complete text privately to the iPhone or simulator clipboard. You can use Universal Clipboard on a Mac and iPhone. Tap **Paste** on the welcome screen or in **Computers**. The scanner also offers **Paste**. The code works once and expires after two minutes.

## What the shell does

- **The application is the reader.** Before any computer is paired, a welcome screen explains where the library lives and offers pairing. Afterwards, every launch opens the computer read from last, or the first one paired, after an authenticated check. The web core keeps its layout clear of the status bar, the home indicator and the screen's corners, its dialogs dim the whole screen, the page publishes its paper color as `theme-color`, and the status bar takes its contrast from that color. On iOS 26 and newer, the shell overlays native SwiftUI Liquid Glass floating toolbars, bottom search and pagination capsules, pull-down menus, and sheet presenters (`margentIOS`) synchronized with the web core's theme, accent color, and reading state; while reading, the top tool capsules and bottom page capsule hide automatically after opening or turning pages and reappear on a single tap on neutral prose.
- **Settings.** On iOS 26 and later, Settings opens a native navigation stack with Computers, Language, Display Options and Appearance. Sheets use the reading theme for both the system material and its contents. The desktop supplies the model, memory, budget and usage panes. On desktops that support opening those panes individually, each appears in Settings and has a back button that returns to the native list. With an older desktop, All Settings opens the full web dialog.
- **Computers.** On earlier iOS releases, open Settings › General › Computers. The computer list shows the current connection and lets readers switch, pair, rename and forget computers. If a computer is unreachable, needs an update or presents a different identity, the connection screen also offers Computers. Forgetting the last computer returns to the welcome screen.
- **Paired desktops.** Each paired desktop is one Keychain item on this device only, under the service `app.margent.paired-desktop`, with the pin of the desktop's TLS public key as its account. The item holds the desktop's endpoint, its display name, the device ID the desktop assigned and the device credential. The user defaults hold only the pin of the desktop opened last and the route of the document read there, which is an opaque source ID, so that a relaunch reopens it after an authenticated check.
- **HTTPS domain.** A version 2 code stores the HTTPS origin. The domain can resolve locally or publicly. For each HTTPS and WSS connection, the native shell forwards pinned TLS through a separate WebSocket with system trust. The temporary loopback endpoint is never saved. The authenticated session supplies the current LAN and domain addresses. Reconnects prefer local HTTPS and fall back to the domain.
- **Automatic discovery.** Bonjour looks for `_margent._tcp` on the local network when a paired desktop moves. The app verifies the original TLS key before sending the saved credential and updates the endpoint only after the session succeeds.
- **Pairing.** The scanner reads the QR code and checks its `version` before anything else: a newer version asks the reader to update the phone, an older one to update the desktop, and neither sends a request. For both versions, the shell accepts the inner HTTPS connection only when the certificate’s P-256 public key hashes to the code’s pin. When the phone already holds a credential for that pin, it first checks that credential at the scanned endpoint with `POST /mobile/session`. A valid credential is sent as proof with the pairing request, so the desktop keeps the phone's device ID and reading positions; a revoked one is discarded first. A code whose endpoint belongs to a saved desktop with a different pin asks the reader to confirm pairing with the new identity and never sends the earlier credential.
- **Reader transport.** The web view loads `margent-reader://reader/` from a fresh nonpersistent data store. A `WKURLSchemeHandler` forwards each request, with its method, body, `Content-Type` and `X-Margent-Client` header, to the pinned endpoint with the bearer credential, and returns the response with `Cache-Control: no-store` and the desktop's content security policy rewritten to the reader origin. `ReaderSocket.js` replaces the page's WebSocket for `/events` with a bridge to a native `URLSessionWebSocketTask` on the same pinned session. A content rule list blocks every HTTP, WebSocket, FTP and file load from the page, and links to web addresses open in the system browser. The web view never receives the credential or the endpoint.
- **Connection lifecycle.** Before the first load, and before every event-stream attempt through the `margentConnection` message `authorize`, the shell checks the enrollment over HTTPS. A 401 from the pinned host, or close code 4001 confirmed by that check, removes the desktop's credential and reader and tells the reader that the desktop removed the phone. HTTP 409 conceals the reader and names the application to update while keeping the pairing. A different key at the endpoint conceals the reader until a matching key returns or the reader scans a new code. An unreachable desktop leaves the current passage on screen while the web core shows its reconnecting notice; before the first load, the shell retries every three seconds and detects a denied Local Network permission with a direct connection attempt.
- **Switching computers.** Choosing another computer hides the reader, asks the web core to store its reading position, and waits up to three seconds for the desktop to acknowledge the write before disposing of the reader. An unconfirmed save is reported in an alert, as is a computer's removal of the phone, after which the shell opens another paired computer or the welcome screen. A retired reader's late responses and close events change nothing.
- **App switcher.** When the scene resigns active, the shell covers the window with a plain view before the system takes its snapshot.
- **Web core on the phone.** The phone omits the library's first-run card, whose steps happen on the computer. On iOS 26 and newer, the web core delegates library and reader toolbars, library display options, contents, and appearance sheets to the native Liquid Glass overlay while keeping full-bleed reading margins. On earlier iOS releases and narrow web viewports, the library header drops its title, folds search into an expandable bar, and replaces the horizontal filter strip with a dropdown menu so Import, Display options, and Settings stay on screen; the reader toolbar condenses secondary tools into a single menu, the selection bar groups extra actions under More actions, and dialogs present as docked bottom sheets with drag-to-dismiss grabbers and dropdown pickers.
- **Interface copy.** The copy is in `Margent/Localizable.xcstrings` and the permission explanations in `Margent/InfoPlist.xcstrings`, both in English and Simplified Chinese. `pnpm lint` fails when a string lacks one of the two translations.

Reading preferences set on the phone, such as theme and text size, last until the reader leaves the desktop.
