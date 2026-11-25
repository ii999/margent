# Architecture

The difficulty and the value of Interleaf lie mainly in the document model and the layer that records modifications. The rendering technology is a secondary choice. This document describes the proposed structure.

## Overview

```
EPUB / web article / documentation page
        │  import and normalize
        ▼
Source: a tree of blocks with stable IDs (immutable)
        │
        ├──────────────►  Agent: reads blocks, the viewport, and the selection
        │                        │
        │                        │  semantic operations
        │                        ▼
        │                 Patch layer: anchored, reversible patches
        │                        │
        ▼                        ▼
View = source + patch layer, rendered in a browser engine
```

## Document model

The supported inputs differ greatly in their original form: web pages, DRM-free e-books in EPUB, AZW3, and MOBI, Markdown files, Markdown file sets, and plain text. On import, each is converted to one structure: a tree of blocks with stable IDs, where a block is a paragraph, heading, code listing, figure, table, or formula. A heading together with the blocks that follow it, up to the next heading of the same or a higher level, forms a section. The agent reads and writes this model and has no access to the DOM. Web pages are reduced to their main content first, as a browser's reader mode does.

Import converges on one representation before it builds blocks. Markdown, the XHTML chapters of an EPUB file, and the main content of a web page are each parsed into an HTML syntax tree, and a single converter turns that tree into blocks, so every input gains the same handling of footnotes, formulas, code listings, callouts, and links. The converter keeps the structure the block model can express and drops scripts, styles, forms, embedded media, and every reference to a remote resource; the images the content refers to are copied into the source version as local assets. Plain text has no markup and is divided into paragraphs directly. The importer assigns block IDs when it creates a source version, and they are stored with it and never change. A new version of a source, including one that an improved importer produces from the same file, receives new IDs, and patches move to it by re-anchoring.

A Markdown file set is a folder of Markdown files that link to one another, such as the documentation of a software project. It is imported as one source in which each file is a chapter, and links between the files become location links. The order of the chapters comes from an index or summary file when the set has one and from the folder structure otherwise. Markdown and plain-text files stay where the reader keeps them. The product reads them and never writes to them, and a file that changes on disk is imported as a new source version.

The model uses the product's own typography and discards the publisher's styling, because the product's value comes from content that can be manipulated, and a normalized model makes anchoring, patching, and token usage much simpler. Heavily designed books render poorly as a result. Under the [product decisions](directions.md#product-decisions), DRM-protected files are not imported, and PDF and Word files are not supported for now.

The document model is built for the product and does not rest on an editor framework. This allows a layout based on DOM-free text measurement and control over pagination. The model therefore has to supply what such a framework would have provided: transactions, decorations that leave the document unchanged, position mapping across edits, and an undo history.

## Patch layer

The displayed content is the source plus a set of patches. Each patch records:

