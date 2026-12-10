# Scope and Open Decisions

This document states the product and technical decisions already made for Margent, its target users, the priority scenarios, the order in which to build its [interaction patterns](interaction-patterns.md), the assumptions that the first stage must test, the decisions that remain open, and the topics the concept leaves undefined.

## Product decisions

The decisions in this section are binding product decisions. Propose a change to them instead of designing around them.

| Area | Decision |
| --- | --- |
| Users | The product is built for individual readers first. Support for further user types is added step by step. Content owners, such as documentation sites, publishers, and course platforms, are not a target for now. |
| Priority scenarios | Two scenarios are implemented first: reading technical documentation, and reading books in philosophy, economics, politics, and similar fields. |
| Content | Web pages, DRM-free e-books (EPUB, AZW3, MOBI, and `.azw`), Markdown files, Markdown file sets, and plain text are supported. DRM-protected files, KFX, Topaz, PDF, and Word files are not supported. |
| Platforms | The long-term targets are Windows, macOS, and Linux on the desktop, and Android and iOS on mobile. macOS and iOS come first, followed by Windows and Android. Linux comes last. Dedicated reading devices such as Kindle and Kobo are not supported. The order of features is set on the desktop, and the mobile applications offer the same features adapted to mobile. |
| Desktop and mobile | The desktop application holds the library and runs the agent, and it acts as a service for the reader's mobile devices. A mobile application contains no agent and no library. It connects to the desktop application that the reader runs, over HTTPS, the local network, or a private network such as Tailscale. If a connection drops, the phone keeps the current view and reading position in memory and shows a reconnecting notice. Loading new content and running the agent require a reachable paired desktop. |
| Application technology | Each platform has its own native shell, which hosts a web view. Tauri is not used. The service is one standalone program written in TypeScript. Every desktop application ships it together with the Node.js runtime it needs. |
| Typography and document model | The product uses a normalized document model with its own typography in place of the publisher's styling. The model is built for the product and does not rest on an editor framework. |
| Views | A paginated view is required in addition to the scrolling view. |
| Interface languages | The interface is available in English and Simplified Chinese first. Further languages are added later. |
| Agent | pi is the preferred agent runtime. |
| Model access | The reader supplies their own model credentials. |
| Budget mode and proactive intervention | The reader chooses a budget mode, high or low. The mode governs only how much the product spends on model calls that it makes on its own initiative. Operations the reader starts are never limited by it. In the high-budget mode, the product makes every kind of such call, and proactive intervention goes as far as explanations prepared in advance. In the low-budget mode, the reader switches each kind of call on or off separately. By default, proactive intervention then goes as far as margin markers, and every other kind of call is switched off, including the scan of imported sources. The reader can switch proactive intervention off in either mode. |
| External resources | Agent output may not reference external resources freely while the agent works on content from an untrusted source. The reader can relax the restrictions on untrusted content in the settings, for example to allow web search. |
| Distribution | The macOS application is distributed directly and not through the Mac App Store. Releases are published as GitHub Releases. The application checks whether a newer release exists and tells the reader, with a link to the download. Automatic updating inside the application, with an established update framework, replaces this later. |
| Notice to the reader | Before the product stores a credential for a model provider, it shows the reader what it sends to that provider and that the reader is responsible for the rights to the documents they import, and the reader agrees once for each provider. The [notice](interaction-patterns.md#notice-about-content-sent-to-the-model-provider) stays available in the settings. |
| Copyright | The reader is responsible for the rights to the content they import and for what they do with the results, including a patch layer they share. The product sends passages and excerpts of a work (or its full text for short works) to the model provider the reader has chosen and displays rewritten versions of it, and it does not check whether the reader holds the rights to do so. |
| Cost | Features and the reading experience are optimized first, and model cost is not limited. Cost data is collected during development and informs later decisions on cost and pricing. |
| Voice interaction | The reader can speak requests to the agent and hear its answers. Voice is off by default, and voice input and spoken answers are switched on separately on each device. Recognition and synthesis run on the device by default, so the reader's voice stays there, and the reader can choose a provider for either instead, including a provider that offers only speech. Synthesis by a provider speaks exactly the text it is given. The document itself is not read aloud. |
| Storage and sync | Content is stored on the disk of the reader's desktop computer wherever possible and is not copied to mobile devices. Synchronization between several desktop computers relies on file synchronization that the reader sets up, through a file sync tool or a cloud folder such as iCloud Drive, OneDrive, or Google Drive. Built-in synchronization is considered later. |

These decisions have several consequences for the rest of the design:

- The product is a desktop application with mobile clients. A browser extension or share action sends pages to it, and the embeddable SDK for documentation sites is deferred, because it serves content owners.
- Readers whose material is mostly PDF or Word, and readers of DRM-protected commercial e-books, are served only for the part of their reading that exists in a supported format.
- A reader without a desktop computer is not served. Opening the library and receiving updates on a mobile device require the desktop application to be running and reachable.
- The mobile applications offer the same features as the desktop without further work on capability, because they show the same view of the same service. Every control still needs a touch form.
- The desktop application exposes a service on the network. Access to it is a security boundary that needs pairing, encryption, and revocation, described under [Service and clients](architecture.md#service-and-clients).
- Heavily designed books render poorly under the normalized model. A model built for the product has to supply what an editor framework would have provided, which [Document model](architecture.md#document-model) lists.
- pi requires Node.js 22.19 or newer according to its README, which sets the minimum version of the bundled runtime.
- Model credentials stay on the desktop, in the secure credential store of the platform.
- Recordings of the reader's voice leave the device only when the reader chooses a provider for speech recognition, and they then pass through the service to that provider. A credential for a provider that offers only speech is held on the desktop like a model credential.
- In the common case one service writes to the library, so conflicting changes from file synchronization arise only for a reader who runs the service on several desktop computers.
- The product records model usage per operation and per document, so that cost data exists when cost and pricing are decided.

## Technical decisions

These decisions settle how parts of the design are built. They follow from the product decisions above, and the architecture describes each in full.

| Area | Decision |
| --- | --- |
| [Agent integration](architecture.md#agent-runtime) | pi is embedded in the service process as a library. Conversations and long tasks run as pi agent sessions, with pi's built-in coding tools switched off and the reading tools registered in their place. Short, frequent operations are single model calls through pi's model interface. |
| [Service process](architecture.md#running-the-service) | The native shell starts the service as a child process. The service listens on the loopback address and requires a secret created for each launch. Clients use HTTP for requests and a WebSocket connection for streamed output and pushed changes. The service accepts connections from other devices only after the reader has switched mobile access on, and the application then keeps running in the menu bar or system tray. |
| [Paginated view](architecture.md#pagination) | A paginator that belongs to the product divides the content into pages. It is anchored at the reading position and reads line boundaries from the browser's own layout. CSS multi-column layout is not used. The scrolling view is built first, and the paginated view follows within stage 1. |
| [On-disk format](architecture.md#on-disk-format) | The library is a folder of human-readable files. A source version is written once, and everything that changes is an append-only log that belongs to one installation of the service, so a file sync tool never sees two changed versions of one file. Records from several installations are merged by a common order when a document is opened. Content that the reader deletes leaves the disk at once. An index for search is kept in SQLite outside the library folder. |
| [Untrusted content](architecture.md#security) | Every source is untrusted unless the reader marks it as their own writing. The view loads no remote resources. An agent action with an effect outside the library passes a policy module and an isolated reviewer when the agent's context contains untrusted content. An isolated reviewer also scans untrusted sources when they are imported. The reader can switch the checks off for each kind of action. |

### Verification of the technical decisions

Nine points behind these decisions were checked with running code or with the cited sources before the first product code depended on them. The programs are in [prototypes](../prototypes) and in the macOS shell, and each one's README states how to run it and the output observed. The results below were recorded in November 2026 with pi 1.5.2, Node.js 24.19, and macOS 27.2 on Apple silicon.

**Concurrent pi sessions.** Several pi agent sessions run concurrently in one process. Four sessions with pi's built-in tools switched off by a tool allowlist and a custom reading tool registered overlapped completely, and every event, tool call, and message stayed with its own session. A review of pi's source found no use of `process.chdir` and no session state outside instances. Providers, credentials, and model catalogs belong to a model runtime instance, which the service creates once at start-up and shares between sessions; provider state held at module level is keyed by session id. All sessions share one event loop, so a reading tool must not block the CPU. Worker processes for sessions are not needed. Evidence: [pi runtime prototype](../prototypes/pi-runtime/README.md).

**Session storage.** By default pi writes each session as an append-only JSON Lines file under `~/.pi/agent/sessions`. The service can direct the file into any folder, and it can also use an in-memory session manager, collect the messages from the session's events, and restore a session from stored messages. A pi session file holds one conversation, including the system prompt and tool declarations as a system message, and is named by pi, whereas the [on-disk format](architecture.md#on-disk-format) keeps one log per writer for each conversation. The service therefore uses in-memory sessions and stores conversations itself as records in its own logs, which keeps one format, one order of records, and immediate deletion for all changing data. A session restored without a system message receives the current one from the resource loader.

**Resource loading.** A session created with a resource loader that the service supplies takes up nothing from a pi installation: with a configuration planted in a temporary home directory and in the working directory, consisting of instruction files, a system prompt, settings, an extension, skills, prompt templates, custom model definitions, and MCP servers, no planted text reached the system prompt, no extension loaded, no planted provider appeared, and only the reading tool was active. The resource loader alone is not sufficient, because pi otherwise reads settings, stored logins, and model definitions from `~/.pi/agent` and writes sessions and model catalogs there. The service also supplies in-memory settings and a model runtime whose credentials and model catalogs are held in memory, sets credentials explicitly so that pi's fallback to environment variables never applies, and passes an explicit session manager. pi's SDK loads no MCP servers unless the host adds pi's MCP extension. pi appends the working directory to every system prompt, so the service passes a working directory that reveals nothing about the reader.

**Sign-in with a personal subscription.** pi 1.5.2 ships OAuth sign-in for Anthropic, OpenAI, OpenAI Codex, GitHub Copilot, xAI, Meta, Kimi Coding, OpenRouter, and Radius. The flows for Anthropic, OpenAI Codex, GitHub Copilot, and Meta reuse the OAuth client of the vendor's own coding tool (Claude Code, the Codex CLI, VS Code's Copilot Chat, and the Muse Code CLI), xAI's requests the Grok CLI's scope, and Kimi Coding signs in with a fixed client ID. OpenAI's flow is Sign in with ChatGPT without a fixed client: each sign-in registers a new client with OpenAI, which issues its client ID, and the application passes its own name and installation ID. OpenRouter's sign-in issues an ordinary API key, and Radius is a gateway operated for pi. Anthropic's [legal and compliance page for Claude Code](https://code.claude.com/docs/en/legal-and-compliance) and its [consumer terms](https://www.anthropic.com/legal/consumer-terms) prohibit third-party products from offering sign-in with Claude plans. OpenAI's [Sign in with ChatGPT terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) require an application to sign in under its own registered identity, which pi's OpenAI Codex flow does not do. GitHub has no rule that names third-party clients, but pi presents itself as VS Code on an undocumented endpoint, which the [acceptable use policies](https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies) on misrepresenting identity cover. The product therefore offers API keys only and enables none of pi's built-in sign-in providers. OpenAI's Sign in with ChatGPT and the [GitHub Copilot SDK](https://docs.github.com/en/copilot/how-tos/copilot-sdk/set-up-copilot-sdk/github-oauth), each with the product's own client registration, are sanctioned ways to add subscription sign-in later. pi's OpenAI flow signs in under the name the product passes, so it can carry Sign in with ChatGPT if a client registered at each sign-in meets the terms' requirement of a registered identity. Sign in with ChatGPT also has a condition on charging for the application; both have to be read against the terms and the product's pricing before it is built. Sign-in with a Claude plan is not offered.

**Latency of a short operation on a whole book.** A single model call through pi's model interface with a book of about 140,000 tokens as a cached prefix, on OpenAI's gpt-4.1-mini through the Responses API, took 8.0 seconds to the first token on the first call and between 1.4 and 2.8 seconds on four later calls, which reused 139,520 cached tokens; the later calls had a median of 1.7 seconds to the first token and 2.7 seconds in total. Even with a warm cache the first words of a streamed explanation appear slower than the [near-instant class](interaction-patterns.md#latency-class) intends, and provider prefix caches expire across ordinary reading pauses, turning subsequent requests into cold misses. Operations, standing rewrite rules, and conversations therefore assemble task-scoped structural context slices (`local`, `section`, `chapterMap`, or `globalMap`) under a configurable four-tier fallback ceiling (default `medium` at 120,000 tokens, up to an unbounded `max` tier bounded only by the model window minus reserved output budget, trimming by priority only on overflow) rather than caching whole books, and conversations fetch passages elsewhere in the work on demand through `search` and `read_blocks`.

**Paginator on WebKit.** The paginator holds on WebKit, and CSS multi-column layout is not needed. In a WKWebView, a prototype read line boundaries from the layout of each block, divided blocks at those boundaries, and clipped each page's copy of a divided block to its own lines. At text sizes from 18 to 48 pixels, on regular and narrow pages and with the first page anchored in the middle of a chapter, every line was fully visible on exactly one page, no partial line appeared at a page edge, and the rules against single lines and against a heading at the end of a page held. Selections across a page boundary, made by dragging with the mouse and through the DOM, inside the two copies of one divided block and between blocks, each mapped to one range of one or two blocks in all 16 cases. The prototype also found rules the view has to follow: only divided blocks are clipped, a copy is shifted by a negative margin inside a `flow-root` wrapper and clipped with `overflow: clip`, the ends of a selection are clamped to the visible lines of a copy, and copied text comes from the mapped range, because the browser's own selection text includes the hidden lines of both copies. Backward pagination from the anchor, tables, figures, oversized blocks, and relayout during streaming remain to be built in M10. Evidence: [web layout prototype](../prototypes/web-layout/README.md).

**Text measurement.** With the CSS properties that Pretext assumes, its predicted line counts matched WebKit's layout in all 1,830 cases measured: Iowan Old Style, Charter, Avenir Next, Helvetica Neue, and Georgia for English and mixed text with inline code, and PingFang SC and Songti SC for Chinese and mixed text, at sizes from 14 to 36 pixels and widths from 200 to 640 pixels. The largest height difference was 1/64 of a pixel. Changing one property in the displayed text only, such as `text-wrap: pretty`, automatic hyphenation, or `text-rendering: optimizeLegibility` with PingFang SC, produced errors of up to six lines, because Pretext does not model those line-breaking behaviors. The document surface therefore uses exactly the CSS properties Pretext assumes, with named font families, and adds none that change line breaking.

**Shell and service.** A Swift application signed to run locally with the hardened runtime starts the bundled Node.js runtime as a child process, writes the launch secret to its standard input, reads the port it reports, places the secret in the web view's cookie store, and loads a page from the service that connects over WebSocket. The Node.js binary, signed as a nested executable with the hardened runtime, needs only the entitlement that allows code compiled at run time, and it aborts at start-up without it. The application itself needs no entitlement. Requests without the secret, or with a host or origin other than the service's own address, are refused, and the secret appears in neither the arguments nor the environment of the service process. Xcode leaves the hardened runtime out of an ad hoc signature unless the signing flags request it, so the project requests it explicitly. Evidence: [macOS shell](../apps/macos/README.md).

**Sandbox for code verification.** `sandbox-exec` with a profile that the service generates confines an unsigned compiler and program: clang, Node.js, Python, Rust, and Swift compiled and ran inside it, while network connections, DNS lookups, reads of the home directory and of a library folder, and writes outside the temporary directory all failed. `sandbox-exec` is marked as deprecated and its base profile is a private interface of the operating system, which the [risks](implementation-plan.md#risks) already name. Time and output limits are exact when the service ends the process group. macOS offers no hard memory limit to an unprivileged parent, so the memory limit is a sampled bound that a process can exceed briefly, and the process limit counts all of the reader's processes. A process that leaves its process group survives the group's termination and has to be found another way. The mechanism is fit for M9, with these limits. Evidence: [sandbox prototype](../prototypes/sandbox/README.md).

## Target users

Readers differ along three dimensions, and each bears on a different part of the product:

- **Reading intent** determines which patterns matter. The [reading scenarios](scenarios.md) describe the intents. One person moves between intents, so an intent describes a situation of use.
- **Who pays and deploys** determines the product form. An individual installs and pays for the product personally. A team or company buys it for employees and cares about confidentiality and deployment. A content owner embeds it in its own content, so the payer and the reader are different parties.
- **The gap between the reader and the material** determines what the agent does. The reader may lack knowledge, lack fluency in the language, work in an environment the generic text does not match, or lack time to read everything.

The product addresses individual readers first. The table lists the types of individual reader and how the content decisions affect each.

| Reader type | Main intent | Typical content | Effect of the content decisions |
| --- | --- | --- | --- |
| Developers | Complete a task | Online documentation and Markdown documentation | Fully served |
| Professionals reading in a second language | Obtain the content | Online documentation and articles | Fully served |
| Students and self-learners | Study a subject | Textbooks and books in philosophy, economics, and politics | Served for DRM-free e-books and books published on the web |
| Language learners | Improve the language itself | Any reading material | Served for the supported formats |
| Researchers | Analyze and study | Papers, mostly PDF | Served only for papers that have a web or EPUB edition |
| Analysts, consultants, and legal professionals | Evaluate a document | Reports and contracts, mostly PDF and Word | Largely unserved |
| Leisure readers | Enjoyment | Commercial e-books, mostly DRM-protected | Largely unserved |
| Readers with reading difficulties or a high cognitive load | Any | Any | Served within the supported formats |

Tolerance for rewritten text differs between these types. Developers accept it readily and can detect errors by running the code. Readers of philosophy, researchers, and legal professionals need fidelity to the original wording, so content placed alongside the text suits them better than in-place rewriting. For leisure reading, rewriting has the least value.

Every reader type needs a desktop computer, and opening new material on a phone additionally needs that computer to be reachable. This suits readers who keep a computer running and are comfortable with a private network, which describes developers better than the other types.

Three groups are deferred. Teams and companies are a later user type. Content owners are not a target for now. Curators, such as instructors and senior engineers who prepare lenses or patch layers for others, depend on [shared patch layers](architecture.md#shared-patch-layers).

## Priority scenarios

The two priority scenarios are [task-driven technical documentation](scenarios.md#task-driven-technical-documentation) and [deep study of books](scenarios.md#deep-study-of-books) in philosophy, economics, politics, and similar fields. They exercise the product in different ways.

In technical documentation, the agent mostly rewrites: it adapts examples to the reader's environment and removes what does not apply. The content is fully available as web pages and Markdown, developers read documentation daily, and rewritten code can be checked by compiling or running it. A developer who reads documentation in a second language benefits from adaptation and from language support at once.

In the study of books, the wording of the original matters, so the agent mostly adds content alongside the text: definitions traced through the book, context for the people and debates the author refers to, paraphrases of dense passages, and the outline of an argument. Classic works in these fields are widely available as DRM-free e-books and web pages, whereas recent titles are mostly DRM-protected.

## Staged scope

| Stage | Scope | Rationale |
| --- | --- | --- |
| 1 | In-place operations on a selection, conversations anchored to a location, and standing rewrite rules limited to a few predefined kinds chosen for the priority scenarios | Low to medium difficulty, and together they test the central assumptions. |
| 2 | Reorganization around a reading goal, adjustable level of detail, testing and output, reading lenses, voice interaction | Medium difficulty. They build on the patch layer, the anchoring, the operations on a selection, and the conversations that stage 1 establishes. |
| 3 | Static content made interactive, proactive intervention, fading aids | High difficulty. The quality of generated interactive content varies, and both proactive behavior and fading depend on reading-behavior signals and on judging when to stay quiet. |

The stages order features on the desktop. The desktop view is the first client of the service, so the interface between service and client exists from stage 1. A mobile application adds pairing, the network connection, and the adaptation of the view to touch. Within stage 1, the scrolling view is built first and the paginated view follows. Stage 1 imports web pages, DRM-free EPUB, AZW3, MOBI, and `.azw` files, Markdown files, Markdown file sets, and plain text.

The predefined rule kinds of stage 1 follow from the priority scenarios. For technical documentation they are substitution of the reader's own values into examples and translation of code listings, both with background verification. For the study of books they are glosses of terms, people, and works on their first occurrence, and a paraphrase or translation of a paragraph shown alongside the original. Stage 1 serves each priority scenario in part, and stage 2 completes it:

| Scenario | Available in stage 1 | Added in stage 2 |
| --- | --- | --- |
| Task-driven technical documentation | Parameterized and verified examples, explanations of a selection | Goal-directed pruning, the environment lens |
| Deep study of books | Explanations of a selection, concept lineage notes, context notes, glosses, paraphrases alongside the original | The outline of a chapter's argument, adjustable level of detail, exercises and exported notes, the guided study lens |

Each pattern is built together with its controls and with the shared rules it relies on. Stage 1 therefore includes the selection bar, the preview and promotion steps of a rule, the rule list, the controls for inspecting the original, and location links. It also includes these parts of the [architecture](architecture.md):

- [Patch kinds and stacking](architecture.md#patch-kinds-and-stacking), because a selection inside a rewritten block occurs as soon as rules and selections exist together.
- The [reader profile and the reading history](architecture.md#context-and-memory), because parameterized examples need the reader's environment and accumulated explanations need a record of what was explained.
- [Pinning](architecture.md#provenance), because readers need a way to keep an agent result from the first stage on.
- [Storage on disk](architecture.md#storage), because every later stage adds to the same files.
- The [protections against untrusted content](architecture.md#security), because web pages are imported from the first stage on.

Critical reading and cross-document connections come after stage 3, because they depend on web search with citations and on an accumulated reading history. Shared patch layers also come later, because they serve curators, who are a deferred group.

## Assumptions to validate

Stage 1 exists to test these assumptions:

1. Readers are willing to let an agent change the content they are reading.
2. Changes that stay in the document are used again on later readings.
3. Rewrites are accurate enough that readers rarely need to check the original.
4. Lazy application of a standing rewrite rule stays ahead of the reader's pace.

Model cost is measured during this stage and is not a criterion for it.

Each assumption has a threshold that counts as confirmation. The thresholds are initial values, chosen before any reader has used the product, and they are revised once the first period of measurement shows what ordinary use looks like. A threshold is judged on the measurements of at least five readers who have each read with the product for four weeks. A reading session lasts from opening a document to closing it.

| Assumption | Confirmed when |
| --- | --- |
| 1. Willingness | The reader starts at least one operation or rule in at least half of the reading sessions that last ten minutes or longer, and at least 80% of agent patches are neither reverted nor switched off. |
| 2. Reuse | At least 30% of persisted patches are displayed again in a later session, and the reader opens or acts on at least 20% of the margin notes, glosses, and conversations among them. |
| 3. Accuracy | The reader peeks at or compares at most 15% of the rewritten blocks that are displayed. |
| 4. Pace | The rule result is ready for at least 95% of the blocks that enter the view while a rule applies to them. |

A low rate of inspection also results when readers trust rewrites that are wrong. The accuracy threshold is therefore read together with the share of rewritten code listings that pass verification.

## Open decisions

### Connection between mobile and desktop

The reader enables mobile access on a desktop and scans its QR code with the phone. The code identifies the desktop by its TLS public key, gives its network address and includes a short-lived, single-use pairing secret. The phone verifies the key before sending the secret. The paired desktop serves the web core and library over authenticated HTTPS and sends live updates over WSS. The same protocol applies to Mac and Windows desktops and to iOS and Android clients. [Mobile service protocol v1](mobile-pairing-protocol.md)

A phone can remember several desktops. When the selected desktop returns at the same address and port, the phone uses its saved credential to reconnect and resume reading. Moving the desktop to a different endpoint requires a fresh scan. A matching key and a valid credential preserve that phone's enrollment and reading position. The desktop can revoke each phone separately.

On a physical iPhone, the native pinned transport kept credentials confined to the selected desktop during reader navigation, image loads and event-stream reconnects. On a physical Android phone (`SM-F9660`, Android 17 / API 37, `com.google.android.webview 158.0.8127.92`), the isolated WebView transport (`https://reader.margent.internal` with fail-closed `shouldInterceptRequest` and an origin-locked `WebMessageListener` bridge for `/api/*` `fetch` and `/events` WSS) passed camera QR pairing against the Windows desktop host, library and image loading, per-device position write and readback across `am force-stop`, external link dispatch to the system browser, online revocation, and offline cold-start non-persistence; JVM tests against the live Node.js service also verified pin mismatch rejection before sending secrets, single-use codes, certificate reissue with the same P-256 key, redirect and alternate-port refusal, re-pairing with proof, `409` incompatibility, `4001`/`401` revocation, and bracketed IPv6 endpoints. Remaining hardware qualification covers the system-trusted replacement-certificate control on physical Android, the macOS × Android pairing row, physical host sleep and Wi-Fi outage timing bounds, and the deferred Mac firewall and sleep checks. [iPhone evidence](../prototypes/mobile-pairing/RESULTS.md#native-reader-transport-on-the-physical-iphone) · [Android client plan](android-implementation-plan.md) · [Platform qualification](implementation-plan.md#mobile-connection-infrastructure)

## Later direction: an optional hosted service

The split into a [service and clients](architecture.md#service-and-clients) allows a later option in which the service runs outside the reader's desktop, so that a reader without a desktop computer uses the product from a mobile device alone. It is a possible long-term direction and not part of the staged scope. It can be reached in two steps:

1. **Self-hosting.** The reader runs the service on a computer or server of their own that is always on. This needs only that the service runs without a window.
2. **A service hosted by the product.** Each reader gets an isolated instance of the service. Running one instance per reader leaves the service code largely as it is, whereas one service shared by all readers would require rewriting how it accesses data.

A hosted service needs new parts around the service: accounts and sign-in in place of pairing, creation and suspension of instances, billing, and storage and backup of readers' libraries. It also changes several things that hold on the desktop:

- Markdown and plain-text files can no longer be read in place on the reader's disk. They are uploaded or reached through a cloud folder or a repository.
- An agent that the reader uses on their own machine with a personal login cannot be assumed on a hosted instance. The hosted service needs API credentials or a hosted agent.
- Verification of rewritten code uses a sandbox that the product provides, where the desktop can use the reader's installed tools.
- The reader's model credentials, or model access provided by the product, are held on the product's servers.
- Content no longer stays on the reader's disk for readers who choose this option. The product then stores readers' books and notes, so the [copyright decision](#product-decisions) has to be reconsidered for this option, and the notice to the reader has to state that the product itself then holds the content.

The three rules listed under [Service and clients](architecture.md#service-and-clients) keep this direction open at little cost.

## Topics the concept leaves undefined

A product requirements document needs to settle one topic that these documents do not address:

- **Name clearance.** Whether the name Margent can be registered as a trademark in the target markets, and whether a matching domain and App Store name are available, is undetermined.
