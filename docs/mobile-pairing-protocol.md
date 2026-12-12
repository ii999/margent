# Mobile service protocol

The desktop listener keeps its loopback address and launch cookie. The mobile listener is off on a new installation. Enable one of two transports for phones. Both use the same pinned desktop identity, enrollment records and authenticated reader, API, image and event routes. The [shared package](../packages/protocol/src/mobile.ts) defines the QR codes and wire types.

## Cloudflare Tunnel setup

1. Run `cloudflared` on the computer running Margent. In **Settings › Phones**, turn on **Use Cloudflare Tunnel** (under **Network settings** on Windows). Enter the public HTTPS address, for example `https://books.example.com`, and choose an available local port. Apply the change or turn on phone access. The displayed listener status only checks the local bind.
2. Configure a [published application](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/) for that hostname. Set the service type to **HTTP** and use the exact target shown by Margent, for example `http://127.0.0.1:48620`. Keep the [original Host header](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/origin-parameters/#httphostheader) and enable [WebSockets](https://developers.cloudflare.com/network/websockets/). Keep the desktop administration port private. The mobile listener accepts only a WebSocket upgrade on `/mobile/tunnel`. An ordinary browser request returns 404.
3. Use a hostname that permits the native WebSocket upgrade without an interactive sign-in or browser challenge. Margent does not implement a Cloudflare Access login. The phone needs the updated Margent app and Internet access. No WARP client is needed.
4. Show a fresh code on the computer and scan it on the phone. Try opening a book on cellular data, make a desktop edit and check the update on the phone. Stop and restart the tunnel to verify reconnection. Keep the computer awake and both programs running.

Tunnel mode replaces the direct listener with a loopback-only relay. To go back, turn off **Use Cloudflare Tunnel**, select a LAN address, apply, and scan again. Each phone saves one endpoint per desktop key. On an address or mode change, scan a new code on each phone to keep its device ID and reading position. Never post the pairing code or include it in diagnostic logs.

## Transport and trust

| QR version | Saved endpoint | Connection |
| --- | --- | --- |
| 1 | Canonical HTTPS origin with an IP literal and explicit port 1024–65535. IPv6 literals use brackets. | The native client connects directly to the pinned HTTPS listener. |
| 2 | Canonical HTTPS DNS origin with lowercase ASCII labels, a letter-only final label and implicit port 443. No userinfo, path, query or fragment. | The native client connects to `wss://<host>/mobile/tunnel` using system trust, then establishes pinned TLS 1.3 inside this WebSocket. |

For v2, the phone opens an ephemeral TCP adapter on `127.0.0.1` for the lifetime of the pinned connection. iOS can reclaim the adapter's listening socket while the app is suspended, so the iOS client opens a new adapter on another port when the earlier one no longer accepts connections. Each inner HTTPS or WSS connection uses a separate outer WebSocket. The only application header on the outer request is `X-Margent-Port`, the phone's ephemeral port. The desktop validates the public Host and optional Origin, accepts binary WebSocket messages of at most 64 KiB and feeds the byte stream directly to its in-process TLS server. The port specifies the expected inner Host and CSP origin (`https://127.0.0.1:<port>`). It never selects a forwarding destination. The loopback address is transient and stays out of saved desktop records.

The edge can see connection metadata, traffic sizes and timing. Only the pinned inner channel carries the one-time secret, device credential, reader content and events. The proxy can interrupt connections. Its HTTP errors and WebSocket close codes cannot revoke a device. The desktop uses the proxy's `CF-Connecting-IP` only for failed pairing throttling. Proxies omitting it share a throttle bucket.

## Pairing and reconnect

The desktop encodes a UTF-8 JSON object in the QR with `version`, `endpoint`, `pin` and `secret`. Pairing requests must carry the version for the selected transport. The pin is lowercase hexadecimal SHA-256 of the uncompressed 65-byte X9.63 P-256 point. The pairing secret is 32 random bytes encoded as lowercase hex. Issuing a new code replaces any previous one. It expires after 120 seconds or one successful redemption.

Inspect the version before exchanging secrets. A newer QR version requires a phone update; an older one requires a desktop update. Before sending any pairing secret, credential or request body, the native client must check the selected host, port and TLS key. Keep the credential in the native shell. A certificate renewal with the same key still matches. The pairing protocol requires no system trust change.

| Request on the selected TLS endpoint | Response |
| --- | --- |
| `POST /mobile/pair` with JSON `{version, name, secret, versions}` | HTTP 200 returns `{deviceId, credential, service, bridge}`. The service assigns the opaque ID. Failed or throttled attempts receive an empty 403. Concurrent redemption creates one enrollment. |
| `POST /mobile/session` with the bearer credential and a JSON version range for each of `service` and `bridge` | HTTP 200 returns `{deviceId, service, bridge}`. Each selected integer is the highest common version for that range. An invalid or revoked credential returns 401. |
| Authenticated but incompatible versions | HTTP 409 identifies the app to update in `update` (`phone`, `desktop`, or `both` for opposing gaps). Retain the saved enrollment, conceal the library and recheck after updating. |
| Reader, API, images and WSS `/events` | Use `Authorization: Bearer <credential>`. Both request and upgrade must use the paired endpoint. A confirmed revocation closes the affected device’s event streams with code 4001. |

Both range fields use inclusive integer bounds, for example `{"service":{"min":1,"max":1},"bridge":{"min":1,"max":1}}`. A phone performs the stable session check before loading the reader or resubscribing, including after a version change. Treat network errors as unavailability. Only a 401 from the pinned host or its revocation close code confirms loss of enrollment.

If the selected address temporarily disappears, an enabled host waits for that address and port to become available again. The phone retries the session check at the saved endpoint with its existing credential, then resubscribes to the document over WSS.

Save the selected desktop by its pin. After scanning a fresh QR for a different address with the same pin, check the saved credential at the new pinned endpoint using `POST /mobile/session`. On 200, send that bearer proof with the pairing POST. On 401, discard the revoked credential and use the still-valid QR to create a new enrollment. On 409, retain the credential and show the update requirement. If the check cannot reach the host, retain the credential and retry. Successful redemption preserves the credential and device ID. For a different pin, request explicit pairing and omit the former credential. Pairing without proof creates a new device. The client cannot select or reclaim a device ID by supplying a name.

## Desktop control surface

These routes are available through the authenticated desktop loopback listener. Mobile clients cannot administer access. Responses and QR material should stay out of logs.

| Loopback request | Effect |
| --- | --- |
| `GET /api/mobile` | Returns enabled state, selected endpoint, online state, available addresses, enrolled device IDs and display names, and any startup or binding problem. `pairingCodeActive` reports whether an unexpired code is still available for redemption without returning its secret. |
| `PUT /api/mobile` | Use `address` and `port` for direct TLS. For a tunnel, send `{"address":"127.0.0.1","port":48620,"publicOrigin":"https://books.example.com"}` with your hostname and local port. JSON `null` disables mobile access and retains the selection and enrollment records. A bind conflict returns 409 and leaves desktop access available. |
| `POST /api/mobile/code` | Returns a fresh QR payload while the mobile listener is online. |
| `DELETE /api/mobile/devices/:deviceId` | Revokes one enrollment and retires its active HTTP responses and event streams. |

The desktop shell provides the TLS identity over the service’s standard-input pipe when the service requests it. The private key stays in the installation’s Keychain or Windows Credential Manager between runs. Listener state and enrollment hashes live in `mobile-access.toml` in the installation folder outside the library. The synchronized position file uses the authenticated device ID; desktop positions keep the existing `desktop` key.

Phones may refresh a source by ID and import a web address. Desktop path imports, trust changes, gate administration and own-writing settings require the desktop listener. A phone’s budget change must preserve an already enabled automatic import scan. Mobile settings omit desktop directories, and file source origins carry the file name. Window-directed events use both the authenticated device and the client ID. [Implementation and qualification plan](implementation-plan.md#mobile-connection-infrastructure)
