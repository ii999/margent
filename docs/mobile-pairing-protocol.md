# Mobile service protocol

The desktop listener keeps its loopback address and launch cookie. The mobile listener is off on a new installation. Enable a local listener, an HTTPS domain or both. Both use the same pinned desktop identity, enrollment records and authenticated reader, API, image and event routes. The [shared package](../packages/protocol/src/mobile.ts) defines the QR codes and wire types.

## Automatic LAN discovery

On a new installation, open **Settings › Mobile** and use the button to enable access and display a pairing code. Scan the code in Margent on your mobile device, or copy the full code privately to that device and paste it on the welcome screen or in **Computers**. Both methods use the same single-use code.

Keep **Automatic LAN discovery** on to reconnect after changing Wi-Fi. Existing fixed addresses and domain-only installations retain their original settings. Enable discovery and apply the change on the desktop to start roaming with an existing pairing.

The desktop chooses a private IP on a Wi-Fi or Ethernet interface, preferring IPv4 over a stable IPv6 unique local address. Windows requires a private network profile for automatic access. On macOS, discovery follows eligible interfaces, including shared Wi-Fi with private IP addresses. Disable mobile access or select a fixed address when you do not want the service to follow you onto another network. The desktop never binds a wildcard address.

The desktop advertises `_margent._tcp.local.` on the selected interface only while its listener is running. The instance label is `Margent-<nonce>-<hint>`. Each bind generates a new 16-character lowercase hex nonce. The hint is the first 16 lowercase hex characters of SHA-256 over the UTF-8 concatenation of the nonce and the desktop pin. This lets a phone filter results without broadcasting a permanent identifier. Anyone can copy a label. The phone treats every result as untrusted until it verifies the saved TLS public key and session.

If the network blocks multicast, a cached IP can still work. If the address has also changed, use a previously configured HTTPS domain or scan a new code. Client isolation can prevent direct connections even when the phone and desktop share Wi-Fi.

## Offline reading

Use an updated desktop and mobile app together. The first connection downloads the reader and library list. Margent saves books as you open them and downloads the five most recently added titles in the background. The current book takes priority. A book can open as soon as a chapter has been saved. An interruption leaves any missing chapters unavailable until the connection returns. A new edition replaces the saved copy once the download finishes.

You can restart the phone app offline. You can browse the shelf, open saved chapters, turn pages, follow internal links, adjust appearance and search saved text, notes and pinned explanations. The phone keeps its place in each book. If the connection stays down, the library briefly shows an offline notice. In a book a small icon appears in the margin and fades. The library marks titles that still need a connection. Agent requests, annotation edits, imports, version checks and computer settings require a connected desktop.

The app checks the computer in the background. After an authenticated heartbeat, it restores the connected controls, refreshes the library and annotations, and sends the latest unsynced position for each book. It keeps the current passage on screen during reconnection. Network loss alone cannot confirm revocation. If a computer removes a phone while it is offline, the cached books remain readable until the phone learns of the removal. Forgetting a computer on the phone clears its cache immediately, including unsynced positions.

## Live voice

