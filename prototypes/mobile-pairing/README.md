# Mobile pairing experiment

This prototype connects an iOS reader to an isolated Mac host. The host uses the Node executable and service bundle from a local Margent build and builds the current workspace web core. It imports a generated Markdown document and checkerboard image into a temporary library and starts the service with an empty model credential set. The HTTPS listener serves reads and forwards the reading-position PUT for the imported source to the real service. Its WSS listener relays reading subscriptions and heartbeats to the loopback service. [Experiment results](RESULTS.md) · [Mobile connection plan](../../docs/implementation-plan.md#mobile-connection-infrastructure)

## Run on a Mac and iPhone

1. Install the workspace dependencies and [build the Mac application](../../apps/macos/README.md). From the repository root run `sh prototypes/mobile-pairing/build-mac.sh`. The default input is the Debug app under `apps/macos/build/DerivedData`. To use another build, pass its absolute app path. The script builds and locally signs `prototypes/mobile-pairing/build/Pairing Host.app`, including the QR encoder.
2. Open that host app, enter the IPv4 address assigned to the Mac's LAN interface and choose **Start pairing**. The host binds to that address and displays a QR code valid for two minutes. **New code** renews it. The phone and Mac must be able to reach one another.
3. Open `PairingProbe.xcodeproj` in Xcode, select the physical iPhone and build the PairingProbe scheme with a development profile for `org.margent.PairingProbe` that covers the device. Launch the phone app, choose **Scan pairing code**, and grant camera and local-network access when prompted. The expected reader shows “Connectivity sample”, a sentence, and the checkerboard.
4. Interrupt connectivity while keeping the phone in the foreground. The sample must stay visible with a reconnecting notice. Restore connectivity and verify that the notice disappears while the same document stays open. Also background the app while reading and return while the Mac is unreachable. Inspect both the app-switcher preview and the foreground transition. The phone writes timestamped observations to `Documents/events.txt` in its own app container.

The QR payload carries an HTTPS endpoint, a SHA-256 fingerprint of the uncompressed X9.63 P-256 public key, and a one-use random secret. Pairing exchanges the secret for an in-memory device credential. Native requests use an ephemeral session. Each reader uses a fresh nonpersistent WebKit data store and an isolated app URL scheme. A native scheme handler maps reads and the enrolled source’s position PUT to pinned HTTPS, preserving the JSON body and content type. A native WebSocket task carries the event stream. Only the native session attaches the device credential. WebKit blocks direct HTTP and WebSocket requests. The document event stream carries its own heartbeat. On closure or a missed three-second heartbeat deadline, the web core keeps its state, displays a localized status notice and retries automatically with backoff. Each attempt checks enrollment over pinned HTTPS through the native shell. The web core resubscribes its open layers on the recovered stream. Backgrounding covers the app-switcher snapshot. Confirmed revocation removes the reader and its credential. Restarting either process requires fresh pairing in this prototype.

Scanning the desktop code establishes trust for that desktop within the app. Ordinary pairing requires no iOS certificate profile or change to system trust. The temporary root certificate used below lets the experiment check that Margent rejects a different key even when iOS trusts its certificate.

## Controlled connection checks

On a development iPhone, exercise the real camera path with the ordinary build first. For repeatable subsequent TLS cases, a separately signed diagnostic build may set `SWIFT_ACTIVE_COMPILATION_CONDITIONS=PAIRING_TEST_INPUT`. It can consume the same private `tmp/pair.json` and credential-free `tmp/control.txt` inputs as the simulator. Transfer each input through CoreDevice to the probe's app data container and launch the diagnostic build. Record which cases used the scanner and which used this fixture. Restore the ordinary build after the run.

The same Mac app supports terminal operation. From the repository root, run the following with the selected interface address:

```sh
"prototypes/mobile-pairing/build/Pairing Host.app/Contents/MacOS/PairingHost" --console <assigned-ipv4>
```

The console reports the private run directory and two listener ports. The second listener uses the same TLS identity and counts requests carrying credentials. Commands are read from standard input.

| Command | Observable behavior |
| --- | --- |
| `case reader` | Issue a new code for the fixture reader. |
| `position` | Read the persisted position through the service document API. Compare it with the document response in a newly paired reader after scrolling and observing a successful PUT. |
| `case write-status`, `case write-key`, `case write-port`, `case write-redirect` | Submit a JSON position with an unresolved anchor. The paired endpoint returns HTTP 422 and the page checks the service error. The other cases target a system-trusted replacement key, the alternate port, or an HTTP 307 from the paired endpoint to that port. Use `reconnect` from a working reader for the reconnect variants. Inspect the PUT and body-byte counts as well as the credential counts. |
| `case revoked-page` / `case failed-page` | Revoke enrollment between pairing and the first page request, or return one HTTP 503 for that page. The phone should return to pairing on revocation, and reopen the reader automatically after the one-shot failure. |
| `renew` | In the reader case, serve a second certificate for the paired key and close existing connections. The enrolled reader should reconnect. Use `code` to test first use while the renewed certificate is still active. |
| `silent` / `resume` | Suppress and resume WSS pong replies on the existing stream. |
| `drop` / `revoke` | Close live streams, or invalidate the credential and close with the revocation code. |
| `case native`, `case navigation`, `case image`, `case socket` | Issue a fresh code and select the TLS connection on which to present the replacement public key. The focused image and socket checks use a page with only the corresponding request. |
| `case port` | Exercise native and web redirects, navigation, an image, and WSS against the second port. The phone should decline the requests and the second listener's credential count should stay at zero. |
| `reconnect <case>` | Change the check on an already-enrolled reader and drop its stream. Start each reconnect check from a connected fixture reader. |
| `case control` / `status` | Present the replacement identity for the system-trust control, or report TLS and credential receipt counters. |
| `quit` | Close both listeners, stop the fixture service and remove the QR payload and image. |

For a physical-device pinning result, the alternative key must first pass normal system trust at the same endpoint. Use a designated test device with an approved trust fixture. Inspect the native, navigation, image and WSS cases separately on fresh TLS connections, both on first use and reconnect. Record the trust decisions, handshake resumption count and credential receipt counters. The listeners use TLS 1.2 for this experiment, disable session tickets and close HTTP connections between requests.

To use a separately issued replacement identity, start the host with `MARGENT_PROBE_TLS_FIXTURE` pointing to a private directory containing the replacement server certificate chain in `server.pem` and its matching private key in `server.key`. The leaf certificate must cover the selected LAN address. The host continues to generate a separate pairing key for the reader. Only the public test root belongs on the phone. Remove the test profile after verification. [Apple certificate trust settings](https://support.apple.com/en-us/102390)

A disposable simulator can exercise the same client without a camera. Install the app, obtain its data directory with `xcrun simctl get_app_container <simulator-id> org.margent.PairingProbe data`, copy the host's private `pair.json` to `tmp/pair.json` in that container, then launch the app. The simulator consumes and deletes the file. For the default-trust control, add the run's `replacement.pem` with `simctl keychain <simulator-id> add-root-cert` to that disposable simulator, select `case control`, and put the selected HTTPS URL ending in `/control` in the app's `tmp/control.txt`. Relaunch and confirm `default trust control HTTP 200` with no credential received by the host. Use a fresh pairing code for each first-use case. The private files contain the same secret as the on-screen QR code and should stay out of logs and reports.
