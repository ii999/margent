# Windows desktop implementation plan

The first Windows release targets Windows 11 x64 and provides the features available in the macOS application at the revision selected in phase 1. Readers download an EXE installer, install Margent for their account, and launch `Margent.exe`. The installed application uses unpackaged WinUI 3, WebView2, and a private x64 Node.js runtime. Its installation directory holds the executables and resources. The reader's library and device preferences live separately so an upgrade can replace the application safely. [Unpackaged WinUI deployment](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/unpackage-winui-app)

## Native and web responsibilities

| Owner | Responsibilities |
| --- | --- |
| Windows shell in `apps/windows` (C#, XAML, WinUI 3) | Owns the window, title bar, library, import and save pickers, navigation, table of contents, search, document toolbar, conversation panel, patch and version panels, settings, and provider consent dialogs. It also owns single-instance activation, device preferences, credential storage, update checks, WebView2, and the lifetime of the local service. |
| Reader in WebView2 (`packages/web`) | The shared document surface lays out text, images and formulas, paginates, resolves selections, and displays annotations and reversible patches. Windows uses **Fluent UI React v9** (`@fluentui/react-components`) for controls attached to a passage, including the selection toolbar, explanation popover, annotation buttons, and note editor. The DOM owns their position as the reader scrolls, selects text, or changes the type size. |
| Shared TypeScript core | `packages/document` owns the document model, anchors, and patch composition. `packages/protocol` defines the service interface. `packages/service` owns import, storage, search, versions, conversations, memory, rules, verification results, measurements, and policy decisions. The Windows build supplies platform-specific implementations where the service needs OS facilities. |

The distinction matters when an action spans the window and the page. For an explanation, the selection toolbar in the page captures the source anchor. The shared service handles the request, and the web popover displays the answer at that anchor. Opening the conversation from that popover transfers its identity to the native panel. Following a citation there sends a navigation command back to the page. Each command has one visible control at its point of use, and both surfaces observe the same service records. A passage location travels across the bridge as a document anchor, independent of screen coordinates.

Use the existing shell commands and state in `packages/web/src/shell.ts` as the starting point for the WebView2 bridge. Scope native actions to messages from the application's main frame at the current local service origin. Deliver preferences and navigation after the page is ready, including after a service restart. Windows-specific controls and theme setup belong at the Windows presentation entry point so that macOS can continue to host the same document surface with its own controls. [Shell interface](../packages/web/src/shell.ts) · [Document surface](../packages/web/src/surface/) · [Microsoft Fluent libraries for React and Windows](https://fluent2.microsoft.design/get-started/develop)

## Theme synchronization

The Windows shell owns persisted appearance choices and observes Windows personalization and contrast settings. It resolves the current appearance once and uses it for both WinUI resources and the WebView2 theme. A preference changed from within the reader goes through the shell. On first load or reconnection the shell supplies the full current appearance before showing the reader. While the window is open it sends a fresh snapshot when a relevant preference or system setting changes. A newly connected page always receives the latest values, even if it missed an earlier change.

| Setting | Native and web behavior |
| --- | --- |
| Reading theme and typography | Preserve Light, Sepia, Dark, and OLED, along with the reader's typeface, size, spacing, and column width. Use a light control palette with Light and Sepia, and a dark one with Dark and OLED. Apply the reading palette and typography to the document itself. An interface font change must preserve the current passage. |
| Interface accent and annotation color | Resolve the chosen accent preset or Windows system accent in the shell. Also resolve the agent color, which can follow the interface accent or use its own preset. Map these values to native resources and the corresponding semantic color roles in the web theme, including foregrounds and interaction states. |
| Windows contrast themes | Give the active Windows contrast theme precedence on both surfaces. Let the web controls honor forced colors and use system colors for custom document controls. Keep the reader's saved palette for when the contrast theme is turned off. Preserve visible focus and distinguish source, reader, and agent contributions with labels or shapes as well as color. |

In the Windows web entry point, configure `FluentProvider` with the resolved light or dark theme and its color overrides. Apply the same semantic values to DOM-rendered annotations and ensure that open popovers receive theme updates. Keep document font metrics explicit so an inherited control style cannot move an anchor. Check adjacent WinUI and web controls in the running application for type size, icon size, spacing, focus visibility, and contrast. [Existing device preferences](../apps/macos/Margent/DevicePreferences.swift) · [Fluent design tokens](https://fluent2.microsoft.design/design-tokens)

## Implementation phases

Phase 3 delivers an internal reading preview. Phases 4 through 6 complete feature parity. Begin the sandbox feasibility work in phase 2 so its results can inform the release schedule while reading features are being built. Phase 7 qualifies the installer that readers will download.

### 1. Establish the parity baseline

**Reuse.** Start with the macOS shell, the changelog, the import corpus, and the existing reader tests. Record the macOS commit used for comparison and exercise its entry points, including menus and shortcuts. [macOS shell](../apps/macos/README.md) · [Feature history](../CHANGELOG.md) · [Reader scenarios](../packages/web/tests/)

**Windows work.** Map each operation to its Windows entry point, implementation owner, and expected result. Prepare Fluent layouts for the library, reader, and settings. Trace focus from the native toolbar into a passage action, through its popover, and back.

**Acceptance.** Each baseline operation has a named Windows owner and a reproducible check. The three layouts show which controls use XAML and which use Fluent UI React. The selection-to-explanation and citation-to-passage flows can each be traced from user input to a visible result.

Use the [Windows parity baseline](windows-parity-baseline.md) for the comparison revision, operation matrix, layouts, and test recipes.

### 2. Start the service from an installed Windows application

**Reuse.** Keep the service bundle, standard-input launch and credential messages, loopback HTTP and WebSocket interfaces, session cookie, and shutdown handshake. [macOS startup and recovery](../apps/macos/README.md) · [Service transport](../packages/service/src/transport.ts)

**Windows work.** Build the unpackaged WinUI shell and an initial per-user EXE installer on a Windows x64 CI runner. Stage the service, web assets, Node.js and the required .NET and Windows App SDK runtimes. Detect and provision the WebView2 Runtime. Start one shell per user, supervise the child, and restrict web requests to the active service origin. Wire up the appearance snapshot and one passage popover. In parallel, establish whether an ordinary user can run an isolated verification task under the phase 6 constraints. [WebView2 distribution](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)

**Acceptance.** A standard user on a clean Windows 11 x64 image can install and launch the app without developer tools. Exercise the missing-WebView2 installation path. A second launch activates the existing window. After an unexpected service exit, the page reconnects using the new port and secret and receives the current theme. Repeated startup failures produce a visible error. External links open in the system browser, unauthorized local requests are refused, and closing the app ends its service.

### 3. Import, read, and resume

**Reuse.** Use the service importers, corpus expectations, file-backed library, writer locks, and stored positions. Keep the web surface's scrolling, pagination, text measurement, formula rendering, and progressive chapter loading. [Import corpus](../packages/service/corpus/README.md) · [Reader layout](../packages/web/README.md)

**Windows work.** Build the native library, filtering and sorting, file and folder pickers, URL import, contents navigation, and reading controls. Exercise hard-link creation, atomic file replacement, and stale-lock recovery on Windows. Calibrate font fallback and pagination in WebView2, including mixed Chinese and English text.

**Acceptance.** Import DRM-free EPUB, AZW3, MOBI/AZW, Markdown files and folders, plain text, and a web page. Check imported content against the corpus and verify the protected-book refusal. Use paths containing spaces and Chinese characters. In a book with images and formulas, switch views, resize the window, and resume at the same source passage after quitting and after a service restart. A second writer for the same installation is refused while the first holds the library lock and can reopen the library after recovery.

### 4. Search, annotate, and move between source versions

**Reuse.** Use the shared search index, patch log, anchor resolution, version migration, and source removal operations. [Document model](../packages/document/) · [Service library](../packages/service/src/library/)

**Windows work.** Connect native search, patch, rule, and version panels to the service. Implement passage actions, original-text inspection, and note editing in the Windows web reader. Support both keyboard and pointer access to comparison and restore focus to the passage when a popover closes.

**Acceptance.** On separate copies of the same fixture library, both platforms find the same source passage, reader note, and pinned explanation. Highlight and annotate text, toggle and undo a patch, and compare a rewrite to its original. After reimporting a changed source, confirm a migrated patch, manually re-anchor a detached patch, and open the old version read-only. Confirm removal in a disposable library and verify that its source and history disappear.

Test the shared file format with two installations that have distinct writer IDs. Add a note on each platform, exchange the library files, and reopen both copies. Both notes must resolve to their original passages on both platforms. Remove the source on one computer, transfer its removal record to the other, and confirm that the second installation honors the removal even if it still has the old source files.

### 5. Connect models, conversations, and settings

**Reuse.** Keep model calls, streaming, citation checking, reader memory, standing rules, budget controls, import scanning, output checks, and usage reporting in the service. Reuse the meanings and translations of the macOS settings. [Agent](../packages/service/src/agent/) · [Settings](../apps/macos/Margent/SettingsTabs.swift)

**Windows work.** Implement onboarding, native conversations, and the General, Models, Memory, Safety, and Insights settings. Keep keys in the Windows user's credential store. The shell sends credentials to the service over standard input and owns consent for providers and custom endpoint origins. Connect passage-anchored answers to the native conversation and its return path.

**Acceptance.** With a configured provider, select a passage, stream an answer, follow a citation, pin the answer, and find it after restart. Change a custom endpoint's origin and verify that sending content requires renewed consent. Check that the page, logs, and command line contain no key. Exercise a budget change, a standing rewrite rule, memory editing, untrusted source scanning, and gated links or images. Export measurements through the native save dialog and verify that the report omits document names and text.

### 6. Verify rewritten code on Windows

**Reuse.** Preserve language recognition, the syntax/compile/run levels, and the evidence used to mark a listing verified, failed, or unverified. Use the language list at the baseline revision to define the Windows toolchain matrix. [Language definitions](../packages/service/src/verify/languages.ts) · [Verifier](../packages/service/src/verify/verifier.ts)

**Windows work.** Implement Windows toolchain discovery, isolated working directories, file and network restrictions, resource limits, and process-tree cleanup. Package the JavaScript runtime and TypeScript compiler needed on a clean installation. Discover the reader's installed tools for the other supported languages. Keep platform build steps separate from the macOS sandbox helper.

**Acceptance.** Exercise a valid listing, an invalid listing, and an unavailable toolchain for every applicable language and verification level. Confirm that the reported result identifies the step actually performed. On Windows, verify that tasks cannot read the library or credentials or use the network, and that timeout or cancellation clears descendants and temporary files. If isolation cannot be established, the task remains unverified and its reason is available. Release qualification requires a functioning Windows sandbox.

### 7. Qualify and distribute the installer

**Reuse.** Keep the shared version, release notes, update-check preferences and GitHub release notifications. Retain the WebKit layout suite and run the shared reader scenarios on Chromium as well. [Update behavior](../apps/macos/Margent/UpdateCheck.swift) · [Layout test configuration](../packages/web/playwright.config.ts)

**Windows work.** Sign the x64 installer and application, include the Windows verification runtime, and provide the Start menu entry, uninstaller, and download checksum. Attach the installer and its checksum alongside the macOS archive before publishing the GitHub release used by both platforms' update checks. Finish English and Simplified Chinese resources and test with Narrator, keyboard navigation, contrast themes, and display scaling.

**Acceptance.** On clean Windows 11 x64, verify the signature and checksum of the release installer, install it, import a book, and complete the annotation and AI flow. From an earlier build with a populated library, follow its update notice to the release page, download the x64 installer and verify the checksum. Run the upgrade and confirm that notes, reading position, credentials, and preferences survive. Exercise uninstall and reinstall with the documented user-data retention behavior, and verify that disabling the automatic update check is respected.

In the installed app, move by keyboard from the native toolbar to a web selection and explanation popover and back. Repeat in both interface languages at 100% and 150% display scaling. Switch palettes with the popover open, change the system accent while following it, then enter and leave a Windows contrast theme. Both surfaces must update without reloading the chapter, losing selection or hiding focus. Confirm that Narrator announces the actions and that restarting the service restores the same appearance. Release when the recorded phase 1 parity checks pass on the signed build.