[Live voice](architecture.md#voice) requires a connected desktop and the current version of the document. The reader sends voice messages over the paired WSS `/events` connection after it subscribes to the book. The desktop service holds the model credentials and forwards audio to the OpenAI or Google voice model selected in the reader. Audio and interim transcripts belong to the originating connection and stay out of the offline cache. The book's saved chat follows the usual conversation rules. Disconnecting ends the call. A later connection does not reopen the microphone.

## HTTPS domain setup

For local access, you can connect directly to the desktop’s IP address over HTTPS. To use a domain instead, set up an HTTPS endpoint that supports WebSockets. A reverse proxy on the desktop works entirely within the LAN. You can also use a compatible tunnel or proxy for remote access.

1. Choose a hostname such as `books.example.com`. For LAN-only access, configure local DNS to resolve it to the desktop’s LAN address. No public DNS record or inbound Internet access is required for the connection. The phone must trust the certificate for that hostname.
2. In **Settings › Mobile**, open **Network settings** and turn on **Use an HTTPS domain**. Enter the HTTPS address, for example `https://books.example.com`, without a port or path. Select an available local port and apply the change or turn on mobile access. The listener status confirms only that Margent opened the local port.
3. Accept secure WebSocket connections on port 443 at `/mobile/tunnel`. Forward the upgrade request to the HTTP target shown in Margent, for example `http://127.0.0.1:48620`, keeping the path, original `Host` and `X-Margent-Port` headers. The proxy or connector that reaches this target must run on the desktop. Allow the upgrade without an interactive sign-in or browser challenge. Keep the desktop administration port private.
4. Show a fresh pairing code and scan or paste it on the phone. To verify LAN access, join the same network and open a book in Margent. For remote access, repeat the check on cellular data. An ordinary browser request to the mobile listener returns 404.

Keep **Automatic LAN discovery** on to use both paths. Turn it off to use the domain alone. To bind a fixed local IP, turn both options off and choose an address in the network settings. A working domain listener takes precedence when generating a code, so the code can also be used away from home. After pairing, phones prefer the LAN. Never post a pairing code or include it in diagnostic logs.

## Transport and trust

| QR version | Saved endpoint | Connection |
| --- | --- | --- |
| 1 | Canonical HTTPS origin with an IP literal and explicit port 1024–65535. IPv6 literals use brackets. | The native client connects directly to the pinned HTTPS listener. |
| 2 | Canonical HTTPS DNS origin with lowercase ASCII labels, a letter-only final label and implicit port 443. No userinfo, path, query or fragment. | The native client connects to `wss://<host>/mobile/tunnel` using system trust, then establishes pinned TLS 1.3 inside this WebSocket. |

For v2, the phone opens an ephemeral TCP adapter on `127.0.0.1` for the lifetime of the pinned connection. iOS can reclaim the adapter's listening socket while the app is suspended, so the iOS client opens a new adapter on another port when the earlier one no longer accepts connections. Each inner HTTPS or WSS connection uses a separate outer WebSocket. The only application header on the outer request is `X-Margent-Port`, the phone's ephemeral port. The desktop validates the Host against the configured domain and checks the optional Origin, accepts binary WebSocket messages of at most 64 KiB and feeds the byte stream directly to its in-process TLS server. The port specifies the expected inner Host and CSP origin (`https://127.0.0.1:<port>`). It never selects a forwarding destination. The loopback address is transient and stays out of saved desktop records.

The edge can see connection metadata, traffic sizes and timing. Only the pinned inner channel carries the one-time secret, device credential, reader content and events. The proxy can interrupt connections. Its HTTP errors and WebSocket close codes cannot revoke a device. The desktop uses the proxy's `CF-Connecting-IP` only for failed pairing throttling. Proxies omitting it share a throttle bucket.

## Pairing and reconnect

The desktop encodes a UTF-8 JSON object in the QR with `version`, `endpoint`, `pin` and `secret`. Pairing requests must carry the version for the selected transport. The pin is lowercase hexadecimal SHA-256 of the uncompressed 65-byte X9.63 P-256 point. The pairing secret is 32 random bytes encoded as lowercase hex. Issuing a new code replaces any previous one. It expires after 120 seconds or one successful redemption.

Inspect the version before exchanging secrets. A newer QR version requires a phone update; an older one requires a desktop update. Before sending any pairing secret, credential or request body, the native client must check the selected host, port and TLS key. Keep the credential in the native shell. A certificate renewal with the same key still matches. The pairing protocol requires no system trust change.

| Request on the selected TLS endpoint | Response |
| --- | --- |
| `POST /mobile/pair` with JSON `{version, name, secret, versions}` | HTTP 200 returns `{deviceId, credential, service, bridge}`. The service assigns the opaque ID. Failed or throttled attempts receive an empty 403. Concurrent redemption creates one enrollment. |
| `POST /mobile/session` with the bearer credential and a JSON version range for each of `service` and `bridge` | HTTP 200 returns `{deviceId, service, bridge, routes}`. Older hosts omit `routes`. Each selected integer is the highest common version for that range. An invalid or revoked credential returns 401. |
| Authenticated but incompatible versions | HTTP 409 identifies the app to update in `update` (`phone`, `desktop`, or `both` for opposing gaps). Retain the saved enrollment, conceal the library and recheck after updating. |
| Reader, API, images and WSS `/events` | Use `Authorization: Bearer <credential>`. Both request and upgrade must use the paired endpoint. A confirmed revocation closes the affected device’s event streams with code 4001. |

Both range fields use inclusive integer bounds, for example `{"service":{"min":1,"max":1},"bridge":{"min":1,"max":1}}`. The phone checks the saved session before loading from a desktop or resubscribing, including after a version change. An unreachable host leaves the enrollment intact. The phone verifies a revocation close code with an HTTPS session check. Only a 401 from the pinned host confirms loss of enrollment.

The authenticated session response can include `routes` with `name`, `automatic` and optional HTTPS origins `local` and `domain`. A phone stores them alongside the last verified endpoint, keyed by the desktop pin. The name is for display and never overrides a custom name. The phone tries local HTTPS, searches briefly for a matching LAN service during recovery, then tries the saved domain. Every candidate uses its own pinned connection. Only a successful session replaces the active transport. A device with the wrong key never receives a credential. A pinned revocation or incompatibility stops route selection.

When a fixed address disappears, the service waits for it to return. In automatic mode a new address replaces the local listener and its advertisement, leaving an independent domain relay available. A code belongs to the listener that issued it and expires when that listener closes. Changing the network never generates a new pairing or resets a reading position.

Save the selected desktop by its pin. After scanning a fresh QR for a different address with the same pin, check the saved credential at the new pinned endpoint using `POST /mobile/session`. On 200, send that bearer proof with the pairing POST. On 401, discard the revoked credential and use the still-valid QR to create a new enrollment. On 409, retain the credential and show the update requirement. If the check cannot reach the host, retain the credential and retry. Successful redemption preserves the credential and device ID. For a different pin, request explicit pairing and omit the former credential. Pairing without proof creates a new device. The client cannot select or reclaim a device ID by supplying a name.

## Desktop control surface

These routes are available through the authenticated desktop loopback listener. Mobile clients cannot administer access. Responses and QR material should stay out of logs.

| Loopback request | Effect |
| --- | --- |
| `GET /api/mobile` | Returns enabled state, configured endpoint, active LAN endpoint (`localEndpoint`), relay state (`domainOnline`), overall online state, available addresses, enrolled device IDs and display names, and any startup or binding problem. `pairingCodeActive` reports whether an unexpired code is still available for redemption without returning its secret. |
| `PUT /api/mobile` | Use `address` and `port` for direct TLS. Set `address` to `auto` for discovery and optionally include `publicOrigin` to run the loopback relay on the same port. For an HTTPS domain, send `{"address":"127.0.0.1","port":48620,"publicOrigin":"https://books.example.com"}` with your hostname and local port. JSON `null` disables mobile access and retains the selection and enrollment records. If neither listener can start, the request returns 409. If one starts, the request returns 204 and the status reports the other listener’s failure. Desktop access remains available. |
| `POST /api/mobile/code` | Returns a fresh QR payload while the mobile listener is online. |
| `DELETE /api/mobile/devices/:deviceId` | Revokes one enrollment, retires its active HTTP responses and event streams, and cancels the operations, reading tasks and conversation answers that the phone asked for, including a reply that waits for another answer. Work whose result is already being saved finishes, and the turns of other devices continue. |

The desktop shell provides the TLS identity over the service’s standard-input pipe when the service requests it. Between runs, the macOS shell keeps the private key in its [encrypted credential file](../apps/macos/README.md#desktop-credential-storage), protected by one Keychain key. The Windows shell uses Windows Credential Manager. Listener state and enrollment hashes live in `mobile-access.toml` in the installation folder outside the library. The synchronized position file uses the authenticated device ID; desktop positions keep the existing `desktop` key.

Phones may refresh a source by ID and import a web address. Desktop path imports, trust changes, gate administration and own-writing settings require the desktop listener. A phone’s budget change must preserve an already enabled automatic import scan. Mobile settings omit desktop directories, and file source origins carry the file name. Window-directed events use both the authenticated device and the client ID. [Implementation and qualification plan](implementation-plan.md#mobile-connection-infrastructure)
