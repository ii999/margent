# Windows development checks

## Building the desktop preview

Use Windows 11 x64, the .NET 10 SDK, Visual Studio with the WinUI and MSVC x64 C++ tools, a Windows 11 SDK and the Evergreen WebView2 Runtime. Install the workspace's pinned pnpm version and use x64 Node.js. Run the following from the repository root in PowerShell.

```powershell
pnpm install --frozen-lockfile
./apps/windows/BuildSupport/build.ps1
```

This stages `Margent.exe`, the Windows App SDK and .NET runtimes, the shared reader and service, Node.js, the TypeScript compiler and `margent-verify.exe` in `apps/windows/build/Debug`. WinUI hosts the library, import controls, chapter outline, reading toolbar, page controls and credential dialogs. WebView2 renders the document, passage actions, Folio, conversations and settings.

### Models and accounts

Choose **Set up a model** in the library or **Models & Credentials** in the window menu. Sign in with a subscription or add an API key, then select the provider and model together. A saved choice that becomes unavailable remains visible. Check **Sign-in required** for accounts that need attention. Review the provider warning before signing in. The subscription flow can offer browser sign-in, a device code or a manual response depending on the provider. Canceling a replacement keeps the previous account.

The native dialog stores API keys in Windows Credential Manager and protects subscription records with current-user DPAPI in the installation's data folder. A change of endpoint origin requires fresh consent. Credentials and refreshes travel over the child process's standard streams. The reader sees provider status and model choices. Use an isolated account for manual login tests.

### Checking the desktop preview

1. Create an isolated Debug profile and turn on logging before launch:

   ```powershell
   $env:MARGENT_DATA_FOLDER = Join-Path ([System.IO.Path]::GetTempPath()) "margent-$([Guid]::NewGuid())"
   $env:MARGENT_WINDOWS_LOG = "$env:MARGENT_DATA_FOLDER.log"
   $app = Start-Process (Resolve-Path 'apps/windows/build/Debug/Margent.exe').Path -PassThru
   ```

2. Wait for the library to open. Launch the same EXE again with the same environment, while the first window is minimized. Confirm the original window is restored and the second process exits. The log should contain one active service PID and an assigned loopback port. A request from PowerShell to that port without a cookie must return HTTP 403.
3. Import a Markdown fixture from a path with spaces and Chinese characters and an EPUB from the [import corpus](../packages/service/corpus/README.md). Exercise **Books** and **Documents**, search by title, change the sort order, and switch between **Grid** and **List**. Check a Markdown folder and a web page through their respective native import entries. In **Settings › General**, check that **Show in File Explorer** locates the library shown beside it.
4. Open the EPUB, navigate from **Contents**, switch between **Scroll** and **Pages**, and use the page buttons. Open the mixed Chinese and English Markdown fixture, change its typeface and size in **Appearance**, and resize the window. Select **Dark** and jump to a heading. After the position is saved, stop only the service PID in the log. Confirm a new PID and an authenticated events connection, the same passage reopens, and the dark appearance is restored.
5. Open a second window with Ctrl+N. Both windows should share the service, provider list and preferences. Close one with Ctrl+W, confirm reading still works in the other, then quit with Ctrl+Q. Check that the last logged service PID has exited. Relaunch and reopen the same document to verify the saved passage. Keep the Debug profile separate from your installed library. Release builds store data in `%LOCALAPPDATA%\Margent`.

### Checking reading and account behavior

Build the desktop first. Point the checks at `Release/runtime` to test the exact payload used by the installer. The following commands use the Debug payload.

```powershell
dotnet run --project apps/windows/Tests/WindowsChecks.csproj -c Release
pnpm --filter @margent/web exec playwright install chromium
$env:MARGENT_TEST_RUNTIME = (Resolve-Path 'apps/windows/build/Debug/runtime').Path
node packages/web/verify-windows-reading.mjs .dev/reading/en
node packages/web/verify-windows-reading.mjs --zh-Hans .dev/reading/zh
pnpm --filter @margent/web run test:layout --browser chromium windows-chrome.spec.ts windows-phones.spec.ts
pnpm exec vitest run packages/service/src/verify/windows.test.ts
Remove-Item Env:MARGENT_TEST_RUNTIME
```

