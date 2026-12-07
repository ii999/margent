---
sync_commit: 0b8305f65a290300f7d58d5e54318dc41ecd60ae
covered_paths:
  - apps/macos/
  - packages/web/tests/
  - packages/service/corpus/
  - scripts/verify-service.mjs
state_stores:
  - Installation preferences and provider consent
  - OS credential store
  - Library sources and versions, reading positions, patches, conversations, rules, and memory
---

# Windows desktop parity baseline

Compare against the macOS build at `0b8305f65a290300f7d58d5e54318dc41ecd60ae`. The matrix comes from that revision's [macOS shell](../apps/macos/README.md), [menus](../apps/macos/Margent/MainMenu.swift), [feature history](../CHANGELOG.md), [import corpus](../packages/service/corpus/README.md), and [reader scenarios](../packages/web/tests/). The Windows entries describe release targets. Record observed results separately for each platform and build.

## Launch

Build the comparison revision using the macOS shell's Debug instructions. Set `MARGENT_DATA_FOLDER` to a new absolute temporary directory and launch the executable inside the app bundle from that terminal. Use a disposable macOS account for checks that modify device preferences or credentials. Use a disposable standard-user Windows account or VM for the installed Windows run.

On Windows, run the shared cold check from the repository root. The script starts its own service with a fresh launch secret, waits for the listening event, and uses a temporary library.

```powershell
pnpm build
node scripts/verify-service.mjs
```

## Doctor

Record the checked-out SHA, OS version and architecture, application version, and WebView2 Runtime version for installed Windows runs. Open the library and confirm it is empty. Identify the child service PID from the process tree and check it owns its reported loopback port with `lsof -a -p <pid> -iTCP -sTCP:LISTEN` on macOS or `Get-NetTCPConnection -State Listen -OwningProcess <pid>` on Windows.

## Drive

Use a new fixture or a copy of a corpus file for each run that changes source data. On macOS, exercise the menu command as well as its listed shortcut where applicable. On Windows, repeat with the corresponding control and shortcut in the matrix.

| Operation | macOS entry point | Windows owner and entry point | Observable result |
| --- | --- | --- | --- |
| Launch, reactivate, minimize, maximize, close | Finder or Dock, Window menu, ⌘M, ⌘W, ⌘Q | WinUI, Start menu and system title bar, Alt+F4 | Start twice, restore the original window, close it, and confirm its service exits. |
| About, update checks | Application → About, Document → Check for Updates | WinUI, Settings → General and About | Compare app version, act on a newer release notice, and exercise the automatic check toggle. |
| Import a file, folder, or URL | File menu, ⌘I for files | WinUI, library Import menu and system pickers, Ctrl+I for files | Use corpus files for EPUB, AZW3, MOBI/AZW, Markdown and text, a Markdown folder, and a web fixture. Use a local path containing spaces and Chinese text. Confirm protected books are refused. |
| Library display and navigation | View → Library Display, library search and groups, Document → Back to Library | WinUI, library toolbar and Back button | Switch list and grid, change size and sort, filter and search, then open and return from a result. Check the current library after relaunch. |
| Contents and reading controls | View → Contents (⇧⌘O), scroll/page controls, ⌘+ and ⌘− | WinUI, reader toolbar and contents pane, Ctrl+Shift+O and Ctrl+Plus/Minus | Open a heading, switch reading mode, turn a page, change text size, and resize on mixed Chinese and English content. Reopen at the same passage. |
| Find and command palette | Edit → Find (⌘F), View → Command Palette (⌘K) | WinUI, reader search and command palette, Ctrl+F and Ctrl+K | Search within the current document and navigate between hits. Run a reader command from the palette. |
| Editing shortcuts | Edit menu, ⌘Z, ⇧⌘Z, ⌘X/C/V/A | WinUI and web controls, focused editor, Ctrl+Z/Y/X/C/V/A | Repeat in a text field and then undo and redo an annotation while focus is in the reading surface. |
| Reading appearance | View → Appearance and Settings | WinUI Settings and web document styling | Try Light, Sepia, Dark and OLED, adjust typography, then change system accent and contrast while a passage popover is open. Confirm the passage and selection stay in place. |
| Highlight, note, and original | Selection toolbar, patch markers, original-text action | Fluent UI React, passage toolbar, markers and note editor | Add a highlight and a note, inspect a rewrite's original, close the popover with Escape, and verify focus returns to the passage. |
| Patches, versions and removal | View → Folio (⌘/), library item menu | WinUI, Patches and Versions panes and library item menu | Toggle and undo a patch. Reimport a modified fixture, review migration, re-anchor a detached patch, and open an older version. Remove the source from the disposable library and verify after restart. |
| Passage explanation and citation | Selection toolbar and conversation panel, ⌘J | Fluent UI React passage actions and WinUI conversation pane, Ctrl+J | Follow the round trip below, pin the explanation, and reopen it after restart. |
| Models and consent | Application → Model Providers, Settings → Models | WinUI, Settings → Models and OS credential store | Configure a consenting test provider. Change a custom endpoint's origin and confirm sending waits for new consent. |
| Rules, memory, budget and insights | Folio → Rules, Settings → Memory, Safety and Insights | WinUI, rules pane and settings tabs | Exercise a standing rewrite rule, edit memory, adjust the budget, and export measurements. Reopen settings to check persistence and confirm report privacy. |
| Import and output checks | Import warnings, link and image gates, verification state on code | Service policy, WinUI import status and web passage controls | Import a fixture with untrusted content, exercise reviewed links and images, and inspect valid, invalid, and unavailable toolchain results. |

### Library, reader, and settings layout

| Screen | WinUI XAML | Fluent UI React in WebView2 |
| --- | --- | --- |
| Library | Title bar, Import, search and filter, sort and layout, source tiles or list rows, item menu | The WebView2 reader is inactive. |
| Reader | Title bar and toolbar above the document, contents pane on the left, conversation or folio pane on the right | Passage selection toolbar, explanation popover, patch markers and note editor over the shared document surface. |
| Settings | General, Models, Memory, Safety and Insights tabs, consent dialogs and the export picker | The document continues to use the current theme and typography snapshot when visible. |

### Passage round trip

1. Open a fixture chapter with a known sentence. Move focus from the native toolbar into the reading surface with Tab. Use the keyboard to select the sentence and reach **Explain** in the passage toolbar.
2. Activate **Explain**. The page sends the source anchor to the shared service and renders its streamed answer in a popover at that anchor. Tab to **Open conversation** and activate it.
3. The shell opens the native conversation at the same conversation ID and moves focus into the pane. Activate a source citation. The shell sends its document anchor to the reader, which reveals that passage and moves focus to it.
4. Reopen the explanation and use Escape. Verify focus returns to the passage. Tab back to the native toolbar and confirm focus remains visible at each boundary. Repeat with the pointer and at 150% scaling.

## Evidence

Record the matrix row, input fixture, platform and SHA, visible outcome, and relevant service log lines. Verify persistent changes with an independent reopen or read-back. The shared Windows smoke check covers loopback authorization, import, resume and removal across service restarts, and clean shutdown. Use the [Windows development checks](windows-development.md) for the Chromium and WebKit commands. Native UI observations require a run on the corresponding OS.

## Cleanup

Quit the application and verify its recorded service PID has exited. Keep results and failure logs outside the disposable library. Reset the disposable account or restore the VM snapshot after collecting evidence, particularly after provider, update, or contrast checks.
