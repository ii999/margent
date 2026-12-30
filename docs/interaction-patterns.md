# Interaction Patterns

This document describes the interaction patterns for Margent: why each is valuable, how the reader operates it, and what can go wrong. It then describes reading lenses, which bundle patterns for reuse, and the rules that all patterns share. [Reading scenarios](scenarios.md) shows how the patterns combine for particular kinds of reading.

A pattern is worth building when modifying the document is clearly better than answering in a chat panel. The [conditions for that](README.md#core-idea) are an answer whose value depends on its position, a change that applies to many places, a result that should persist, and a document that serves as its own evidence. The three patterns that satisfy them most strongly are standing rewrite rules, reorganization around a reading goal, and in-place operations on a selection.

## Patterns

### 1. In-place operations on a selection

The reader selects content and expresses an intent with very little input. The result appears next to the selection. This is expected to be the most frequently used pattern, and it is the entry point to the others.

Selecting a span of text opens a compact bar. **Explain** asks the agent to identify the part that needs clarification and present it below the source. **Background** supplies context, **Example** illustrates a point and **Paraphrase** replaces the selected wording with a reversible rewrite. The available actions depend on the selection.

| Selection | Default action |
| --- | --- |
| A word | Its meaning in this context |
| A sentence or paragraph | An explanation in context |
| A table cell | An explanation using the labels and related values in the table |
| A formula | An explanation using the author's notation |
| Code | An explanation of the selected code in its listing |
| A character's name in fiction | What is known about the character up to the current reading position |

A selection inside a rewritten block works the same way. Its result anchors to the [transform patch](architecture.md#patch-kinds-and-stacking) that produced the rewritten text.

Explaining a selection is common in AI reading tools. This product adds accumulation to it: a term that has been explained carries a light marker when it appears again, and the agent remembers what the reader did not know and adjusts the depth of later explanations.

**Trace concept** follows a selected term through the available book in source order, even after the reader moves chapters. The note distinguishes a first discussion from an explicit definition, then links examples, distinctions and qualifications to their passages. In fiction, the reading position limits the search. The note can show where the reader paused or asked a question. A question opens its existing conversation.

**Analyze argument** starts from a selection or from the chapter and section controls in **Reading plan**. A numbered outline links each step to its evidence. The small numbers after a step lead to earlier steps that it uses or answers. An inferred premise or possible gap is labeled as an interpretation. The reader can open the corresponding note beside the evidence and return to the step. On a narrow screen, the step number at the cited sentence opens the note. **Hide** switches off the outline and its notes together.

### 2. Standing rewrite rules

The reader defines a transformation once, and it applies to every matching block. Examples are "show every code example in Rust", "add a gloss the first time a technical term appears", "follow each English paragraph with a Chinese translation", and "replace the project names and configuration values in examples with mine".

One instruction produces hundreds or thousands of modifications, which a chat panel cannot do. This is the pattern that most clearly distinguishes the product.

The first phrasing of an instruction rarely anticipates every case in a long document, so a rule passes through three steps:

1. **Preview on one block.** The reader triggers or refines a rewrite on the paragraph or code listing in view. The agent changes that single block, and the reader inspects its tone, formatting, and accuracy.
2. **Promotion.** When the result is satisfactory, a control on the patched block offers to apply the same transformation to the matching blocks of the chapter or the document. A rule saved in a [reading lens](#reading-lenses) also applies to later documents.
3. **Rule list.** A button in the toolbar of the document view shows how many rules the document has and opens a list of them. Each entry shows the rule's name and the number of blocks it has modified in the current chapter. From the entry, the reader pauses the rule, restricts its scope, or deletes it and reverts all of its patches at once. The list is closed while the reader reads, so promoted rules take no space in the document view.

A reader who already knows which rule they want creates it in the rule list, by choosing one of the kinds available for the document and its scope. Such a rule skips the preview and takes effect at once. Deleting it reverts all of its patches, as for a promoted rule.

A rule is applied lazily. The screens at and ahead of the reading position are processed first, and results are cached per block. In the high-budget mode the rule then continues through the rest of its scope while the document is open. In the low-budget mode it stops at those screens unless the reader switches on application further ahead ([budget mode](#budget-mode)). Two problems need handling:

- **Consistency.** Blocks rewritten independently may translate the same term differently. A glossary and a record of earlier decisions are shared across the whole document.
- **Accuracy.** Errors accumulate over a full-document rewrite, so the original is always [one action away](#inspecting-the-original). Rewritten code is verified in the background by a syntax check, a compiler pass, or a sandbox run. A verified listing displays a check mark. A listing that fails either falls back to the source or shows the diagnostic beside the rewrite. This verification is an advantage of technical documentation as a content type.

#### Fading aids

Permanent glosses and full translation make a difficult text readable at once, but they also let the reader depend on the aid and never learn the source terminology. A rule that adds aids can therefore withdraw them as the reader learns, using the [reading history](architecture.md#context-and-memory):

- On the early occurrences of an unfamiliar term or a dense sentence structure, the agent inserts a brief inline gloss or unpacks the sentence in a margin note.
- As the term recurs and the reader passes it without dwelling on it or opening the note, the gloss shrinks to a faint marker and eventually stops appearing.
- Passages whose vocabulary and structure fall within the reader's demonstrated level stay untouched.

**Reduce hints as terms become familiar** is on by default for glosses. A pass counts when a gloss leaves the screen after at least two seconds in view without being opened. A term passed once or twice gets a small marker that still opens the full explanation. Three passes suppress the hint. Opening an explanation resets the count. A saved gloss reflects this history when the reader reopens the book. Pinned explanations remain visible. Alongside rules offer a separate option to skip passages that the reader can likely follow unaided.

### 3. Reorganization around a reading goal

The reader arrives with a question, such as "I only need to know how to configure single sign-on" or "does the argument in this article hold up". The agent inserts a short answer at the top of the document, links each claim in the answer to its location in the source, highlights the relevant passages, collapses unrelated sections to a one-line summary each, and suggests a reading order when one helps.

The answer and its evidence share one view, and the reader verifies the answer by reading the highlighted source. The links in the answer behave as [location links](#location-links). The main risk is collapsing content the reader needed. Collapsed sections therefore stay visible as summaries and expand with one action.

Open **Reading plan** from the reader tools or **Folio**. For a book with several chapters, choose **This chapter**, **Choose chapters** or **Whole document**. The chapter picker follows the displayed order. Select the endpoints for a continuous range, choose a named group, or check individual titles. The count and checked titles show which chapters will be included. Search narrows the list without changing the selection. **Select matches** and **Clear matches** affect only the titles that match the search. **Selected only** lists your choices, including those outside the search. When you skip chapters, the end of the range reads **Nonconsecutive**.

For a selection of chapters or the whole book, choose **Summarize** to put a single cited overview above the text. **Analyze argument** follows the reasoning across chapters. Both actions keep the original text open and work without a written goal. **Practice what I’ve read** uses only the part of the selection up to the current reading position. In fiction the service also respects the reading limit in the original book.

To plan a route through the chosen material, enter a goal and choose **Organize reading**. Choose **Read first passage** to jump to the first supporting passage, then **Back** to resume the guide. Select a numbered reference to preview the original words without leaving the guide. When a claim spans paragraphs, each paragraph has a separate link. Distinct claims may cite the same passage. Choose **Edit goal** in an empty form to restore the goal, chapter choices, time and reading lens. If someone has deleted the lens, choose a different lens or clear the selection to keep the wording. The form keeps unsent changes while the book is open. After a failed request, **Edit** returns to the form and **Retry** repeats the submitted request. The guide stays in place while you edit. **Close guide** switches off that goal's answer, highlights, folds and moves together. Undo restores the group. A new chapter goal replaces an overlapping goal while leaving independent chapter guides in place.

Set **Reading time** to limit the estimated time for original text. A duration in the goal can prefill this field. The reader can edit or clear it. **Reading route** lists the recommended order, a reason for each stop and any background needed. **Read excerpt** opens the original with the key passage marked. **Read in book** goes to that point in the document, with controls to move between stops or return to the guide. A moved passage shows both the current chapter and its source chapter. Reopening the route in the same tab offers to resume at the last passage you visited, even after a page reload. The remaining time includes that passage. Estimates cover the original text alone. The guide retains references omitted from a short route.

Drag a handle, use its arrow keys or choose the arrows beside a chapter or section. Chapters can include image pages. Sections move with all their subsections. **Move to chapter** places a section at the end of its destination. It can then move among the receiving chapter’s sections. Its original chapter appears under the heading. To return a section, select its original chapter from the same menu. Chapter requests include sections moved into the chapter and omit those moved out. A moved section also has its own controls. Moving a subsection independently changes what its parent covers, even if you put them both in the same chapter. Results for the earlier contents stay in **Patches**. Restoring the same arrangement brings it back if it is still enabled.

**Group chapters** brings the selected chapters together in their current relative order. **Save order** stores the group labels, placements and order under a name. Selecting a saved order applies it in one undoable change. Later edits leave that saved copy intact.

A guide opens at the first selected chapter with text. When you select nonconsecutive chapters, the guide can reorder them only within their existing positions. The other chapters stay in place. When the guide draws on several chapters, the default order follows the first citation of each chapter. You can ask to keep the existing order. **Folded** marks chapters the guide has shortened. Choose **Show original** on a fold to open the complete passage, or choose **Summary** to request a separate summary with citations. **Restore reading order** resets the order and keeps the current levels of detail. These controls work without a model call.

### 4. Adjustable level of detail

Each section or paragraph switches between a summary, the original, and an expanded version. The expanded version adds background, examples, and intermediate derivation steps, which suits textbooks and papers. The summary suits long-winded business books and blog posts. The original is always the middle level. The other levels are cached after generation and marked as agent-generated.

Hover or tap in the margin beside a paragraph or a heading, or open the detail menu on a selection. Choose **Summary**, **Original** or **Expanded**. The same controls in **Reading plan** apply to the active chapter and its sections. Generating a level can take several model calls for a long text. Returning to the original and switching to a cached level are saved with the book. The refresh control requests a new summary or expansion for that unit. Undo restores the previous result. Opening a nested section also opens any enclosing summaries that would hide it. In an earlier edition or offline copy, **Show original** temporarily reveals the source and **Restore saved view** brings the summaries back.

### 5. Conversations anchored to a location

Follow-up questions about a passage stay attached to that passage and are visible when the reader returns to it. The reader's own margin notes and the agent's share the margin and are visually distinct.

A global chat remains for questions that span chapters. Its answers contain [location links](#location-links) to the passages they rely on.

### 6. Static content made interactive

Select a passage, a table value, a formula or part of a code listing. Choose **Explain** to understand how it works, or **Background** where available to learn what it assumes. The model chooses whether an interaction helps and produces the explanation in place. A simple passage may need only a few sentences. See [interactive answers](architecture.md#interactive-answers) for how the application binds a view to the document.

| What you encounter | What a note can offer |
| --- | --- |
| A numerical comparison | A chart whose values lead back to the original table. **Explore chart** below a numeric table also works locally without calling a model. |
| A claim and its limits | A side-by-side comparison with links to the relevant passages. |
| A formula | A graph with parameters the reader can vary, or a derivation using the original notation. |
| Two versions of a function | A line-by-line comparison showing the change that matters. |
| A process with several decisions | A sequence of steps, a checklist or an interactive diagram. Select a node to follow incoming and outgoing connections or inspect its source. |

When a note includes a JavaScript example, read or edit it and choose **Run code**. The example runs locally with the displayed numeric inputs. It can print values and calculate a result. It cannot use the network, file system or reader page. Imports, timers and asynchronous tasks are unavailable. You can stop a running example or restore its initial code. On a phone, run an example while connected to the computer before trying it offline. The phone may need to fetch the runtime again after an update or cache eviction.

When an answer has an invalid quotation or interactive view, Margent first tries to resolve it locally. You may see a progress message while it checks the remaining problems with the selected model. These checks can add up to two model calls and count toward usage. If a check fails, the rest of the answer stays readable. To try again, select the relevant passage and ask for the affected part. An invalid annotation stays out of the document while the assistant corrects it.

A completed view can be used while the answer continues. Changing a slider, answering a quiz and checking an item are local actions. Reopening the book restores the saved content with its initial control values.

### 7. Proactive intervention

The agent acts on signals from reading behavior: a long dwell time, repeated re-reading, a selection with no action, and fast skipping. It intervenes at one of two levels: a small marker in the margin, or an explanation generated in advance and shown on a click.

A suggestion stays in the margin until the reader acts on it. Choose **Explain** on a marker or **Keep explanation** on a prepared answer to add it to the page. A prepared answer that the reader keeps is pinned. Dismiss the suggestion to leave the text untouched.

**Offer reading help** in Settings controls this feature in both [budget modes](#budget-mode). High budget prepares explanations. Low budget shows markers by default and has separate switches for markers and prepared explanations. Both levels can send text and context to the selected provider and incur charges. Leaving the book or disabling suggestions cancels work that is still pending.

### 8. Testing and output

Select a passage and choose **Study selection**. Write a restatement and choose **Check against source**. The reader's wording becomes a margin note and the feedback appears beside it. Both changes can be undone together. If the check fails, choose **Edit** to return to the selected passage and revise your wording. Closing the book discards any unsent text.

**Practice this passage** makes recall questions on a selection. **Practice this chapter** in **Folio › Study** uses material up to the visible reading position, taking account of prior pauses and questions. Each exercise links back to its passage. Reveal the answer and rate your recall. A miss schedules another try in ten minutes. Consecutive successful reviews are spaced one day, three days, then twice the previous interval up to a year. The review schedule lists due questions first.

Open **Folio › Patches › Export notes** to save or copy Markdown grouped by source chapter. The export includes personal notes, highlights and [pinned results](architecture.md#provenance) with their original passages. You can leave out highlights or include unpinned rewrites. Interactive material is represented as text, including diagram relationships and chart values.

### Later patterns

Two further patterns depend on capabilities that the earlier ones do not need.

- **Critical reading** checks a document against outside sources: it verifies citations and figures, flags outdated or disputed claims, and adds opposing views. It depends on web search with reliable citations. Examining an argument using the document alone needs no search and is described under [analytical reading](scenarios.md#analytical-reading-of-papers-rfcs-and-reports).
- **Cross-document connections** point out, for example, that a concept was defined differently in something the reader read earlier. This depends on an accumulated reading history.

## Reading lenses

A reading lens is a reusable combination of standing rewrite rules, a reading goal, and a [reader profile](architecture.md#context-and-memory). Applying a lens to a source produces a tailored view of it without copying or altering the source. A lens holds instructions and no results, so it carries over to any document.

- An **environment lens** adapts a technical guide to the reader's operating system, package manager, runtime version, and directory layout.
- A **role or goal lens** reorganizes a design document around operational risk, security boundaries, or migration steps.
- A **guided study lens** sets rules for a textbook or paper: expand derivations, recall prerequisites, and add glosses calibrated to the learner's background.

In **Reading plan**, write a goal and choose **Save as lens**. Name the lens and choose which profile entries and active rules to carry over. The lens references those entries, so edits take effect the next time it is used and deleted profile text is never copied into a lens. In another book, select the lens, review its instructions, choose the scope and select **Apply lens**. When you apply a lens to a set of chapters or a chapter with transferred sections, its rules follow the passages selected at that time. Rearranging sections later cannot add other passages to those rules. Closing a guide or deleting a lens leaves the applied rules available in **Rules**, where they can be paused or removed.

The patches a lens produces for one document belong to that document's patch layer. [Shared patch layers](architecture.md#shared-patch-layers) explains how an exported layer differs from a lens.

## Shared rules

### Landing form

Modifications range from least to most intrusive:

1. Highlight or marker
2. Temporary popover
3. Margin note
4. Block inserted between paragraphs
5. In-place replacement
6. Structural reorganization

The agent chooses the form that fits the task. An explanation is inserted next to the passage it explains, a simplification replaces the passage in place, and a reading goal reorganizes the document. The more intrusive a form is, the more it relies on the transition and the visible mark described under [Changing content in view](architecture.md#changing-content-in-view) and on the controls for [inspecting the original](#inspecting-the-original). A temporary popover disappears when dismissed unless the reader [pins](architecture.md#provenance) it.

The reader chooses in the appearance settings how inserted blocks and margin notes are drawn. An inserted block has a thin rule beside it, lies on a sheet with a paper surface, or is indented text in the agent's color. A margin note has a thin rule beside it, lies on a card, or is unframed text in the color of its author. The styles differ in how much the added content stands out from the source. All of them keep the typeface and the color that identify the author.

### Direct manipulation

Typing an instruction interrupts reading. Frequent operations therefore use direct controls: the selection bar of pattern 1, the detail control of pattern 4, the promotion control and the rule list of pattern 2, and the origin badge described below. Readers can also type a request or use [live voice](#voice-interaction). Every control has a touch form as well as a pointer form, because iOS is one of the first two platforms.

### Voice interaction

Live voice is a beta feature and may cost more than you expect. The first-use dialog and the voice settings both say so before a call starts. The provider can charge for connected time even while the microphone is muted, and the reading agent's model use can add to the bill.

Choose your voice model and set **Speak replies** in **Settings** under **Models & Credentials** on macOS or **Models & Privacy** elsewhere. The initial choice is GPT-Live 1.2 when OpenAI is configured and Gemini Live 1 when only Google is configured. Margent remembers both preferences across books and restarts on this device. On a phone or tablet, each paired computer has its own preferences.

Show the reading tools and choose **Live voice (Beta)**, or select a passage and choose **Ask about selection by voice**. The first time, check the provider and model, then choose **Start voice** to request microphone access. Once you grant access, either action starts a call directly. A brief message near the bottom of the page shows the connection status. When it says **Live voice is on**, you can speak. The message shrinks into the voice indicator in the lower-right margin. Opening a book or changing a setting leaves the microphone off.

GPT-Live 1.2 lets you speak while listening. Gemini Live 1 uses pauses to take turns and supports interruptions. Both keep listening while the reading agent works. Ask about a passage, follow up on the explanation or ask the agent to mark a sentence. In paginated view you can also ask to turn a page. A small indicator in the lower-right margin shows the current voice state. Its waveform responds to microphone input. A book indicates agent work, a speaker indicates playback, and a crossed-out microphone means input is muted.

Tap the indicator to see the current status and available controls. Tap outside the menu or press Escape to return to reading. The page keeps its place throughout the call. The book's chat holds the reading agent's saved answers.

The menu shows elapsed time and an estimated US dollar total once the first usage update arrives. The estimate includes reported reading costs. Voice ends after two minutes without reader speech or use of the voice controls. Muting the microphone leaves the call open until you end it or a limit applies.

Every 15 minutes or each time the estimated cost reaches another whole US dollar, a brief reminder appears beside the voice indicator. It shows the call duration and the estimated cost so far. Tap the phone icon to hang up immediately. If you keep reading or talking, the reminder disappears after five seconds. Providers may report additional charges later, so check their billing records for the final amount.

Interrupt a reply to stop hearing it. Use **Cancel reading task** to stop outstanding requests. An explicit correction can replace unfinished work. Changes that have already reached the page remain available to undo.

Muting the microphone stops sending device audio for this call. Silencing replies keeps written responses available. Changing **Speak replies** in the indicator menu or in Settings takes effect immediately and carries over to the next call. A new voice model takes effect on the next call. **End voice** releases the microphone and ends the provider session. Leaving the reader or losing the connection also ends the session. If a call stops unexpectedly, select the alert in the margin for the reason and recovery options. Reconnecting never starts recording.

If a credential or reading model becomes unavailable, Margent keeps your choice and explains what needs attention. Choose **Voice settings** to switch models or configure **Model Providers** on your computer. Live voice requires a connected desktop and the current document version. See [Voice](architecture.md#voice) for the audio paths, storage and tool behavior.

### Inspecting the original

A rewritten paragraph shown as a word-by-word diff with strikethroughs and insertions is hard to read continuously. A rewritten paragraph shown alone makes it hard to check whether the agent altered a subtle claim. In-place replacements therefore separate reading from inspection:

- **Reading.** The rewritten block renders as clean prose or code, with a distinct left border and an origin badge that show a patch is active.
- **Peek.** Pressing and holding the origin badge, or holding a keyboard modifier while hovering over the block, cross-fades the block to the exact source text in place. Releasing returns to the rewrite.
- **Comparison.** Clicking the badge switches the block to a side-by-side or stacked comparison that stays until dismissed. The same control switches the patch off.

### Location links

Answers, notes on where a concept was introduced, and global chat replies all point to other places in the document. A link that scrolls the viewport to another chapter makes the reader lose their place, so a location link opens a preview card by default.

When an explanation quotes the author, Margent checks the quoted words against the original passage before displaying the finished answer. Click the quotation to read it in context. An unmatched quotation is marked where it appeared. A reader can then judge whether the passage supports the interpretation. Additional background can appear in a separate callout.

- Clicking the link opens a bordered card directly below the current block. The card renders the target block together with its immediate context. A link in a global chat reply opens its card below that reply, inside the chat panel, so the text the reader left stays as it is.
- An action inside the card jumps the main view to the target. The previous reading position is pushed onto a return stack, and one click brings the reader back.

### Finding a passage

Choose **Edit → Find** or press **⌘F**. From a document, Find searches its original text, the reader's margin notes and pinned agent explanations. From the library, it searches across the current versions of its documents. Results show the matching words in context and identify their source. Choosing an annotation opens its details. After a jump, **Back** restores the previous reading position. Search runs locally and works without a model credential.

### Scrolling and paginated views

The reader chooses between a scrolling view and a paginated view in the appearance settings, which also hold the theme, the accent and agent colors, the typeface, the text size, the line, paragraph, and letter spacing, the page width, the paragraph alignment, the optional page-turn animation for paginated view, and the styles of inserted blocks and margin notes. Switching keeps the passage at the top of the view in place.

Opening a document loads the chapter at the saved reading position first. Nearby chapters load in the background. A jump from the contents, a search result or a passage link can request a distant chapter directly. If that chapter fails to load, the reader can retry it while continuing to read the available text.

Documents open with the reading tools hidden. Tap or click ordinary text to show or hide them. On the desktop, F6 also toggles the tools. Selecting text, opening a link or working with a note keeps its own behavior. The controls float over the page so the text stays in place. Use Control–Command–F on macOS or F11 on Windows to toggle full screen. In browsers with full-screen support, use the toolbar button.

The paginated view starts with a single page. In a wide landscape window, switch on **Two pages** in the appearance settings to read a spread from left to right. Each turn advances past the displayed pages. A chapter may end with just a left page. When a smaller window or a change of orientation leaves too little space, the reader shows one page and keeps the current passage in view. It restores the saved choice when there is room again.

The reader turns pages from the left and right edges of the view, with the controls at its foot, with the arrow keys, with a scroll wheel or trackpad, or by swiping on a touch screen. When a page-turn animation is enabled on macOS, two-finger trackpad swipes follow finger movement continuously with a live preview of the adjacent page and settle into the next page or back to rest on release. A wide single page can show notes in the margin. In a spread or a narrow window, notes open below the passage. A link preview stays within the visible reading area. The page controls show the current page or range and an [estimated total](architecture.md#pagination).

### Detached patches

When a new [source version](architecture.md#patch-layer) is imported, the patches are re-anchored to it by their quoted text, and a patch whose quotation no longer occurs becomes detached. A detached patch has no position in the new version, so it appears neither in the text nor in the margin. The product keeps it and shows it as follows:

- **Notice.** After the update, a notice above the document states how many patches are detached and that the others were re-anchored. The notice can be dismissed.
- **List.** A toolbar button carries the number of detached patches and appears only while there are any. It opens a list in which each entry shows the patch in the typeface and color of its author, together with the passage it quoted.
- **Re-anchoring.** The reader chooses to re-anchor an entry and then selects a passage. While the product waits for that selection, a bar at the top of the view says what to do and offers to cancel, and the selection bar offers only anchoring to the selected passage. The patch then appears at its new anchor like any other.
- **Deletion.** Deleting an entry removes the patch, and a message offers to undo it.

### Blocked actions and flagged passages

An action that the [gate on untrusted content](architecture.md#gated-actions) denies is shown where its result would have appeared. A blocked link to an outside address is a dashed chip with a lock and the words "Outside link · blocked" in place of the link. Opening the chip shows why the link was blocked and the full address, and offers to display the link anyway, after which it appears as an ordinary link. It also leads to the setting that switches the check off for that kind of action. A blocked outside image is shown in the same way in place of the image.

A passage that the [import scan](architecture.md#import-scan) flagged keeps its text and has a tinted background with a warning mark beside it. Opening the mark explains that the passage addresses an AI agent and asks it to act, and that the agent treats it as text to read and does not follow it.

### Notice of a newer release

When the [update check](directions.md#product-decisions) finds a release newer than the running application, the library shows a notice at its top with the new version, the running version, and a link that opens the download page in the browser. The notice can be dismissed. A setting under the heading for updates switches the check off, after which the application makes no request to GitHub.

### Budget mode

The reader chooses between a high-budget mode and a low-budget mode. The mode governs only how much the product spends on model calls that it makes on its own initiative. An operation the reader starts, such as a question, an action on a selection, or a standing rewrite rule applied to the content being read, is never limited by it.

The calls the product makes on its own initiative are the analysis behind [proactive intervention](#7-proactive-intervention), explanations prepared in advance for likely difficulties, the application of rules further ahead than the next screens, and the [scan of imported sources](architecture.md#import-scan). In the high-budget mode the product makes all four. In the low-budget mode each of the four has its own switch in the settings, so the reader decides what that mode does. By default, the low-budget mode keeps only the analysis that places margin markers, and it switches off prepared explanations, the application of rules further ahead, and the scan of imported sources.

### Notice about content sent to the model provider

The library stays on the reader's disk, but the text of a document goes to the model provider that the reader has chosen. The product says so before any content can be sent.

- **When.** The notice appears in the window where the reader adds a credential, the first time a credential is added for a provider. The product makes no model call without a credential, so nothing reaches a provider before the reader has agreed to the notice for it. A provider added later brings the notice again with that provider's name.
- **Agreement.** The credential is stored only when the reader agrees. Cancelling closes the window and stores nothing.
- **Afterwards.** The settings show the same text under a privacy heading, together with the providers the reader has agreed to.

The notice reads as follows in the two interface languages. `{provider}` stands for the name of the provider.

> **What Margent sends to {provider}**
>
> Margent keeps your library on this computer. To answer your questions and to change the text you are reading, it sends content to {provider}, using the credential you enter here.
>
> What is sent:
>
> - The text of the document you are reading, which can be the whole book
> - The passages you select, and the questions and instructions you type or speak
> - The parts of your notes, your reader profile, and your reading history that bear on the answer
>
> {provider} handles this content under its own terms and privacy policy, which apply to your account with it. Margent has no server of its own and receives none of this content.
>
> You are responsible for having the right to use the documents you import in this way.
>
> Buttons: **Cancel** and **Agree and add credential**

> **Margent 会向 {provider} 发送哪些内容**
>
> Margent 把你的书库保存在这台电脑上。为了回答你的问题并修改你正在阅读的文本，它会使用你在这里填写的凭据，把内容发送给 {provider}。
>
> 发送的内容包括：
>
> - 你正在阅读的文档的文本，可能是整本书
> - 你选中的段落，以及你输入或说出的问题和指令
> - 你的笔记、读者档案和阅读历史中与回答有关的部分
>
> {provider} 按照它自己的服务条款和隐私政策处理这些内容，这些条款适用于你在该提供商的账户。Margent 没有自己的服务器，不会收到这些内容。
>
> 你需要自行确保有权以这种方式使用所导入的文档。
>
> 按钮：**取消** 和 **同意并添加凭据**

### Latency class

| Class | Applies to | Approach |
| --- | --- | --- |
| Near-instant | Definitions and short explanations of a selection | Generate in advance for likely difficulties in the content ahead of the reading position. A request that was not predicted is streamed, so its first words appear as soon as the model responds. |
| Ready before the reader arrives | Results of standing rewrite rules | Process the screens ahead of the reading position. |
| A few seconds | Reorganization around a reading goal, interactive content | Show a placeholder and progress first, then stream the content in. |
