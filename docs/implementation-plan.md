# Implementation Plan

This document describes how Interleaf is built: the layout of the repository, the modules and what each one owns, the structural choices that the architecture leaves to implementation, the order of the work, and the conditions under which each milestone counts as complete. It follows the [product and technical decisions](directions.md#product-decisions), which are binding, and the [architecture](architecture.md).

The plan covers stage 1 of the [staged scope](directions.md#staged-scope) on macOS in detail, because that is the first working version and it tests the [assumptions the product rests on](directions.md#assumptions-to-validate). The work after it, which is the remaining e-book formats, the iOS client, stages 2 and 3, and the later platforms, is described in outline together with what it reuses from stage 1.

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
  ios/         Native shell for iOS, added with the iOS client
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
| Import | unified with remark and rehype parses Markdown and HTML, Mozilla Readability on a DOM implementation for Node.js reduces a web page to its main content, and fflate reads the ZIP container of an EPUB file. |
| Shell | Swift with WKWebView, built as an Xcode project. |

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
| Import | Conversion of a web page, an EPUB file, a Markdown file, a Markdown file set, or a plain-text file into a source version with local copies of its images. | One entry point that takes an input and returns a source version or an actionable error. |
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

**Import converges on an HTML tree.** Markdown, EPUB chapters, and reduced web pages are all brought to an HTML syntax tree, and one converter turns that tree into blocks. The converter drops scripts, styles, and every reference to a remote resource. Plain text is divided into paragraphs directly.

**Block IDs are assigned at import and stored.** An ID is stable for the life of a source version. A new version, including one produced by an improved importer, gets new IDs, and patches move to it by re-anchoring.

**The desktop client loads the web core from the service.** The web view opens the service's loopback address. Before it does, the shell places the launch secret in the web view's cookie store, which carries the secret on HTTP requests and on the WebSocket handshake alike. The service also rejects a request whose `Host` or `Origin` header names anything other than its own address. The shell passes the secret to the service through the standard input of the child process, where other programs cannot read it. A restarted service has a new port and a new secret, so the shell loads the web core again at the new address, and the web core restores the view from the reading position that the service stored.

## Decisions the plan depends on

The first row is the [open decision](directions.md#open-decisions) of the design. The remaining rows are prerequisites and questions that the design documents leave unanswered and that a milestone needs. Each row names the milestone that cannot begin, or cannot finish, without an answer. A settled decision is recorded in [Scope and open decisions](directions.md) and the architecture.

| Decision | Needed by | Recommended option |
| --- | --- | --- |
| Connection between mobile and desktop | iOS client | Pairing by a code that the desktop displays, a certificate that the service creates and the phone verifies during pairing, and a web core served by the service. A served web core also keeps the document package of client and service at one version, so both compose a patch layer identically. The three points are evaluated together when the iOS client begins. |
| An Apple Developer ID | M12 | A prerequisite of the release. Development builds are signed for running on the developer's own Mac, which needs no paid membership. Signing for distribution and notarization need a Developer ID, which has to exist when M12 begins. |
| Mechanism of the code sandbox on macOS | M9 | Settled by M0: `sandbox-exec` with a profile that the service generates, with the limits recorded under [Verification of the technical decisions](directions.md#verification-of-the-technical-decisions). |
| Languages that are compiled and run for verification | M9 | JavaScript and TypeScript with the bundled Node.js runtime and a bundled TypeScript compiler, and Python, Rust, and Go where the reader has them installed. Every other language receives a syntax check only. |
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

- Readers for EPUB, Markdown, Markdown file sets, plain text, and web pages by address, converging on the shared converter to blocks.
- EPUB: container, package document, reading order, and table of contents. A file with encrypted content is refused, and font obfuscation alone does not count as encryption.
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
- Context assembly: the full text as a cached prefix, the blocks around the viewport, and the table of contents with search for content beyond the context window. For a source marked as fiction, answers to the reader's questions and selections draw on a prefix that ends at the last chapter boundary before the reading position, followed by the part of the current chapter already read, so the cached prefix changes only when the reader finishes a chapter. Standing rewrite rules process the text ahead, as the architecture describes.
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
| DRM-free AZW3 and MOBI | The import entry point and the shared converter of M2 | A reader for the two containers. foliate-js parses both in JavaScript, is written for browsers, is not published as a package, and declares its interface unstable, so it is evaluated against a reader written for the product. |
| iOS client | The service interface, which the desktop client already uses exclusively, and the touch forms of the controls | The settled connection decisions, mobile access in the service, the menu bar mode of the desktop application with its start-at-login and keep-awake settings, pairing and revocation, the iOS shell, and the adaptation of the view to small screens. |
| Automatic updates inside the application | The GitHub Releases and the update check of M12 | An established update framework for directly distributed macOS applications, which downloads a release, verifies its signature, and replaces the application. The framework is chosen when this work begins. |
| Several desktop computers on one library | The on-disk format, in which each installation writes only its own files, and the merge at loading that M4 builds | Observation of the logs of other writers while a document is open, so that a change made on another computer appears without reopening the document, and a check of the format in folders synchronized by iCloud Drive and by the other supported sync tools. |
| Stage 2 | The patch layer, anchoring, rules, reader memory, and the selection bar, conversations, and chat of stage 1 | Arrangement patches with the tools that collapse, expand, and reorder sections, reorganization around a reading goal, the three-state detail control, exercises with spaced repetition, restatement checks, export of notes, and reading lenses as files in the library. Voice interaction adds on-device recognition and synthesis in each shell, voice input and spoken answers in the web core, audio in the service interface, a speech interface in the service with adapters for providers, credentials for providers that offer only speech, and the notice for speech by a provider. |
| Stage 3 | Reading-behavior signals recorded in the reading history | Charts, diagrams, and runnable code as interactive components, proactive intervention at the level the budget mode allows, explanations prepared in advance, and fading aids. |
| Browser extension or share action | The import entry point | A way to send the page the reader is viewing to the service. Its message format is consumed outside the repository and is versioned from its first release. |
| Windows and Android | The service, the web core, and the layout tests | Native shells, the secure credential store and the sandbox of each platform, and the layout checks on a Chromium-based web view. |

## Verification

Checks are placed at the interface that owns the behavior, and each kind of behavior is checked once.

- **Document package.** Its contracts are invariants over arbitrary sources and patch layers, so they are checked with generated inputs as well as with examples: composition with no active patch equals the source, a transaction followed by its inverse changes nothing, and re-anchoring loses no patch.
- **Import.** The corpus of M2 is the regression suite. A defect found in a real document adds that document, or a reduced form of it, to the corpus.
- **Storage.** The merge of two writers' logs is checked by reading them in different orders. Stage 1 does not exercise the format under a file sync tool. That check belongs to the work on several desktop computers, because sync tools differ in how they copy a file that is being appended to.
- **Layout.** The paginator, placeholder prediction, and position stability are tested in Playwright's WebKit build. That build differs from the system web view, so the conditions of M4 and M10 are also confirmed in the macOS application before their milestones close, and again on each new engine.
- **Agent.** The reading tools are tested through the runtime interface with a scripted adapter that exists only in the tests. A separate evaluation set runs against real models on request and measures how often quotations resolve on the first attempt and how often rewritten code passes verification. Its results inform the choice of prompts and models and are not part of the regular checks.
- **Protection.** The policy module is tested as program code against the encodings it has to recognize, and those tests are conditions of M6, M7, and M8. Runs against real models are recorded and read with the [limits](architecture.md#limits) in mind.
- **Application.** Each milestone is demonstrated in the running macOS application, because several conditions, such as supervision of the service and the absence of remote requests, exist only there.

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
