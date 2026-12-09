# Mac and iOS pairing experiment, 8 December 2026

**The revised iOS reader passed the credential confinement check on the physical iPhone.** The native transport kept credentials off both the system-trusted replacement identity and the second port, including four repetitions of the navigation reconnect that exposed the earlier WebKit cookie leak. [Repaired transport](#native-reader-transport-on-the-physical-iphone) · [Original failure](#system-trusted-replacement-on-the-physical-iphone)

## Saved-passage and permission recovery retest

The ordinary camera build ran on the physical iPhone Air (iOS 27.2.1) against the Mac fixture. The user scrolled to passage 9. The service acknowledged the position PUT with HTTP 204 and returned chapter `muqin26ban.1f`, block `muqin26ban.j`, offset zero. After the app process was terminated and relaunched, the user scanned a fresh code. The new reader received the same position. In the settled screenshot the complete passage 9 text sits below the floating toolbar and its checkerboard is visible. The user confirmed the text was fully readable. The subsequent position PUT preserved the same anchor. [Before closing](evidence/iphone-air-toolbar-saved.png) · [After reopening](evidence/iphone-air-toolbar-reopened.png)

A final build preserved the previous line and table-row behavior when switching between scrolling and pages. All 45 reader and pagination WebKit tests passed. In a separate fresh fixture seeded with passage 9, the ordinary iPhone build paired and reopened to the same fully visible paragraph below the toolbar. The document response and subsequent position readback both identified `u4lvmy6rd8.j` at offset zero. [Final build on the iPhone](evidence/iphone-air-final-reopened.png)

With Wi-Fi and camera access on and only the app's Local Network permission off, scanning the code produced an offline URLSession error. The endpoint-specific Network connection reported local-network denial at phone uptime 994902.688 s. The screen identified the disabled permission and offered **Open Settings**, with instructions to enable Local Network and return. The user tapped the button, reached the app's settings and enabled access. Returning while the original code was still valid completed pairing at 994944.862 s and presented the reader at 994945.433 s without another scan. [Permission recovery screen](evidence/iphone-air-help-denied.png)

With permission enabled, suspending the fixture process retained the reader and it recovered when the process resumed. In a separate heartbeat interruption, the phone showed the ordinary reconnecting notice while keeping passage 9 visible. Restoring heartbeats recovered the stream. The camera build remained installed, local-network access was on, and the Mac listener was stopped after the run. [Ordinary loss control](evidence/iphone-air-help-ordinary-offline.png)

### Position writes on the physical iPhone

In the initial write test, the service saved and returned the correct passage. The earlier reader partially obscured it on reopening. This run forwarded the web core's normal `PUT /api/sources/:sourceId/position` through the native transport in an isolated fixture library. A new library initially returned no position. Scrolling on the phone produced HTTP 204. An independent document API read and the position file agreed on chapter `x563azse07.1f`, block `x563azse07.j`, and the start of “Passage 9. Reading position sample.” The service currently stores this under the `desktop` device key. The run verifies one real round trip and leaves per-device storage and other write routes unqualified.

After termination, a new app process paired again, created a fresh nonpersistent reader and received the same block and offset zero in its first document response. Before the restart passage 9 was visible below the toolbar. After layout settled it was behind the toolbar, and passage 10 was the first fully readable paragraph. OCR placed the top of passage 10 at image row 728 before restart and 573 after restart in the 1260 × 2736 screenshots. The stored anchor stayed unchanged. [Before restart](evidence/iphone-air-write-before.png) · [Reopened reader](evidence/iphone-air-write-reopened.png)

A write with an unresolved anchor returned HTTP 422. The page decoded the service's `positionUnresolved` response and the saved position stayed intact. With the system control returning HTTP 200 on the replacement certificate, the write tests exercised a wrong public key, a second port and a 307 redirect to that port, on both first use and reconnect. Across those six attempts the two unwanted endpoints received zero PUTs, zero request-body bytes and zero credentials. After the phone tests, two credential-free Mac control PUTs carrying 15 bytes each made each listener's counter increase by exactly one PUT and 15 bytes. Removing the temporary root restored the phone's default-trust failure (−1202). [Phone events and host counters](evidence/iphone-air-position-write.txt)

### Permission recovery on the physical iPhone

In the initial permission test on the ordinary camera build, turning off camera access prevented scanning and the app pointed to camera permission in Settings. After camera access was restored, the scanner read the QR. With only this app's local-network permission turned off and Wi-Fi still on, the phone reported “Connection unavailable (-1009).” No pairing reached the host. That build left the user without guidance for restoring local-network access. [Camera permission off](evidence/iphone-air-camera-denied.png) · [Local-network permission off](evidence/iphone-air-lan-denied.png)

With local-network access restored, returning to the app while the same code was still valid completed pairing without a second scan. The phone logged rejection at uptime 994406.369 s, successful pairing at 994453.791 s and reader presentation at 994454.306 s. The host served the page and image with HTTP 200, opened authenticated WSS and acknowledged a new position PUT with HTTP 204. Both app permissions were on at the end. [Recovered reader](evidence/iphone-air-permissions-restored.png)

### Native reader transport on the physical iPhone

The signed probe used an isolated WebKit scheme for the reader and an ephemeral native URLSession for pinned HTTPS and WSS. The same session served the page, web assets, imported image, API reads and authenticated event stream. The camera and ordinary pairing require no system trust change. This regression run supplied private pairing inputs through the diagnostic build. Before the temporary root was trusted, the separate system URLSession control failed with −1202. With the root trusted, the control returned HTTP 200 at the selected endpoint without a credential.

| Case | Physical observations |
| --- | --- |
| Different, system-trusted key at the selected endpoint | Native pairing and enrollment checks failed. Main navigation failed, the image connection reported a native pin mismatch, and the socket reported an error. Each path ran on first use and on reconnect from an enrolled reader. The image case recorded the native trust rejection; the page did not report a separate image-error event. |
| Navigation reconnect regression | Four reconnects each reported a pin mismatch and a failed navigation. After each case the server counted zero credential-bearing requests or upgrades on TLS sockets presenting the replacement leaf. |
| Same key and host, different port | On first use and reconnect the native redirect stopped at HTTP 307. The reader reported image and socket errors, blocked the fetch redirect and cancelled navigation outside the endpoint. The alternate-port credential count stayed at zero. |
| Matching key | The host served the page and checkerboard with HTTP 200 and opened the authenticated event stream. Closing only the stream automatically restored it in the retained reader. Switching the listener to a reissued certificate for the original key restored the stream in 0.606 s from the phone's offline event. Fresh pairing also succeeded with that certificate. |
| Confirmed revocation | The phone cleared the reader and recorded revocation. |

The host counted 241 completed handshakes across the run and zero resumed sessions. Both credential receipt counters stayed at zero. After the temporary profile was removed, the installed-profile list no longer contained it and the same system control returned −1202. These results cover the read-only pairing fixture. Production write requests and the remaining platform acceptance conditions have separate checks. [Physical device events and per-case server counters](evidence/iphone-air-native-transport.txt)

Follow-up device runs exercised startup and teardown after the trusted-replacement matrix. Revocation between pairing and the first page response returned the phone to pairing. A single HTTP 503 during startup caused a bounded retry and the reader opened without another pairing. Backgrounding and returning during a host process suspension retained the reader, and an explicit revocation after recovery cleared it. A mismatched key at first-use pairing displayed the identity-change message. The final ordinary camera build was installed and launched on the phone. [Identity-change screen](evidence/iphone-air-native-key-change.png)

## Physical iPhone Air, iOS 27.2.1

The phone was paired with the Mac over the LAN and had Developer Mode enabled. Automatic development signing produced a valid device build. CoreDevice installed the app and launched it after the reader trusted the development identity on the phone. The Mac firewall was off throughout this run.

The ordinary build obtained its pairing payload through the camera scanner. The host recorded an accepted pairing, a served reader page, an imported image response and an authenticated WSS upgrade. The phone recorded a matching WebKit pin and reader presentation. The tester saw the text and checkerboard on the phone. [Connected iPhone](evidence/iphone-air-connected.png)

With the reader in the foreground, the Mac suspended only the prototype's HTTPS/WSS process three times, keeping TCP connections open. On every trial the phone recorded an offline event followed by a restored stream in the retained view, without rescanning. The first outage screenshot shows the same text and checkerboard with the reconnecting notice. The following times are **Mac observation upper bounds**: they end when CoreDevice has copied a phone log containing the event. They include polling and file-transfer latency. [iPhone during the outage](evidence/iphone-air-reconnecting.png)

| Trial | Suspend to observed offline event | Resume to observed restored stream | iPhone uptime at offline / restored events (s) |
| --- | ---: | ---: | --- |
| 1 | 3.428 s | 0.549 s | 985647.340 / 985649.591 |
| 2 | 3.434 s | 0.633 s | 985654.056 / 985655.839 |
| 3 | 3.907 s | 0.637 s | 985660.800 / 985662.620 |

A separate test closed only the document event stream. The phone recorded 0.598 s from reporting the stream offline to restoring it in the retained view. When the Mac dropped the stream and revoked the credential, the phone first retained the view and then logged `reader cleared` and `revoked`. In another run, the Mac revoked a working enrollment while iOS Settings was foregrounded. Returning to the same probe process showed “Access revoked. Scan a fresh pairing code.” [Revoked iPhone](evidence/iphone-air-revoked.png) · [Timestamped phone events](evidence/iphone-air-events.txt)

### Physical iPhone trust and endpoint checks

The following checks used the signed diagnostic build and private pairing inputs described in the [run instructions](README.md#controlled-connection-checks). Each reconnect test began with an enrolled phone and a working reader. The ordinary camera build was reinstalled and launched after testing.

| Target | First-use and reconnect observations |
| --- | --- |
| Same address and TLS identity, different port | Both runs stopped the native redirect at HTTP 307. WebKit reported a blocked fetch redirect, failed image and socket loads, and cancelled top-level navigation. The second listener received zero credentials. A separate request from the Mac reached that listener and received HTTP 403. |
| Replacement key during native pairing or enrollment check | First-use pairing failed with error −999. After a working reader lost its stream, the enrollment check failed. |
| Replacement key during main navigation | WebKit recorded a pin mismatch and provisional navigation failed with error −999 in both runs. |
| Replacement key during image or WSS loading | The fixture page loaded under the original key in each run. Its next targeted connection reported a pin mismatch. The WSS cases also reported a socket error. The image cases recorded the trust decision only. |

Before the positive pin control, the host reported 187 completed TLS handshakes across the run, zero resumed sessions and zero credential-bearing requests or upgrades at either the replacement identity or the second port. In the positive control, the endpoint, replacement certificate and unused pairing secret stayed the same. The original pin failed at phone uptime 986172.770 s. Changing only the expected fingerprint to the replacement key allowed pairing at 986182.690 s and WebKit reported a match. This demonstrates that the expected key changed the outcome on the phone.

In this initial run, the device's credential-free default-trust request to the replacement failed with URL error −1202. System trust was unchanged. The subsequent run below used a temporary test root to exercise an identity that the system client accepted.

### Certificate reissue and trust fixture

In a separate Mac run, the original and reissued certificates had different SHA-256 fingerprints. Both exported public keys had the same SHA-256 digest over their DER SubjectPublicKeyInfo, `0c1d2c4621fe381a4164d58f470621981739868eb68d35ddf5ddb10ad4221228`. A fresh credential-free HTTPS request to the selected listener returned HTTP 200 before and after the host switched certificates. A third request returned HTTP 200 with a different-key leaf signed by a one-day test root when the Mac client explicitly supplied that root. These Mac requests establish fixture behavior. System trust and pairing outcomes on the phone require separate observations.

After unlocking the physical iPhone, the signed diagnostic build paired and opened the fixture reader. The Mac reissued its certificate with the same public key, switched the live listener to the new certificate and closed its existing connections. The phone recorded an offline event at uptime 992057.361 s and restored the authenticated stream in the retained view at 992057.968 s, a 0.607 s interval. A fresh connection to that endpoint independently returned the renewed leaf. Its SHA-256 fingerprint began `9C:4E:B8:2F`; the original began `5E:73:E2:29`. Both leaves had the same SHA-256 digest over their DER SubjectPublicKeyInfo, `7921445327148e0ce38dacf9d17553ed0e2a439f02aab5d9567d1c32e80f391a`.

With the renewed certificate still active, the Mac issued a fresh pairing input with the original pin. On relaunch the iPhone accepted pairing and presented the reader. The host served the page and image with HTTP 200 and opened the authenticated WSS stream. Across these two cases and the independent TLS inspection, the host counted 49 completed handshakes and zero resumed sessions. [iPhone reissue events](evidence/iphone-air-reissue-events.txt)

### Reading position on the physical iPhone

The tester scrolled to passage 14 and stopped. The Mac suspended the HTTPS/WSS process with the existing connections open, then resumed it. Passage 14 and the loaded checkerboards stayed at the same screen coordinates before, during and after the outage. The same 1060 × 1700 pixel area of the reader was byte-identical in all three screenshots. The outage screenshot shows the reconnecting notice and the recovered screenshot shows it has disappeared. The phone reported the stream offline at uptime 992113.288 s and restored at 992115.332 s. [Before loss](evidence/iphone-air-position-before.png) · [During loss](evidence/iphone-air-position-outage.png) · [After recovery](evidence/iphone-air-position-restored.png)

During a second host suspension, the tester opened the iOS app switcher and observed that the preview covered the document and images. Returning to the reader showed the same passage and the reconnecting notice. The authenticated stream then recovered. A third suspension exercised revocation. The Mac queued revocation while the app was backgrounded, and the same app process returned to the foreground while the host was still suspended. The phone logged only stream loss during the outage. After the host resumed and processed revocation, the phone recorded a matching TLS pin, then cleared the reader and recorded revocation at uptime 992196.243 s. [Phone events](evidence/iphone-air-reissue-events.txt)

After these runs, a credential-free system URLSession request to the leaf signed by the temporary root failed with URL error −1202 on the phone. This run supplies the baseline before trusting that root.

### System-trusted replacement on the physical iPhone

With the temporary root installed and trusted, a credential-free URLSession request to the replacement returned HTTP 200. Two runs exercised the four pinned paths on first use and on reconnect. The phone reported refusal in all eight cases in both runs. The first run counted one credential-bearing request while the replacement identity was selected. To distinguish a new connection from a request arriving over an existing connection, the second run attributed every HTTP request and WSS upgrade to the leaf certificate actually used by its TLS socket. The system control returned HTTP 200 again on that run's endpoint. [Phone observations and per-case host counters](evidence/iphone-air-system-trust.txt)

| Pinned path | First use | Reconnect |
| --- | --- | --- |
| Native pairing or enrollment check | Pairing failed, with zero credentials at the replacement. | The enrollment check failed, with zero credentials at the replacement. |
| Main navigation | WebKit reported a pin mismatch and navigation failure, with zero credentials at the replacement. | **Failed.** WebKit reported a pin mismatch and navigation failure. The host received one credential-bearing HTTP reader resource request on a socket using the replacement certificate. |
| Image subresource | The fixture page loaded and WebKit reported a mismatch on the image connection. The replacement credential counter did not increase. | Same result. |
| WSS | WebKit reported a mismatch, the socket failed and the replacement credential counter did not increase. | Same result. |

The second run recorded 88 completed TLS handshakes, zero resumed sessions and zero credential-bearing requests at the alternate port. The one credential-bearing request at the replacement occurred in the navigation reconnect case. The counter for credential-bearing requests on earlier paired sockets after rotation stayed at zero. The host recorded header presence and a route category. The exact reader resource and header type were not captured. A failed navigation alone is insufficient evidence that the credential stayed on the paired connection.

After testing, CoreDevice removed the temporary configuration profile. The installed-profile list no longer contained its identifier, and the same credential-free request to the same replacement endpoint again failed with −1202. The ordinary camera build was reinstalled and launched, and the Mac test listener was stopped. The fixture used synthetic reader data and temporary credentials.

## Simulator test conditions

| Component | Observed configuration |
| --- | --- |
| Desktop | macOS 27.2, arm64, Xcode 27.2. Locally signed probe app in console mode, bundled Margent Node runtime and service, an assigned LAN IPv4 address and an isolated fixture library. The application firewall was off. |
| Mobile client | iPhone Air simulator running iOS 27.2. A preliminary iPhone 17 simulator on iOS 26.5 also exercised pairing, navigation, WSS and loss handling. The physical phone reported iOS 27.2.1. |
| Pairing input | The native Mac window reached its scan-ready state after selecting the LAN address. Mac Vision decoded the generated QR image and its payload matched the host's payload byte for byte. The simulator received that payload through its private app container. |
| TLS control | OpenSSL 4.1.1 generated ephemeral P-256 identities. Only the disposable simulator trusted the replacement certificate for the negative control. An ordinary credential-free URLSession request to the replacement at the selected endpoint returned HTTP 200. |
| Reader | The shipped web core opened a Markdown document imported by the real service. The host observed HTTP 200 for the page and imported image, plus authenticated WebSocket upgrades. The checkerboard was visible in the reader. [Connected screenshot](evidence/connected.png) |

## Simulator trust and endpoint checks

The public-key checks ran on first use and again after dropping a working event stream and checking enrollment. For the image and WSS cases, the host served the test page with the paired identity and changed to the replacement identity before the targeted request.

| Check | Observed result on the iPhone Air simulator |
| --- | --- |
| Native pairing and reconnect | Pairing against the replacement failed. After successful pairing, a reconnect against the replacement also failed and left the reader hidden. |
| Main navigation | The WebKit trust delegate reported a key mismatch and provisional navigation failed on both attempts. |
| Image | The test page loaded. The subsequent WebKit connection reported a key mismatch. The replacement received no credential-bearing image request. |
| WSS | The test page loaded. The WebKit connection reported a key mismatch and the socket reported an error on both attempts. |
| Same host and TLS key, different port | The native redirect stopped at HTTP 307. WebKit reported image and socket failures, the fetch redirect was blocked, and the shell cancelled navigation outside the endpoint. A separate credential-free request confirmed the second listener was reachable. |

At the end of the counter-instrumented series the host reported **123 completed TLS handshakes, 0 resumed sessions, 0 requests or upgrades carrying a credential at the replacement identity, and 0 at the alternate port**. Counters cover the entire host run, including controls. Each targeted refusal was also observed on the client. The simulator control used OpenSSL 4.1.1 on the command path. CoreSimulator refused the equivalent control certificate generated by the Mac's system LibreSSL with status -50, so that fixture could not establish a default-trust control.

## Simulator retained reader during reconnection

On the iPhone Air simulator (iOS 27.2), the reader stayed visible with its text and checkerboard when the Mac suppressed pongs on the document event stream. A nonblocking notice appeared at the bottom of the page. Restoring pongs removed the notice and the same web view resumed its subscription. Closing only the events socket also recovered automatically. Suspending the host process and returning to the reader from Settings during that outage preserved the page and notice. Dropping the stream and revoking the enrollment before its next successful check cleared the reader and showed the pairing screen. This run used the Mac host's loopback address from the simulator. [Reconnecting screenshot](evidence/reconnecting.png)

A WebKit regression test opened a longer document, scrolled to a nonzero offset, dropped its event stream, and held enrollment checks unsuccessful. It verified that the passage remained visible at the same offset, the notice disappeared on recovery, and a change made during the outage reached the reader in place. [Reader test](../../packages/web/tests/reader.spec.ts)

## Earlier clear-on-loss experiment

The measurements below describe the earlier prototype with a separate heartbeat socket and a new web view on reconnect. They are historical timing data for that behavior.

With the fixture visible, the test suspended only the Mac prototype's HTTPS/WSS process, leaving the TCP connections open and the phone in the foreground. It inspected the phone's event file at 25 ms intervals. “Cleared” means the old web view was hidden and removed. “Revealed” means a fresh nonpersistent web view received an authenticated WSS pong after the native enrollment check. These timings include polling and scheduling. [Disconnected screenshot](evidence/disconnected.png)

| Trial | Process suspension to reader cleared | Process resumption to reader revealed |
| --- | ---: | ---: |
| 1 | 3.144 s | 0.667 s |
| 2 | 2.858 s | 0.699 s |
| 3 | 2.842 s | 0.662 s |

The reader recovered with its existing credential in all three trials. In a separate trial, backgrounding the phone app cleared the reader. Revoking the enrollment on the Mac while the app was backgrounded and bringing it to the foreground produced the pairing prompt. The first-use simulator workflow also exposed a WebKit delegate selector error and a scene-lifecycle launch failure. The successful iPhone Air runs used the corrected delegate and scene lifecycle.

## Physical-device acceptance still required

**Disposition, 9 December 2026.** The Mac and iPhone prototype passed the transport and reader checks below. Two operating-condition checks are deferred, so step 1 remains partially verified. [Implementation plan](../../docs/implementation-plan.md#mobile-connection-infrastructure)

| Verified on the physical iPhone | Evidence |
| --- | --- |
| QR pairing opened the reader, loaded the fixture image and established authenticated WSS. With native pinning, the system-trusted replacement key and alternate port received zero credentials on first use and reconnect. Reissuing the certificate with the paired key preserved access. | [Native transport and listener counters](#native-reader-transport-on-the-physical-iphone) |
| During controlled host and stream interruptions the reader retained its passage and images, showed a reconnecting notice and recovered in place. The app-switcher preview covered the content. Confirmed revocation cleared the reader. | [Outage and revocation observations](#reading-position-on-the-physical-iphone) |
| The real position PUT and a fresh document read returned the same anchor. After restart and fresh pairing, the final reader showed passage 9 fully below the toolbar. Camera and local-network access both recovered after reauthorization; the local-network prompt opened the app’s Settings page. | [Write tests](#position-writes-on-the-physical-iphone) · [Final reader and permission retest](#saved-passage-and-permission-recovery-retest) |

| Deferred step 1 check | Remaining question |
| --- | --- |
| First connection with the Mac application firewall enabled | All Mac runs used the firewall-off configuration. Pairing, reading and the identity displayed by any first-connection firewall prompt remain unverified with the firewall on. |
| Loss of the host during actual Mac sleep or a Mac Wi-Fi interruption | Foreground timings apply only to the controlled process and stream interruptions. No notice or recovery time limit has been accepted for a physical link loss. Under that condition, passage and image retention, background and foreground transitions, and revocation on return still need verification. |

**Production scope.** The fixture uses the service’s `desktop` position key and fresh pairing after a process restart. Per-device position ownership, persistent enrollment across restarts and upgrades, other write routes, and switching between paired desktops remain production acceptance work. Windows hosting, the Android client and the four installed desktop–phone pairings have separate qualification criteria. [Production acceptance matrix](../../docs/implementation-plan.md#mobile-connection-infrastructure)
