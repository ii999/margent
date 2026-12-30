# Margent for iOS

The iOS application is a native shell that reads from a Margent desktop directly by IP on the local network or through an [HTTPS domain](../../docs/mobile-pairing-protocol.md#https-domain-setup). The desktop manages the library and runs the agent. The phone keeps private copies for offline reading. The paired desktop serves its web core, library and event stream over the [mobile protocol](../../docs/mobile-pairing-protocol.md), and the shell shows that web core in a `WKWebView`. [Service and clients](../../docs/architecture.md#service-and-clients) in the architecture describes the roles of the desktop service and its clients.

## Requirements

- Xcode 27.1 or newer, whose SDK contains the iPhone Duo interfaces that the shell uses.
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

## Tests

The tests in [`Tests`](Tests) cover pairing codes, the pinned connection, the Keychain items, the offline cache, the [messages shared with the web core](../../docs/architecture.md#messages-between-the-web-core-and-the-shells) and the transport between the reader and the computer. They run inside the application on a simulator and talk to an HTTPS server that the tests start on the loopback interface, so they need no Margent desktop:

```sh
xcodebuild -project apps/ios/Margent.xcodeproj -scheme Margent -configuration Debug \
  -destination 'platform=iOS Simulator,name=iPhone 17' -derivedDataPath apps/ios/build/DerivedData test
```

The relay through an HTTPS domain, the event stream, discovery and the interface have no automated tests here.

## Reading offline

Update both apps and connect to your paired computer once. Margent saves books you open and the five most recent additions automatically. You can reopen downloaded chapters after a restart, search saved content, turn pages and change appearance. The phone saves your place locally, then syncs it when the computer reconnects. Agent actions, edits and computer settings resume automatically.

The native cache uses files protected by iOS Data Protection in Application Support, excluded from backup. Each enrollment has a separate directory. Forgetting the computer or receiving a confirmed revocation clears that directory and any unsynced positions. [Offline reading](../../docs/mobile-pairing-protocol.md#offline-reading) explains what happens when only part of a book has downloaded.

## What the shell does

- **[Live voice](../../docs/architecture.md#voice).** Starting a call requests microphone access. Margent follows the system audio route for wired and Bluetooth accessories. When the route changes, the reader reconnects local audio and preserves microphone mute and the active conversation. If system echo cancellation is unavailable, the voice controls recommend headphones. The paired desktop handles the model calls. Leaving the reader, backgrounding the app or a system audio interruption stops capture.
- **The application is the reader.** Before any computer is paired, a welcome screen explains where the library lives and offers pairing. Afterwards, every launch opens the computer read from last, or the first one paired, and checks its connection while the saved reader opens. The web core keeps its layout clear of the status bar, the home indicator and the screen's corners, its dialogs dim the whole screen, the page publishes its paper color as `theme-color`, and the status bar takes its contrast from that color. On iOS 26 and newer, the shell overlays native SwiftUI Liquid Glass floating toolbars, bottom search and pagination capsules, pull-down menus, and sheet presenters (`margentIOS`) synchronized with the web core's theme, accent color, and reading state. Documents open with the tools hidden. Tap the text to show them. The app hides the status bar and requests automatic hiding of the home indicator while reading. In **Appearance**, select **Pages** and turn on **Two pages** when the landscape window is wide enough.
- **iPhone Duo.** On iOS 27.1 and newer, the floating tools move into the space that the system reserves for bars, so they cover none of the page and the web core drops the margin it otherwise keeps for a toolbar. Beside the page, on the outer display and on the open display held sideways, they form a column below the status items, on whichever side the system puts them. On the open display held upright, they form a row next to the status items. While the tools are hidden, a tap on that space brings them back. The text reflows as the display opens, closes or turns, and the reading position stays. When the open display is partly folded along a vertical crease, the library search and the page capsule move to one side of the crease. In two-page mode the gutter expands around the crease, even when the window size stays the same. `IOSChromePlacement.swift` reads this geometry from UIKit, so no code depends on a device model or a screen size. Phones without reserved space keep the toolbar over the page.
- **Settings.** On iOS 26 and later, Settings opens a native navigation stack with Computers, Language, Display Options and Appearance. Sheets use the reading theme for both the system material and its contents. The desktop supplies the model, memory, budget and usage panes. On desktops that support opening those panes individually, each appears in Settings and has a back button that returns to the native list. With an older desktop, All Settings opens the full web dialog.
- **Computers.** On earlier iOS releases, open Settings › General › Computers. The computer list shows the current connection and lets readers switch, pair, rename and forget computers. If a computer is unreachable, needs an update or presents a different identity, the connection screen also offers Computers. Forgetting the last computer returns to the welcome screen.
- **Paired desktops.** Each paired desktop is one Keychain item on this device only, under the service `app.margent.paired-desktop`, with the pin of the desktop's TLS public key as its account. The item holds the desktop's endpoint, its display name, the device ID the desktop assigned and the device credential. The user defaults hold only the pin of the desktop opened last and the route of the document read there, which is an opaque source ID, so that a relaunch reopens it after an authenticated check.
- **HTTPS domain.** A version 2 code stores the HTTPS origin. The domain can resolve locally or publicly. For each HTTPS and WSS connection, the native shell forwards pinned TLS through a separate WebSocket with system trust. The temporary loopback endpoint is never saved. The authenticated session supplies the current LAN and domain addresses. Reconnects prefer local HTTPS and fall back to the domain.
- **Automatic discovery.** Bonjour looks for `_margent._tcp` on the local network when a paired desktop moves. The app verifies the original TLS key before sending the saved credential and updates the endpoint only after the session succeeds.
- **Pairing.** The scanner reads the QR code and checks its `version` before anything else: a newer version asks the reader to update the phone, an older one to update the desktop, and neither sends a request. For both versions, the shell accepts the inner HTTPS connection only when the certificate’s P-256 public key hashes to the code’s pin. When the phone already holds a credential for that pin, it first checks that credential at the scanned endpoint with `POST /mobile/session`. A valid credential is sent as proof with the pairing request, so the desktop keeps the phone's device ID and reading positions; a revoked one is discarded first. A code whose endpoint belongs to a saved desktop with a different pin asks the reader to confirm pairing with the new identity and never sends the earlier credential.
- **Reader transport.** The web view loads `margent-reader://reader/` from a fresh nonpersistent data store. A `WKURLSchemeHandler` serves saved resources and forwards each remote request, with its method, body, `Content-Type` and `X-Margent-Client` header, to the pinned endpoint with the bearer credential, and returns the response with `Cache-Control: no-store` and the desktop's content security policy rewritten to the reader origin. `ReaderSocket.js` replaces the page's WebSocket for `/events` with a bridge to a native `URLSessionWebSocketTask` on the same pinned session. A content rule list blocks every HTTP, WebSocket, FTP and file load from the page, and links to web addresses open in the system browser. The web view never receives the credential or the endpoint.
- **Connection lifecycle.** The shell checks the enrollment over HTTPS on launch and before each event-stream attempt. If a check is slow or the computer is unreachable, a saved reader can open while discovery continues. A pinned 401 removes the credential, cache and view. The shell verifies close code 4001 over HTTPS before removing a pairing. A 409 or a changed key conceals the reader until the issue is resolved. The web core keeps the current passage visible through ordinary outages.
- **Switching computers.** Choosing another computer hides the reader and saves its position in the current pairing's cache. When connected, the app waits up to three seconds for acknowledgement from the computer. An offline position syncs the next time the reader opens that pairing and connects. An unconfirmed save is reported in an alert, as is a computer's removal of the phone, after which the shell opens another paired computer or the welcome screen. A retired reader's late responses and close events change nothing.
- **App switcher.** When the scene resigns active, the shell covers the window with a plain view before the system takes its snapshot.
- **Web core on the phone.** The phone omits the library's first-run card, whose steps happen on the computer. On iOS 26 and newer, the web core delegates library and reader toolbars, library display options, contents, and appearance sheets to the native Liquid Glass overlay while keeping full-bleed reading margins. On earlier iOS releases and narrow web viewports, the library header drops its title, folds search into an expandable bar, and replaces the horizontal filter strip with a dropdown menu so Import, Display options, and Settings stay on screen; the reader toolbar condenses secondary tools into a single menu, the selection bar groups extra actions under More actions, and dialogs present as docked bottom sheets with drag-to-dismiss grabbers and dropdown pickers.
- **Interface copy.** The copy is in `Margent/Localizable.xcstrings` and the permission explanations in `Margent/InfoPlist.xcstrings`, both in English and Simplified Chinese. `pnpm lint` fails when a string lacks one of the two translations.

Each pairing keeps its own reading preferences on the phone. Theme and text size survive switching computers and restarting the app.
