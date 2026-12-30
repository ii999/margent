# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Search a long chapter list, select or clear just the matches, and review your selected chapters together. Reopen a reading route in the same tab to continue from the last passage you visited.
- Choose individual chapters, a continuous range or a named group for a cited overview, argument analysis, reading route, lens or recall questions. Chapters outside the selection keep their positions.
- Chapter summaries, expansions, guides and argument analysis now follow moved sections. Results that cover different contents stay in Patches and can return with the earlier arrangement.
- Drag chapters and sections, move a section into a different chapter, group chapters and save several reading orders. A refresh control regenerates an individual summary or expansion.
- Set a reading time to get a route with selected passages, estimates, reasons and prerequisites.
- Select a term to trace it through the book and revisit earlier questions. Analyze an argument in a passage, section or chapter, follow the reasoning between steps and inspect each citation in the original.
- When several EPUB chapters share a file, Margent can use the book’s linked contents to separate them. Each chapter can then move with its text, even when the text continues into the next file.
- Use **Reading plan** to reorder chapters and sections, adjust detail or follow a reading goal with links to the source. Save a lens to reuse a goal, selected profile entries and rules across books.
- Choose **Study selection** to check a restatement or practice recall. Rate an answer to schedule its next review. Export notes, highlights and pinned explanations as Markdown from **Patches**.
- An explanation can include an interactive diagram. Select a step to inspect its connections and follow its evidence back to the text.
- **Offer reading help** can show a margin hint or prepare an explanation when reading slows down. You can turn it off in Settings. Glosses can fade as terms become familiar, and alongside rules can limit help to difficult paragraphs.
- Live voice shows the call duration and estimated cost every 15 minutes or each time the estimate reaches another whole US dollar. Tap the phone icon to hang up or keep talking. The reminder disappears after five seconds. Usage history flags calls with incomplete estimates.
- On macOS and Windows, sign in to a subscription in **Settings › Models & Credentials**. The model picker shows the provider and marks subscription access so you can distinguish the same model offered through different accounts or API keys.
- On Windows, open a second window with **Ctrl+N**, browse nested contents, search headings and files, check for source updates, and customize inserted blocks and margin notes in **Appearance**. Windows also checks for new releases when enabled.
- The Windows installer includes local verification for JavaScript and TypeScript listings. Other supported languages use compatible installed tools when available.
- Select text and choose **Explain** to get a note in the document. The agent can choose prose or add a chart linked to original table cells, a passage comparison, a code comparison, an adjustable plot, steps, a quiz or a checklist. You can also explore numeric tables without a model.
- Reading answers can automatically correct mismatched quotations and invalid interactive views. Margent shows progress, limits additional model calls and keeps usable content when a correction fails.
- Edit and run JavaScript examples in an isolated local environment. Only **Run code** starts an example. Changes to its inputs and code stay on the device.
- In paginated view, a note or a rewritten passage that continues on another page fades into the margin with a small chevron.
- Documents open with reading tools hidden. Tap the text to show them, or press F6 on a desktop. In a wide landscape window, choose **Two pages** in the paginated view to read facing pages. Margent keeps your place when you rotate the screen or resize the window.
- **Live voice (Beta)** lets you choose GPT-Live 1.2 or Gemini Live 1 and set spoken replies in **Settings**. Earlier voice choices use the Live model from the same provider. After you grant microphone access, one tap starts the next call. Keep talking while the reading agent works. A small indicator in the page margin opens the voice controls. You can interrupt speech and cancel pending tasks independently. Set up your chosen provider on the computer. It may cost more than you expect, because connected time can incur charges even when muted and the reading agent's model use can add to the bill.
- iOS and Android save books automatically for offline reading, including after restarting the app. The phone syncs your place and restores computer tools when it reconnects. Update the desktop and phone together to enable offline storage.
- The iOS application adapts to iPhone Duo. Its library and reading tools use the space beside or above the page on both displays, and the search field and page controls stay clear of the crease while the display is partly folded.
- On Android, swipe to turn pages, pull down to refresh the library and swipe between Appearance tabs. Update the paired desktop as well as the Android app to use page turns and pull-to-refresh.
- On wide Android screens, tools open beside the library or document. On foldable devices, panels open opposite the reading area. Closing the panel restores both pages when a spread fits.
- On Android and iOS, you can paste a pairing code in Computers without opening the camera.
- Paired mobile devices can find the same computer after it changes Wi-Fi networks. To enable this for an existing pairing, turn on Automatic LAN discovery in Settings › Mobile on the computer.
- Mobile access can use a local connection and an HTTPS domain together. A trusted domain on the local network also works.
- Find searches original passages, reader notes and pinned AI explanations within a document or across the local library.
- Reading answers can cite exact words from the source and identify additional background. Quoted text that fails to match its cited passage is marked in the answer.
- Documents open at the saved chapter while nearby chapters load in the background.
- The project is licensed under the Apache License 2.0.
- The service imports DRM-free EPUB, AZW3, MOBI, and `.azw` files, Markdown files, folders of Markdown files, plain-text files, and web pages by address into source versions with local copies of their images, and refuses DRM-protected e-books.
- The macOS application shows the library, imports files, folders, and web pages, and displays documents in a scrolling view with a table of contents, text sizes, and light, sepia, and dark themes.
- A document opens at the passage that was at the top of the view when it was last read, also after the application quits or the service restarts.
- The reader can mark a source, or a folder in the settings, as their own writing.
- The interface is available in English and Simplified Chinese.
- The view loads nothing from outside the application, and links to outside addresses open in the browser.
- A second Margent on the same library refuses to start and says which process holds it.
- The reader can highlight passages and add margin notes. Every change to a document is kept in a patch layer beside the source and can be undone, switched off, or deleted.
- The agent explains, paraphrases, translates, or gives background, examples, derivations, or walkthroughs for a selection, in a popover or in blocks inserted below it, streaming its answer. A popover can be kept.
- Rewritten blocks carry an origin badge; holding it or the Option key shows the original, and clicking it compares the two.
- When you add a model provider or an OpenAI-compatible endpoint, Margent shows what it sends to the provider before saving the API key.
- The budget mode decides which model calls Margent makes on its own initiative.
- Imported web pages and other untrusted sources are scanned for instructions aimed at the agent, and links and images in agent output about untrusted content pass a gate.
- Conversations about a passage or a document, with links to locations in the library and a return path.
- Reader memory: a profile of what the reader knows and prefers, the reading history, glosses on terms the reader met before, and markers on terms explained earlier.
- Standing rewrite rules for a block, a chapter, or a document are applied ahead of the reader, and rewritten code listings are verified in a sandbox and marked verified, failed, or unverified.
- A paginated view beside the scrolling view.
- A source that changes at its origin gains a new version. Patches and rules move to it, patches that lost their passage are listed for re-anchoring, and earlier versions open read-only.
- Removing a source removes its files and its history from every computer that shares the library.
- The application checks GitHub once a day for a newer release and shows a notice with a link; a setting switches the check off.
- A welcome panel leads a new reader to add a model provider and to import a first document.
- The settings show measurements of reading over a chosen period beside their targets, export them as a file without document text or names, and show the usage of model calls by operation and by document.

