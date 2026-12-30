# Margent

Margent is a reading application that adapts an e-book, web page or document to what the reader wants to understand. The agent inserts explanations next to difficult passages, rewrites paragraphs, collapses sections that do not matter to the reader, and applies reader-specified rules across the whole text. The source text is never modified: every change is a reversible patch on top of it, and the reader can always see who wrote each statement.

The [macOS](apps/macos/README.md) and [Windows](docs/windows-development.md) desktop applications hold the library and run the agent. The iOS and Android applications connect to the computer.

Pair a phone once and enable [automatic LAN discovery](docs/mobile-pairing-protocol.md#automatic-lan-discovery) to reconnect after changing Wi-Fi. You can also use a fixed local IP or configure an [HTTPS domain](docs/mobile-pairing-protocol.md#https-domain-setup) for local or remote access.

On iOS and Android, Margent automatically saves books you open and the five most recent additions to the library. You can reopen saved books, follow links inside them, search their text and change the appearance while the computer is unavailable. The phone syncs reading positions and restores the connected tools when the computer returns. [Offline reading](docs/mobile-pairing-protocol.md#offline-reading) describes what stays on the device.

On the computer, open **Settings › Models & Credentials** and sign in to a subscription or add an API key. Choose a provider and model together. The picker distinguishes ChatGPT from OpenAI Codex even when both offer the same model. Review any usage warning before connecting a provider. See [macOS sign-in](apps/macos/README.md#subscription-sign-in) and [Windows accounts](docs/windows-development.md#models-and-accounts) for details.

[Live voice](docs/interaction-patterns.md#voice-interaction) is in beta and may cost more than you expect. To use it, set up an OpenAI or Google API key with voice access and select a reading model in **Model Providers** on the computer. In **Settings**, choose **GPT-Live 1.2** or **Gemini Live 1** and decide whether to hear replies. Open a book and choose **Live voice (Beta)**. After the first microphone authorization, this action starts a call with your saved preferences. You can keep talking while the reading agent searches, explains or annotates the book. The selected provider processes the audio. The provider can charge for connected time even during silence, and the reading agent's model use can add to the bill. End the call when you finish.

Voice ends after two minutes of inactivity. Every 15 minutes or each time the estimated cost increases by US$1, a brief reminder shows the elapsed time and cost. The call continues unless you choose **End voice**. A provider can report charges after a call ends, so the estimate can differ from the bill.

## Interactive reading

Select a passage and choose **Explain**, **Background** or **Example**. The agent reads the selection in context and adds a note directly below it. A sentence may be enough. When it helps to compare values, vary an input or trace a process, the note can include an [interactive view](docs/interaction-patterns.md#6-static-content-made-interactive). The reader can switch off the note or undo it. **Ask** is available for a separate discussion.

Choose **Trace concept** on a term to follow the author’s usage in the original chapter order. Each point links to the passage that supports it. Earlier questions about that term open their existing conversations. Choose **Analyze argument** on a passage, chapter or section to follow the reasoning, including objections and limits. The numbers beside each step lead to the steps it draws on.

Choose **Explore chart** below a table with numeric columns to inspect it locally. Click a value to check its source. For a rewritten code listing, choose **Original** to see the changes line by line.

Open **Folio › Reading plan** to work with the current chapter, a set of chapters or the whole book. Under **Choose chapters**, set the first and last chapters, check individual titles or pick a named group. Search can select or clear matching titles while keeping other choices. Choose **Selected only** to check the list. **Summarize** adds a cited overview and leaves the text open. **Analyze argument** connects the reasoning across the selection. **Practice what I’ve read** makes questions from selected passages up to your current position.

For a reading route, enter a goal and select **Organize reading**. The optional **Reading time** field sets a budget in minutes. **Reading route** explains why to read each passage and shows any prerequisites. Choose **Read excerpt** for the selected text or **Read in book** to follow the route in the original. The guide keeps its citations even if only some passages fit the budget. Reopen the route in this tab to resume at the last passage you visited. **Edit goal** restores the wording, scope, time and saved lens for another run. **Close guide** removes the guide, its highlights and its proposed order from the page.

Drag chapters and sections by their handles, or use the arrows. A section moves with its subsections. Choose **Move to chapter** to place it in another chapter, then drag it into position there. Chapter summaries, argument analysis and guides follow the displayed contents. Citations still lead to the original passages. **Group chapters** places selected chapters together under a name. **Save order** keeps a copy of the arrangement for later use. **Restore reading order** returns to the original chapter and section order while keeping saved copies and levels of detail.

For a single passage, hover or tap beside the text, or use the selection toolbar. Choose **Summary**, **Original** or **Expanded**. Margent saves generated levels for reuse. The refresh button regenerates just the active summary or expansion. **Save as lens** keeps the goal with chosen rules and profile entries for another book. You can review the included instructions before applying the lens.

Choose **Study selection** to check your own restatement or make practice questions. **Folio › Study** lists the review schedule. **Folio › Patches › Export notes** saves or copies Markdown with your notes, highlights and pinned answers. You can include unpinned rewrites separately.

In **Settings**, turn off **Offer reading help** to prevent automatic suggestions. When it is on, pausing, rereading, skipping ahead or leaving text selected can send a passage and relevant context to your chosen provider. High budget prepares an explanation. Low budget offers a marker by default. Provider charges can apply to these calls and to each part of a long reading request.

## Repository contents

The repository is a pnpm workspace. [Implementation plan](docs/implementation-plan.md#repository-layout) describes what each package owns.

| Path | Contents |
| --- | --- |
| [docs/](docs/README.md) | The concept, the design principles, the terms, and the design documents in reading order. |
| [packages/document](packages/document) | The document model, anchors, the patch layer, and view composition. It performs no I/O. |
| [packages/protocol](packages/protocol) | The schemas of the service interface and of the messages between the web core and the native applications. It performs no I/O. |
| [packages/service](packages/service) | The Node.js service that holds the library and runs the agent. |
| [packages/web](packages/web) | The web core that every client hosts. |
| [apps/](apps) | The native shells for macOS, Windows, iOS and Android. |
| [prototypes/](prototypes) | Programs that test technical questions the design depends on. Each one has a README that states the question and how to run it. |

## Requirements

The service is a TypeScript program for Node.js 22.19 or newer, and the project uses pnpm as its package manager. `package.json` records both. The macOS shell needs Xcode. The [Windows build](docs/windows-development.md#building-the-desktop-preview) uses .NET 10, WinUI 3, WebView2 and the Visual Studio C++ tools.

## Commands

Run every command from the repository root.

| Purpose | Command |
| --- | --- |
| Setup | `pnpm install` |
| Format | `pnpm format`, or `pnpm format:check` to check without writing |
| Lint | `pnpm lint`, which also fails when a message of the interface exists in English or Simplified Chinese and not in the other |
| Typecheck | `pnpm typecheck` |
| Test | `pnpm test` |
| Build | `pnpm build` |

Prettier formats code and configuration. Markdown files are written by hand and are not formatted by it.

To open the web core in a browser without the macOS application, build with `pnpm build` and run `node scripts/dev-service.mjs`. It starts the service at `http://127.0.0.1:4317` with a library under `.dev/dev-data`, or under the folder that `MARGENT_DEV_DATA` names. The service admits only requests that carry the launch secret in the cookie `margent_secret`; the script uses 64 zeros as the secret, so open the address, set that cookie for it in the browser, and reload. In a browser the web core cannot open the system's file panel, so it asks for the path of a file or folder to import instead.

## Versioning

The project follows [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html). `package.json` holds the version, and `CHANGELOG.md` follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/).

## License

Margent is licensed under the [Apache License 2.0](LICENSE).
