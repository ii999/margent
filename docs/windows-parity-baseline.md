---
sync_commit: a65bff7b83aec3c7b1b71edc1bd6e75705274f9b
comparison_commit: 0304805439e86716e8a93cbf2ce872797a4cd2bb
covered_paths:
  - apps/macos/
  - apps/windows/
  - packages/web/src/
  - packages/web/tests/
  - packages/web/verify-windows-reading.mjs
  - packages/service/corpus/
  - packages/service/src/verify/
  - scripts/verify-service.mjs
state_stores:
  - Installation preferences and provider consent
  - OS credential store
  - Library sources and versions, reading positions, patches, conversations, rules, and memory
---

# Windows desktop parity baseline

Compare the Windows build at `a65bff7` with the macOS source at `0304805`. Use the [macOS menus](../apps/macos/Margent/MainMenu.swift), [settings](../apps/macos/Margent/SettingsTabs.swift), [feature history](../CHANGELOG.md), [import corpus](../packages/service/corpus/README.md) and [reader scenarios](../packages/web/tests/). The matrix defines expected behavior. The evidence section distinguishes observed results from remaining release checks.

## Launch

Build the comparison revision using the macOS shell's Debug instructions. Set `MARGENT_DATA_FOLDER` to a new absolute temporary directory and launch the executable inside the app bundle from that terminal. Use a disposable macOS account for checks that modify device preferences or credentials. Use a disposable standard-user Windows account or VM for the installed Windows run.