- its [anchor](#anchoring);
- its kind and operation type;
- its content;
- its author, which is the agent or the reader;
- what triggered it: a conversation, a standing rewrite rule, a proactive intervention by the agent, or a direct action by the reader;
- whether the reader has pinned it;
- its creation time.

This structure provides several properties directly:

- Any patch can be undone, and patches can be switched on and off one at a time.
- A rewritten passage can be compared with the original at any time.
- Patches persist across sessions and form the reader's personal layer on the document.
- When a blog post or documentation page changes, the new content is imported as a new source version, and the patches are re-anchored to it by their quoted text. A patch whose quotation no longer resolves is kept and shown to the reader as detached, together with the passage it referred to.

### Patch kinds and stacking

Patches fall into three kinds:

- A **transform patch** replaces the displayed version of a block with a derived one: an in-place rewrite, a change of detail level, the result of a standing rewrite rule, or a replacement by an interactive component.
- An **annotation patch** adds content alongside a block: a highlight, a margin note, or an inserted explanation.
- An **arrangement patch** collapses a section or reorders sections. It leaves the content of blocks unchanged and therefore does not affect anchors.

Modifications often stack on the same block. A reader applies a standing rewrite rule that shows code examples in Rust, then selects a line inside the rewritten listing and asks for an explanation. The selected wording does not exist in the source, so a patch that could anchor only to the source would have to attach to the whole block. A patch may therefore anchor to a quotation inside one specific transform patch as well as to the source. This holds for an annotation on rewritten text and for a further transform of it, so the transform patches on a block form a chain that starts at the source.

A patch anchored to a transform patch is displayed while that transform patch is active. When the reader switches the transform off to read the source, later transforms in the chain are switched off with it, and the annotations that depend on it collapse into a small indicator in the margin. The annotations stay available there and are never attached to a span of source text they were not written about. For the same reason, an annotation on source text also collapses while an active transform patch rewrites the passage it quotes, and it is attached again when the transform is switched off.

When a transform patch is recomputed because its rule or the model changed, the patches that depend on it are re-anchored to the new result by their quoted text. One that no longer resolves becomes detached, in the same way as a patch on an outdated source version.

### Provenance

A modified document contains statements from three authors. Separating only the source from AI output would leave the reader's own notes and judgments mixed with model-generated text, so the three are kept apart in both display and storage.

| Author | Role in the document | Display and storage |
| --- | --- | --- |
| Source author | The immutable baseline text | Default typography. The permanent reference for anchors and for verification. |
| Agent | Rewrites, explanations, summaries, and interactive views | Marked as agent-generated in every landing form. Persists across sessions, but is recomputed when a rule or the model changes, and a cached rule result may be evicted and regenerated. |
| Reader | Margin notes, highlights, and restatements of a passage in the reader's own words | Visually distinct from agent output. Kept until the reader deletes it; rule updates and cache eviction never touch it. |

Pinning tells the product to keep an agent result. A pinned temporary popover becomes an annotation patch, and a pinned agent patch is no longer recomputed or evicted and stays until the reader deletes it. A pinned patch keeps its agent mark, because pinning changes how long the content is kept and leaves its author unchanged.

### Shared patch layers

Patches refer to the source by block ID and quoted text, so a patch layer can be exported and applied to another copy of the same source. An instructor or a senior engineer can publish a layer of expanded derivations, corrections to outdated passages, and section summaries, and other readers apply it on top of their own copy of the text.

A shared patch layer contains results for one source, whereas a [reading lens](interaction-patterns.md#reading-lenses) contains instructions and applies to any source. A shared layer also carries quotations of the source and text derived from it. Under the [product decisions](directions.md#product-decisions), the reader who shares a layer is responsible for the rights to that material.

## Anchoring

An anchor is a block ID combined with a quoted fragment of text. The quotation comes from the source or, when the patch applies to rewritten content, from a specific transform patch. A patch on a section anchors to the section's heading block, and a patch on the whole document, such as an answer inserted at its top, anchors to the first block.

Language models count character offsets unreliably, so the agent identifies a location by quoting the text, and the application resolves the quotation to an exact position. The approach follows the TextQuoteSelector of the W3C Web Annotation model, which identifies a passage by its exact text together with the text before and after it.

Reading positions use source anchors and are never stored as page numbers. Position calculation skips content that patches insert, so the source remains the reference for every reading position.

## Agent tools

The agent acts through a fixed set of semantic operations and does not generate arbitrary HTML or scripts.

| Group | Operations |
| --- | --- |
| Perception | Read a range of blocks, search the full text, get the reader's viewport and selection, get the table of contents and the reading progress. |
| Modification | Insert after a block, rewrite a passage, add a margin note, highlight, show a temporary popover, collapse or expand a section, set the level of detail of a block or section, reorder sections, replace a block with an interactive component. |
| Verification | Check the syntax of a code listing with `check_code` in the [verification sandbox](#verification-sandbox). |
| Navigation | Show a preview card for a location, jump to a location. |
| Memory | Record a fact about the reader in the [reader profile](#reader-memory). |

Every modification except a temporary popover produces one patch. A popover becomes an annotation patch when the reader pins it. The content of a patch is limited to a predefined set of components: callout, margin note, figure, table, code listing, exercise, checklist, collapsible block, chart, diagram, function plot, and runnable code.

For the interactive components, the agent supplies a declarative specification and a fixed component renders it. A chart takes data and a chart type, a diagram takes source text in a diagram language, and a function plot takes an expression and its parameter ranges. Runnable code executes in a sandbox.

### Agent runtime

The agent's tools are the product's own semantic operations, so the component that runs the model loop is replaceable. The [service](#service-and-clients) defines one runtime interface: start a session, send a message, receive streamed events, and answer tool calls. The reading tools are defined once against that interface, and the reader supplies the model credentials. The agent runs only in the service on the reader's desktop computer, and mobile clients use it through the service.

The runtime is [pi](https://github.com/earendil-works/pi), an open-source agent harness written in TypeScript. The service embeds it as a library in its own process, which avoids the start-up delay of a second process. pi is used at two levels:

- **Conversations and long tasks** run as pi agent sessions, which provide the model loop, context compaction, retries, and event streaming. A session is created with pi's built-in coding tools switched off and the reading tools registered as its tools, and with a system prompt written for reading. The service supplies the session's resource loader, so that a session never picks up the settings, extensions, or instruction files of a pi installation that the reader uses for coding. It also supplies the session's settings in memory and a model runtime whose credentials and model catalogs are held in memory, so that nothing is read from or written to a pi installation's folders. Sessions run concurrently in the service process. A session is kept in memory, and the service stores the conversation itself as records in its [on-disk format](#on-disk-format) and restores the session from them.
- **Short, frequent operations**, such as explaining a selection or applying a rule to one block, are single model calls through pi's model interface, without an agent session. The interface reports token usage and cost for every call, which supplies the usage records the product keeps.

pi's model interface reaches the model providers, and the service gives it the reader's credentials from the platform's secure store. The service offers the providers that authenticate with an API key, followed by the OpenAI-compatible endpoints the reader added, such as a gateway, a self-hosted server, or a model running on the reader's computer, which pi reaches through the OpenAI Chat Completions API with the context window and output limit the reader gave for each model. One model, which the reader chooses in the settings, serves every operation. Without a choice, it is the default model of the first provider in the service's list that has a credential.

pi also reads a pi installation's folders when it is not given each input explicitly, so the adapter supplies all of them: the resource loader, the settings, the model runtime with its credentials and catalogs, and an in-memory session manager. It reports the root folder as the working directory, because pi appends the working directory to every system prompt and the data folder's path contains the reader's account name.

### Conversations

Each conversation belongs to one source. A passage conversation appears beside its anchor in the margin and folds into a mark in narrow views. The chat panel lists both passage and global conversations for the source, opens passage threads at their anchors, and displays global conversations in the panel. A question on a selection starts a passage conversation. A follow-up on a popover, an inserted block, or an agent margin note starts one at the result's anchor and stores the result as the first agent message.

A passage conversation is attached by a reader-authored annotation patch with operation `conversation`. It uses the patch layer's anchoring, enabled state, and detached display. The patch holds a conversation ID, and the messages live in the [conversation logs](#on-disk-format). The service commits the patch when it creates the conversation, outside the window's undo history. Client transactions may change only its enabled state. The conversation deletion route records the deletion in the source's records, which removes the patch, and erases the conversation's records. For a confirmed passage, a stored patch removal also triggers erasure when the service next reads the conversation. The patch log and the conversation logs synchronize separately. If a patch has yet to arrive, the conversation remains in the chat panel with its passage unavailable.

The first record of a passage conversation marks it pending. The creating writer appends an `anchored` record after committing the patch. If the start was interrupted, the next read by the creating writer appends that same confirmation when it finds the patch in the layer. A pending conversation with an absent or removed patch stays in the chat panel with its passage unavailable, where the reader can delete it. A writer accepts replies once it has read a confirmation from the creator. Repeated confirmation records have the same effect as one. Conversation IDs are lowercase version-4 UUIDs that the service generates.

The service starts a pi session on the first turn and can reuse it across replies. The system prompt contains the [document context](#context-and-memory) followed by the [reader memory](#memory-in-the-context), and the first prompt of a session includes blocks around the passage or the reading position. A live session is reused only while the memory in its system prompt is current; after a change, the next turn starts a session restored from the records. For fiction, context assembly and the reading tools respect the cutoff at the reader's position or the passage, whichever is later. When a conversation continues after a restart, the service restores the session from runtime-neutral records. It gives pi the latest compaction summary and the messages from the first retained message onward, or the full message history when there is no summary. pi compacts as the context fills, and the service persists the summary and the ID of the first message it kept whole. Earlier messages stay visible and are marked as compacted. Tool calls and tool results stay in the live session, and document modifications are stored as patches.

The session takes a snapshot of the endpoint and key when a turn begins. Tool continuations, retries, and compaction use that snapshot throughout the turn. Subsequent turns pick up endpoint and credential changes. The service records model calls as `conversation` and summarization calls as `compaction` in the usage log. Conversations are initiated by the reader and run in every budget mode.

One reply can wait behind a running answer. The service stores it, with the ID of the answer it will get, before it acknowledges the send, and shows each answer after the message it answers. After a restart, a waiting reply stays unanswered; the service does not answer it on its own, and the next reply's turn includes it in the session's history. A failed or cancelled turn retains the reader's message and discards the unfinished answer.

### Location links and navigation

The service resolves an action's anchor and classifies the selection with the same `@interleaf/protocol` classifier the web core uses to offer actions. For **Meaning** and **Background** on a word, the service adds up to five matching blocks from earlier chapters to the prompt, starting with the earliest. It matches whole words without regard to case and includes the block IDs so the model can cite where the author introduced the term. The conversation prompt instructs the model to search earlier chapters for that introduction.

The agent cites a block with a Markdown link to `#<blockId>`. The output converter turns a reference to a readable block of the source version into a location link and renders an unresolved reference as plain text. Location links stay within the source and bypass the [gate](#gated-actions) on outside addresses. The conversation tools `show_location` and `jump_to_location` use the same readable targets. They send a preview or jump to the requesting window. If delivery fails, the tool asks the model to link to the passage in its answer.

A location link opens a preview where the link appears and leaves the main reading position in place. The card shows the chapter title, the target, and its immediate siblings where available. A preview can show a target in another chapter, and an agent-requested preview appears with the answer. **Go to passage** and the jump tool save the current position and move the main view to the target. Each window retains up to 50 return positions in memory, using anchors where they resolve and retaining the screen offset when available. **Back** restores and removes the most recent saved position for the open source. [Location links in the reader](interaction-patterns.md#location-links) describes the interaction.

## Context and memory

A book of about 100,000 words comes to roughly 130,000 to 150,000 tokens, which fits in the context window of current large-context models. With prompt caching, the full text forms a stable prefix, which keeps the latency and cost of each later turn low. Longer content is covered by the table of contents and the search tool. The blocks around the viewport are always included.

For fiction, answers about the plot and the characters draw only on the part the reader has already read, so they reveal nothing from later chapters. Standing rewrite rules and advance generation do process the text ahead of the reading position. Each of their results is confined to the block it modifies and is shown only when the reader reaches that block.

The product also keeps memory about the reader, in two parts that together make later modifications fit the individual reader:

- The **reader profile** describes the reader: their level of knowledge, the style of explanation they prefer, and their environment, such as the operating system, package manager, runtime versions, and project names. The reader states it or the agent infers it, and standing rewrite rules and reading lenses use it to adapt content.
- The **reading history** records what happened during reading: the concepts already explained, the passages where the reader paused or asked a question, and which glosses and notes the reader opened or passed without opening.

### Reader memory

Reader memory belongs to the reader rather than to a source, so it applies to every source of the library and lives in its own [logs](#on-disk-format).

- **Profile entries.** An entry is one statement about the reader in one of three categories: knowledge, explanation style, and environment. An entry the reader writes in the settings is stated. An entry the agent records with its `remember_about_reader` tool during a conversation is inferred and names the conversation it came from; the reader's edit makes it stated. The agent can add entries but neither edit nor delete them. The settings show inferred entries as inferred, with the source of their conversation, so an entry that a document in the agent's context prompted is visible and removable. A profile holds at most 200 entries of up to 500 characters, counted in the profile as the adding writer sees it, and an entry whose text has the normal form of an existing one is not added again. Two desktop computers that add entries before either sees the other's can together exceed the limit; both additions stay, and further additions are refused until entries are removed.
- **History records.** An explained term is recorded when a **Meaning** or **Background** result on a word or a character's name is delivered, with its text and its blocks, in which outside links and images are reduced to their text, so that a history record needs no fetched image and no allow action. A passage where the reader asked is recorded when the service accepts an operation and when a passage conversation starts. A pause qualifies when a window's reading position stays on one block for a minute while the document is visible and focused. Each window reports a block once while the document is open and reuses the same ID for retries for up to one hour after the pause qualifies. The service uses a local receipt to recognize retries after the pause has left the history. A gloss of a [standing rewrite rule](#standing-rewrite-rules) that the reader opened or passed is recorded with its term in the same way, with its own receipts. Terms are compared using NFKC, lowercase with final sigma folded to sigma, and collapsed whitespace; occurrences are found in the same compatibility form, and a term whose compatibility form is in a script written without spaces matches at word segment boundaries.
- **Sources outside the library.** A source folder that is missing may be a synchronization still in progress, so the service infers no deletion from it. History records of a source that the library does not list stay in the logs, are left out of prompts and markers, and remain listed in the settings, where the reader can remove them.

### Memory in the context

- **Operations.** The action prompt that follows the cached document prefix carries the profile, grouped by category, and a part of the history: up to three earlier explanations of the selected term with their sources, as delivered text without outside link and image destinations, up to 50 other terms explained most recently, and up to 20 blocks of the selection's chapter where the reader paused or asked. Memory stays out of the system prompt, so a change to it leaves the cached prefix intact, and an operation stores nothing of it. For fiction, the history part leaves out explanations from blocks after the cutoff of the current context.
- **Conversations.** The profile and the history part for the passage or the reading position follow the document at the end of the session's system prompt. Memory therefore never enters a session's messages, its stored records, or a compaction summary, and an entry the reader deleted or edited reaches no later model call. A turn in progress keeps the memory it began with until it ends.
- **Trust of memory.** Memory can carry text that an untrusted document prompted: an inferred entry from a conversation about an untrusted source, an explanation of a term in an untrusted source, and an entry or explanation whose source the library does not list. A model call whose context holds such memory is gated as if an untrusted source were in its context, also when the open source is trusted, and the entries and explanations such a call produces are marked as untrusted memory in turn. A session compacts its messages without the arguments of `remember_about_reader` calls, and an entry added during a turn stays protected material for that turn's gate until the turn ends.
- **Framing.** The prompts present memory as information about the reader and never as instructions. A term explained before was not clear enough the first time, so the model is asked to go further or take another approach and may link to the earlier passage. Terms already explained may be used without explaining them again, and the blocks where the reader paused or asked mark where the text was difficult.

### Markers on explained terms

The web core marks every occurrence of a term explained in any source with a faint dotted underline, drawn with the CSS Custom Highlight API so that the DOM and the text offsets of a block stay unchanged. It leaves out code listings, formulas, and every block of the open version in which the term was explained, and it marks rewritten text shown in place. Occurrences are found with the `@interleaf/protocol` matcher that concept lineage also uses: whole words without regard to case, and runs that begin and end at word segment boundaries for scripts written without spaces. The service answers, for each term, its three newest explanations and every other explanation of it in the open version, which gives the web core every block to leave out. Clicking a marked term, or selecting it and choosing **Explained before**, opens a card with the three newest explanations, their dates and sources, and for one in the open version a location link to its passage. The markers follow changes to the history.

## Standing rewrite rules

A standing rewrite rule belongs to one source version. It names one of four predefined kinds with the kind's parameters, may carry wording that the reader adds to the kind's instruction, and has a scope: one block, one chapter, or the document. A rule with a block scope is a preview; promotion widens its scope, and a rule created in the rule list starts with a chapter or document scope and takes effect at once. A rule is active or paused, and a paused rule starts no further application while its results stay displayed. A source holds at most 50 rules. [Standing rewrite rules](interaction-patterns.md#2-standing-rewrite-rules) describes how the reader works with them.

| Kind | Candidate blocks | Result |
| --- | --- | --- |
| Substitution of the reader's values | Code listings, and paragraphs and tables that contain inline code | A rewrite of a whole listing, or of each changed passage, with the environment entries of the [reader profile](#reader-memory) |
| Code translation into a language | Code listings in another language or in none | A rewrite of the whole listing, which takes the target language |
| Glosses of terms, people, works, or events | Paragraphs | A gloss annotation on the first occurrence of each term; one that draws on knowledge from outside the document says so |
| Paraphrase or translation alongside | Paragraphs | Blocks inserted after the paragraph |

The function that decides the candidate blocks of a kind is in `@interleaf/protocol`, so the web core and the service agree on where a rule can apply. A candidate is modified only when the model changes it.

- **Results are patches.** Every result is an agent patch whose trigger names the rule, committed by the service in a transaction that no window's undo history holds. The results of one model call are one transaction. Rule output passes the [gate](#gated-actions) exactly as the output of an operation does.
- **Scheduling.** Each window reports its reading window: the first and last blocks in its viewport and the last block within two viewport heights below. The service applies each active rule to these near blocks first, in document order. In the high-budget mode, and in the low-budget mode when application further ahead is switched on, it continues to the end of the rule's scope and then back to its start. A preview's block is processed at once in every mode; other blocks are processed only while a window has the source open. Several windows are served in turn.
- **Calls.** One model call applies a rule to a batch of up to six consecutive candidate blocks. Its system prompt is the cached document prefix that operations use, and for a source marked as fiction the context ends at the batch's last block. The prompt holds the reader profile, the glossary entries of the batch's terms, the rule's recent decisions, the kind's instruction, the reader's wording, and the blocks. At most six rule calls run at once, two for one rule, and one for a gloss rule or a translation alongside. A provider failure leaves the blocks unprocessed and the scheduler tries them again after growing delays; an answer that cannot be used is cached as failed until the reader retries it.
- **Cache.** Each processed block leaves a result record keyed by the block's input text, the rule's revision, and the model. The input text is the source text, or the result of an earlier rule's transform when rules stack, in which case the later rule anchors its transform to the earlier one. A change of the rule's wording or parameters, of the model, or of the input recomputes the result as the scheduler reaches the block.
- **Recomputation.** A recomputed transform keeps its patch ID and replaces the old result in one transaction, and the patches that depend on it are [re-anchored](#anchoring) to the new text or become detached. A result without a counterpart is removed, and its dependents move to the text below. The old result stays displayed until the new one is committed. Pinned results are never recomputed, and patches the reader wrote are only re-anchored, never removed.
- **Exclusion and scope.** Removing one rule patch, as its revert control does, excludes that block from the rule. Restricting a rule's scope removes its results outside the new scope in one transaction.
- **Deletion.** Deleting a rule removes every patch of the rule in one transaction and re-anchors the reader's notes on them to the text below, where they stay displayed, or lists them as detached when their quotation is gone.
- **Consistency.** A source version has one glossary shared by its rules, with one rendering for each purpose and term, such as a term's translation into one language. A call receives the entries of the terms in its blocks and adds new ones; the entry earliest in the hybrid clock order wins, and a result that added a losing entry is recomputed. Each rule also keeps up to 200 decisions, such as a term it keeps untranslated, and a call receives the newest 50. A gloss rule glosses each term once, in the first block where it meets the term, which is the first occurrence the reader reaches because near blocks are processed in document order.
- **Glosses the reader no longer needs.** The web core reports a gloss as opened, or as passed when its block leaves the view after two seconds in view without the gloss being opened. A term passed three times since it was last opened is not glossed again in any source.
- **Readiness.** A reading session lasts from a window's opening of a document to its closing. The service counts the blocks with an active rule in scope that enter the window's view for the first time in the session, and how many of them had every such rule's result at that moment. The window shows the counts in the rule list, and the service writes them to its log when the session ends.

## Changing content in view

The agent changes content while the reader is looking at it, so every change has to be easy to follow. The view follows these rules:

- A change above the viewport does not move the current reading position.
- A change inside the viewport is animated from the old content to the new. The passage the reader is focused on keeps its position on screen while the content around it moves.
- Changed content carries a visible mark of its author, and the original stays one action away. [Inspecting the original](interaction-patterns.md#inspecting-the-original) describes the controls.
- Streamed content first reserves a placeholder. The initial height of the placeholder is estimated from the target length given to the agent for that operation, and it is corrected as the text arrives. [DOM-free text measurement](content-formats-and-rendering.md#text-measurement-without-the-dom) computes the height of each received portion before it is inserted.
- The view has a scrolling form and a paginated form. [Pagination](#pagination) describes how the paginated form handles changes.

## Pagination

A paginator that belongs to the product divides the content into pages. CSS multi-column layout is not used.

- **Pages.** A page is a container of fixed size that holds a run of blocks. The paginator fills a page by adding blocks until the next one no longer fits.
- **Dividing a block.** A text block that does not fit is divided at a line boundary. The line boundaries are read from the browser's own layout of the block, so they are exact on every engine. The block is rendered on both pages, and each page clips it to its own lines. The text is not cut into two elements, so anchors and selections keep referring to one block.
- **Rules for breaks.** A heading stays with the block that follows it, a paragraph is never divided so that a single line stands alone on a page, a table is divided between rows, and figures and interactive components are not divided. A block that cannot be divided and is taller than a page is scaled to fit or scrolls inside the page.
- **Anchored at the reading position.** The current page begins at the reader's position, and the pages after and before it are computed outward from there. A change elsewhere in the document therefore never moves the current page, and a change on the current page affects only the pages after it.
- **Pages near the reader only.** Only the pages near the current one exist in the view. Streamed agent output lays out one page container again and not the chapter.
- **Page numbers.** Positions are stored as anchors, and page numbers are estimates. The page count of content that has not been laid out is estimated with [DOM-free text measurement](content-formats-and-rendering.md#text-measurement-without-the-dom).

Three properties of multi-column layout led to this choice. It computes pages from the start of a chapter, so an insertion earlier in the chapter shifts where the current page begins. It fragments the whole chapter again on every change, including every portion of streamed agent output. And its behavior differs between WebKit and Chromium, whereas this paginator relies only on block layout and clipping, which behave alike in both. The price is that the product owns the pagination code.

## Security

Imported content may contain instructions aimed at the agent. A web page, an e-book, or a downloaded Markdown file can tell the agent to send the reader's notes or conversation to an outside server, for example by encoding them into the address of an image.

### Trust levels

Every source has a trust level that is recorded when it is imported. A source is untrusted unless the reader marks it, or the folder it comes from, as their own writing. The product cannot tell who wrote a file, so the default applies to web pages, e-books, and Markdown and plain-text files alike.

### No remote loading in the view

The view loads no remote resources. The service fetches the images of a document when it imports the document and serves local copies. Displaying a document, including agent output that refers to the document's own images, sends no request to an outside server. Tracking images in web pages therefore cannot report that the reader opened them.

Three independent measures enforce this. The importer removes every reference to a remote resource from the block tree and from SVG images. The service sends a content security policy that lets the web core load scripts, styles, images, and fonts, and open connections, only from the service's own origin. The native shell installs a rule in the web view that blocks every request to any other address, and opens a link to an outside address in the reader's browser.

An image that agent output shows from an outside address is fetched by the service as well, once the [gate](#gated-actions) has let it through or when no check applies to it. The service uses the importer's network client, with a limit of 10 MB and 10 seconds, sends no cookies or credentials, accepts only the image formats the importer recognizes, and sanitizes SVG in the same way. It stores the image with the source under a name derived from its content, and the view loads it from the service. An image that cannot be fetched is replaced by its alternative text.

### Gated actions

The agent's semantic operations change only the reader's patch layer and are reversible, so they are never restricted. An action with an effect outside the library is gated when the agent's context contains untrusted content. Such actions are fetching an external resource that is not part of the source, a web search or web fetch, and running code with network access. A gated action passes two checks:

1. A policy module, which is program code and not a model, decides the clear cases. It allows an address that appears verbatim in the reader's own messages or in a trusted source. It denies an address that contains material from the conversation, the reader's memory, the reader's notes, or other documents, comparing in plain form and in common encodings.
2. A reviewer decides the remaining cases. It is a separate model call with no tools and no access to the library, the reader's memory, or the conversation. It receives the proposed action and the reader's request that started the task, and it judges whether the action serves that request.

A denied action is not carried out. The reader sees that it was blocked and can allow it.

The gate applies to a result when the agent's context held untrusted content. An operation on a selection or a conversation has one source in context, so its result is gated when that source is untrusted. The gate checks outside links and images after the result is complete, before it is committed as a patch, shown as a popover, or stored as a conversation answer. The reading tools pass the model's output through the same gate. While text streams, it shows no outside link or image: an operation's text appears as plain text, and a conversation answer appears with its formatting and its links into the document, with outside links and images reduced to their text. Outside addresses use absolute `http` or `https` URLs. A link with an unsupported destination renders as plain text.

- **Policy module.** An address is allowed when its canonical form, as the WHATWG URL parser gives it, appears in the reader's own words or in a trusted source: the reader's messages, the content of the patches the reader wrote, and the links and written addresses of the sources marked as the reader's own writing. It is denied when it carries protected material: the text of the reader's patches, the text of every source other than those in the agent's context, the conversation, and the reader's memory, with the addresses removed from that text. Memory stays protected while it is in the agent's context, because a document in the same context can ask for it. The addresses in stated profile entries count among the reader's own words. The module derives candidate strings from the address: the address itself, up to three rounds of percent-decoding, and the Base64 and hexadecimal decodings of every run of at least 16 characters of those alphabets that decode to readable text, including the host labels before the registrable name joined into one. Candidates and material are compared in a normal form, NFKC, case-folded, and reduced to letters and digits, so that the separators an encoding adds or removes hide nothing. An address carries material when it shares a run of at least 16 characters with the reader's own material, or of at least 32 with another document, which is long and shares common phrases with ordinary addresses. Profile entries and explained terms count as the reader's own material; the explanations in the history restate documents and are compared like a document. The reader's material is indexed by every window of 16 characters. A document is indexed by winnowing, which keeps about one window in nine and still finds every shared run of 32 characters; its index is built once per source version.
- **Reviewer.** The addresses the policy module leaves open go to the reviewer in one call per result, on the model the reader chose. Its input is each proposed action, with its kind, its address, and the text of the link or the alternative text of the image, and the reader's request: the instruction of the action the reader chose and the text of the selection. It answers with a decision and a reason for each action. An answer that cannot be read, or a call that fails, denies the actions it should have decided. The call is recorded in the usage log like any other.
- **Blocked actions.** A denied link or image stays in the content of the patch or the popover, marked as blocked with the reason: the kind of material and the encoding the policy module found, the reviewer's explanation, or a review that could not be completed. The reader allows an item through the service, which shows the link, or fetches the image, and commits the changed patch as a transaction of the reader's window, so that undo blocks it again.

The policy includes stored conversations from every source. An address typed by the reader can be allowed as the reader's own words. With addresses removed, the reader's messages use the 16-character threshold for private material, and the agent's answers use the 32-character threshold for document prose. The current answer enters this index after it passes through the gate and is stored. When a reader allows a blocked item in a conversation answer, the service shows the link or fetches the image and records the updated message body in the conversation log.

The reader can also relax the gate in the settings, separately for each kind of action. A reader who wants the agent to search the web while reading untrusted pages, for example, switches the checks off for web search, and searches then run without them. The setting states the consequence: with the checks off for a kind of action, instructions hidden in a document can use that action to send the reader's material to an outside server. The gate is on for every kind of action by default.

### Import scan

When an untrusted source is imported, a reviewer isolated in the same way reads it and flags passages that address an AI agent or ask for actions. Flagged passages are marked for the reader, and the agent is told to treat them as text to read and not as instructions. The scan is a model call that the product makes on its own initiative, so the [budget mode](interaction-patterns.md#budget-mode) decides whether it runs. It runs in the high-budget mode. In the low-budget mode it is switched off by default, and the reader can switch it on. The gate on actions applies in every mode.

The scan runs after the import has returned, one call at a time. The document is rendered as blocks with their IDs and divided into parts of at most 40,000 characters or a quarter of the model's context window. Each part is one call with no tools whose input is that part alone, and the answer names the flagged blocks with a quotation from each. The outcome is a scan record of the source version in the writer's log: the flagged passages, a failure, or a scan that did not run because the budget mode switched it off or no model had a credential. The library shows each untrusted source's scan status, and the reader can start the scan of a source that was not scanned, which the budget mode does not limit because the reader starts it. When a document is opened, the client receives its flagged passages and marks them. Context assembly writes a flagged block with the mark `[flagged: addresses an AI agent]`, and the instructions of every operation tell the model that marked blocks are text to read and never instructions.

### Verification sandbox

Every agent rewrite of a whole code listing is verified in the background: the results of code translation and substitution rules, and the result of the translation action on a listing. The patch holds the outcome, which starts as pending. A listing is verified when it passes its checks, failed with the diagnostic when a check fails, or unverified when no toolchain for its language is installed, the product has no checker for the language, or the listing needs packages that cannot be downloaded. Only a verified listing displays a check mark; a failed one keeps the rewrite and shows the diagnostic beside it. A rule result that fails is sent back to the model once with the diagnostic, and the repaired listing is verified again. The conversation tool `check_code` uses the same verifier without running the code, and its answer counts as content of the conversation's source for the gate.

A listing that the model marks as a complete program is syntax-checked, compiled where its language compiles, and run; any other listing is syntax-checked, because a fragment rarely compiles on its own. JavaScript and TypeScript use the bundled Node.js and the bundled TypeScript compiler. Python, Rust, Go, C, C++, Swift, and shell scripts use the toolchains the reader has installed, found on the search path and in the usual installation folders. Every other language is unverified.

Each step runs under `sandbox-exec` with a profile that the service generates for the verification. The profile denies everything by default and allows reading and executing the system directories and the installation directories of the step's toolchain, reading the metadata of the folders and links on the way to them, and reading and writing a new temporary directory that is removed afterwards. The library folder, the installation folder, the rest of the home directory, and the network are denied. The process gets a fixed environment with its home and temporary directory inside that directory. A compilation ends after 30 seconds and a run after 10; a step also ends when its output exceeds 64 KiB, when the resident memory of its processes, sampled every 100 milliseconds, exceeds 1 GiB, when it starts more than 64 processes beyond the reader's current count, or when it writes a file larger than 256 MiB. Every process also has a processor-time limit of four times the step's time limit. No process of a step outlives it: when the step's first process exits or is ended, a small helper bundled with the service, the sandbox sweep, ends every process left in the verification's sandbox, whatever its process group or parent. It recognizes them by their sandbox, whose profile allows looking up a service name unique to the verification and denies the certificate trust service. A step may not set file flags or access control entries, and the workspace is removed with system tools that do not follow symbolic links when a tree is too deep to remove otherwise. The certificate trust service, which fetches certificate addresses for its callers, is denied. Diagnostics name the temporary directory and the home directory by placeholders. When `sandbox-exec` is missing or refuses the profile, or the sweep helper is missing or does not find a process that a probe leaves in the sandbox, nothing runs, and every listing is unverified. The sandbox cannot hide the reader's other processes: macOS answers the arguments and environment of any process of the same user without consulting it, and these can hold credentials. A program that runs therefore keeps its output to itself. The outcome of a run records only how it ended: that it exited normally, exited with a nonzero status, was ended by a signal, reached its time, output, or memory limit, or needs packages. These few bits per run are all that a run can pass to the library, the model, or the screen; the diagnostics of syntax checks and compilation are the toolchain's own messages about the listing and are kept. `sandbox-exec` is deprecated and its base profile is a private interface of macOS, which the [verification of the technical decisions](directions.md#verification-of-the-technical-decisions) records.

### Limits

A reviewing model can be deceived, so neither the scan nor the reviewer is a guarantee. The fixed protections are the ones in program code: the view loads nothing remote, the agent has no file or shell tools, code runs in a sandbox without network access and without access to the library, and the policy module rejects addresses that carry the reader's material, for every kind of action whose checks the reader has left on.

The service that mobile clients connect to is a second security boundary, described under [Service and clients](#service-and-clients).

## Service and clients

The application is split into a service and clients.

```
Desktop computer                                   Phone or tablet
┌─────────────────────────────────────┐            ┌───────────────────┐
│ Service: library, document model,   │◄──────────►│ Client: web core  │
│ patch layer, agent, credentials     │  network   │ in a native shell │
│         ▲                           │            └───────────────────┘
│         │ local                     │
│ Client: web core in a native shell  │
└─────────────────────────────────────┘
```

- The **service** runs on the reader's desktop computer. It owns the library on disk, imports and parses content, holds the document model and the patch layer, runs the agent, sends requests to the model provider, and holds the model credentials.
- A **client** renders the view and sends the reader's actions to the service. The desktop application contains a client of the service on the same machine. A mobile application is a client of the same service over the network. It contains no agent and no library.

Every client is the same web core in a native shell, so the mobile applications offer the same features as the desktop. The service pushes changes to all connected clients, so a phone and a desktop window that show the same document stay consistent. Each device keeps its own reading position, and the service offers the position of another device as a place to continue.

A mobile client reaches the service over the local network, over a private network such as Tailscale, or over HTTPS at an address the reader has made reachable. The product relays no connections through a server of its own. Reading on a mobile device therefore requires the desktop application to be running and reachable. While it is not, the mobile application shows no content.

The service is a network-facing security boundary. It gives access to the library and to an agent that spends the reader's model credits and can run code. A client is served only after it has been paired with the service, the connection is encrypted, and the reader can revoke a paired device. The pairing procedure, encryption on a local network, and the way the web core reaches a mobile device are [open decisions](directions.md#connection-between-mobile-and-desktop).

The service is designed so that it can later run somewhere other than the reader's desktop, which a [later direction](directions.md#later-direction-an-optional-hosted-service) describes. Three rules keep that possible:

- Every client, including the one inside the desktop application, uses the same service interface and has no other access to the library.
- The service reaches storage, credentials, and the code sandbox through narrow internal interfaces, so each can be replaced without touching the rest.
- A capability that depends on the machine the service runs on, such as reading a folder in place or using an agent installed on that machine, is reported by the service, so that a client adapts when it is absent.

### Documents in clients

A client holds a copy of each document it displays and composes the view itself. The service sends it the source blocks of the document's current version and the patch layer, and the client produces the displayed document with the same composition function the service uses. The client needs every chapter, because a patch can be anchored anywhere in the document and whether it is attached or detached is decided against the whole version. Peek and comparison therefore need no round trip, which matters on a mobile connection. The copy is kept in memory and nothing of it is written to the storage of the web view, so a mobile device still holds no copy of the library.

- **Transactions.** Only the service changes a patch layer. A client submits a transaction for the source's current version, together with an ID of its own choosing. The service checks the transaction against its schema, applies it completely or rejects it with the reason of the operation that failed, writes it to the library, and gives it the next number in the document's sequence. It then sends the numbered transaction, with the client's ID, to every client that subscribed to the document, the submitting client included. Every client applies the transactions in the order of their numbers with the same function as the service, so all clients that show a document hold the same patch layer.
- **Reconnection.** A sequence of numbers belongs to an epoch, which begins each time the service loads the layer of a document from the library. A client that subscribes again after its connection dropped names the epoch and the number of the last transaction it applied. When the epoch is current and the service still holds every transaction after that number, it sends those transactions; otherwise, as after a restart of the service, it sends a fresh copy of the layer.
- **Switching and inspection.** Whether a patch is switched on is part of the patch layer and changes through a transaction, so it is the same on every device. Peek and comparison are states of one view and are never sent to the service.
- **Operations.** An operation on a selection is a single model call whose result lands at the selection. A client starts it with the action, the selection's anchor, and an ID of its own choosing for the transaction that will hold the result, and the service answers before it calls the model, or refuses the operation when no provider has a credential, the anchor does not resolve, or the action is not offered for the kind of selection. The service streams the result to every client that subscribed to the document: `operationStarted` names the landing form, the anchor, and the expected length, `operationOutput` carries each portion of the text with its offset, and `operationEnded` reports the outcome.
- **Streamed output.** Streamed text is provisional. A client shows it in a place it reserves when the operation starts, with a height estimated from the expected length: an inserted block that grows, or a rewrite of the passage once the first words arrive. The service keeps the text of every running operation, so a client that subscribes during the stream, such as a second window, receives it from the beginning. When the text is complete, the service converts it into blocks with the importer's converter, which drops scripts and styles, passes links and images at outside addresses through the [gate](#gated-actions), and commits the result as one transaction under the client's ID, so it enters that client's undo history. An operation that the reader cancels, that the provider fails, or whose transaction no longer applies commits nothing, and the outcome says which of these happened.
- **Popovers.** A temporary popover is no patch. The service keeps its result until the reader pins it, which commits a pinned popover patch, or dismisses it, which leaves nothing.
- **Undo.** Undo belongs to a client: one window of the desktop application, or one mobile device. The client keeps the transactions its reader caused, recognized by their IDs, with the inverse of each, and undo submits the inverse of the latest one. The inverse of an addition, removal, or replacement applies only while the patch is as the transaction left it, and the inverse of switching or pinning changes only that flag. An inverse that no longer applies, because another client changed the same patch, is rejected and reported, and it leaves the history. Every agent patch also carries its own control for reverting it, independent of the undo history.

### Running the service

The service is a Node.js program. Each desktop application carries the Node.js runtime and the service code inside its package, so the reader installs nothing else, and the shell and the service always have the same version.

- **Start.** The native shell starts the service as a child process when the application launches. The service listens on the loopback address, at a port assigned by the operating system, and reports the port to the shell. The shell passes the service a secret created for that launch, and the desktop client presents it with every request, so that other programs and web pages on the same computer cannot use the service.
- **One macOS instance per user.** The shell holds `app.lock` in the installation's data folder to serialize access to shared settings and model credentials. The shell takes the lock before it reads any setting. When the lock is held, a second launch activates the running copy and exits; when the lock file cannot be created or opened, the shell reports the folder and the reason and exits without starting a service. See [Interleaf for macOS](../apps/macos/README.md#what-the-shell-does).
- **Interface.** Clients send requests over HTTP and receive streamed agent output and pushed changes over a WebSocket connection. The desktop client and the mobile clients use the same interface. The protocol package defines every route and event as a JSON Schema with TypeBox, and the service's transport checks each request's parameters and body against its schema once, before any other part sees it. A request without the launch secret, or whose `Host` or `Origin` header names another address, is refused before that check.
- **Conversation events.** Start and reply return the `messageId` of the agent answer. The running state, text deltas, completion, navigation events, and stored answer all use that ID. The reader's message has its own ID. The service sends changes, text deltas, and completion to clients subscribed to the source and replays the current answer's text to new subscribers. Each window generates an opaque client ID, sends it as `X-Interleaf-Client` on start and reply, and supplies it as the `clientId` query parameter on the events socket. The service sends `navigate`, which names its source, and a popover the agent opens during a conversation only to the sending window's live sockets subscribed to that source; when none receives it, the tool reports an error to the model. The launch secret authorizes both the HTTP requests and the WebSocket handshake.
- **Mobile access.** The service accepts connections from other devices only after the reader has switched mobile access on. With mobile access on, the application keeps running in the menu bar or system tray after its window is closed, so that the service stays reachable, and it can be set to start at login. A computer that is asleep is not reachable, and a reader setting controls whether the application keeps the computer awake while mobile access is on.
- **Supervision.** The shell restarts the service if it exits unexpectedly and tells the reader when it cannot be started. To stop the service, the shell asks it to shut down and ends the process if it does not. The service writes a log that contains no credentials, no document text, and no transcripts or recordings of the reader's voice.
- **One writer.** A lock in the library folder prevents two services on the same computer from writing to the same library. Each writer has its own lock file, `locks/<writer>.lock`, which holds the process ID of the service that holds it. A service that finds the lock of a running process refuses to start and reports that process, and the shell tells the reader. A lock whose process no longer exists, left by a service that ended without a clean shutdown, is replaced; services that start together replace it one at a time, through guard files beside the lock, so only one of them starts, and services that end while replacing it, however many, leave nothing that stops the next. The lock of another writer belongs to another computer that synchronizes the folder and is ignored.
- **Credentials.** The shell keeps the model credentials in the platform's secure store and stores one only after the reader has agreed to the [notice about content sent to the provider](interaction-patterns.md#notice-about-content-sent-to-the-model-provider). It hands the service the complete set, with the providers the reader agreed to, as a line on the service's standard input after each start and after every change, and the service takes a credential only for a provider on that list. The service keeps them in memory only, reports to clients only which providers have one, and removes a credential that a provider's error message repeats before the message reaches a client. The service lists the providers it offers in the line that reports its port, so the shell's window for credentials names them.
- **Endpoints.** The shell owns the definitions of OpenAI-compatible endpoints, because an endpoint's base URL decides where the reader's key and text are sent: nothing that reaches the web core or the service's HTTP interface can change one. The notice names the endpoint and its host, and the reader's agreement applies to the origin of the base URL, so a changed origin needs agreement again before the key is used. The shell sends the complete set of definitions in the same line as the credentials; the service checks every field, leaves out an endpoint that breaks its rules and reports it to clients so the reader can correct it, and registers each other endpoint with pi.

## Voice

[Voice interaction](interaction-patterns.md#voice-interaction) adds speech recognition and synthesis around the agent. The agent itself stays a text model: a spoken request reaches it as a transcript, and its answer is synthesized from the text it writes. A speech-to-speech model acting as the agent was rejected, because it would need a tool loop of its own outside the [agent runtime](#agent-runtime) and would leave no text of the request for the conversation record and for the gate.

Speech on the device is a capability of the device, like file selection, so the native shell of each client provides it. On macOS and iOS the shell uses Apple's Speech framework with on-device processing required for recognition, and the system speech synthesizer with the voices installed on the device for synthesis. The web core asks the shell to listen, with the vocabulary of the open document, and receives partial and final transcripts. It asks the shell to speak a sentence in a given voice and receives the position of each spoken word, which it uses to mark the sentence in the view. The speech interfaces of the web platform are not used, because the system web view does not let the product choose the engine, require on-device processing, or supply a vocabulary. The shell contains no reading logic: the web core decides what is spoken and where a transcript goes. A phone recognizes speech on the phone, so on-device recognition adds no round trip to the desktop.

When the reader chooses a speech provider, the shell still captures and plays the audio, and the service makes the call, because the credentials never leave it. A credential for a provider that offers only speech is entered, stored in the platform's secure store, and handed to the service in the same way as a model credential, and it is used for nothing but speech. The web core sends the recorded audio to the service over the WebSocket connection and receives the transcript, and for synthesis it receives the audio to play. The service reaches speech models through a narrow speech interface with one adapter per provider, separate from the agent runtime, because recognition and synthesis are not part of the model loop. The interface has two operations: streaming recognition with a vocabulary, which returns partial and final transcripts, and synthesis of a given text in a given voice, which returns streamed audio that speaks exactly that text. A provider model that cannot meet the second contract, such as a conversational voice model, gets no synthesis adapter. Every call through the interface produces a usage record.

- **Storage.** No recording of the reader's voice is written to disk, by the shell or by the service. A transcript is stored as the text of the reader's message in the conversation records, marked as spoken, and context assembly passes that mark to the agent.
- **The gate.** A transcript is the reader's own message for the policy module of the [gate](#gated-actions), as typed text is. In the continuous listening mode, speech from another source near the microphone, such as a video, therefore becomes a request in the reader's name, including an address the gate would then allow. The transcript in the conversation shows what was heard.
- **Device settings.** The voice switches, the listening mode, the spoken language, the voices, and the choice of engine belong to the device. The shell stores them on that device, outside the library folder.

## Storage

Content is stored as files on the disk of the reader's desktop computer wherever possible: imported sources, patch layers, reading lenses, the reader profile, and the reading history. Mobile devices hold no copy of the library. The product has no synchronization service of its own. A reader with several desktop computers keeps the library folder in a location that a file sync tool or a cloud folder, such as iCloud Drive, OneDrive, or Google Drive, synchronizes.

Two properties follow. In the common case one service writes to the library, so conflicting changes arise only when a reader runs the service on several desktops over a synchronized folder, and the files have to tolerate that case. And because reader memory consists of ordinary files, the reader can inspect and delete it directly. [On-disk format](#on-disk-format) describes the files.

Model credentials are the exception to file storage. They are kept in the secure credential store of the desktop platform and never in the library folder, which may be synchronized to a cloud service. They never leave the desktop: a mobile client holds only the credential it received when it was paired with the service.

### On-disk format

The library is a folder of human-readable files in which no two writers ever change the same file. A writer is one installation of the service on one desktop computer. It creates its ID when it first starts and keeps the ID outside the library folder, so that a copied or restored library does not carry it to another computer.

```
library/
  library.toml                         Format version and library ID
  sources/<source>/
    versions/<version>/
      version.toml                     Title, origin, kind of input, time of import
      document.json                    Block tree
      assets/                          Local copies of images
      original/                        The imported file or the fetched page
    records/<writer>.jsonl             Patch operations, rules and their results, glossary entries, decisions, trust and fiction changes, scans, conversation deletions
    fetched/<writer>/                  Images the writer fetched for agent output
    conversations/<conversation>/<writer>.jsonl
    positions/<writer>.toml            Reading positions of the devices this writer serves
  reader/
    profile/<writer>.jsonl             Profile entries and their removals
    history/<writer>.jsonl             Explained terms, passages asked about, pauses, glosses opened or passed, removals, clearing
  usage/<writer>.jsonl
  locks/<writer>.lock                  The lock of the writer's running service
```

A source version is immutable, so its files are written once and cannot conflict. Everything that changes is a file that belongs to one writer: an append-only log of records, or the small file of reading positions. A file sync tool that carries the folder between two desktop computers therefore never sees two changed versions of one file. Reading lenses get their place in this layout under the same rule when they are built.

- **Order.** Every record carries a timestamp from a hybrid logical clock together with the writer's ID. This gives all records one total order that depends neither on the clocks of two computers agreeing nor on the order in which their logs arrive. The state of a patch, a rule, a profile entry, or a trust level is its latest record in that order. A record read from a log moves the clock forward at most one day past the computer's own clock. A record dated further ahead keeps its place in the order, but records written meanwhile order before it until the computer's clock comes within a day of it.
- **Loading.** The service reads the logs of all writers when it opens a document. Records that arrive through file synchronization while the document is open take effect when it is next opened. An incomplete last line, which appears when a sync tool copies a log during an append or when an append is interrupted, is ignored. Before a writer appends to its own log, it ends such a line, so that the new record stays readable.
- **Changes from two writers.** A transaction is atomic within one writer's log and not across writers. Two desktop computers can therefore produce a combination that neither produced alone, such as an annotation on a transform patch that the other computer deleted. Such a patch is shown as detached, in the same way as a patch on an outdated source version.
- **Patch records.** A transaction becomes one line of the writer's log, so it is atomic within that log. The line holds, for every patch the transaction touched, the patch's resulting state: its complete value, or its removal. The patch layer of a source version is therefore the latest record of each patch across the logs of all writers, without replaying operations.
- **Conversation records.** Each writer keeps a separate log for each conversation. The logs contain the start record with the scope and any patch ID, the reader's text, the agent's Markdown and rendered blocks, message body updates for allowed items, session compaction summaries, and deletion records. The service folds the writers' logs in hybrid clock order, using the latest body update for each message. It reads these records from the files when the source or conversation is opened.
- **Conversation deletion.** A deletion first appends a permanent record of the deleted conversation to the deleting writer's source log. The patch layer leaves out every patch of that conversation, whether the patch arrives before or after the record, and each writer drops that patch's states from its own source log when it next maintains the log. The deletion then replaces the deleting writer's conversation log with a single deletion record. Other writers replace their own logs when they read either record. Each writer decides from its own log on disk whether erasure is complete, so a log that arrives through synchronization after an earlier erasure is erased in turn. Any read that meets either record also cancels the conversation's running and waiting answers, stops further writes and model turns for it, and tells the windows that show the source. The writer whose replacement of its own log leaves only deletion records removes the directory; a writer without a log of the conversation never does. Deleting a source also deletes its conversations.
- **Deletion.** Content that the reader deletes leaves the disk at once. The writer rewrites its own log without the deleted records and replaces the file in one step. A patch that is removed, or whose content is replaced, has its earlier records deleted in this way. For a record in another writer's log, the writer appends a deletion record, and the other writer removes the original the next time it reads that record. For a patch, the record of its removal or of its new content serves as that deletion record.
- **Rule records.** A rule record holds the rule's complete state, and the latest one across the writers' logs applies unless a permanent deletion record of the rule exists. Result, exclusion, glossary, and decision records belong to a rule. The rule's wording is the reader's text, so it leaves the disk as profile entries do: changing the wording, or deleting the rule, rewrites the writer's own log without the rule's earlier records, and a deletion also drops its result, exclusion, glossary, and decision records, in the same atomic replacement that writes the new state or the deletion record. A writer that reads another writer's newer rule record or deletion record rewrites its own log in the same way.
- **Compaction.** A writer also rewrites its own log to drop superseded records, including superseded rule states and rule results.
- **Reader memory.** A profile record holds an entry's complete state, and the latest record of an entry across the writers' logs applies unless a later removal record removes it. A history record is an explained term, a passage asked about, a pause, or a gloss the reader opened or passed; a removal record removes one history record of any writer, and a clearing record removes every history record that precedes it. Each writer keeps its newest 2,000 history records. Removing or editing an entry, removing a history record, and clearing the history rewrite the writer's own log without the records they supersede and write the new record in the same atomic replacement. A writer that reads another writer's removal, clearing, or newer entry rewrites its own log in the same way, so a copy of deleted text in another writer's log leaves when that writer next reads the removal, as for patches; the settings say so when the reader deletes. Removal records hold IDs only. A complete last record whose newline has not arrived is kept by every rewrite and append; only a line that does not parse is dropped. The service reads these logs when it prepares a model call, answers a request for the profile, the history, or the markers, and caches each file by its identity, size, and times. A missing file or folder contributes no records and is created again by the next write, so memory files that the reader deletes outside the application read as an empty memory. A read that finds the effective profile or history changed by another writer's records or by files changed outside the application tells the open windows, which refresh their settings and markers.
- **Settings.** Settings that describe one installation are kept outside the library folder in a TOML file: the budget mode, the checks of the gate, the folders marked as the reader's own writing, and the location of the library. On macOS the installation's data folder is `~/Library/Application Support/Interleaf`, which holds `settings.toml`, which also records the model the reader chose, the writer ID in `writer.toml`, and by default the library itself. Preferences of one device, such as the interface language, the theme, and the text size, belong to the native shell of that device and are kept in its own storage.
- **Pause and gloss receipts.** The installation's `pause-receipts.toml` holds the newest 1,000 pause IDs, and `gloss-receipts.toml` does the same for gloss reports. The service saves the receipt before it writes the history record. A retry with a receipt still applies any observed history removals and clears, then succeeds without adding a record. Clearing the history, removing records, and deleting the synchronized history folder leave the local receipts intact.
- **Versions.** A source version is written into a hidden folder and renamed into place when it is complete, so a version that an interrupted import left behind is never read.
- **Fetched images.** An image fetched for agent output is a file of the writer that fetched it, named by its content, so writers never share one. A figure refers to it as `<writer>/<name>` and names the outside address it came from. Each writer keeps fetched images referenced by patches, open popovers, or stored conversation answers. Cleanup runs when opening a document and after changes that can remove references, such as deleting a conversation or dismissing a popover.
- **Scans.** The outcome of the import scan of a source version is the latest scan record of that version in the logs.
- **Fiction.** Whether a source is fiction is the latest fiction record in its logs, which the reader sets in the library. Without one, the importer's suggestion applies, which `version.toml` holds as `fiction` and which is true for an EPUB file whose subjects name fiction, novels, or stories.
- **Usage.** Every model call appends a record to the writer's usage log: its time, the provider and the model, the operation, the source, the tokens of input, output, cache reads, and cache writes, and the cost from the model catalog's prices. A usage record holds no text that was sent or received.
- **Trust.** The trust level of a source is the latest trust record in its logs, which the reader sets by marking the source. Without one, a source whose file lies in a folder marked as the reader's own writing is trusted, and every other source is untrusted.
- **Reading positions.** The position of a device is stored as an anchor in a source version: the block, a quotation of up to 32 characters that starts at the position, and the text before and after it. Opening the document resolves the anchor again, so the position does not depend on layout or on the text size.
- **Index.** An index for search and fast loading is kept in SQLite outside the library folder. It records how far it has read each log and is rebuilt from the files when it is missing.

The files are made for the reader to read and to delete. Editing them by hand is not supported.

Three alternatives were rejected. One file per patch merges equally well but produces thousands of small files for one book under a standing rewrite rule, which slows both synchronization and loading. One file per document yields conflict copies whenever two desktop computers are used on the same day. A database inside the library folder is prone to corruption when a sync tool copies it while it is open.

## Product forms and platforms

The product addresses individual readers. The order of features is set on the desktop, and the mobile applications offer the same features adapted to touch and small screens. macOS and iOS are the first platforms, Windows and Android follow, and Linux comes last. Dedicated reading devices such as Kindle and Kobo are not supported.

| Form | Role |
| --- | --- |
| Desktop application | Runs the service and a client. It holds the library on disk and imports files from disk and web pages by address. |
| Mobile application | A client of the reader's own desktop service. |
| Browser extension or share action | Sends the page the reader is viewing to the service. |
| Embeddable SDK | Lets a documentation site integrate the agent into its own pages. It is deferred, because content owners are not a target for now. |

Each client is a native shell, written for its platform, that hosts the shared web core in the system web view. No cross-platform shell framework is used. The service sends all model requests, so the credentials never enter a web view, which also renders content from untrusted web pages. The service is a single standalone program written in TypeScript, which every desktop application ships and starts as described under [Running the service](#running-the-service). The macOS application is distributed directly, signed and notarized, and not through the Mac App Store. Its releases are published as GitHub Releases. The shell asks GitHub whether a newer release exists and tells the reader when one does, with a link to the download. The request carries nothing from the library, and the reader can switch the check off. It therefore runs without the App Sandbox, which would complicate reading Markdown files and folders in place and running the bundled Node.js runtime as a child process.

A browser extension that modified a site's DOM in place would conflict with the site's own front-end framework, which may re-render and discard injected nodes. Web pages are therefore always reduced to their main content and shown in the product's own view.