The desktop checks cover disposable encrypted accounts, refresh and cancellation, endpoint changes, the hierarchical outline, the [messages shared with the web core](architecture.md#messages-between-the-web-core-and-the-shells) and release notices. The reading checks start the built service and a Chromium reader with a Windows bridge fixture. A pointer selection in Rust RFC 2094 drives **Explain** and **Background**, with no typed question. A loopback fixture returns one interactive explanation and one short note. The checks verify the anchor, prompt context, quote, undo, redo and persistence. The optional directory argument saves screenshots. Use the [native checks](windows-parity-baseline.md#drive) to exercise WebView2 and WinUI together.

### Checking code listings

The build supplies JavaScript and TypeScript. Other listings use compatible local tools. For full coverage, make CPython, Go, Rust (stable MSVC), Swift for Windows, and a native `shfmt.exe` available in the test shell. C and C++ use MSVC and the Windows SDK. Swift and Rust also need the native linker. Shell checks parse POSIX syntax only. Check the test output for missing optional tools before reporting coverage.

The [Windows helper](../apps/windows/Verifier/Verifier.cpp) runs a check with a private working directory and read-only tool copies in a less privileged [AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/implementing-an-appcontainer). A [job object](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) groups its processes for resource limits and cancellation. If the helper or toolchain cannot start in isolation, the listing stays unverified. The integration checks use a temporary private file and a loopback listener to test isolation. They also exercise timeouts, cancellation and cleanup.

Go starts each listing with an empty build cache. The verifier limits Go to two parallel build commands to keep standard library imports within the memory budget. Some Windows Server hosts deny the compiler driver access to `NUL`. When the same failure occurs while building `unicode/utf8` without the listing, compilation stays unverified. The separate `gofmt` check can still report syntax errors. Leave the device permissions unchanged.

### Checking mobile access

For a local or public domain, follow the [HTTPS domain setup](mobile-pairing-protocol.md#https-domain-setup). To check direct IP access, use the steps below.

1. Open **Settings › Mobile** in the Debug app. Under **Network settings**, leave **Automatic LAN discovery** on for a private Wi-Fi or Ethernet network. Check that Windows Firewall permits the bundled service to receive connections on that profile. To test a fixed address, disable discovery and select the address and port. Turn on access and display a pairing QR code. Scan the code in Margent on a phone connected to the same network. Confirm that the code disappears after redemption and that the paired phone appears in the list.
2. Choose **Pair another device**, then **Copy pairing code**. Transfer the entire code privately to the phone’s clipboard. In **Computers**, paste it without opening the camera. Confirm that the QR code disappears, the existing phone is listed only once, and pasting the same code again fails. Repeat with a fresh code from the welcome screen on an unpaired device.
3. Copy a new pairing code and let it expire unused. Check that Windows clears the code from the clipboard. Repeat, but copy unrelated text before the code expires. The unrelated text should remain on the clipboard.
4. With discovery on, move both devices to a different private Wi-Fi network. Check that the phone reconnects with one enrollment and the same reading position. Check that selecting a public profile stops the automatic listener, then return to the private profile.
5. Close the desktop window while access is enabled. The phone should keep its connection and the service PID should stay the same. Choose **Open Margent** from the notification-area icon or launch Margent again. Both actions should restore the same window.
6. Revoke the phone and verify that it returns to pairing. Choose **Quit Margent** from the notification-area icon while the window is hidden, then verify that the service PID exits and releases the mobile port. On relaunch, turn off access in **Mobile** and confirm that closing the window exits the app.

### Building the installer

Install Inno Setup 6.3 or newer, then run:

```powershell
./apps/windows/BuildSupport/installer.ps1
```

Pass `-CompilerPath` if the compiler is in a custom location. The script builds the Release payload and writes an unsigned per-user EXE and SHA-256 checksum in `apps/windows/build/installer`. The installer provisions Evergreen WebView2 when it is missing and needs network access for that step. The Windows desktop GitHub Actions workflow builds the same files on an x64 runner and attaches them to the workflow run.

Use a disposable standard-user Windows 11 x64 image for installation checks. Start with an image with no developer tools and repeat on an image without WebView2 to cover provisioning. Install, launch from Start, import a fixture, close, and uninstall in Windows Settings. The uninstaller removes the application from `%LOCALAPPDATA%\Programs\Margent`. Reinstall and confirm the fixture remains in the retained library. For the later signed release, run the [installer qualification checks](windows-implementation-plan.md#7-qualify-and-distribute-the-installer).

## Running the service check

Use Windows 11 x64 with Visual Studio's WinUI application development workload, the Windows SDK, and WebView2. Use the Node.js version range and pnpm version in the workspace's `package.json`. Run these commands from the repository root in PowerShell:

```powershell
pnpm install --frozen-lockfile
pnpm build
node scripts/verify-service.mjs
```

The script starts the built Node service with an empty temporary installation and waits for its listening announcement. It supplies an empty provider configuration and assigns a fresh launch secret on every start.

## Environment checks

`pnpm --version` should match the workspace pin. `dotnet --list-sdks` should show the .NET SDK required for Windows desktop development. The verification script starts `packages/service/dist/service.mjs` with `packages/web/dist` from the same checkout. The port comes from that child process and only its launch cookie authorizes requests. The first library response must contain zero sources.

## What the service check exercises

- **Open the reader.** The script checks that an unauthenticated request is refused and that the authenticated root serves the reader HTML.
- **Import and resume.** The script imports a Markdown file with spaces and Chinese characters in its path, reads the chapter, and saves a reading position. It shuts down and opens the same document in a fresh service to check the saved position.
- **Remove a source.** The script removes the imported document, checks that opening it returns `410`, and repeats that check after a restart. The restarted library must be empty.

Wait for the service announcement after every restart. The port and cookie belong to that instance.

## Full test suite

Use the command exit status and service logs alongside the successful import, position readback, and removal checks. Run the shared tests and reader scenarios with both browser engines:

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm --filter @margent/web exec playwright install webkit chromium
pnpm --filter @margent/web run test:layout --browser webkit
pnpm --filter @margent/web run test:layout --browser chromium
```

The sandbox integration tests requiring `sandbox-exec` run on macOS. On Windows, directory-link fixtures use junctions. File-link assertions run when the account can create file symlinks. The [Windows implementation plan](windows-implementation-plan.md) tracks native client and installer acceptance.

## Cleanup and failure artifacts

The service script closes only the children it started and checks their exit status. It writes service logs to the terminal. It removes the temporary library after success and prints its location after a failure. Playwright retains failure artifacts under `packages/web/test-results/`.
