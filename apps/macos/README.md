# Margent for macOS

The macOS application is a native shell written in Swift. It starts the Margent service as a child process, using a Node.js runtime that the application bundle carries, and shows the web core, which the service serves, in a `WKWebView`. [Running the service](../../docs/architecture.md#running-the-service) in the architecture describes the role of each part.

## Requirements

- Xcode 27 or newer on a Mac with Apple silicon.
- Node.js 22.19 or newer and pnpm, with the workspace dependencies installed by `pnpm install` at the repository root.

The build copies the Node.js binary that it finds into the application, so the application runs that version of Node.js and only on that binary's architecture.

## Building and running

Build from the repository root:

```sh
xcodebuild -project apps/macos/Margent.xcodeproj -scheme Margent -configuration Debug \
  -derivedDataPath apps/macos/build/DerivedData build
```

and start the application:

```sh
open apps/macos/build/DerivedData/Build/Products/Debug/Margent.app
```

The build finds `node` and `pnpm` on `PATH`. A build started from Xcode does not see the `PATH` of a terminal, so for Xcode, create `apps/macos/BuildSupport/Local.xcconfig`, which Git ignores, with the absolute paths of both tools:

```
NODE_BINARY = /absolute/path/to/node
PNPM_BINARY = /absolute/path/to/pnpm
```

The same two settings can also be passed to `xcodebuild` as arguments or set in its environment.

The application writes its log, including the lines the service logs, to the unified log under the subsystem `app.margent.Margent`:

```sh
log stream --style compact --predicate 'subsystem == "app.margent.Margent"'
```

### Checking live audio on a Mac

The [audio check](Tests/VoiceAudioCheck.swift) exercises the same audio code that macOS and iOS use. Run `--formats` to check input conversion, playback, multichannel signals and missing devices without opening the microphone. The optional `--microphone` check briefly uses the Mac's default devices, counts frames in a local WebKit page and plays synthetic silence. It simulates a configuration change and a device that refuses voice processing. It also checks that mute, playback progress and cancellation survive a switch. Neither check saves recordings or contacts a model provider.

```sh
mkdir -p apps/macos/build
xcrun swiftc -swift-version 6 -default-isolation MainActor -parse-as-library \
  -target "$(uname -m)-apple-macosx15.0" apps/apple/VoiceAudio.swift \
  apps/apple/VoiceAudioGraph.swift apps/apple/VoiceAudioRoute.swift \
  apps/macos/Tests/VoiceAudioCheck.swift -o apps/macos/build/voice-check
apps/macos/build/voice-check --formats
```

To test a particular microphone and output, select them in System Settings under **Sound**, then run `apps/macos/build/voice-check --microphone`. The test leaves the system defaults unchanged.

## What the shell does

- **[Live voice](../../docs/architecture.md#voice).** The shared Apple audio engine requests microphone permission when the reader starts a call. It follows the system's default input and output, even when they are separate devices with different sample rates. The main frame of the local reading window exchanges audio with the engine through `margentVoice`. The desktop service connects to the selected OpenAI or Google voice model using that provider's credential. The signed app needs the audio input entitlement.
- **One copy.** One copy of the application runs per user. It takes a lock on `~/Library/Application Support/Margent/app.lock` before it reads any setting and holds it while it runs; a copy started while another holds the lock brings that one to the front and quits, because both would write the same model endpoints and keys and only one service can hold the library. When the lock file cannot be created or opened, the application says so in the system's language, since it may not read its settings without the lock, and quits without starting.
- **Service.** The shell starts the service with a new launch secret, passes the secret, the location of the web core, the data folder `~/Library/Application Support/Margent`, and the application's version over standard input, and restarts the service when it exits unexpectedly. When the service refuses to run because another service of this installation holds the library, the shell shows the reason.
- **Model credentials.** The window Model Providers…, in the application menu and opened by the web core's settings, lists the providers the service offers. Adding a key for a provider the reader has not yet agreed to shows the notice about the content sent to that provider, and the key is stored only after the reader agrees. Keys are generic passwords in the Keychain under the service name `Margent model credential`, one per provider; the agreed providers are in the user defaults under `agreedModelProviders`. The same window adds, edits, and removes OpenAI-compatible endpoints: a name, a base URL, a key, and models with their context windows and output limits. The shell owns endpoint definitions, because the base URL decides where the key and the reader's text go; they are in the user defaults under `modelEndpointSettings`, one value with each endpoint's agreed origin and the Keychain account of its key, which is the endpoint's ID unless the key was replaced together with the origin; a stored account that does not belong to its endpoint is not used, and a stored endpoint whose ID is not one the shell makes is ignored and dropped with the next save, without touching any key. The notice names the endpoint and its host, and the agreement applies to the origin of the base URL, so a changed origin asks again before the key is used. A key replaced together with the origin is stored in a new Keychain item before the endpoint's revision is saved, and the revision lists the earlier item as replaced; a launch or the removal of an endpoint removes listed items once ten minutes have passed, and no other key is removed unless its endpoint is. The form says when an `http` address leads to another computer, and accepts only endpoints the service's rules accept. The shell hands the complete set of keys and endpoints to the service over standard input after each start and whenever it changes. The web core never receives a key and cannot change an endpoint.
- **Reading tools.** A document opens with the toolbar hidden. Click the text or use the View menu to show the tools. Control–Command–F toggles full screen. For a spread, choose **Pages** in **Appearance** and enable **Two pages** in a wide landscape window.
- **Web view.** The web view loads the web core from the service. A content rule list blocks every request whose address is not the service's own origin, over HTTP and WebSocket, and a link to an outside address opens in the reader's browser. After a restart of the service, the web view loads the web core at the new address with the same fragment, so the same document opens. Before the application quits, the shell asks the web core to store its reading position.
- **Services to the web core.** The web core sends messages to the script message handler `margent`: `chooseFiles` and `chooseFolder` open the system's file panel, `getPreferences` and `setPreferences` read and store the device's preferences in the shell's user defaults (the interface language, theme, text size, styles, and view, `updateCheck`, and `welcomeClosed`, which records that the reader closed the library's welcome panel), `openCredentials` opens the Model Providers window, optionally at the form for adding one provider's key, `openExternal` opens an http, https, or mailto address, `getUpdate` answers the newer release the update check found, `dismissUpdate` hides the notice of a version, `saveFile` writes a file that the web core exports, such as the measurement report, where the reader chooses in a save panel, and `takeMeasurements` answers, once, the measurement events that the page of the previous run of the service left unsent. Before the shell loads the web core of a restarted service, which serves it at another port and so another origin, it asks the page for those events with `window.margent.unsentMeasurements()`, as the last step before the navigation; the page records no measurement after it. The shell answers only messages from the main frame of the service's origin.
- **Mobile access.** The Mobile tab in Settings switches access on and off, selects the network address and port of the mobile listener, shows a pairing code as a QR image for its two-minute lifetime, copies that code to the pasteboard (and clears it when the code expires or is redeemed if the pasteboard has not changed since), lists paired devices and asks for confirmation before removing one. It administers these over the loopback routes in the [mobile service protocol](../../docs/mobile-pairing-protocol.md#desktop-control-surface) and polls their state while the tab is visible. The pairing code stays in memory and is not logged. The service asks the shell for the desktop's TLS identity when it needs one; the shell keeps the P-256 private key as a generic password in the Keychain under the service `org.margent.mobile-tls`, issues a certificate for it, and answers over standard input. While access is on, the application keeps running after its last window closes, shows a menu bar item with Open Margent, Mobile settings and Quit, and the Dock icon opens a new window.
- **Update check.** At launch, once the service is ready, and every 24 hours while the preference `updateCheck` is on, the shell asks `https://api.github.com/repos/<repository>/releases/latest` through an ephemeral session without cookies or cache, with only `Margent/<version>` as its user agent and `en` as its accepted language, and follows no redirect. The repository is the build setting `MARGENT_RELEASE_REPOSITORY`, which `BuildSupport/Info.plist` puts into the Info.plist key `MargentReleaseRepository`. A tag `v<major>.<minor>.<patch>`, of numbers with up to five digits and no leading zeros, greater than the application's version is a newer release, whose page `https://github.com/<repository>/releases/tag/<tag>` the notice links to. An answer that names no newer release withdraws the notice, as does status 404, which GitHub answers when the repository has no published release; any other failure keeps the release found before. The shell tells the web core of a change with `window.margent.updateChanged`, and keeps the dismissed version in the user defaults under `dismissedUpdate`. While `updateCheck` is off, the shell sends no request; it reads the preference again just before it connects. A Debug build takes another base address from the environment variable `MARGENT_RELEASES_API`, so that a local server can answer the check, and another data folder than `~/Library/Application Support/Margent` from `MARGENT_DATA_FOLDER`, an absolute path, so that an acceptance run leaves the reader's library alone; the device preferences stay in the user defaults.
- **Interface copy.** The menus, file panels, and alerts are in `Margent/Localizable.xcstrings` in English and Simplified Chinese, and follow the language the reader chose in the web core. `pnpm lint` fails when a string lacks one of the two translations.

## What the build does

The Xcode project has one target, `Margent`. Its Swift sources are the files in `Margent/`, which the project includes as a synchronized folder, and its build settings are in `BuildSupport/Margent.xcconfig`. After compiling the sources, the target runs `BuildSupport/bundle-service.sh`, which:

1. Builds the service and the web core with `pnpm --filter @margent/service --filter @margent/web build`. esbuild bundles the service into `packages/service/dist/service.mjs`, Vite builds the web core into `packages/web/dist`, and the service build runs `build:sweep` to compile the macOS sandbox helper.
2. Copies the service program to `Contents/Resources/service/service.mjs` and the web core to `Contents/Resources/web`.
3. Copies the Node.js binary and sandbox sweep helper to `Contents/Helpers`.
4. Signs both executables with the target's signing identity and the hardened runtime. Node.js also receives the entitlements in `BuildSupport/node.entitlements`.

Xcode then signs the application around the already signed executables.

### Signing

Development builds are signed to run locally (ad hoc, identity `-`), without a Developer ID. The hardened runtime is on in every configuration, so development builds run under the same restrictions as a notarized release. Xcode leaves out the hardened runtime flag when it signs ad hoc, so `OTHER_CODE_SIGN_FLAGS` passes `--options=runtime` to `codesign` as well.

| Code | Entitlements | Reason |
| --- | --- | --- |
| `Margent.app` | None. Builds made with `xcodebuild build` or Xcode's Run action also carry `com.apple.security.get-task-allow`, which Xcode adds so that a debugger can attach. | The application runs no generated code of its own. JavaScript in the web view runs in WebKit's separate web content process. |
| `Contents/Helpers/node` | `com.apple.security.cs.allow-jit` | V8 compiles JavaScript to machine code at run time. Under the hardened runtime without this entitlement, Node.js stops at startup with "Failed to reserve virtual memory for CodeRange". |

The application does not use the App Sandbox, as [Product forms and platforms](../../docs/architecture.md#product-forms-and-platforms) explains.

To inspect the signatures of a build:

```sh
codesign -dv --entitlements - apps/macos/build/DerivedData/Build/Products/Debug/Margent.app
codesign -dv --entitlements - apps/macos/build/DerivedData/Build/Products/Debug/Margent.app/Contents/Helpers/node
```

Both report `flags=0x10002(adhoc,runtime)`.

## Startup sequence

When the application launches, it:

1. Creates a launch secret: 32 bytes from `SecRandomCopyBytes`, written as 64 lowercase hexadecimal digits.
2. Starts `Contents/Helpers/node Contents/Resources/service/service.mjs` as a child process. The child receives a small fixed environment (`PATH` set to the system directories, plus `HOME`, `USER`, `LOGNAME`, `TMPDIR`, and `LANG`) and none of the application's other variables, so neither `NODE_OPTIONS` nor credentials from a developer's shell reach the service.
3. Writes one JSON line to the child's standard input and keeps the pipe open:

   ```json
   {"secret":"<64 hexadecimal digits>","webRoot":"<absolute path of Contents/Resources/web>","dataFolder":"<absolute path of ~/Library/Application Support/Margent>"}
   ```

   The secret therefore never appears in the child's arguments or environment, where `ps` would show it to other programs. The data folder holds the installation's settings and writer ID, and by default the library.
4. Reads the child's standard output until the service reports its port in one JSON line:

   ```json
   {"event":"listening","port":53124,"providers":[{"id":"anthropic","name":"Anthropic"}]}
   ```

   The service listens on `127.0.0.1` at a port the operating system assigns, and `providers` names the model providers it offers. When another service of this installation holds the library, the service writes `{"event":"refused","reason":"libraryInUse","pid":…,"library":…}` instead and exits, and the shell shows that reason. Standard output carries only these event lines; the service writes its log to standard error, and the shell forwards each line to the unified log. If no port arrives within 15 seconds, or the child exits first, the start fails.
5. Places the secret in the web view's cookie store (`WKHTTPCookieStore`) as the cookie `margent_secret` for the domain `127.0.0.1`, marked `HttpOnly` and `SameSite=Strict`. The web view uses a non-persistent data store, so the cookie is never written to disk, and `HttpOnly` keeps it out of reach of scripts in the page.
6. Writes the model credentials from the Keychain to the child's standard input as one more JSON line, and again whenever the reader adds, replaces, or removes a key:

   ```json
   {"type":"credentials","credentials":{"anthropic":"<key>"},"agreed":["anthropic"],"endpoints":[]}
   ```

   Like the secret, the keys never appear in the child's arguments or environment. The service holds them in memory only and ignores a key of a provider not listed in `agreed`. `endpoints` lists the definitions of the endpoints the reader added.
7. Loads `http://127.0.0.1:<port>/` in the web view. The cookie store attaches the secret to the page request and to the WebSocket handshake alike. The web view cancels any navigation to another address.

The service accepts an HTTP request or a WebSocket handshake only when the `margent_secret` cookie matches the secret, compared in constant time, when `Host` is exactly `127.0.0.1:<port>`, and when `Origin`, if present, is exactly `http://127.0.0.1:<port>`. It answers every other request with an empty `403 Forbidden` and records only the kind of refusal in its log. The web core opens a WebSocket connection to `/events`, over which the service announces changes to the library and the settings.

### Supervision and shutdown

When the service exits unexpectedly, the shell starts it again with a new secret, receives a new port, replaces the cookie, and loads the web core from the new address. After four starts within 60 seconds, the shell stops restarting and shows an alert. An alert also reports a service that cannot be started at all.

When the application quits, the shell closes the service's standard input, which the service treats as the request to shut down. A service that is still running after three seconds receives `SIGTERM`, and one second later `SIGKILL`. Because the end of standard input also arrives when the application itself ends without quitting, the service does not outlive it.

## Running the service without the application

The service can be started on its own for testing. It stops when its standard input closes, so the input must stay open; here `sleep` holds it open for ten minutes. The second line hands over an empty set of model credentials, as the shell does when the Keychain holds none; the import scan of a new source version waits for that message. The data folder `.dev/dev-data`, which Git ignores, receives the settings, the writer ID, and the library, so the test leaves the application's own library alone:

```sh
pnpm --filter @margent/service --filter @margent/web build
secret=$(openssl rand -hex 32)
{ printf '{"secret":"%s","webRoot":"%s","dataFolder":"%s"}\n' "$secret" "$PWD/packages/web/dist" "$PWD/.dev/dev-data"
  printf '{"type":"credentials","credentials":{},"agreed":[],"endpoints":[]}\n'; sleep 600; } \
  | node packages/service/dist/service.mjs
```

The first line on standard output names the port. A request then needs the cookie:

```sh
curl -H "Cookie: margent_secret=$secret" http://127.0.0.1:<port>/
```

## Source files

| File | Responsibility |
| --- | --- |
| `Margent/main.swift` | Starts the application. |
| `Margent/AppDelegate.swift` | The window, the reaction to service events, and quitting. |
| `Margent/MainMenu.swift` | The menu bar. |
| `Margent/ServiceSupervisor.swift` | Starting, restarting, and stopping the service. |
| `Margent/ServiceProcess.swift` | One run of the service as a child process: the handshake over standard input and output, the credentials sent to it, the forwarded log, and shutdown. |
| `Margent/LaunchSecret.swift` | Creating the launch secret. |
| `Margent/WebCoreView.swift` | The web view, the secret cookie, the content rule list, navigation and links, and the messages the web core sends to the shell. |
| `Margent/ModelCredentials.swift` | The model providers' keys in the Keychain, the providers the reader agreed to, and what the service receives. |
| `Margent/ModelEndpoints.swift` | The OpenAI-compatible endpoints the reader added, the service's rules for them, and the origins the reader agreed to. |
| `Margent/CredentialsWindow.swift` | The Model Providers window and the notice shown before a provider's first key is stored. |
| `Margent/DevicePreferences.swift` | The device's interface language, theme, and text size in the user defaults. |
| `Margent/Localized.swift` | Looking up interface copy in the language the reader chose. |
| `Margent/Localizable.xcstrings` | The shell's interface copy in English and Simplified Chinese. |
| `Margent/PipeLines.swift` | Reading a pipe line by line as data arrives. |
| `BuildSupport/Margent.xcconfig` | Build settings, including signing. |
| `BuildSupport/bundle-service.sh` | The build phase that bundles the service, the web core, and Node.js. |
| `BuildSupport/node.entitlements` | Entitlements of the bundled Node.js runtime. |

The service's side of the startup is in `packages/service/src`: `launch.ts` reads the launch configuration and the credential lines and reports the port and providers, `access.ts` decides whether a request is authorized, `transport.ts` provides the HTTP and WebSocket endpoints, and `static-files.ts` serves the web core.

## Releasing

A release is built from a tag on a Mac with Apple silicon that has the Developer ID Application certificate of the team in its keychain and a notary profile, which `xcrun notarytool store-credentials` creates. The Node.js binary on `PATH`, or in `NODE_BINARY`, has to be an official arm64 build of nodejs.org, because it is copied into the application and has to start on a Mac without developer tools.

1. Choose the version, set `MARKETING_VERSION` in `BuildSupport/Margent.xcconfig` and `version` in the root `package.json` to it, raise `CURRENT_PROJECT_VERSION`, and move the changelog's `Unreleased` entries under a heading `## [<version>] - <date>`.
2. Commit, tag the commit `v<version>`, and check out the tag in a clean checkout. `node scripts/check-release.mjs v<version>` fails while the four places disagree, while the tag has a number with a leading zero or more than five digits, or while the changelog's section has no real date or lists no change.
3. Run the release script:

   ```sh
   DEVELOPER_ID_TEAM=<team ID> NOTARY_PROFILE=<profile> apps/macos/BuildSupport/release.sh v<version>
   ```

   It builds the Release configuration signed with the Developer ID, without the debugging entitlement, refuses code without arm64 code anywhere in the bundle and a runtime that links to libraries outside the system, verifies the signatures and the entitlement values, notarizes the application, staples the ticket, checks it with `spctl`, and writes `Margent-<version>.zip`, its SHA-256 sum, and the release notes to `build/release/`. It then extracts the archive and repeats its checks on the copy readers download, with `stapler validate`, `spctl`, and a run of the bundled runtime.

4. Publish the release with the archive, its sum, and the notes:

   ```sh
   gh release create v<version> apps/macos/build/release/Margent-<version>.zip apps/macos/build/release/Margent-<version>.zip.sha256 --notes-file apps/macos/build/release/notes.md
   ```

The update check of earlier releases reads the latest release of `MARGENT_RELEASE_REPOSITORY`, so the release has to be published in that repository, and GitHub answers the check only for a public repository.