On Windows, follow [the isolated Debug launch](windows-development.md#checking-the-desktop-preview). The shared cold check starts its own service with a temporary library. Build the desktop before using the [staged reading and verification checks](windows-development.md#checking-reading-and-account-behavior).

```powershell
./apps/windows/BuildSupport/build.ps1
node scripts/verify-service.mjs
```

## Doctor

Record the checked-out SHA, OS version and architecture, application version, and WebView2 Runtime version for installed Windows runs. Open the library and confirm it is empty. Identify the child service PID from the process tree and check it owns its reported loopback port with `lsof -a -p <pid> -iTCP -sTCP:LISTEN` on macOS or `Get-NetTCPConnection -State Listen -OwningProcess <pid>` on Windows.

## Drive

Use a new fixture or a copy of a corpus file for each run that changes source data. On macOS, exercise the menu command as well as its listed shortcut where applicable. On Windows, repeat with the corresponding control and shortcut in the matrix.

| Operation | macOS entry point | Windows owner and entry point | Observable result |
| --- | --- | --- | --- |
| Launch and manage windows | Finder or Dock, ⌘N, ⌘M, ⌘W, ⌘Q | Start menu, system title bar, Ctrl+N, Ctrl+W, Alt+F4, Ctrl+Q | A second launch activates the app. New windows share a service. Close one, continue in another, then quit. |
| About, releases and source updates | Application → About, Document → Check for Updates | Window menu → About, Settings → General, reader menu → Check for source updates | Compare version, dismiss a new release and exercise the automatic check toggle. Check a changed local source separately. |
| Import a file, folder or URL | File menu, ⌘I for files | Library Import menu, system pickers, Ctrl+I | Use DRM-free EPUB, AZW3, MOBI/AZW, Markdown, plain text, a Markdown folder and a web fixture. Try paths with spaces and Chinese text. Check protected book refusal. |
| Library and navigation | View → Library Display, library search and groups, Back to Library | Library toolbar, Back, Alt+Left | Switch list and grid, resize, sort, filter and search, then open and return from a result. Recheck after relaunch. |
| Contents and reading | View → Contents (⇧⌘O), scroll/page controls, ⌘+ and ⌘− | Title or Ctrl+Shift+O, Ctrl+Plus/Minus, F6, F11 | Expand nested folders, search a heading or path, jump to it and switch modes. Check a two-page spread with tools both visible and hidden. Resize and reopen at the same passage. |
| Find and palette | Edit → Find (⌘F), View → Command Palette (⌘K) | Ctrl+F and Ctrl+K | Search the current document or library and move between hits. Run a command from the palette. |
| Editing | Edit menu, ⌘Z, ⇧⌘Z, ⌘X/C/V/A | Ctrl+Z/Y, Ctrl+Shift+Z, Ctrl+X/C/V/A | Exercise a text field. Return to the document and undo and redo an annotation. |
| Appearance | View → Appearance and Settings | Reading toolbar → Appearance, Ctrl+, | Check Light, Sepia, Dark and OLED, interface accent, agent color, inserted blocks, margin notes and typography. Changing contrast must preserve the selection. |
| Annotations and original | Selection toolbar, markers and original action | Selection toolbar, markers and note editor | Highlight and annotate text. Inspect a rewrite's original and dismiss the popover. Check focus. |
| Patches, versions and removal | View → Folio (⌘/), library item menu | Ctrl+/, Folio, library item menu | Toggle and undo a patch. Reimport, review migration, re-anchor and open an older version. Check removal after restart. |
| Reading actions and discussion | Selection toolbar, ⌘J | Selection toolbar, Ctrl+J for optional conversation | Perform the passage round trip below. Check a citation returns to the correct paragraph. |
| Models and consent | Model Providers, Settings → Models & Credentials | Models & Credentials, native account and endpoint dialogs | Try a subscription, an API key and a custom endpoint. Keep an explicit choice across a disconnect. Changing the endpoint origin requires fresh consent. |
| Rules, memory, budget and insights | Folio → Rules, Settings | Folio → Rules, Settings, native pickers | Exercise a rule, add several writing files and folders, edit memory, change the budget and export measurements. Check persistence and report privacy. |
| Voice and mobile | Live voice, Mobile settings | Live voice, Settings → Mobile, notification area | Test microphone consent and ending a call. Pair over LAN and HTTPS, close all windows while hosting, reopen, revoke and quit. |
| Input and output checks | Import warnings, link and image gates, code verification | Import status, shared passage controls and Windows verification helper | Exercise untrusted content, reviewed links and images, valid and invalid listings, and unavailable tools. |

### Library, reader, and settings layout

| Screen | WinUI XAML | Shared reader in WebView2 |
| --- | --- | --- |
| Library | Title bar, notices, import, search, filters, sort, grid or list, item menu | Library data and actions, dialogs and detailed search |
| Reader | Toolbar, hierarchical contents, appearance choices and page controls | Document, selection, reversible additions, note editor, search, conversations, Folio and versions |
| Settings | Account consent and credentials, file, folder and export dialogs | Windows-styled settings tabs, model choice, voice preferences, mobile, memory, safety and insights |

### Passage round trip

1. Open [Rust RFC 2094](../packages/service/corpus/markdown/rust-rfc-2094-nll.md). Select “these are lifetimes that are based on the control-flow graph” across its wrapped lines. Choose **Explain** directly from the selection. Let the agent choose how to present the answer.
2. Check the original remains readable and the addition is visibly distinct. Follow the source reference and check the exact passage. If the answer contains an interaction, use it and make sure the controls fit the column.
3. Undo and redo the change, then undo again. Select the same passage and choose **Background**. Reopen the document to check persistence. Try the flow using the keyboard and at multiple display scales.
4. Separately open a conversation with Ctrl+J and follow a citation back to the source. Dismiss overlays with Escape and return to the native toolbar. Verify focus remains visible.

## Evidence

### After integrating paginated notes

On December 24, 2026, a clean checkout of `a65bff7` produced an unsigned Windows x64 installer with a matching SHA-256 checksum. The packaged service and all 65 reader files matched the independent workspace build.

- All 232 Chromium cases passed, including the 17 new pagination cases from `0304805`. Both English and Simplified Chinese selection checks passed against the packaged runtime with loopback responses.
- The native Windows checks, service smoke test, type checking and lint passed. The workspace suite passed 787 tests and skipped 72. This run had no usable Go, Swift or POSIX shell tool in the sandbox.
- On Windows WebKit, 33 of 34 targeted cases passed, including all 12 Windows-specific cases. The page-turn test for the continuation mark on a divided note failed. A clean checkout of `0304805` reproduced the same failure in three out of three runs.

### Before integrating paginated notes

The December 23–24, 2026 development runs used the Windows working tree based on `61d9726c`, Windows 11 x64 build 26300, WebView2 159.0.4402.78 and a disposable profile. Margent reported version 0.1.0.

- In the WinUI Debug build at 200% scaling, opening and closing a second window preserved the first window and service. Restarting the test service recovered the passage. A local test release could be dismissed. The nested mdBook folder search found headings under different paths. The Rust selection showed an interactive explanation and a short background note, with a return to the original and working undo and redo. The reading controls left both pages readable. Responses came from a loopback fixture.
- The staged Release reader and service checks used English and Simplified Chinese, a real source import and a loopback model. The [reading script](../packages/web/verify-windows-reading.mjs) checks both intents, source context, layout, interaction, undo, redo and reload. The shared service check passed authorization, import, resume, removal and shutdown.
- The [Windows checks](../apps/windows/Tests/Program.cs) exercised account storage, refresh and reconnect warnings, endpoint consent, contents and release handling. The workspace test suite passed 785 tests and skipped 69. All 13 [Windows verification tests](../packages/service/src/verify/windows.test.ts) passed with the bundled runtime and additional local tools for Python, Rust, Go, C, C++, Swift and POSIX shell syntax.
- **Show in File Explorer** opened the disposable library's parent directory. The desktop observation session expired before confirming the selected item. The bridge tests checked that the command carries no path and that an error permits retry.
- All 215 Chromium layout cases passed. Both engines passed the 12 Windows-specific control and mobile settings scenarios. Ten other Windows WebKit failures in pagination, selection, gesture timing and audio also reproduced on the unmodified comparison revision. WebKit on Windows does not establish macOS behavior.
- The unsigned x64 installer matched its generated SHA-256 file. The installer compiler log included all 714 expected payload files. The 183 runtime files in Debug and Release had identical hashes. The service bundle and all 65 reader files matched their build outputs.

Still to qualify on release hardware are side-by-side macOS behavior, live provider authentication and responses, microphone and physical phone use, Narrator, contrast and additional DPI settings, and signed installation, upgrade and removal on a clean VM. Record the fixture, build, visible outcome and relevant redacted log lines for each check.

## Cleanup

Quit the application and verify its recorded service PID has exited. Keep results and failure logs outside the disposable library. Reset the disposable account or restore the VM snapshot after collecting evidence, particularly after provider, update, or contrast checks.