### Changed

- Margent starts noticeably faster, because its local service is ready in about a third of the time.
- On macOS, Margent encrypts API keys and the mobile pairing key together on your Mac. The first launch may prompt you to allow access to each existing Keychain item during migration. Afterward, Margent needs access to just one encryption key. Paired phones keep their connection settings.
- Reading notes follow the text column. Select a numbered citation to see the original passage or choose **Show quotations** to read the supporting words inline. Charts, adjustable examples and comparisons adapt to the available space and text size.
- **View selection** highlights the original words beside a reading note, preserving equations and code indentation. Adjustable plots can open at the worked example and show the initial curve as you change parameters.
- Examples with sliders keep the editor under **View code** and flag previous output when inputs change. Results with repeated labels can be compared in columns or read as raw output.
- Automatic reading model selection now prefers Gemini 4 Carbon when Google is configured. GPT-6.2 Sol is the default for OpenAI. Manually selected models still take precedence.
- On iOS 26 and later, Settings groups paired computers, language, library display and reading appearance in a native panel. The panels follow the selected paper theme even when the system uses a different appearance.
- The macOS reader and Settings share paper and text size controls. Press Option–Command–F to search the library.

### Removed

- The Windows quick presets for custom endpoints. Endpoints you already added stay as they are, and you can add any service by its address. If you added DeepSeek with the model `deepseek-chat`, which DeepSeek has discontinued, change it to `deepseek-flash`.
- Z.AI is no longer offered, because its API key access in the embedded pi uses endpoints meant for coding tools. A saved Z.AI key stays on your computer until you remove it in the model provider settings.

