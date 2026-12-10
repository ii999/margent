# Mobile service protocol, version 1

The installed desktop serves the same web core, library and event stream over two listeners. The desktop listener keeps its loopback address and launch cookie. The mobile listener is off on a new installation. An enabled host binds TLS to one assigned address and port and requires a device credential on the reader, API, image and event routes. The protocol types, QR decoder and client-side exchange preparation are in the [shared package](../packages/protocol/src/mobile.ts).

## Pairing and reconnect

The desktop encodes a UTF-8 JSON object in the QR. Its fields are `version` (integer 1), `endpoint` (canonical HTTPS origin with an IP literal and explicit port from 1024 to 65535), `pin` and `secret`. IPv6 literals use brackets. The pin is lowercase hexadecimal SHA-256 of the uncompressed 65-byte X9.63 P-256 point. The pairing secret is 32 random bytes encoded as lowercase hex. Issuing a new code replaces any previous one. It expires after 120 seconds or one successful redemption.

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
| `PUT /api/mobile` | A JSON object with `address` and `port` selects and enables that endpoint. JSON `null` disables mobile access and retains the selection and enrollment records. A bind conflict returns 409 and leaves desktop access available. |
| `POST /api/mobile/code` | Returns a fresh QR payload while the mobile listener is online. |
| `DELETE /api/mobile/devices/:deviceId` | Revokes one enrollment and retires its active HTTP responses and event streams. |

The desktop shell provides the TLS identity over the service’s standard-input pipe when the service requests it. The private key stays in the installation’s Keychain or Windows Credential Manager between runs. Listener state and enrollment hashes live in `mobile-access.toml` in the installation folder outside the library. The synchronized position file uses the authenticated device ID; desktop positions keep the existing `desktop` key.

Phones may refresh a source by ID and import a web address. Desktop path imports, trust changes, gate administration and own-writing settings require the desktop listener. A phone’s budget change must preserve an already enabled automatic import scan. Mobile settings omit desktop directories, and file source origins carry the file name. Window-directed events use both the authenticated device and the client ID. [Implementation and qualification plan](implementation-plan.md#mobile-connection-infrastructure)
