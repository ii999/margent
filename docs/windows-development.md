# Windows development checks

## Building the desktop preview

Use Windows 11 x64, the .NET 10 SDK or newer, the Windows SDK, and the Evergreen WebView2 Runtime. Install the workspace's pinned pnpm version and use x64 Node.js. From the repository root in PowerShell:

```powershell
pnpm install --frozen-lockfile
./apps/windows/BuildSupport/build.ps1
```

This stages `Margent.exe`, the Windows App SDK and .NET runtimes, and a private copy of Node.js and the shared reader in `apps/windows/build/Debug`. WinUI hosts the library, import controls, chapter outline, reading toolbar, and page controls. The shared WebView2 surface renders the document and handles passage actions.

### Checking the desktop preview

1. Create an isolated Debug profile and turn on logging before launch:

   ```powershell
   $env:MARGENT_DATA_FOLDER = Join-Path ([System.IO.Path]::GetTempPath()) "margent-$([Guid]::NewGuid())"
   $env:MARGENT_WINDOWS_LOG = "$env:MARGENT_DATA_FOLDER.log"
   $app = Start-Process (Resolve-Path 'apps/windows/build/Debug/Margent.exe').Path -PassThru
   ```

2. Wait for the library to open. Launch the same EXE again with the same environment, while the first window is minimized. Confirm the original window is restored and the second process exits. The log should contain one active service PID and an assigned loopback port. A request from PowerShell to that port without a cookie must return HTTP 403.
3. Import a Markdown fixture from a path with spaces and Chinese characters and an EPUB from the [import corpus](../packages/service/corpus/README.md). Exercise **Books** and **Documents**, search by title, change the sort order, and switch between **Grid** and **List**. Check a Markdown folder and a web page through their respective native import entries.
4. Open the EPUB, navigate from **Contents**, switch between **Scroll** and **Pages**, and use the page buttons. Open the mixed Chinese and English Markdown fixture, change its typeface and size in **Appearance**, and resize the window. Select **Dark** and jump to a heading. After the position is saved, stop only the service PID in the log. Confirm a new PID and an authenticated events connection, the same passage reopens, and the dark appearance is restored.
5. Close the window with Alt+F4 and check that the last logged service PID has exited. Relaunch and reopen the same document to verify the saved passage. Preserve the log and let the Debug profile sit separately from your installed library. Release builds store data in `%LOCALAPPDATA%\Margent`.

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
