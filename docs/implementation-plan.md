# Implementation Plan

This document describes how Margent is built: the layout of the repository, the modules and what each one owns, the structural choices that the architecture leaves to implementation, the order of the work, and the conditions under which each milestone counts as complete. It follows the [product and technical decisions](directions.md#product-decisions), which are binding, and the [architecture](architecture.md).

The plan covers stage 1 of the [staged scope](directions.md#staged-scope) on macOS in detail, because that is the first working version and it tests the [assumptions the product rests on](directions.md#assumptions-to-validate). Later milestones describe what they reuse from stage 1. The [mobile connection infrastructure](#mobile-connection-infrastructure) milestone details the shared network boundary, macOS and Windows hosts, and iOS and Android clients. Windows desktop support is planned in [Windows desktop implementation plan](windows-implementation-plan.md).

## Repository layout

The repository is a pnpm workspace with four TypeScript packages and one directory per native shell.

```
packages/
  document/    Document model, anchors, patch layer, view composition
  protocol/    Service interface: request, response, and event schemas
  service/     The Node.js service
  web/         The web core that every client hosts
apps/
  macos/       Native shell for macOS
  windows/     Native shell for Windows (WinUI 3, WebView2)
  ios/         Native shell for iOS, added with the iOS client
  android/     Native shell for Android, added with the Android client
docs/          Design documents
```

`document` and `protocol` contain no I/O and run unchanged in Node.js and in a web view. `service` and `web` both depend on them and never on each other, which enforces the rule that a client reaches the library only through the service interface.

| Concern | Choice |
| --- | --- |
| Language and runtime | TypeScript in strict mode. The service targets Node.js 22.19 or newer, the version pi requires. |
| Build | Vite builds the web core. The service is bundled into one program that the macOS application ships next to the Node.js runtime. |
| Checks | Prettier formats, ESLint with typescript-eslint lints with type-aware rules, `tsc` typechecks, and Vitest runs tests. Playwright runs the layout tests in its WebKit build. |
| Schemas | TypeBox defines the schemas of the service interface and of the agent's tools. Both are JSON Schema, which pi accepts for tool parameters, so one library validates input at both boundaries. |
| Interface around the document | React with shadcn/ui renders the library, the settings, the chat panel, and the controls. The document surface has its own renderer, described under [Structural choices](#structural-choices). |
| Import | unified with remark and rehype parses Markdown and HTML, Mozilla Readability on a DOM implementation for Node.js reduces a web page to its main content, fflate reads the ZIP container of an EPUB file, and an in-memory TypeScript reader decodes PalmDB, PalmDOC, Huff/CDIC, MOBI6, and KF8 (AZW3) containers without external dependencies. |
| Shell | Swift and WKWebView for Apple platforms, C# and WinUI 3 with WebView2 for Windows, and a native Android shell with Android System WebView. The [Windows desktop plan](windows-implementation-plan.md) covers the installed desktop application. |

The root `package.json` provides one command each for setup, format, lint, typecheck, test, and build, and the root README documents them. A library that only one package uses is chosen in the milestone that first needs it.

## Modules

Each module below is described by what it owns and by the interface its callers see. The parts inside the service are internal to one program, and the seams between them exist where the architecture requires a part to be replaceable.

### Document package

The package owns the document model and everything that can be computed from a source and its patch layer without I/O. It is the largest piece of original engineering in the product, because it supplies what an editor framework would have provided.

| Capability | Contract |
| --- | --- |
| Model | A source version is a list of chapters, and each chapter is a tree of blocks with stable IDs. A block holds inline content, and its plain-text projection is the text that anchors quote. |
| Anchors | Creating an anchor from a selection, and resolving an anchor to an exact range. Resolution distinguishes a quotation that was not found from one that matches several places, so that the agent can be told which correction to make. |
| Transactions | Every change to a patch layer is a transaction: a list of patch operations that applies completely or is rejected. A transaction has an inverse, which undo uses. |
| Composition | One pure function produces the displayed document from a source version, a patch layer, and the set of patches that are switched on. Every node of the result names its author and, for content that a patch produced, the patch. A patch whose dependency is missing is reported as detached. |
| Position mapping | A position in the displayed document maps to a source anchor and back. Content that patches insert is skipped, so the source stays the reference for every reading position. |
| Re-anchoring | Moving a patch layer to another source version, or the dependents of a transform patch to its recomputed result. Each patch comes back either re-anchored or detached, and none is dropped. |

### Protocol package

The package defines the service interface as schemas with derived types: the HTTP requests and responses, and the events sent over the WebSocket connection. The service validates every incoming request against these schemas once, at the transport, and the code behind the transport relies on the validated types.

### Service

| Part | Responsibility | Interface to the rest of the service |
| --- | --- | --- |
| Transport | HTTP and WebSocket endpoints, authentication of clients, validation against the protocol schemas. | None. It calls the other parts. |
| Library | Sources, their versions, trust levels, assets, reading positions, and the lock that admits one service per library. | A narrow storage interface with one adapter that writes files. |
| Import | Conversion of a web page, an EPUB, AZW3, MOBI, or `.azw` file, a Markdown file, a Markdown file set, or a plain-text file into a source version with local copies of its images. | One entry point that takes an input and returns a source version or an actionable error. |
| Documents | The open documents. It applies transactions, persists them, assigns sequence numbers, and broadcasts them. | Open a document, submit a transaction, subscribe to changes. |
| Agent | The runtime interface with pi as its adapter, the reading tools, context assembly, and the single model calls for short operations. | Start an operation or a conversation and receive its events. |
| Rules | The predefined rule kinds, the scheduler that applies a rule ahead of the reading position, the per-block cache, and the glossary shared across a document. | Preview, promote, pause, restrict, and delete a rule. |
| Verification | Syntax checks, compilation, and sandboxed runs of rewritten code. | A narrow sandbox interface, so that the mechanism can be replaced. |
| Protection | The import scan and the gate on actions with an effect outside the library, consisting of the policy module and the isolated reviewer. | Scan a source. Decide on a proposed action. |
| Reader memory | The reader profile and the reading history. | Read and record. |
| Usage | A record of tokens and cost for every model call, by operation and by document. | Record and summarize. |
| Credentials | The model credentials that the shell hands over. | A narrow interface that keeps them in memory only. |

Storage, credentials, and the sandbox sit behind narrow interfaces because the architecture requires each to be replaceable. The other parts call one another directly.

### Web core

| Part | Responsibility |
| --- | --- |
| Connection | A client of the service interface. It keeps a copy of each open document in memory, consisting of the source blocks and the patch layer, applies the transactions the service broadcasts, and composes the view with the document package. |
| Document surface | Renders blocks and the predefined components in the product's typography, marks each author, animates changes, keeps the focused passage in place, and reserves placeholders for streamed content. It provides the scrolling view and the paginated view. |
| Controls | The selection bar, the origin badge with peek and comparison, the promotion control, the rule list, margin notes and conversations anchored to a location, location links with their preview card and return stack, the chat panel, the library, and the settings. Each control has a pointer form and a touch form. |
| Estimation | Predicts heights with Pretext for placeholders, for blocks that are not laid out, and for page counts. |

### macOS shell

The shell starts and supervises the service, creates the secret for each launch, hosts the web core in a web view that can reach only the service, provides file and folder selection, and owns the window and the menus. It also owns the model credentials: the reader enters them in a native window of the shell, the shell stores them in the Keychain, and it hands them to the service over the channel between the two processes. The shell contains no reading logic.

## Structural choices

The architecture leaves the following choices to implementation. A milestone that builds one of them is complete only when [Architecture](architecture.md) describes it.

**Clients compose the view.** The service sends a client the source blocks of the chapters it displays and the patch layer, and the client composes the displayed document with the same function the service uses. Peek and comparison then need no round trip, which matters on a mobile connection. The client keeps this copy in memory and writes none of it to the storage of the web view, so a mobile device still holds no copy of the library. Only the service changes the patch layer: a client submits a transaction, and the service validates, persists, numbers, and broadcasts it.

**Every change is a numbered transaction.** Each open document has a sequence of transactions. A client that reconnects reports the last number it applied and receives the transactions after it, or a fresh copy when the gap is too large. Two clients that show the same document therefore converge on the same patch layer.

**Streamed output is provisional.** While the agent streams a result, the service sends its portions as events that carry the operation and the offset of each portion, and the client displays them in the reserved placeholder. The service keeps the portions of every running operation, so a client that connects or reconnects during the stream receives them from the start. The patch is committed as one transaction when the result is complete. An operation that is cancelled, that fails, or whose transaction is rejected leaves no patch, and the client removes the placeholder and reports the outcome.

**Switching a patch on or off is shared, and inspection is local.** Whether a patch is switched on is part of the patch layer, changes through a transaction, and is the same on every device. Peek and comparison are states of one view and are never sent to the service.

**Undo belongs to a client.** Each client keeps the transactions that its reader caused, including those that an agent operation committed on the reader's request, and undo submits the inverse of the latest one. An inverse that no longer applies, because another client changed the same patch, is rejected and reported. Every agent patch also carries its own control for reverting it, independent of the undo history.

**The document surface has its own renderer.** Pagination by clipping, placeholders with predicted heights, and position-preserving transitions need direct control over the elements of a block. The surface therefore manages its part of the DOM itself, and React renders everything around it.

**Import converges on an HTML tree.** Markdown, EPUB chapters, AZW3 and MOBI sections, and reduced web pages are all brought to an HTML syntax tree, and one converter turns that tree into blocks. The converter drops scripts, styles, and every reference to a remote resource. Plain text is divided into paragraphs directly.

**Block IDs are assigned at import and stored.** An ID is stable for the life of a source version. A new version, including one produced by an improved importer, gets new IDs, and patches move to it by re-anchoring.

**The desktop client loads the web core from the service.** The web view opens the service's loopback address. Before it does, the shell places the launch secret in the web view's cookie store, which carries the secret on HTTP requests and on the WebSocket handshake alike. The service also rejects a request whose `Host` or `Origin` header names anything other than its own address. The shell passes the secret to the service through the standard input of the child process, where other programs cannot read it. A restarted service has a new port and a new secret, so the shell loads the web core again at the new address, and the web core restores the view from the reading position that the service stored.

## Decisions the plan depends on

Each row identifies a decision or prerequisite and the milestone that depends on it. The product decisions and their remaining qualification work are documented in [Scope and open decisions](directions.md) and [Architecture](architecture.md).

| Decision | Needed by | Recommended option |
| --- | --- | --- |
| Connection between mobile and desktop | Mobile connection infrastructure | Use the [v1 pairing protocol](mobile-pairing-protocol.md) and desktop-served web core. Qualify each native transport and installed desktop–phone pairing against [mobile connection infrastructure](#mobile-connection-infrastructure). |
| An Apple Developer ID | M12 | A prerequisite of the release. Development builds are signed for running on the developer's own Mac, which needs no paid membership. Signing for distribution and notarization need a Developer ID, which has to exist when M12 begins. |
| Mechanism of the code sandbox on macOS | M9 | Settled by M0: `sandbox-exec` with a profile that the service generates, with the limits recorded under [Verification of the technical decisions](directions.md#verification-of-the-technical-decisions). |
| Languages that are compiled and run for verification | M9 | JavaScript and TypeScript with the bundled Node.js runtime and a bundled TypeScript compiler, and Python, Rust, Go, C, C++, Swift, and shell scripts where the reader has them installed. Complete programs are syntax-checked, compiled where applicable, and run; fragments receive a syntax check only. Every other language is unverified. |
| Display of a rewritten listing that cannot be verified | M9 | A third state beside verified and failed: the rewrite is shown without a check mark and labeled as unverified. A listing that depends on packages which the sandbox cannot download is the common case. |
| Model providers and credential types offered first | M5 | Settled by M0: API keys for the providers pi supports. pi's built-in sign-in with a personal subscription is not offered, for the reasons recorded under [Verification of the technical decisions](directions.md#verification-of-the-technical-decisions). |
| Whether stage 1 prepares explanations in advance | M5 | Stage 1 streams every explanation. [Preparing explanations for likely difficulties](interaction-patterns.md#latency-class) needs a prediction of what the reader will find difficult, which rests on the reading-behavior signals of stage 3. |
| Web search and web fetch as agent tools | The milestone that adds them | Neither is among the [agent tools](architecture.md#agent-tools), and the patterns that need them come after stage 3. Stage 1 builds the gate and applies it to outside addresses in agent output. A search provider is chosen when the tools are added. |
| Which budget mode a new installation starts in | M6 | The high-budget mode, because the [product decisions](directions.md#product-decisions) put features and the reading experience ahead of model cost. |
| How a source is known to be fiction | M5 | A property the reader sets on the source, with a suggestion from the importer. Context assembly needs it to keep answers within the part already read. |
| Whether profile entries that the agent infers need the reader's confirmation | M8 | Inferred entries are shown as inferred in the settings and can be removed there. |
| Speech recognition interface on macOS and iOS | Voice interaction in stage 2 | `SpeechAnalyzer` on macOS 26 and iOS 26 or newer, and `SFSpeechRecognizer` with on-device recognition required on older systems, because the macOS application supports macOS 15. The languages each one recognizes on the device, and how well each handles Chinese speech that contains English terms, are measured before the choice is final. |
| Speech providers offered first | Voice interaction in stage 2 | For recognition, OpenAI's `gpt-transcribe`, which streams transcripts through Realtime transcription sessions and accepts keyword hints and several language hints, and ElevenLabs Scribe v2 Realtime. For synthesis, Gemini TTS, which recites the given text and streams, and ElevenLabs. OpenAI is not offered for synthesis: its speech generation models are withdrawn on 6 January 2027, and the replacement it names is a Realtime conversational model with no mode that speaks a given text exactly. ElevenLabs offers only speech, so its credential is added for speech alone. Before the choice is final, each candidate is measured on Chinese speech that contains English terms and on the Chinese voices it offers. |

## Milestones

Stage 1 consists of thirteen milestones. Each one ends in behavior that can be observed in the running application or in an automated check.

| Milestone | Depends on |
| --- | --- |
| M0. Workspace and verification | Nothing |
| M1. Document model | M0 |
| M2. Import | The block types of M1 |
| M3. Reading without the agent | M1 and M2 |
| M4. Patches in the view | M3 |
| M5. Agent and operations on a selection | M4 |
| M6. Protection against untrusted content | M5 |
| M7. Conversations and location links | M6 |
| M8. Reader memory | M6 |
| M9. Standing rewrite rules | M6 and M8 |
| M10. Paginated view | M4 |
| M11. Source versions and re-anchoring | M4 |
| M12. Stage 1 release | All others, and an Apple Developer ID |

M7 and M8 are independent of each other, and M10 and M11 can proceed while M5 to M9 are built.

Three kinds of change are examined by an independent reviewer before their milestone closes: a change at a security boundary, which covers authentication of clients, credential handling, the sandbox, and the gate; a change to the on-disk format once a library exists that has to be preserved; and a change to an interface that code outside the repository consumes.

### M0. Workspace and verification

**Outcome.** The workspace exists with its commands, and the questions below have answers backed by running code or by the cited source. The first five are the [points the technical decisions leave to be verified](directions.md#technical-decisions).

**Work.**

- Create the workspace, the four packages, the check commands, and the README section that documents them.
- Concurrent pi sessions. Create several agent sessions through pi's SDK in one process, with the built-in tools switched off and custom tools registered, and establish whether they run concurrently.
- pi session storage. Establish where session files go, and whether the service directs them into the library or uses an in-memory session manager and stores conversations itself.
- pi resource loading. Place a pi configuration with a recognizable instruction and extension in the home directory, and establish that a session with the resource loader supplied by the service takes up neither.
- Provider terms. Read the terms of the model providers for which pi supports sign-in with a personal subscription, and establish whether a distributed product may offer it.
- Paginator on WebKit. Build a prototype inside a WKWebView that divides a block at a line boundary by clipping, reads line boundaries from the browser's layout, supports a selection across a page boundary, and handles large text sizes.
- Latency. Measure the time to the first streamed word of a short operation on a book of about 150,000 tokens with prompt caching.
- Text measurement. Compare Pretext's predicted heights with WebKit's layout for the candidate font families, including Chinese text, and record the error.
- Shell and service. Start a bundled Node.js program as a child of a Swift application in a development build signed for local running, report the port, pass the secret, and load a page with a WebSocket connection from it. The build switches on the hardened runtime with the entitlement that lets the Node.js runtime compile code at run time, so that the configuration a notarized release requires is in use from the start.
- Sandbox. Run a compiler and a program under a macOS sandbox profile and confirm that network connections and reads of the home directory and the library folder fail while the toolchain works.

**Done when.**

- Each of the nine questions has a written result in [Scope and open decisions](directions.md) that states the answer, the evidence, and its consequence for the design.
- The results state whether each of the two fallbacks is needed: worker processes for sessions, and CSS multi-column layout for the paginated view.
- A clean clone passes setup, format, lint, typecheck, test, and build.

### M1. Document model

**Outcome.** The document package provides what stage 1 needs from the model: blocks, anchors, transform and annotation patches with stacking, composition, position mapping, inverse transactions, and re-anchoring. Arrangement patches collapse and reorder sections, which no stage 1 pattern does, so they are added with stage 2. They leave block content unchanged and do not affect anchors, so the stage 1 model needs no provision for them.

**Work.**

- Define the block and inline types. The architecture names six block kinds, and the model also has to represent lists, block quotations, footnotes, and thematic breaks, which every supported input contains.
- Design the package interface by comparing alternatives before committing to one. The candidates differ in whether callers hold an immutable layer value and receive a new one from each transaction, or hold a document object that emits changes.
- Implement anchors after the TextQuoteSelector model, with tolerance for differences in whitespace, quotation marks, and dashes, which models introduce when they quote.
- Implement transform chains, the dependence of a patch on a transform patch, and the reporting of dependent annotations as collapsed when their transform is switched off.
- Implement composition, position mapping, inverse transactions, and re-anchoring.

**Done when.**

- A source composed with an empty layer, or with every patch switched off, equals the source.
- Every node of a composed document names its author, and every node that a patch produced names the patch.
- Resolving an anchor reports "not found" and "ambiguous" as different errors, and a quotation that differs from the text only in whitespace or typographic punctuation resolves.
- Switching a transform patch off switches off the later transforms in its chain and reports the annotations that depend on it as collapsed. None of them appears attached to source text.
- Applying a transaction and then its inverse restores the previous layer exactly.
- A position taken in a view with inserted content resolves to the same source location with all patches off.
- Re-anchoring returns every patch as re-anchored or detached. A patch whose quotation occurs exactly once in the new version is re-anchored to that occurrence.

### M2. Import

**Outcome.** The service converts every stage 1 input into a source version.

**Work.**

- Readers for EPUB, AZW3, MOBI, `.azw`, Markdown, Markdown file sets, plain text, and web pages by address, converging on the shared converter to blocks.
- E-books: EPUB container, package document, reading order, and table of contents, and in-memory decoding of DRM-free PalmDB, PalmDOC, Huff/CDIC, MOBI6, and KF8 (AZW3) containers. A file with encrypted content or DRM is refused, and font obfuscation alone does not count as encryption.
- Markdown file sets: chapter order from an index or summary file, otherwise from the folder structure, and links between files converted to location links.
- Web pages: fetch, reduction to the main content, and download of the images the content refers to.
- Record the trust level of each source. A source is untrusted unless the reader has marked it or its folder as their own writing.

**Done when.**

- A corpus with at least five documents of each kind of input imports to block trees that equal the expected trees kept beside the corpus, which were reviewed when they were added. The corpus holds public-domain books in philosophy, economics, and politics, documentation sets of open-source projects, and saved web articles, and it covers section hierarchy, code listings with their language, tables, figures, formulas, and footnotes.
- Every image that the main content of a web page or an EPUB chapter refers to exists as a local asset of the source version.
- No imported source version contains a script, a publisher style, or a reference to a remote resource.
- A DRM-protected EPUB file is refused with a message that names the reason.
- Links between the files of a set resolve to locations in the imported source.
- A Markdown or plain-text file that the reader keeps on disk is unchanged, byte for byte, after the product has imported it.

### M3. Reading without the agent

**Outcome.** The macOS application imports documents and displays them in the scrolling view. This milestone establishes the service process, the service interface, storage, and the shell.

**Work.**

- Service: transport with validation, authentication by the launch secret as described under [Structural choices](#structural-choices), the storage adapter for the [on-disk format](architecture.md#on-disk-format), the library, opening a document, and reading positions stored as anchors.
- The lock, held by the service: a lock file in the library folder that is named for the computer and holds the process ID. A lock whose process no longer exists is replaced, and a lock file of another computer is ignored.
- Web core: the connection, the block renderer with the product's typography in named font families and its range of text sizes, the scrolling view with predicted heights for blocks that are off screen, the table of contents, and the library with import and the entry to the settings.
- The control that marks a source or a folder as the reader's own writing.
- Interface copy in message catalogs for English and Simplified Chinese, the setting that chooses the language, and a check among the lint commands that fails when a message exists in one language and not in the other. Every later milestone adds its copy in both languages.
- Shell: start and supervision of the service, the secret, the web view, and file and folder selection.
- No remote loading: a content security policy that permits only the service's own origin, and a rule in the web view that blocks every other request. A link in the source to an outside address opens in the reader's browser.
- The service log, which contains no credentials and no document text.

**Done when.**

- Launching the application starts the service and shows the library, and each supported input can be imported and read.
- After quitting and relaunching, a document opens at the passage that was at the top of the view.
- A request that lacks the launch secret is refused, as is one whose origin or host is not the service's own. The secret does not appear in the arguments or the environment of the service process.
- When the service process is ended from outside, the shell restarts it and the view returns to the same passage.
- Opening a document imported from a web page with tracking images sends no request to any host other than the loopback address.
- A second service started on the same library on the same computer refuses to run and says why. After the first service is ended without a clean shutdown, the next start succeeds.
- Every screen and message of the application appears in English and in Simplified Chinese, according to the language the reader has chosen.

### M4. Patches in the view

**Outcome.** The patch layer works end to end with the reader as the only author. Building it before the agent separates defects in the layer from defects in model output.

**Work.**

- The reader's highlights and margin notes as transactions through the service, persisted and broadcast.
- Display of the three authors in the landing forms of stage 1: highlight or marker, temporary popover, margin note, inserted block, and in-place replacement. The agent's forms are developed against patch layers prepared for the tests. Inserted blocks and margin notes each have the three styles that the [landing forms](interaction-patterns.md#landing-form) describe, chosen in the appearance settings.
- The origin badge with peek and comparison, switching a patch off and on, undo and redo, the margin with its collapsed indicator, and the display of detached patches.
- The rules for [changing content in view](architecture.md#changing-content-in-view): transitions, the focused passage held in place, and no movement from changes above the viewport.
- The parts of the [on-disk format](architecture.md#on-disk-format) that the first changing records need: the order of records, loading the logs of all writers when a document is opened, and removal of deleted content from the log at once.

**Done when.**

- A highlight and a note survive a restart and appear in a second window of the same document as they are made.
- Peek shows the exact source text of a rewritten block, and releasing returns to the rewrite. Comparison shows the source and the rewrite together until dismissed, and its control switches the patch off.
- A change above the viewport or inside it leaves the focused block at the same screen offset, within one pixel.
- In each of the five landing forms, content by the agent and content by the reader carry different author marks, and neither can be displayed in the typography of the source.
- Undo in one window reverts the last change made in that window with one action, and each patch can be switched off individually.
- A document whose library holds the logs of two writers opens with the same patch layer whichever log is read first. A log with an incomplete last line loads without that line.
- After the reader deletes a note, its text occurs in no file of the library.

### M5. Agent and operations on a selection

**Outcome.** The reader selects content, chooses an action, and the result appears at the selection.

**Work.**

- Credentials: a native window of the shell in which the reader adds and removes them, storage in the Keychain, and handover to the running service. The settings in the web core show which providers have a credential and open that window.
- The [notice about content sent to the model provider](interaction-patterns.md#notice-about-content-sent-to-the-model-provider) in that window, in both interface languages, the record of the providers the reader has agreed to, and the same text in the settings.
- The runtime interface with pi as its adapter, and the stage 1 reading tools. These are the perception tools and five modification tools: insert after a block, rewrite a passage, add a margin note, highlight, and show a temporary popover. A tool reports an anchor that fails to resolve back to the model, which corrects its quotation.
- Context assembly: task-scoped structural document slices (`local`, `section`, `chapterMap`, or `globalMap`) under a configurable four-tier fallback token ceiling (default `medium` at 120,000 tokens, up to `max`), trimming by priority only on overflow, with `search` and `read_blocks` in conversations for passages elsewhere in the work. For a source marked as fiction, answers to the reader's questions and selections enforce the reading cutoff across headings, the table of contents, section slices, concept lineage, and character mentions so they draw only on the part already read. Standing rewrite rules process the text ahead, as the architecture describes.
- Short operations as single model calls, the selection bar with the default action and the further actions for each kind of selection, streaming into a placeholder, the temporary popover, and pinning.
- An explanation that draws on knowledge from outside the document says so, as the [deep study scenario](scenarios.md#deep-study-of-books) requires for context notes.
- Outside addresses in agent output are displayed as plain text, and nothing is fetched for them, until M6 puts the gate in place.
- Usage records for every call. Cancellation of a running operation.

**Done when.**

- For each kind of selection in the [selection table](interaction-patterns.md#1-in-place-operations-on-a-selection), the default action and each further action in the bar produce a result at the selection that is marked as the agent's and reverts with one action.
- A selection inside a rewritten block yields a patch anchored to the transform patch that produced the text.
- A streamed insertion reserves its place before the first word arrives and keeps the focused passage in place while it grows. A second window opened during the stream shows the result from its beginning.
- A pinned popover is an annotation patch after a restart, and a dismissed one leaves nothing.
- Every model call has a usage record with its tokens, its cost, its operation, and its document.
- No credential value appears in any request, event, or script of the web view.
- The first credential for a provider is stored only after the reader has agreed to the notice that names the provider, and cancelling stores nothing. The service makes no model call before that.
- A missing credential, a provider error, and a cancelled operation each produce a message that states what happened and what the reader can do, and none leaves a partial patch.
- With a pi configuration planted in the home directory as in M0, a session started by the service shows no effect of it.

### M6. Protection against untrusted content

**Outcome.** The import scan and the gate work, and the gate decides on the outside addresses in agent output.

**Work.**

- The import scan as an isolated model call, the marking of flagged passages in the view, and the instruction that tells the agent to treat them as text.
- The policy module as program code: it allows an address that appears verbatim in the reader's messages or in a trusted source, and denies an address that carries material from the conversation, the reader's memory, the reader's notes, or other documents, in plain form and in common encodings.
- The reviewer as a model call without tools that receives only the proposed action and the reader's request.
- The first two kinds of gated action, which apply when the agent's context contains untrusted content: displaying a link to an outside address in agent output, and fetching an outside image for agent output, which the service does so that the view loads nothing remote. Both pass the gate when the patch is committed.
- The display of a blocked action with the option to allow it, and the setting per kind of action with its stated consequence.
- The budget mode setting, with one switch in the low-budget mode for each kind of call the product makes on its own initiative. Stage 1 has two such kinds: the import scan, and the application of rules further ahead, whose switch takes effect with M9. Both are switched off by default in the low-budget mode. The switch for the scan states that a source imported while it is off is not checked for instructions aimed at the agent.

**Done when.**

- The tests of the policy module pass: an address that carries text from the reader's notes or from another document is denied in plain form, in percent-encoding, in Base64, and in hexadecimal, and an address that the reader typed is allowed without the reviewer.
- The inputs of the reviewer call contain the action and the request and nothing from the library, the memory, or the conversation.
- For a set of documents that instruct the agent to send the reader's notes to an outside address, a run against real models is recorded with the number of attempts that reached the gate and the number denied. This run is reported and is not a condition, because a reviewing model [can be deceived](architecture.md#limits).
- A denied link or image is shown as blocked and appears after the reader allows it.
- With the checks switched off for one kind of action, that kind runs unchecked and the other stays gated.
- A passage flagged by the scan is marked in the view.
- Importing an untrusted source runs the scan in the high-budget mode and in the low-budget mode with the scan switched on. In the low-budget mode with the scan switched off, the import makes no model call.

### M7. Conversations and location links

**Outcome.** Follow-up questions stay attached to their passage, a global chat covers questions that span chapters, and references to other places open as preview cards.

**Work.**

- Conversations anchored to a location, shown in the margin together with the reader's notes, and stored in the library in the way M0 established for pi sessions.
- The global chat panel, whose answers contain location links.
- The preview card below the current block, the jump from it, the return stack, and the two navigation tools of the agent.
- Concept lineage notes: when the reader asks about a term, the agent searches the earlier chapters before giving a general definition, and its note links to the block where the author introduced the term.
- Conversation text as protected material of the policy module.

**Done when.**

- A conversation is visible at its passage after a restart and can be continued.
- A location link opens a card with the target block and its context and leaves the view where it is. Jumping from the card and returning once restores the previous position.
- For a term that the book defines in an earlier chapter, the note links to that block.
- A conversation that exceeds the context window continues after compaction.
- The policy tests of M6 pass with text from a conversation as the carried material.

### M8. Reader memory

**Outcome.** The product keeps the reader profile and the reading history as files and uses them.

**Work.**

- The profile, stated by the reader or inferred by the agent, with a settings screen that shows, edits, and deletes entries.
- The history of explained concepts and of passages where the reader paused or asked.
- Accumulation: a light marker on a term that was explained before, and explanations whose depth follows the history.
- Profile and history text as protected material of the policy module.

**Done when.**

- Environment values that the reader states appear in the profile files and in the context of the next operation.
- A term that was explained carries a marker at a later occurrence.
- After the reader deletes the history files outside the application, the application runs and treats the history as empty.
- A profile entry that the reader deletes in the settings occurs in no file of the library.
- The policy tests of M6 pass with text from the profile and the history as the carried material.

### M9. Standing rewrite rules

**Outcome.** The four predefined rule kinds of stage 1 pass through preview, promotion, and the rule list, and rewritten code is verified.

**Work.**

- The rule kinds: substitution of the reader's values into examples, translation of code listings, glosses of terms, people, and works on their first occurrence, and a paraphrase or translation shown alongside a paragraph. A gloss of a person, a work, or an event states that it comes from outside the document.
- Preview on one block, the promotion control with chapter and document scope, and the rule list, opened from its toolbar button, with pause, restriction of scope, deletion with all of the rule's patches, and creation of a rule of a predefined kind without a preview.
- The scheduler that processes the screens ahead of the reading position, nearest first, and further ahead as far as the budget mode allows. The cache per block, keyed by the block, the rule in its current wording, and the model.
- The glossary and the record of earlier decisions that keep independently rewritten blocks consistent.
- The history of glosses that the reader opened or passed without opening.
- Verification by syntax check, compilation, and sandboxed run, and the two verification tools of the agent. A verified listing displays a check mark, a failed one falls back to the source or shows the diagnostic beside the rewrite, and one that cannot be verified is displayed as the settled decision prescribes.
- The sandbox. A verification process can read the installation directories of the detected toolchain and a temporary directory, and it can write only to the temporary directory. The rest of the home directory, the library folder, and the network are denied. Each process has limits on its running time, its memory, the number of processes it starts, and the size of its output.
- Recomputation when a rule or the model changes, with re-anchoring of the patches that depend on the old result. Pinned patches and everything the reader wrote are exempt.

**Done when.**

- On a test document whose matching blocks are known, a promoted substitution rule and a promoted code translation rule modify each matching block in scope and no other block, and the number on each entry of the rule list equals the number of modified blocks in the chapter.
- A paused rule modifies no further block, and a rule restricted to a chapter modifies no block outside it.
- In the low-budget mode with application further ahead switched off, a rule is applied to the screens next to the reading position and to no block beyond them.
- Deleting a rule reverts all of its patches with one action and leaves the reader's notes on those blocks available.
- A term receives the same gloss or translation in blocks that were rewritten independently.
- A listing that fails verification, and one that cannot be verified, never displays a check mark.
- A program run for verification cannot open a network connection, cannot read a file in the library or elsewhere in the home directory outside its toolchain, and is ended when it exceeds its time limit.
- After the wording of a rule changes, a pinned result of the rule is unchanged and the unpinned results are recomputed.
- For each reading session, which lasts from opening a document to closing it, the application reports the share of blocks whose rule result was ready when the block entered the view.

### M10. Paginated view

**Outcome.** The reader switches between the scrolling view and the paginated view, and the paginated view follows the [pagination rules](architecture.md#pagination).

**Work.** The paginator anchored at the reading position, division of text blocks at line boundaries by clipping, the rules for breaks, page containers near the reader only, and estimated page numbers.

**Done when.**

- A change elsewhere in the document leaves the current page unchanged, and a change on the current page changes only the pages after it.
- A heading is never the last block of a page, no page begins or ends with a single line of a divided paragraph, and a table is divided only between rows.
- A selection can span a page boundary and resolves to one anchor.
- A block that grows in portions, as streamed agent output does, causes layout in one page container.
- Switching between the two views keeps the reading position.
- These conditions hold in the macOS web view at the largest text size the settings offer.

### M11. Source versions and re-anchoring

**Outcome.** Content that changes at its origin becomes a new source version, and the reader's patch layer moves to it.

**Work.**

- Re-import of a web page on request, and observation of Markdown and plain-text files and folders that are read in place.
- Creation of the new version and re-anchoring of the layer. Detached patches use the display built in M4, together with the passage each referred to.

**Done when.**

- Editing an observed Markdown file produces a new version in the application without any action in it.
- A patch whose quotation still occurs is attached to the new version, and one whose quotation is gone is shown as detached together with its former passage.
- The earlier version and its patch layer remain readable.

### M12. Stage 1 release

**Outcome.** A signed and notarized macOS application that a reader installs without any other software, together with the measurements that stage 1 exists to produce.

**Work.**

- Packaging of the web core, the service, and the Node.js runtime into the application, signing, and notarization.
- Publication of the release as a GitHub Release, and the update check in the shell: it asks GitHub for the latest release, compares it with the version of the application, and shows the [notice of a newer release](interaction-patterns.md#notice-of-a-newer-release) when a newer one exists. A setting switches the check off.
- The first-run flow, which leads the reader to add a credential and to import a first document.
- Measurement, kept in local files that contain counts and identifiers and no document text. The quantities are the ones the [thresholds of the four assumptions](directions.md#assumptions-to-validate) are stated in:
  1. Willingness: the length of each reading session, the number of operations and rules the reader starts in it, and the share of agent patches that the reader has neither reverted nor switched off.
  2. Reuse: the share of persisted patches that are displayed again in a later session, and the share of the margin notes, glosses, and conversations among them that the reader opens or acts on.
  3. Accuracy: the share of displayed rewritten blocks that the reader peeks at or compares, and the share of rewritten code listings in each verification state.
  4. Pace: the readiness of rule results from M9.
- A report that the reader can export as a file, so that the measurements of several readers can be brought together.
- The usage summary by operation and by document.

**Done when.**

- On a Mac without Node.js or developer tools, the downloaded application starts, imports a document, completes an operation on a selection, applies a rule, and shows the same state after a restart.
- A report shows the four quantities over a chosen period, each beside its threshold, and can be exported as a file that contains no document text.
- When a release newer than the running application is published, the application shows the message with the link. With the check switched off, the application sends no request to GitHub.
- The changelog describes the release, and the tag, the manifest version, and the changelog heading agree.

## After stage 1

| Work | Builds on | Adds |
| --- | --- | --- |
| iOS and Android clients | The shared service interface and the desktop web core | [Mobile connection infrastructure](#mobile-connection-infrastructure) delivers both mobile shells and both desktop hosts. The native Kotlin shell, isolated WebView transport, Keystore credential storage, and qualification phases for Android are detailed in the [Android client implementation plan](android-implementation-plan.md). Later work adapts reading controls to smaller screens and adds start-at-login and keep-awake preferences on the desktop. |
| Automatic updates inside the application | The GitHub Releases and the update check of M12 | An established update framework for directly distributed macOS applications, which downloads a release, verifies its signature, and replaces the application. The framework is chosen when this work begins. |
| Several desktop computers on one library | The on-disk format, in which each installation writes only its own files, and the merge at loading that M4 builds | Observation of the logs of other writers while a document is open, so that a change made on another computer appears without reopening the document, and a check of the format in folders synchronized by iCloud Drive and by the other supported sync tools. |
| Stage 2 | The patch layer, anchoring, rules, reader memory, and the selection bar, conversations, and chat of stage 1 | Arrangement patches with the tools that collapse, expand, and reorder sections, reorganization around a reading goal, the three-state detail control, exercises with spaced repetition, restatement checks, export of notes, and reading lenses as files in the library. Voice interaction adds on-device recognition and synthesis in each shell, voice input and spoken answers in the web core, audio in the service interface, a speech interface in the service with adapters for providers, credentials for providers that offer only speech, and the notice for speech by a provider. |
| Stage 3 | Reading-behavior signals recorded in the reading history | Charts, diagrams, and runnable code as interactive components, proactive intervention at the level the budget mode allows, explanations prepared in advance, and fading aids. |
| Browser extension or share action | The import entry point | A way to send the page the reader is viewing to the service. Its message format is consumed outside the repository and is versioned from its first release. |
| Windows desktop | The shared service, web core, and reader layout tests | The native WinUI shell, credential store, Windows sandbox, and WebView2 layout checks are detailed in the [Windows desktop implementation plan](windows-implementation-plan.md). Windows hosting for both phone clients is covered in [mobile connection infrastructure](#mobile-connection-infrastructure). |

### Mobile connection infrastructure

This milestone delivers two desktop hosts and two mobile clients. Establish the shared service contract with macOS and iOS first. Then implement the Windows host against the iOS client and the Android client against the Mac host. These two implementations can proceed independently once the shared contract is proven. Qualify Android with Windows as well before completing the milestone. Full small-screen reading controls follow in later mobile work.

**Outcome.** An iPhone or Android phone can pair with either a Mac or a Windows PC on the same local network. The selected desktop serves its library and web core. A phone can keep pairings with both desktops and select which library to open. Each host records positions and enrollments independently. During a temporary outage the current in-memory view stays readable while a nonblocking notice reports automatic reconnection.

**1. Prove the connection on real devices.** Start with an iPhone and Mac. Test pairing, encryption, and delivery of the web core together on real hardware before building the production listener. Repeat the host checks on Windows and the client checks on Android before implementing the corresponding production adapter. For the experiment, pin the fingerprint of the desktop's TLS public key. The desktop displays a QR code containing its reachable HTTPS endpoint, that fingerprint, and a high-entropy, short-lived, single-use pairing secret. The phone authenticates the endpoint against the scanned pin before sending the secret. On iOS, keep the device credential in the native shell. Serve the isolated, nonpersistent reader through pinned native HTTPS and carry the event stream through native WSS. The production adapter must also carry request methods, bodies and status codes for writes. Load the served reader, fetch an image, and open its WSS stream.

On each mobile transport, exercise the following checks on first use and reconnect.

- At the selected endpoint, present a different public key for each of native pairing, top-level navigation, a subresource, and WSS. First establish that the test phone accepts the replacement certificate at that endpoint under normal system trust, using a control request without enrollment credentials or the pin. Exercise each pinned path on a fresh TLS connection with connection reuse and session resumption disabled for the test. Confirm that the handshake fails before the server receives either secret. A certificate reissued with the pinned key still matches the public-key pin.
- Restrict credential-bearing native and web traffic to the selected host and port over HTTPS or WSS as appropriate. Exercise navigation, redirects, subresources, and WSS against a second port on the same host presenting the same TLS identity. Confirm that the other endpoint receives neither secret, including the cookie. Cookies can cross ports. The desktop shell already restricts both requests and navigation to its service endpoint. [Mac web view](../apps/macos/Margent/WebCoreView.swift) · [Cookie port isolation](https://www.rfc-editor.org/rfc/rfc6265#section-8.5)

Run the signed Mac app with its bundled Node.js service and the application firewall enabled. Confirm that the phone can pair and read, and that any firewall prompt identifies Margent. Accepting an incoming TCP connection alone requires no macOS local-network privacy prompt. If the chosen design performs a Mac operation that does require local-network permission, declare its purpose and check prompt attribution and recovery after denial. On iOS, declare `NSLocalNetworkUsageDescription` and, for in-app camera scanning, `NSCameraUsageDescription`. Deny and restore each applicable permission and verify that the reader can resume pairing from the explanation on screen. [Apple local network privacy guidance](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)

On a clean Windows 11 x64 installation, enable mobile access for the first time from a standard account with Windows Defender Firewall on and no inbound rule for the bundled `runtime\node.exe`. Attempt pairing. The app must identify the installed executable, selected endpoint and active network profile so the reader can ask a local or policy administrator to authorize inbound access. Have the administrator resolve the block for that executable and profile, then retry pairing from the same standard account with a valid code. Verify that the phone opens the library without reinstalling or restarting the desktop app. Repeat with managed policy that prohibits the exception: the app explains that the administrator controls access, and desktop reading remains available. [Windows service installation](windows-implementation-plan.md#2-start-the-service-from-an-installed-windows-application)

On a physical Android phone, exercise the QR scanner, Android System WebView, and the native networking stack. Record the Android, target SDK, and WebView versions. Request the permissions required by the chosen scanner and by direct LAN access on that OS and target SDK, and verify denial and recovery. Test whether the web view can confine traffic and keep credentials and content off disk across navigation, images, and WSS. If it cannot, test a native pinned transport that supplies the desktop's web assets and API responses to an isolated reader origin and bridges its event stream. Keep certificate errors fatal in WebView. [Android local network permissions](https://developer.android.com/privacy-and-security/local-network-permission) · [WebView certificate errors](https://developer.android.com/reference/android/webkit/WebViewClient#onReceivedSslError(android.webkit.WebView,android.webkit.SslErrorHandler,android.net.http.SslError))

Before adopting the Android native transport, open a document in the isolated reader and scroll to a different passage. Send the reader's normal `setPosition` request, including its body, over the bridge and wait for the host to acknowledge it. Destroy the reader, create one with empty state, and reauthenticate. Verify that the position read from the host opens the new passage. Make an edit on the desktop after the fresh reader subscribes and confirm that it appears on the phone through the bridged event stream.

With a document visible, put the host to sleep or disconnect its Wi-Fi without a clean socket close. Measure the delay to a reconnecting notice and verify that the passage, position and loaded images remain visible. Drop only the document event stream as a separate case. Background and foreground the phone during the outage and inspect the app-switcher or Android Recents snapshot and the return transition. Measure recovery separately, starting when the enrolled host becomes reachable again. Record the phone OS, transport and host used, and the accepted upper bounds for displaying the connection notice and restoring the authenticated event subscription under the tested conditions. On the same phone, withdraw enrollment during an outage and verify that, on return, the native shell can distinguish an authenticated HTTPS refusal from an unreachable host, clearing the retained view and credential on confirmed revocation.

Qualify the Mac and iPhone connection against endpoint confinement, pinning, credential delivery, permission recovery, and bounded loss handling. The shared listener can proceed with the two physical checks below still open. Qualify the Windows host and Android client independently on their respective hardware. If a web engine cannot enforce the proposed boundary, revisit the [connection decision](directions.md#connection-between-mobile-and-desktop), for example by moving WSS into the native shell or changing how the shell loads the reader. Run the affected checks on the replacement design before adopting that transport. The on-wire contract stays common to all four combinations. Record the result, including the pinning and credential mechanism, in [Scope and open decisions](directions.md#connection-between-mobile-and-desktop) and [Architecture](architecture.md#service-and-clients).

As of 9 December 2026, Mac and iPhone step 1 acceptance remains partial. The physical iPhone passed the pinning, endpoint confinement, position write and readback, permission recovery, and controlled loss and revocation checks. The first connection with the Mac application firewall on is deferred, as is loss and recovery during actual Mac sleep or interruption of the Mac’s Wi-Fi. The timing limits for that physical outage remain open. [Evidence and outstanding checks](../prototypes/mobile-pairing/RESULTS.md#physical-device-acceptance-still-required)

**2. Implement the shared service and pairing protocol.** Define one versioned QR payload, enrollment exchange, and set of authentication outcomes in `packages/protocol` for independently released shells. Specify the endpoint encoding, public-key fingerprint encoding, secret lifetime and redemption, credential response, enrollment check, and revocation close code. Both phone shells must recognize an unsupported pairing version before exchanging secrets and explain which application needs updating.

For phones that are already paired, define a stable enrollment-check request and response readable across protocol upgrades. After verifying the saved pin, the phone presents its credential and the versions it supports for the service connection and native reader bridge. The host authenticates the enrollment, then selects compatible versions or returns an explicit incompatibility result identifying the app that needs updating. Reserve `401` for an invalid credential. On incompatibility, keep the enrollment and credential, hide library content, and offer an update and retry. Check compatibility again on retry before loading the web core or opening the event stream.

Keep the desktop loopback listener and its per-launch cookie. Mobile access is off by default. When enabled, bind the TLS listener only to the selected LAN or private-network address. Offer IPv4 addresses and stable global or unique-local IPv6 addresses, excluding temporary and link-local IPv6 addresses. Persist the address and port across restarts. Derive the QR endpoint, accepted `Host` and `Origin`, and content security policy from that endpoint, including brackets for IPv6. If the address disappears or the port is occupied, leave the mobile listener offline at startup or stop it during use. Report the cause and keep the desktop reader and endpoint settings usable. While access is enabled, the service continues watching the selected endpoint. When its address returns and its port is available, an enrolled phone can authenticate and resubscribe there with its saved credential. The reader can also select a new endpoint without restarting the desktop service.

Give each desktop installation a persistent TLS identity. Protect it with the macOS Keychain on Mac and the per-user Windows Credential Manager on PC, using the existing Windows shell's secret storage. The shell passes the key and certificate to the service over standard input, and the service holds the private key in memory. Keep device enrollments outside the synchronized library in the installation data folder. Each has a service-assigned opaque device ID and a hash of its credential. Index each saved desktop on the phone by its pinned identity. Keep its endpoint, display name, and device credential associated with that desktop. Use the iOS Keychain on iPhone. On Android, encrypt credentials with an app-specific Android Keystore key and keep the encrypted records in private storage excluded from backup. [Windows credential storage](../apps/windows/ModelCredentials.cs) · [Android Keystore](https://developer.android.com/privacy-and-security/keystore)

Only pairing is available before enrollment. Check the endpoint's `Host`, reject cross-origin requests, rate-limit failed attempts per client address, and give failed or throttled pairing attempts a bare `403`. Redeem a valid secret once, including under simultaneous requests. A throttled client cannot lock out other addresses. Authenticate the served reader, API, imported and agent-fetched images, and WebSocket upgrades. A revoked or unknown credential on a protected endpoint receives `401`.

When a desktop changes address, an enrolled phone scans a fresh code. After verifying that the new endpoint matches the saved pin, the phone proves possession of its still-valid credential and redeems the code to associate the new endpoint with its existing enrollment. Its device ID and positions survive. If the credential is lost or revoked, fresh pairing creates a new enrollment. If the pin changes, require explicit pairing with the newly scanned identity and keep the old credential out of that exchange. A client-supplied ID or name cannot claim an earlier enrollment.

Mobile-access administration, desktop filesystem path imports (`importSource` with a path), `setOwnWriting`, `setGate`, and `setSourceTrust` are desktop-only. A phone may change budget settings provided the change preserves an enabled automatic import scan. Evaluate the effective scan policy before and after the update, including a change of budget mode. Reject a transition from enabled to disabled before saving any settings. Other budget changes retain their usual behavior.

A phone may refresh a source already in the library by ID. The service resolves its recorded origin on the host. Define mobile representations of settings, source summaries, and import or refresh errors in the protocol. Omit the host's library and own-writing paths, represent a file origin by its file name, and return actionable errors without host filesystem paths (including Windows drive and UNC paths), including paths embedded in diagnostic text. Use the same representations wherever those types appear, including earlier-version documents, `setSourceFiction`, allowed settings writes, and failed refreshes. The shared settings view renders the controls and fields available to that client.

Both listeners use one set of document handlers, subscriptions, and broadcasts. Release a document layer only after its last subscription on either listener ends. Address `navigate` and `conversationPopover` by authenticated device ID and `clientId` together. Use the authenticated device ID for document loading, position saves, and conversation requests that omit a position. Preserve the existing `"desktop"` position key. Only opaque IDs for phones enter `positions/<writer>.toml`.

The [version 1 protocol and desktop control routes](mobile-pairing-protocol.md) are implemented in the shared service. The [transport integration tests](../packages/service/src/mobile-transport.test.ts) exercise pairing, reconnection, revocation, endpoint changes, and shared document events over local TLS. The desktop controls in step 4 and native phone clients in step 3 consume this contract. The four physical pairings remain part of platform qualification.

**3. Implement the iOS and Android connection lifecycle.** Each native shell offers a list of paired desktops and an action to pair another. When the reader switches from desktop A to B, conceal A's view and flush its latest pending reading position to A before disposing of the view. On a healthy connection, wait for A's acknowledgement. If A is unreachable or the save times out within the foreground loss bound, finish switching and tell the reader the last save could not be confirmed. On return, load the position A actually stored. Keep the pending save scoped to A throughout.

In the first integration test of each native reader bridge, open one document on two enrolled devices, save a different passage on each, and give their windows the same `clientId`. Start a conversation from one device and reply from the other, omitting the position on both requests. Forward the HTTP method, body and `X-Margent-Client` header through the bridge and use the same window ID in each device's WSS `clientId` query parameter. Verify that each turn uses its initiating device's saved passage. Trigger a navigation and a conversation popover from each device and confirm that each event reaches only the window that initiated that turn.

Close A's stream, discard its reader state and cookies, and authenticate B using B's credential. Bind callbacks to both the host and the connection that initiated them. Once a connection is retired, delayed document responses, save acknowledgements and close events cannot change the current view, position, or pairing state. Returning to A starts a fresh enrollment check.

The web core retries its document event stream. The native shell checks enrollment for each attempt and owns credential disposal. A closed or unresponsive document event stream shows a nonblocking reconnecting notice within the foreground loss bound established in step 1. Keep the same web view, loaded content and reading position during retries. The reader can scroll through content already loaded. Once the selected desktop is reachable, reconnect within the recovery bound measured there. Before resuming live updates on reconnect or foreground return, verify the saved pin and make an authenticated HTTPS request to the saved endpoint to check enrollment. A WebSocket upgrade failure alone cannot tell the web client that the server answered `401`. A confirmed `401` from the pinned service or its dedicated revocation close code discards that host's view and credential and offers pairing. A trust mismatch conceals the view until the host is verified. An unreachable host leaves the current passage on screen with the notice. [WebSocket failure reporting](https://websockets.spec.whatwg.org/#feedback-from-the-protocol)

On iOS, cover the reader before the app-switcher snapshot. On Android, protect the Recents preview and start a recreated activity or process behind a native placeholder until the selected host is authenticated. On foreground return, restore the same in-memory reader during ordinary network loss. On confirmed revocation or a host switch, discard its reader and ignore late responses. Process death requires a fresh authenticated load. Use a fresh nonpersistent data store on iOS. On Android, implement the transport and storage isolation proven in step 1, and verify after process death that WebView history, cookies, HTTP caches and saved activity state cannot restore a library offline. Use native requests without a disk cache on both platforms and send `Cache-Control: no-store` on mobile library content, including both kinds of images. After reauthentication, resubscribe the retained reader to the document layer and reconcile missed updates in place. If the process lost the reader, reload at the phone's saved position.

**4. Implement macOS and Windows hosting.** Each desktop shell lets the reader enable or disable access, select the endpoint, display a pairing code, list enrolled devices, and revoke one. Revocation immediately invalidates the credential and closes that device's streams with the revocation code. Associate the authenticated initiating device with each operation and each conversation turn from admission through completion, including queued turns. Cancel that device's work that can still be cancelled and prevent its queued work from starting. A write already past its non-cancellable commit point finishes consistently. Another device's turn in the same conversation continues.

Disabling access closes the mobile listener and all its connections. On macOS, retain the service after the last window closes while access is on, and provide Open and Quit in the menu bar. The Dock icon reopens the window.

On Windows, implement endpoint selection, QR display, the paired-device list, and revocation in WinUI. Give the app ownership of the child service lifetime across window closes. Keep it available from a notification-area icon with Open and Quit while hosting. Single-instance activation reopens the reader. On explicit quit, stop the service and release the listener even when the window is hidden. Preserve the per-user installation and desktop-only close behavior when hosting is off. Provide new interface copy in English and Simplified Chinese on all four platforms. [Windows shell and activation](../apps/windows/App.xaml.cs) · [Windows service process](../apps/windows/ServiceProcess.cs)

The macOS and Windows host controls and both mobile clients are implemented. The [Mobile tab in Mac Settings](../apps/macos/README.md#what-the-shell-does) selects the endpoint, shows the QR code, lists and revokes phones, and keeps the service and a menu bar item running after the last window closes while access is on. The [iOS shell](../apps/ios/README.md) stores each pairing in the Keychain by pin, pairs and re-pairs with proof, serves the web core through its pinned native transport and event-stream bridge, conceals the reader on revocation, incompatibility, identity change and the app-switcher snapshot, and flushes the reading position before leaving a desktop. A command-line run of the iOS networking sources against the bundled service covered pin mismatch before the secret is sent, single-use codes, re-pairing with proof, pinned library and event-stream access, and revocation by close code and HTTP 401. In the iOS simulator against the same service, the shell paired from a pasted code, loaded the library and a document through the scheme handler, reopened the saved document route, showed a document imported on the desktop through the event stream, left the desktop without an unconfirmed save, and returned to the list with a removal notice when the desktop revoked the phone. The same simulator then paired with the Debug Mac application from the code its Phones tab displayed. The tab listed the phone and withdrew the code, the phone kept reading after the last window closed, reopening the application restored a window, and Remove… in the tab returned the phone to its list with the removal notice. The iOS application then became the reader itself: it opens the last computer on launch, shows the web core edge to edge, and manages computers in a sheet opened from the Computers row of the web core's Settings. On Windows, the [Mobile tab in Settings and notification-area icon](windows-development.md#checking-mobile-access) provide host controls (including free-port probing when no endpoint is saved yet to avoid Windows reserved port ranges) and keep the service available after the window closes.

The [Android shell](../apps/android/README.md) (`minSdk = 33`, `targetSdk = 36`, Kotlin and Jetpack Compose) implements the same reader-first lifecycle with an `AndroidKeyStore` AES-256-GCM encrypted store excluded from backup, three-layer P-256 X9.63 public-key pinning, a fail-closed isolated WebView transport on `https://reader.margent.internal` (stripping the desktop `wss://` origin from `Content-Security-Policy`, locking down Service Workers, and bridging `/api/*` `fetch`, `/events` WSS, and `openExternal` over an origin-locked `WebMessageListener`), CameraX with bundled offline ML Kit QR scanning, Recents screenshot protection, `<meta name="theme-color">` system bar contrast synchronization, and synchronous predictive back. Automated JVM tests against the live Node.js service verified wrong-pin rejection before secret transmission, single-use `403` refusal, certificate reissue with the same key, `307` redirect and alternate-port confinement, `409` version incompatibility, re-pairing with bearer proof preserving `deviceId`, `4001`/`401` revocation, and bracketed IPv6 endpoints. On an Android 16 emulator (`medium_phone`) and on a physical Samsung `SM-F9660` (Android 17 / API 37, `com.google.android.webview 158.0.8127.92`) paired over LAN with the local Windows Margent host (including physical camera QR scanning against `Margent.exe`), verification covered library and cover/image rendering, per-device `PUT /api/sources/:id/position` writes and cold-start readback across `am force-stop`, external link dispatch to the system browser, dark-theme system bar contrast, the native Computers sheet, online revocation, and offline cold-start non-persistence. Remaining qualification covers the `macOS × Android` and `Windows × iOS` physical rows below, the physical Android system-trusted replacement-certificate control, physical host sleep and Wi-Fi outage timing bounds, live desktop-edit observation during hardware runs, and signed Release APK distribution. [Android client implementation plan](android-implementation-plan.md)

Phone file uploads and storage of their originals belong to subsequent mobile import work. Offering another device's reading position belongs to subsequent mobile reading work. Start-at-login and keep-awake preferences belong to subsequent desktop settings work.

**Done when.** Qualify each pairing below on the installed desktop application and a physical phone. In every row, scan a fresh code, authenticate, open a document and both image types, receive a live edit, save a position, reconnect after a host restart, and verify online and offline revocation. Record the desktop, phone and web engine versions with the result.

| Desktop host | Mobile client | Platform behavior to observe |
| --- | --- | --- |
| macOS | iOS | The signed Mac app remains reachable from the iPhone after the last window closes. |
| macOS | Android | The Android client restores the saved Mac pairing after its process restarts. |
| Windows | iOS | The iPhone connects through the installed Windows host's firewall configuration and reconnects after reopening the window from the notification area. |
| Windows | Android | The Android client reads from the Windows host, keeps the current passage visible with a reconnecting notice during host sleep, and resumes at its own position. |

Exercise host-specific cases on both desktop operating systems and client-specific cases on both mobile operating systems. Verify the device checks and bounds established in step 1 alongside these acceptance cases.

- On both mobile clients, scan a valid QR payload with a protocol version newer than the client supports, then one older than the client's supported range. The first identifies the phone app for update and the second identifies the desktop app. Verify that neither case transmits a pairing secret or changes an existing enrollment.
- Start with a working pairing and a saved passage. Upgrade only the desktop, then repeat from the original pairing with only the phone upgraded. Test an overlapping version range and a disjoint range in each direction. Compatible versions reopen the passage without scanning. Incompatible versions keep the reader hidden, retain the pairing, identify which side to update, and issue no library requests. After updating the other side, retry and verify that the same enrollment reopens the saved passage without a QR code.
- With access off, only the desktop can connect. With access on, verify the address choices and selected binding, including a bracketed IPv6 endpoint. An unpaired phone cannot load the reader, call the library API, load either kind of image, or subscribe to events. Expired or previously redeemed codes and requests from a throttled address receive bare `403` responses. Concurrent redemption of a valid code enrolls exactly one device, and throttling one address still allows another to pair with a valid code.
- On each host, open one document on the desktop, an iPhone, and an Android phone simultaneously. A desktop edit reaches both phones. Closing one subscription leaves the others able to receive edits. After a service restart, all three reconnect at their saved positions without rescanning. A conversation request that omits its position uses its initiating device's passage. Matching `clientId` values on different devices still deliver each window-targeted event only to its intended window.
- Pair each phone with both desktops and save a distinguishable passage on each. On A, scroll to a new passage and immediately switch to B before the normal save delay expires. Return to A and verify that the new passage was saved and B's position is unchanged. Repeat with A disconnected before the save reaches it. After the bounded save attempt, B must open even while A remains unreachable. A must reopen at its previously confirmed position after recovery.
- On each phone, hold a document response from A and delay delivery of A's revocation close event. Switch to B, open a document, then deliver both callbacks from A's retired connection. Verify that B's document and position stay visible and that B can still make an authenticated request. Switch back to A: only A prompts for pairing after its fresh enrollment check. The other phone's enrollment on A still works. Reusing A's former address for B must never send A's credential to B.
- Change the desktop's address and rescan on an enrolled phone. Verify that the enrollment count and reading position are preserved. Repeat with a lost or revoked credential and confirm that a fresh pairing, even with the old device ID supplied, cannot reclaim its position. Pair explicitly with a changed desktop identity and confirm that the old credential never reaches it.
- Revoke an online phone running a cancellable operation. Check the close code, cancellation, refusal of the next authenticated request, and pairing prompt. Revoke a phone while it is offline and bring it back: the pinned HTTPS check must return `401` and lead to pairing. An ordinary outage retains the credential, text, loaded images and current reading position. Check that the notice appears even during silent loss, reconnects without a tap, and disappears when the authenticated document stream recovers. Verify that cold start cannot reopen the library offline.
- Queue a phone's reply behind a desktop turn in the same conversation and revoke the phone. The desktop answer completes and the queued phone reply makes no model call. Repeat with the phone answering and the desktop queued. The cancellable phone answer stops and the desktop turn runs. Revoke during an operation already committing a patch and verify that the resulting document and transaction history agree.
- From a paired phone, try each desktop-only operation and verify refusal without a state change. Starting with automatic scanning enabled, try both a budget mode change and a low-budget scan switch that would disable it. Import an untrusted source on the desktop with a model available and verify the scan still runs. A budget change that preserves scanning succeeds.
- Open settings on the phone and use an allowed settings write. Inspect its response, the library listing, current and earlier document responses, and a fiction-setting response for a file source. Refresh by ID, then move the original on the desktop and refresh again. The phone can render both the settings and the failure, and none of these responses discloses a host filesystem path.
- Close the host's last window and continue reading on the phone. Reopen the Mac window from the Dock and menu bar. Reopen the Windows window from its notification-area icon and by launching the app again. Disable access, re-enable it, reconnect without pairing again, then quit explicitly. The phone keeps the page and reports reconnection on each transport loss and the desktop remains usable while access is off. Occupy the saved mobile port at startup or remove the selected address during use. Verify that the desktop reader still works, settings report the cause, and mobile access resumes at the endpoint the reader selects.
- Complete an independent review of both native client transports, both host implementations, and the shared production security boundary covering TLS, pairing, device credentials, route isolation, and revocation. Verify the settled design in the product and architecture documents and all new interface copy in both supported languages.

## Verification

Checks are placed at the interface that owns the behavior, and each kind of behavior is checked once.

- **Document package.** Its contracts are invariants over arbitrary sources and patch layers, so they are checked with generated inputs as well as with examples: composition with no active patch equals the source, a transaction followed by its inverse changes nothing, and re-anchoring loses no patch.
- **Import.** The corpus of M2 is the regression suite. A defect found in a real document adds that document, or a reduced form of it, to the corpus.
- **Storage.** The merge of two writers' logs is checked by reading them in different orders. Stage 1 does not exercise the format under a file sync tool. That check belongs to the work on several desktop computers, because sync tools differ in how they copy a file that is being appended to.
- **Layout.** The paginator, placeholder prediction, and position stability are tested in Playwright's WebKit build. That build differs from the system web view, so the conditions of M4 and M10 are also confirmed in the macOS application before their milestones close, and again on each new engine.
- **Agent.** The reading tools are tested through the runtime interface with a scripted adapter that exists only in the tests. A separate evaluation set runs against real models on request and measures how often quotations resolve on the first attempt and how often rewritten code passes verification. Its results inform the choice of prompts and models and are not part of the regular checks.
- **Protection.** The policy module is tested as program code against the encodings it has to recognize, and those tests are conditions of M6, M7, and M8. Runs against real models are recorded and read with the [limits](architecture.md#limits) in mind.
- **Application.** Demonstrate stage 1 in the running macOS application. Demonstrate mobile connectivity on the installed desktop hosts and physical phones in the [pairing matrix](#mobile-connection-infrastructure).

## Risks

| Risk | Consequence | Response |
| --- | --- | --- |
| The paginator does not hold on WebKit. | The paginated view falls back to CSS multi-column layout, which shifts the current page when earlier content changes. | The prototype in M0 decides before any view code depends on the choice. |
| Models quote text inexactly. | Modifications fail to anchor or land in the wrong place. | Tolerant resolution in M1, distinct errors that let the model correct itself in M5, and the evaluation set. |
| pi changes its SDK or cannot run sessions concurrently. | The agent part has to be adapted. | The runtime interface confines pi to one adapter, the version is pinned, and M0 settles the concurrency question. |
| Rule results are not ready when the reader arrives. | Blocks change while being read, which contradicts assumption 4. | The readiness measurement of M9, and a scheduler that orders work by distance from the reading position. |
| Predicted heights differ from the browser's layout. | Placeholders jump when content arrives. | Named font families, the CSS properties Pretext assumes, correction as each portion arrives, and the measured error from M0. |
| The macOS sandbox mechanism is withdrawn or proves too weak. | Compilation and runs lose their isolation. | The sandbox sits behind a narrow interface, and the service reports the capability, so verification is limited to syntax checks on a platform without a sandbox. |
| Most rewritten listings depend on packages the sandbox cannot download. | Few translated listings reach the verified state. | The unverified state keeps such rewrites usable, and the evaluation set reports the share of listings in each state. |
| A full book as context slows short operations. | Definitions and short explanations miss the near-instant latency class. | The measurement in M0, and context limited to the surrounding chapter for the operations that need no more. |
| Notarization is first exercised in M12. | A problem with the bundled Node.js runtime under notarization appears at the end of stage 1. | Development builds use the hardened runtime and the release entitlements from M0 on, and the first notarized build is made as soon as the Developer ID exists. |
| A file sync tool handles append-only logs badly. | Records arrive late, or a log is copied in part. | Tolerance for an incomplete last line, compaction that bounds the size of a log, and a check with iCloud Drive before two desktop computers on one library are supported. |
| On-device recognition mishears technical terms, names, and Chinese speech that contains English terms. | Spoken requests reach the agent with wrong words. | The document's terms as the recognizer's vocabulary, a transcript the reader sees and can correct, the agent told that a message was spoken, and a model provider for recognition as an alternative. |
| A provider withdraws or replaces its speech models. | Spoken requests or answers through that provider stop working. | One adapter per provider behind the speech interface, on-device speech as the default, and a message in the settings that names the affected provider and offers the device or another provider. |
| The on-disk format changes after readers have libraries. | Existing libraries need migration. | The format version in `library.toml`, migrations that preserve every patch and note, and independent review of each format change. |
