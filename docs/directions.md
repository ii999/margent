# Scope and Open Decisions

This document states the product and technical decisions already made for Interleaf, its target users, the priority scenarios, the order in which to build its [interaction patterns](interaction-patterns.md), the assumptions that the first stage must test, the decisions that remain open, and the topics the concept leaves undefined.

## Product decisions

The decisions in this section are binding product decisions. Propose a change to them instead of designing around them.

| Area | Decision |
| --- | --- |
| Users | The product is built for individual readers first. Support for further user types is added step by step. Content owners, such as documentation sites, publishers, and course platforms, are not a target for now. |
| Priority scenarios | Two scenarios are implemented first: reading technical documentation, and reading books in philosophy, economics, politics, and similar fields. |
| Content | Web pages, DRM-free e-books, Markdown files, Markdown file sets, and plain text are supported from the start. Among e-book formats, EPUB comes first, and DRM-free AZW3 and MOBI follow once the first working version with EPUB is complete. DRM-protected files are not supported. PDF and Word files are not supported for now. |
| Platforms | The long-term targets are Windows, macOS, and Linux on the desktop, and Android and iOS on mobile. macOS and iOS come first, followed by Windows and Android. Linux comes last. Dedicated reading devices such as Kindle and Kobo are not supported. The order of features is set on the desktop, and the mobile applications offer the same features adapted to mobile. |
| Desktop and mobile | The desktop application holds the library and runs the agent, and it acts as a service for the reader's mobile devices. A mobile application contains no agent and no library. It connects to the desktop application that the reader runs, over HTTPS, the local network, or a private network such as Tailscale. While the desktop is unreachable, the mobile application shows no content. |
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
| Copyright | The reader is responsible for the rights to the content they import and for what they do with the results, including a patch layer they share. The product sends the full text of a work to the model provider the reader has chosen and displays rewritten versions of it, and it does not check whether the reader holds the rights to do so. |
| Cost | Features and the reading experience are optimized first, and model cost is not limited. Cost data is collected during development and informs later decisions on cost and pricing. |
| Storage and sync | Content is stored on the disk of the reader's desktop computer wherever possible and is not copied to mobile devices. Synchronization between several desktop computers relies on file synchronization that the reader sets up, through a file sync tool or a cloud folder such as iCloud Drive, OneDrive, or Google Drive. Built-in synchronization is considered later. |

These decisions have several consequences for the rest of the design:

- The product is a desktop application with mobile clients. A browser extension or share action sends pages to it, and the embeddable SDK for documentation sites is deferred, because it serves content owners.
- Readers whose material is mostly PDF or Word, and readers of DRM-protected commercial e-books, are served only for the part of their reading that exists in a supported format.
- A reader without a desktop computer is not served. Reading on a mobile device requires the desktop application to be running and reachable.
- The mobile applications offer the same features as the desktop without further work on capability, because they show the same view of the same service. Every control still needs a touch form.
- The desktop application exposes a service on the network. Access to it is a security boundary that needs pairing, encryption, and revocation, described under [Service and clients](architecture.md#service-and-clients).
- Heavily designed books render poorly under the normalized model. A model built for the product has to supply what an editor framework would have provided, which [Document model](architecture.md#document-model) lists.
- pi requires Node.js 22.19 or newer according to its README, which sets the minimum version of the bundled runtime.
- Model credentials stay on the desktop, in the secure credential store of the platform.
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

Several points behind these decisions need to be verified in implementation:

- Whether several pi agent sessions can run concurrently in one process. pi's documentation does not say. If they cannot, sessions run in worker processes.
- Where pi stores session files, and whether the service can direct them into the library or has to keep sessions in memory and store conversations itself.
- That the resource loader supplied by the service excludes every setting of a pi installation in the reader's home directory.
- Whether model providers permit sign-in with a personal subscription in a distributed product. pi's model interface supports such sign-in for some providers, which does not settle whether the product may offer it.
- That the paginator works on WebKit, shown by a prototype that covers division at line boundaries, selection across a page boundary, and large text sizes. CSS multi-column layout is the fallback if it does not.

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

Every reader type needs a desktop computer, and reading on a phone additionally needs that computer to stay reachable. This suits readers who keep a computer running and are comfortable with a private network, which describes developers better than the other types.

Three groups are deferred. Teams and companies are a later user type. Content owners are not a target for now. Curators, such as instructors and senior engineers who prepare lenses or patch layers for others, depend on [shared patch layers](architecture.md#shared-patch-layers).

## Priority scenarios

The two priority scenarios are [task-driven technical documentation](scenarios.md#task-driven-technical-documentation) and [deep study of books](scenarios.md#deep-study-of-books) in philosophy, economics, politics, and similar fields. They exercise the product in different ways.

In technical documentation, the agent mostly rewrites: it adapts examples to the reader's environment and removes what does not apply. The content is fully available as web pages and Markdown, developers read documentation daily, and rewritten code can be checked by compiling or running it. A developer who reads documentation in a second language benefits from adaptation and from language support at once.

In the study of books, the wording of the original matters, so the agent mostly adds content alongside the text: definitions traced through the book, context for the people and debates the author refers to, paraphrases of dense passages, and the outline of an argument. Classic works in these fields are widely available as DRM-free e-books and web pages, whereas recent titles are mostly DRM-protected.

## Staged scope

| Stage | Scope | Rationale |
| --- | --- | --- |
| 1 | In-place operations on a selection, conversations anchored to a location, and standing rewrite rules limited to a few predefined kinds chosen for the priority scenarios | Low to medium difficulty, and together they test the central assumptions. |
| 2 | Reorganization around a reading goal, adjustable level of detail, testing and output, reading lenses | Medium difficulty. They build on the patch layer and the anchoring that stage 1 establishes. |
| 3 | Static content made interactive, proactive intervention, fading aids | High difficulty. The quality of generated interactive content varies, and both proactive behavior and fading depend on reading-behavior signals and on judging when to stay quiet. |

The stages order features on the desktop. The desktop view is the first client of the service, so the interface between service and client exists from stage 1. A mobile application adds pairing, the network connection, and the adaptation of the view to touch. Within stage 1, the scrolling view is built first and the paginated view follows. Stage 1 imports web pages, DRM-free EPUB files, Markdown files, Markdown file sets, and plain text. DRM-free AZW3 and MOBI files follow once the first working version with EPUB is complete.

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

The decision that mobile devices connect to the reader's desktop leaves three points open, which are evaluated together because they depend on one another:

- **Pairing.** How a phone is introduced to the service, for example by scanning a code that the desktop application displays, and how the reader reviews and revokes paired devices.
- **Encryption on a local network.** HTTPS on a local network needs a certificate that the phone trusts. The options are a certificate created by the service and verified during pairing, reliance on the encryption of a private network such as Tailscale, and unencrypted HTTP, which leaves the traffic readable to others on the same network.
- **Delivery of the web core.** The service can serve the web core to the mobile shell, so that client and service versions always match. Web content loaded over unencrypted HTTP runs without some web platform features, which ties this option to the encryption choice. Alternatively the mobile application bundles the web core, and the two versions can then diverge and need a compatibility rule.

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

- **Name clearance.** Interleaf was also the name of a document publishing software company, which BroadVision acquired in 2000. Whether the name can be registered as a trademark in the target markets, and whether a matching domain and App Store name are available, is undetermined.
