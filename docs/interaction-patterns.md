# Interaction Patterns

This document describes the interaction patterns for Margent: why each is valuable, how the reader operates it, and what can go wrong. It then describes reading lenses, which bundle patterns for reuse, and the rules that all patterns share. [Reading scenarios](scenarios.md) shows how the patterns combine for particular kinds of reading.

A pattern is worth building when modifying the document is clearly better than answering in a chat panel. The [conditions for that](README.md#core-idea) are an answer whose value depends on its position, a change that applies to many places, a result that should persist, and a document that serves as its own evidence. The three patterns that satisfy them most strongly are standing rewrite rules, reorganization around a reading goal, and in-place operations on a selection.

## Patterns

### 1. In-place operations on a selection

The reader selects content and expresses an intent with very little input. The result appears next to the selection. This is expected to be the most frequently used pattern, and it is the entry point to the others.

Selecting a span of text opens a compact bar. The bar contains a default action chosen from the type of selection and two or three further actions matched to it. Selected code offers a line-by-line walkthrough, translation into another language, and failure analysis. A selected paragraph of dense prose offers a paraphrase, background, and a concrete example.

| Selection | Default action |
| --- | --- |
| A word | Its meaning in this context |
| A sentence or paragraph | A paraphrase |
| A formula | The derivation, step by step |
| Code | A line-by-line walkthrough |
| A character's name in fiction | What is known about the character up to the current reading position |

A selection inside a rewritten block works the same way. Its result anchors to the [transform patch](architecture.md#patch-kinds-and-stacking) that produced the rewritten text.

Explaining a selection is common in AI reading tools. This product adds accumulation to it: a term that has been explained carries a light marker when it appears again, and the agent remembers what the reader did not know and adjusts the depth of later explanations.

### 2. Standing rewrite rules

The reader defines a transformation once, and it applies to every matching block. Examples are "show every code example in Rust", "add a gloss the first time a technical term appears", "follow each English paragraph with a Chinese translation", and "replace the project names and configuration values in examples with mine".

One instruction produces hundreds or thousands of modifications, which a chat panel cannot do. This is the pattern that most clearly distinguishes the product.

The first phrasing of an instruction rarely anticipates every case in a long document, so a rule passes through three steps:

1. **Preview on one block.** The reader triggers or refines a rewrite on the paragraph or code listing in view. The agent changes that single block, and the reader inspects its tone, formatting, and accuracy.
2. **Promotion.** When the result is satisfactory, a control on the patched block offers to apply the same transformation to the matching blocks of the chapter or the document. A rule saved in a [reading lens](#reading-lenses) also applies to later documents.
3. **Rule list.** A button in the toolbar of the document view shows how many rules the document has and opens a list of them. Each entry shows the rule's name and the number of blocks it has modified in the current chapter. From the entry, the reader pauses the rule, restricts its scope, or deletes it and reverts all of its patches at once. The list is closed while the reader reads, so promoted rules take no space in the document view.

A reader who already knows which rule they want creates it in the rule list, by choosing one of the kinds available for the document and its scope. Such a rule skips the preview and takes effect at once. Deleting it reverts all of its patches, as for a promoted rule.

A rule is applied lazily. Only the screens ahead of the reading position are processed, and results are cached per block. Two problems need handling:

- **Consistency.** Blocks rewritten independently may translate the same term differently. A glossary and a record of earlier decisions are shared across the whole document.
- **Accuracy.** Errors accumulate over a full-document rewrite, so the original is always [one action away](#inspecting-the-original). Rewritten code is verified in the background by a syntax check, a compiler pass, or a sandbox run. A verified listing displays a check mark. A listing that fails either falls back to the source or shows the diagnostic beside the rewrite. This verification is an advantage of technical documentation as a content type.

#### Fading aids

Permanent glosses and full translation make a difficult text readable at once, but they also let the reader depend on the aid and never learn the source terminology. A rule that adds aids can therefore withdraw them as the reader learns, using the [reading history](architecture.md#context-and-memory):

- On the early occurrences of an unfamiliar term or a dense sentence structure, the agent inserts a brief inline gloss or unpacks the sentence in a margin note.
- As the term recurs and the reader passes it without dwelling on it or opening the note, the gloss shrinks to a faint marker and eventually stops appearing.
- Passages whose vocabulary and structure fall within the reader's demonstrated level stay untouched.

Fading relies on the same reading-behavior signals as [proactive intervention](#7-proactive-intervention).

### 3. Reorganization around a reading goal

The reader arrives with a question, such as "I only need to know how to configure single sign-on" or "does the argument in this article hold up". The agent inserts a short answer at the top of the document, links each claim in the answer to its location in the source, highlights the relevant passages, collapses unrelated sections to a one-line summary each, and suggests a reading order when one helps.

The answer and its evidence share one view, and the reader verifies the answer by reading the highlighted source. The links in the answer behave as [location links](#location-links). The main risk is collapsing content the reader needed. Collapsed sections therefore stay visible as summaries and expand with one action.

### 4. Adjustable level of detail

Each section or paragraph switches between a summary, the original, and an expanded version. The expanded version adds background, examples, and intermediate derivation steps, which suits textbooks and papers. The summary suits long-winded business books and blog posts. The original is always the middle level. The other levels are cached after generation and marked as agent-generated.

Hovering or tapping in the gutter beside a paragraph or a section heading reveals a three-state control: `Summary`, `Original`, `Expanded`. The reader switches states with it, and the block or section updates in place without opening a conversation.

### 5. Conversations anchored to a location

Follow-up questions about a passage stay attached to that passage and are visible when the reader returns to it. The reader's own margin notes and the agent's share the margin and are visually distinct.

A global chat remains for questions that span chapters. Its answers contain [location links](#location-links) to the passages they rely on.

### 6. Static content made interactive

A table becomes sortable or turns into a chart, a formula becomes a plot with sliders, a code example becomes runnable, a process described in prose becomes a diagram, and installation steps become a checklist. The agent supplies a declarative specification for each, and a [fixed component](architecture.md#agent-tools) renders it.

Interactive versions improve the understanding of technical content and demonstrate the product well, but the quality of generated specifications varies widely. The first interactive types to build are therefore a few controlled ones: charts, diagrams, and runnable code.

### 7. Proactive intervention

The agent acts on signals from reading behavior: a long dwell time, repeated re-reading, a selection with no action, and fast skipping. It intervenes at one of two levels: a small marker in the margin, or an explanation generated in advance and shown on a click.

This is the one pattern in which the reader has not addressed the agent, so the agent makes no unprompted change to the text itself. The level follows the reader's [budget mode](#budget-mode). In the high-budget mode the agent goes as far as prepared explanations. In the low-budget mode it places margin markers only by default, and the switches of that mode let the reader add prepared explanations or drop the markers. The reader can also switch proactive intervention off altogether. Misjudged interventions lead readers to switch the feature off, so this pattern follows the earlier ones once they are stable.

### 8. Testing and output

Active recall is one part of this pattern. The agent generates exercises from what the reader has read and from the places where the reader asked for help, and schedules them for spaced repetition. The reader can also restate a passage in their own words, and the agent points out where the restatement departs from the source.

The other part is export. The material accumulated during reading is compiled into a set of notes. The reader's own notes and the agent results the reader has [pinned](architecture.md#provenance) form the main output. Unpinned rewrites are left out unless the reader chooses to include them. Recall gives learning-oriented readers a reason to return, and export gives every reader something to keep after finishing.

### Later patterns

Two further patterns depend on capabilities that the earlier ones do not need.

- **Critical reading** checks a document against outside sources: it verifies citations and figures, flags outdated or disputed claims, and adds opposing views. It depends on web search with reliable citations. Examining an argument using the document alone needs no search and is described under [analytical reading](scenarios.md#analytical-reading-of-papers-rfcs-and-reports).
- **Cross-document connections** point out, for example, that a concept was defined differently in something the reader read earlier. This depends on an accumulated reading history.

## Reading lenses

A reading lens is a reusable combination of standing rewrite rules, a reading goal, and a [reader profile](architecture.md#context-and-memory). Applying a lens to a source produces a tailored view of it without copying or altering the source. A lens holds instructions and no results, so it carries over to any document.

- An **environment lens** adapts a technical guide to the reader's operating system, package manager, runtime version, and directory layout.
- A **role or goal lens** reorganizes a design document around operational risk, security boundaries, or migration steps.
- A **guided study lens** sets rules for a textbook or paper: expand derivations, recall prerequisites, and add glosses calibrated to the learner's background.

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

Typing an instruction interrupts reading. Frequent operations therefore use direct controls: the selection bar of pattern 1, the detail control of pattern 4, the promotion control and the rule list of pattern 2, and the origin badge described below. Text input remains for open-ended questions and for defining new rules, and the reader can also speak them, as [voice interaction](#voice-interaction) describes. Every control has a touch form as well as a pointer form, because iOS is one of the first two platforms.

### Voice interaction

The reader can speak requests to the agent and hear its answers. Voice adds a way to address the agent and to receive its replies, and no operation of its own: everything the reader can say they can also type, and the agent acts on a spoken request with the same tools and the same patches as on a typed one. The document itself is not read aloud.

Voice interaction is off by default. The settings have two switches, one for voice input and one for spoken answers, and the reader turns each on separately. Both switches belong to a device, because the microphone and the speaker do, so a reader can talk to the agent on a phone while the desktop stays silent. The product asks the operating system for access to the microphone and to speech recognition when the reader first switches voice input on, and with both switches off it uses neither. A control in the view and a keyboard shortcut silence spoken answers without opening the settings.

**Voice input.**

- **Listening.** By default the reader holds a key, or the microphone control on a touch screen, while speaking, and releasing it sends the request. A continuous mode keeps listening until the reader switches it off and ends each request at a pause. It suits reading away from the keyboard, but it also picks up speech that is not addressed to the agent, such as a video playing nearby.
- **Where speech goes.** Spoken input is accepted wherever text input is: the global chat, a conversation anchored to a location, the free-text field of the selection bar, and the definition of a new rule. The controls that act without the agent, such as undo, pinning, peek, and switching a patch off, stay direct controls.
- **Pointing.** A spoken request carries the selection and the viewport, as a typed one does. "Explain this" therefore refers to the selection or, without one, to the passage in focus, and the reader can select or tap a passage while speaking.
- **Transcript.** The recognized words appear in the input while the reader speaks, and the request is sent as text when it is complete. The transcript stays in the conversation as the reader's message, where the reader can edit it and send it again. A spoken request that changes the document needs no confirmation, because its result is a reversible patch like any other.
- **Recognition errors.** The recognizer receives the terms of the open document as vocabulary: its glossary, its headings, the names it contains, and the selected text. The agent is told that a message was spoken, so that it reads a word that does not fit the context against the terms of the document, as a misheard name or technical term usually is.
- **Language.** The spoken language is set separately from the interface language. A language that the device cannot recognize on its own is reported in the settings, together with the option of a model provider for it.

**Spoken answers.**

- **Which answers.** The answer to a spoken request is spoken. A setting extends this to typed requests.
- **What is spoken.** Speech accompanies an answer and does not replace it: the result still lands in the document or the chat in its usual [landing form](#landing-form), and the sentence being spoken is marked there. A popover, a margin note, an inserted block, or a chat reply is spoken as its text. A change to many blocks, such as a promoted rule, is spoken as the agent's summary of what it changed and where. Code listings, tables, formulas, and figures are not read aloud; the speech names them and says where they are. A location link is spoken as the name of the section it points to.
- **Who wrote it.** The agent's words are spoken in one voice and quotations from the source in a second, so that a listener who is not looking at the screen can tell the author's words from the agent's. A quotation from the reader's own notes is introduced as theirs.
- **Timing and interruption.** Speech starts with the first complete sentence of a streamed answer. Starting to speak, pressing the key for voice input, or dismissing the result stops it.
- **Voice and speed.** The reader chooses the two voices and the speaking rate in the settings.

**Where speech is processed.** Recognition and synthesis run on the device by default. The reader's voice then never leaves the device, and only the transcript goes to the service and to the model provider, in the same way as a typed request. The reader can choose a speech provider for recognition, for synthesis, or for both. A speech provider is either a model provider whose credential the reader has already added and that offers speech models, or a provider that offers only speech, whose credential the reader adds for speech alone. A provider usually recognizes mixed-language speech and technical vocabulary better than the device and has more natural voices.

- **Recognition** by a provider streams the transcript while the reader speaks and accepts the same vocabulary as on-device recognition. Recordings of the reader's voice then go to that provider through the service.
- **Synthesis** by a provider speaks exactly the text it is given. A spoken answer has to match the written one, and quotations from the source have to keep their own voice, so a model that may reword the text it speaks, such as a conversational voice model, is not offered for synthesis. The text of the answers read aloud then goes to that provider.

Speech that serves a request belongs to that request, so the [budget mode](#budget-mode) does not limit it. The product records the usage of every speech call made to a provider, as it does for model calls.

Before any content goes to a provider for speech, the product shows the notice below and goes ahead only when the reader agrees. For a provider that offers only speech, the notice appears in the window where the reader adds its credential, in place of the [notice for model providers](#notice-about-content-sent-to-the-model-provider), and cancelling stores nothing. For a model provider, it appears the first time the reader chooses that provider for recognition or synthesis, and cancelling leaves speech on the device. The settings show the same text under the privacy heading.

> **What Margent sends to {provider} for speech**
>
> With {provider} chosen for speech, Margent sends it:
>
> - For speech recognition, a recording of what you say while voice input is listening
> - For spoken answers, the text of the answers it reads aloud to you, which can quote the document you are reading
>
> {provider} handles this content under its own terms and privacy policy. Margent does not store the recordings. It stores the text of your requests, as it does for requests you type.
>
> With on-device speech, neither is sent to {provider}. You can switch back to it in the settings at any time.
>
> Buttons: **Cancel** and **Use {provider} for speech**

> **Margent 为语音功能向 {provider} 发送哪些内容**
>
> 选择由 {provider} 处理语音后，Margent 会向它发送：
>
> - 用于语音识别：你在语音输入收听期间说的话的录音
> - 用于朗读回答：朗读给你听的回答文字，其中可能引用你正在阅读的文档
>
> {provider} 按照它自己的服务条款和隐私政策处理这些内容。Margent 不保存录音，只像保存你输入的请求一样保存请求的文字。
>
> 使用设备端语音时，这两项都不会发送给 {provider}。你可以随时在设置中切换回设备端语音。
>
> 按钮：**取消** 和 **由 {provider} 处理语音**

[Voice](architecture.md#voice) in the architecture describes how the shells, the web core, and the service divide this work.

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
