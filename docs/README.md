# Margent Design

Margent helps a reader understand an e-book, web page or document by changing the displayed content in place. The name comes from *margent*, an older word for the margin of a printed page where a reader writes notes beside the text. The agent inserts explanations next to difficult passages, rewrites paragraphs, collapses sections that do not matter to the reader, adds figures and exercises, and applies reader-specified rules across the whole text.

The product is built for individual readers first, on macOS and iOS before other platforms. It reads web pages, DRM-free e-books, Markdown files, and plain text, uses model credentials that the reader supplies, and keeps its data as files on the reader's desktop computer. The desktop application holds the library and runs the agent, and the mobile applications are clients that connect to it over the network. [Scope and open decisions](directions.md#product-decisions) lists the product decisions in full.

These documents describe the concept, the technical background it rests on, the proposed architecture, the interaction patterns worth building, the reading scenarios that combine them, the decisions that remain open, and the order in which the product is built.

## Core idea

The reader identifies a passage and a need. A selection and a single action such as **Explain** or **Background** are enough. The agent uses the surrounding text to choose the form of the explanation and places it beside the source. A short note can clarify a term. A reader comparing quantities may benefit from an interactive chart or an adjustable example. Readers should be able to get either result without knowing which presentation would help them.

The core operation combines a reading intent, a source anchor and a change to the displayed document. The reader controls typography, column width and pagination. The rendering layer fits the change to those choices while keeping its author visible. Chat is available when the reader wants a discussion.

Modifying the document is better than answering in chat when at least one of these holds:

- The value of the answer depends on its position in the text.
- The same change applies to many places.
- The result should persist and be met again on a later reading.
- The document itself is the evidence for the answer.

Open-ended discussion that spans chapters meets none of these conditions and stays in a chat panel.

## Design principles

The proposed design follows five principles.

1. **The source is immutable.** Everything the agent or the reader changes is stored as a patch on top of the source. The reader can undo any patch, switch it off, and compare it with the original.
2. **Every statement shows who wrote it.** The displayed document contains text from the source author, the agent, and the reader, and the three are visually distinct in every landing form. A rewritten passage that looks like the author's own words turns one model error into a false statement attributed to the author.
3. **One block-level document model serves all content types.** EPUB files, web articles, and documentation pages are converted to the same structure on import. The agent reads and writes that structure and never touches the DOM. The model replaces the publisher's styling with the product's own typography.
4. **The agent acts through semantic operations.** It inserts, rewrites, annotates, highlights, collapses, and navigates through a fixed set of tools, and its output is limited to a predefined set of components.
5. **Changes are easy to follow and keep the reader's place.** The agent changes the text in the viewport as part of its response. Each change is shown as a transition from the old content to the new, is marked as the agent's, and reverts with one action. The passage the reader is focused on keeps its position on screen while the content around it changes.

## Documents

The documents are listed in a suggested reading order.

| Document | Contents |
| --- | --- |
| [Content formats and rendering](content-formats-and-rendering.md) | Background: which e-book formats are built on web technology, how they are rendered, what changes are possible at render time, and where DOM-free text measurement helps. |
| [Architecture](architecture.md) | The document model, the patch layer with its patch kinds and stacking, provenance, anchoring, the agent's tools, context and memory, the rules for changing content in view, pagination, the protections against untrusted content, the split into a desktop service and its clients and how the service runs, voice, storage, and product forms and platforms. |
| [Interaction patterns](interaction-patterns.md) | The interaction patterns with their controls and risks, reading lenses, and the rules all patterns share: landing form, direct manipulation, voice interaction, inspecting the original, location links, the budget mode, the notice about content sent to the model provider, and latency. |
| [Reading scenarios](scenarios.md) | Four reading scenarios and the way the patterns combine in each: task-driven documentation, deep study, cross-language reading, and analytical reading. |
| [Scope and open decisions](directions.md) | The product decisions already made, the target users, the priority scenarios, the staged scope, the assumptions to validate, the decisions that are still open, and the topics the concept leaves undefined. |
| [Implementation plan](implementation-plan.md) | The repository layout, the modules and what each owns, the structural choices left to implementation, the decisions each milestone depends on, the milestones of stage 1 with their completion conditions, the work after stage 1, the verification approach, and the risks. |
| [Windows desktop implementation plan](windows-implementation-plan.md) | Windows 11 x64 support, the division between WinUI 3 and the Fluent web reader, theme synchronization, and acceptance criteria from the first installed window to the signed EXE release. |
| [Windows development checks](windows-development.md) | Local build, service, and reader verification on Windows. |
| [Android client implementation plan](android-implementation-plan.md) | Android 13+ native shell, isolated WebView transport and TLS pinning, Keystore credential storage, emulator and physical qualification phases, and APK distribution. |

## Terms

[Architecture](architecture.md) defines the terms about patches and anchors in full, and [Interaction patterns](interaction-patterns.md) defines the rest.

| Term | Meaning |
| --- | --- |
| Source | The imported content in its original wording. A source version is never modified. An updated web page is imported as a new source version. |
| Block | A unit of the document model with a stable ID: a paragraph, heading, code listing, figure, table, or formula. |
| Section | A heading together with the blocks that follow it, up to the next heading of the same or a higher level. |
| Patch | One recorded change made by the agent or the reader. A patch is a transform, annotation, or arrangement patch. |
| Transform patch | A patch that replaces the displayed version of a block with a derived one, such as a rewrite. |
| Annotation patch | A patch that adds content alongside a block, such as a highlight or a margin note. |
| Arrangement patch | A change to the displayed order of chapters or sections, the level of detail of a passage, or the guide at the start of a chapter or book. |
| Patch layer | The set of patches applied to a source. The displayed content is the source plus its patch layer. |
| Anchor | The location a patch or a reading position refers to, expressed as a block ID and a quoted fragment of text from the source or from a transform patch. |
| Pin | The reader's instruction to keep an agent result. A pinned result is not recomputed or evicted. |
| Standing rewrite rule | A reader instruction that applies to every matching block in a chapter or a document, such as "add a gloss the first time a technical term appears". Saved in a reading lens, it also applies to later documents. |
| Reader profile | What the product knows about the reader: their level of knowledge, preferred style of explanation, and environment. |
| Reading lens | A reusable combination of standing rewrite rules, a reading goal, and a reader profile. Applying a lens to a source produces a tailored view of it. |
| Landing form | The way a result is placed in the document, from a highlight to a structural reorganization. |
| Budget mode | A reader setting, high or low, that bounds the model work the product does without being asked. |