### Fixed

- On iOS and Android, chapter summaries, guides, argument analysis, recall questions and other reading requests that take longer than eight seconds no longer fail. They keep running on the computer when the phone loses its connection, and the result appears when it reconnects.
- Revoking a phone now also stops the explanations and conversation answers it asked for. Until now they kept running and could still change the book.
- When no passage contains the words the agent searches for, its search now finds the passages closest to them, so answers in a conversation can cite parts of a book that word an idea differently.
- The check of links and images in answers about untrusted documents now examines the whole of a long address. Until now its end went unchecked.
- The measurements of kept and reused annotations include explanations that you pin and reading help that you keep.
- On a Mac, code listings are verified again after the computer was briefly too busy to start the sandbox. Until now they stayed unverified until Margent restarted.
- One book with damaged or missing files no longer keeps the whole library from opening. The library names the affected book, keeps the others available, and lets you try again or remove it.
- A power failure soon after an import can no longer leave a book in the library with empty files.
- Models of an OpenAI-compatible endpoint have room to think before they answer, so their explanations are no longer cut off. A model you add starts with a maximum output of 16,384 tokens. If answers from an endpoint you added earlier still stop early, raise its maximum output.
- Images in imported documents and in agent answers can no longer make Margent send requests to your computer or local network. Your own writing, and pages of your network that you open by address, still show such images.
- Opening the library and reading stay fast after you have removed many books.
- When a scan for hidden instructions stops partway, the passages it had flagged stay marked. Starting the scan again continues from where it stopped.
- On a Mac with an IPv6 address, phone access no longer starts a system process every two seconds.
- Section summaries and arguments now follow the parent’s remaining text when a subsection moves independently. Restoring a different layout keeps its own cached results.
- If a reading plan or restatement fails, you can edit the draft without retyping it. Editing a guide also restores its reading lens and respects a time limit you cleared.
- Concept traces and arguments about a selection now check for evidence at the selected passage. Long summaries can drop redundant points while keeping the source links.
- Live voice ends after two minutes of inactivity or when the reader loses contact with the computer. Hanging up works during document synchronization. Margent stops the call if the voice model repeats an identical reading request under a new ID without fresh speech.
- In paginated view, a tall chart, comparison or other generated view in a note is no longer cut at the page edge, and the page before it no longer holds a single line.
- In paginated view, comparing a rewritten passage with the original continues across pages between lines. It no longer leaves a nearly empty page or cuts through a line at the page edge.
- A reading note stays in view when its first text arrives at the same time as the saved note. Expanding an example near a page break keeps its controls visible.
- If the model is unavailable when opening a book, **Try again** keeps the original selection and reading action.
- New imports preserve stacked numeric fractions in Wikipedia articles, so a value like 5/6 is displayed as a fraction instead of 56.
- On macOS and iOS, live voice adapts to the current microphone and output device. Switching headsets during a call keeps the conversation open and preserves microphone mute when the new devices are available.
- Returning from a book restores the library filter, search query and scroll position.
- Switching between scrolling and paginated reading updates the text and navigation controls together.
