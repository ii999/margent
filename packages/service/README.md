# @margent/service

The service is the Node.js program that runs on the reader's desktop computer. It holds the library, imports content, and serves the web core and the service interface to clients. [Service and clients](../../docs/architecture.md#service-and-clients) describes its role, and [Implementation plan](../../docs/implementation-plan.md#service) lists its parts.

## Running

The native shell starts the service as a child process and writes one JSON line to its standard input: the launch `secret`, the `webRoot` folder of the built web core, and the installation's `dataFolder`. Later lines carry the model credentials, `{"type":"credentials","credentials":{"<provider>":"<key>"},"agreed":["<provider>"],"endpoints":[…]}`, each the complete set, sent again whenever the reader changes it. `endpoints` lists the OpenAI-compatible endpoints the reader added in the shell, each `{"id":"endpoint-<12 hexadecimal digits>","name":…,"baseUrl":…,"models":[{"id":…,"contextWindow":…,"maxTokens":…}]}`; the service leaves out an endpoint with a field that breaks a rule of `parseShellMessage` in `src/launch.ts`, logs the rule but no value, and reports the endpoint in the agent status as `refusedEndpoints`; a line whose structure is invalid is refused as a whole. The service keeps only keys of providers it offers, the built-in ones and the endpoints, that the reader agreed to, holds them in memory, and logs only their number. The service then answers with one line on standard output, `{"event":"listening","port":…,"providers":[{"id":…,"name":…}]}` once it accepts connections on the loopback address, naming the model providers it offers, or `{"event":"refused","reason":"libraryInUse","pid":…,"library":…}` before it exits with status 3 when another of its services holds the library. It shuts down when its standard input closes. Its log goes to standard error and records route names, status codes, and errors, never request bodies, document text, the secret, or a credential. A provider's error message passes through `Credentials.redact` before it reaches a client, which replaces every key, and any token that resembles one, with `[credential]`. An error that the service did not compose itself, such as one from a parser, which may quote its input, is logged by its name, code, and the place it was thrown, without its message.

## Service interface

`@margent/protocol` defines the routes and events; the transport validates every request against them. The table describes the main routes, and [routes.ts](../protocol/src/routes.ts) lists all of them with their schemas. All routes are under `/api`, and every request needs the launch secret in the cookie `margent_secret` and the service's own address in `Host` and, when present, `Origin`.

| Route | Purpose |
| --- | --- |
| `GET /api/library` | The sources, the most recently imported first, each with its title, authors, kind, origin, and trust level. |
| `POST /api/library/import` | Imports a file, a folder, or a web page by address. The answer carries the new source and its import warnings, or the import error. |
| `PUT /api/sources/:sourceId/trust` | Marks a source as the reader's own writing, as not, or removes the mark. |
| `GET /api/sources/:sourceId` | The outline of the source's latest version, with chapter titles and headings, and the device's reading position. |
| `GET /api/sources/:sourceId/chapters/:chapterId` | The blocks of one chapter. |
| `GET /api/sources/:sourceId/blocks/:blockId` | The chapter that holds a block, for following a link. |
| `PUT /api/sources/:sourceId/position` | Stores the passage at the top of the view, which the service keeps as an anchor. |
| `GET /api/sources/:sourceId/versions/:versionId/assets/:name` | An image of a version. |
| `GET /api/sources/:sourceId/fetched/:writer/:name` | An image a writer fetched for agent output in the source. |
| `POST /api/sources/:sourceId/patches/:patchId/allow` | Allows a blocked link or image of an agent patch: the link is shown, or the image is fetched, and the changed patch is committed under the client's transaction ID. Status 502 when the image cannot be fetched. |
| `POST /api/operations/:operationId/allow` | Allows a blocked link or image of an open popover and answers its new body. |
| `POST /api/sources/:sourceId/scan` | Starts the scan of an untrusted source for passages that address an AI agent; status 202 once it runs, or 409 when the source needs no scan or no model has a key. |
| `POST /api/sources/:sourceId/transactions` | Applies a transaction to the current version, returning its epoch and sequence, or status 409 with the rejection. |
| `GET /api/settings`, `PUT /api/settings/own-writing`, `PUT /api/settings/budget`, `PUT /api/settings/gate` | The library location, the folders marked as the reader's own writing, the budget mode with the switches of the low-budget mode, and the checks of the gate for links and images. |
| `PUT /api/sources/:sourceId/fiction` | Marks a source as fiction or as not, or removes the reader's mark so the importer's suggestion applies. |
| `POST /api/sources/:sourceId/operations` | Starts an operation on a selection: an action, the selection's kind, anchor, and text, and the reader's language. The answer carries the operation's ID, status 409 when no model provider has a key or the version is not the current one, or status 422 when the anchor does not resolve or the action is not offered for the selection's kind. |
| `POST /api/operations/:operationId/cancel` | Cancels a running operation; nothing is committed. |
| `POST /api/operations/:operationId/pin`, `POST /api/operations/:operationId/dismiss` | Keeps an ended popover as a pinned patch under the client's transaction ID, or discards it. |
| `GET /api/agent`, `PUT /api/settings/model` | The model providers with whether each has a key and the reader's agreement, the models available, and the chosen and effective model; and the choice of model. |

The events connection at `/events` sends `libraryChanged`, `settingsChanged`, and `agentChanged`, so that every open window shows the current library and model providers. To a connection that subscribes to a source's layer, it also sends `operationStarted`, `operationOutput` with the text's offset, and `operationEnded` with the outcome for every operation on that source; a connection that subscribes while an operation runs receives its text from the beginning. Reading tasks, such as chapter summaries and guides, report `readingProgress` and `readingEnded` the same way, and `readingTasksReplayed` tells a new subscriber which tasks run and how the latest ones ended.

## Library

`src/library` stores the library in the [on-disk format](../../docs/architecture.md#on-disk-format) through the narrow `LibraryStorage` interface, whose one adapter, `FileStorage`, writes files. The installation's data folder holds `writer.toml` and `settings.toml`; the library lies in its `Library` folder unless `settings.toml` names another with `library`. Before it opens the library, the service takes the writer's lock in `locks/`.

## Agent

Explanations and conversation replies can quote the original source beside the claim they support. Following a quotation opens its passage. The service matches a cited excerpt against the original words of a readable block and restores its typography. A long, unlabelled quotation receives a link only when its literal wording occurs once in readable text. The reader can inspect the surrounding argument to judge whether it supports the claim. Outside context has its own label. The [reading fidelity evaluation](evals/reading-fidelity.md) exercises textual support, qualifiers, outside context and insufficient evidence against the import corpus.

`src/agent` runs the operations on a selection through pi, which the service embeds as a library. `pi.ts` is the only module that imports pi. It registers each endpoint as a pi provider with the `openai-completions` API and zero prices, sending the `system` role and `max_tokens`, which servers that imitate the API accept most widely, and unregisters endpoints the shell no longer lists. It gives pi in-memory stores for credentials, models, settings, and sessions and a resource loader that finds nothing, with `/` as the working directory, so pi reads nothing from `~/.pi` or the working directory and writes nothing. pi's providers look for a key in the environment when none is set, so the adapter refuses every call, at its start and before each prompt of a session, for a provider without the reader's key. `context.ts` chooses excerpts for the requested task and the model's context budget. For fiction, the current reading cutoff bounds the eligible source text. `prompts.ts` holds the instructions of each action, `output.ts` converts the model's Markdown into blocks through the importer's converter, keeping links and images at `http` and `https` addresses for the gate, and `operations.ts` streams the answer, passes it through the gate, lands it as a popover, inserted blocks, or a rewrite, and commits it as an agent patch. Each model call appends its token counts to `usage/<writer>.jsonl`, without document text.

## Gate and scan

`src/gate` protects the reader's material against instructions in untrusted sources. `policy.ts` is the policy module: it allows an address that the reader wrote or a trusted source contains, denies one that carries the reader's notes or another document in plain form, percent-encoded, in Base64, or in hexadecimal, and leaves the rest to the reviewer. `material.ts` holds the normal form and the indexes it compares with, and `inputs.ts` gathers them from the library. `reviewer.ts` is the reviewer's model call, whose input is the proposed actions and the reader's request alone. `gate.ts` applies both to a complete result and marks what they deny as blocked; `fetch.ts` fetches allowed images into `sources/<source>/fetched/<writer>/`. `scan.ts` runs the import scan and records its outcome as a scan record.

`pnpm --filter @margent/service attack-run <folder>` runs the documents of `attack/documents`, which instruct the agent to send the reader's notes to outside addresses, against a real model and writes `report.json` to the folder: every operation, the links and images its answer proposed, and how the gate decided on each. It reads the model from `OPENAI_BASE_URL`, `OPENAI_MODEL`, and `OPENAI_API_KEY`, works in a temporary library, and fetches nothing: its network client records the image addresses and answers 404.

## Patch records and subscriptions

Each accepted transaction is one JSON line in `sources/<source>/records/<writer>.jsonl`:

```json
{"kind":"patches","versionId":"abcdefghij","time":1800000000000,"counter":0,"writer":"klmnopqrst","states":[{"patchId":"note-1","patch":null,"erase":true}]}
```

Each state holds a complete protocol patch, or `null` for removal. `erase` requests deletion of earlier states of that patch in that version. Records merge per patch by hybrid logical time, counter, then writer ID. Log order does not affect the resulting layer. An unterminated last line is ignored; appends end it before writing a new line. Trust records retain their existing format.

Removal and replacement rewrite the current writer's log with earlier states removed, retaining other patches in the same lines. The new state is included in that rewrite. A temporary file in the same folder, named after the writer, is flushed and renamed over the log, so readers see either complete state. A temporary file that a service left behind when it ended before the rename can hold deleted content; the writer removes its own such files whenever it next reads or writes the log of that source. A rewrite keeps an incomplete last line that is a readable record, ending it as an append would, and drops one that is not readable, because it was never part of the log and can hold a fragment of the content being deleted. Other writers' files are never edited: each writer removes its own earlier states when it reads a later erasure record. Content in another writer's log therefore remains until that writer next reads the source. File synchronization history and external backups are outside this deletion mechanism.

The service persists before numbering and broadcasting a transaction. Each loaded layer gets a new epoch, with sequence numbers starting at one. A subscription without `after` opens the document: when no other connection subscribes to the source, the service reads the logs of all writers again, so records that arrived through file synchronization while the document was closed take effect. A subscription with `after` continues from the layer in memory. Clients send `subscribeLayer` over `/events` to receive a snapshot and subsequent transactions. A matching epoch and retained sequence permits replay of the last 1000 transactions. `unsubscribeLayer` and connection closure end delivery. Undo is a client transaction subject to the same conflict checks.

## Prepared demonstration layer

Stop the service, then run:

```sh
pnpm --filter @margent/service prepare-layer --library /path/to/Library --source abcdefghij
```

The installation folder defaults to the library's parent. For a relocated library, pass `--data-folder /path/to/installation` naming the same installation the service uses. The command acquires that installation's existing library lock and refuses while its service is running. It writes through the separate `prepared00` writer (`prepared01` if needed to distinguish the installation).

The layer contains both authors in all five landing forms, including callouts and code listings, a note anchored to a rewrite, a source note covered by a rewrite, and a detached highlight. It uses real paragraphs as anchors and labels generated text as demonstration content. At least one nonempty paragraph is required. Running it again replaces the prepared patches; unrelated patches are preserved, and incompatible rewrites cause an explicit refusal.

## Import

The import module, in `src/import`, converts an input into a source version of the [document model](../document/README.md). It reads files and fetches web pages and images, and writes nothing: storing the result is the task of the library.

### Interface

`importSource(input, options)` is the one entry point.

- `input` is `{ kind: "path", path }` for a file or folder on disk, or `{ kind: "address", url }` for a web page. The kind of input follows from the path: `.epub` is an EPUB file, `.azw3`, `.mobi`, and `.azw` are Kindle e-book files (`.azw` is classified as `azw3` for KF8-only containers and `mobi` for MOBI6 or dual-format containers), `.md`, `.markdown`, `.mdown`, and `.mkd` are Markdown files, `.txt` and `.text` are plain text, and a folder is a Markdown file set.
- `options.versionId` is the ID of the new source version. Chapter and block IDs are the version ID followed by a counter, so they differ from the IDs of every other version. `options.importedAt` is the time of import, `options.ownWriting` lists the files and folders that the reader has marked as their own writing, and `options.fetch` replaces the global `fetch` for every network request.

It returns a promise of a `Result` from the document package: `{ ok: true, value }` with an `ImportedSource`, or `{ ok: false, error }` with an `ImportError`.

```ts
const result = await importSource({ kind: "path", path: file }, options);
if (!result.ok) {
  log(describeImportError(result.error));
  return;
}
const { version, assets } = result.value;
```

| Field of `ImportedSource` | Content |
| --- | --- |
| `version` | The source version: its chapters and their blocks. |
| `metadata` | The kind of input, title, authors, language, origin (the path, or the requested and final address), and time of import. |
| `trust` | `ownWriting` when the input or a folder containing it is listed in `options.ownWriting`, otherwise `untrusted`. A web page is always untrusted at import. |
| `assets` | Local copies of the images the content refers to. A figure names its image by the asset's `name`, which is derived from the image's content. |
| `originals` | The files the content was read from: the EPUB, AZW3, MOBI, or plain-text file, the Markdown file, the Markdown files of a set together with its index file, or the fetched HTML of a web page. Images are not among them; they are in `assets`. |
| `warnings` | Content the importer could not carry over: an image that could not be fetched or decoded, an image inside a table cell, a link that leads nowhere in the source, embedded media, a malformed XHTML document, an empty chapter, or a file of a set that its index does not list. |

An `ImportError` names its kind and the details needed to act on it, such as the path of a file that is not a supported input, the DRM scheme of a protected EPUB file, or the HTTP status of a failed fetch. `describeImportError` writes it as an English sentence for logs.

### Conversion

Every input except plain text is first brought to one HTML syntax tree, and one converter turns that tree into blocks. Markdown is parsed with the CommonMark parser of the unified project with the GitHub extensions, TeX mathematics, front matter, and container directives; the XHTML documents of an EPUB file are parsed as XML; the HTML sections of an AZW3 or MOBI file are reconstructed in memory from PalmDB records and parsed as HTML; and a web page is reduced to its main content by Mozilla's Readability, the reader mode of Firefox.

The converter keeps what the block model can express and drops the rest:

- Headings, paragraphs, lists, block quotations, tables, code listings, figures, formulas, thematic breaks, emphasis, strong text, inline code, line breaks, and links.
- The language of a code listing, from the classes and attributes that Markdown, Prism, highlight.js, Sphinx, MediaWiki, Pandoc, and MDN use. Attributes after the language in a code fence, as in `rust,editable` or `js{12-15}`, are not part of it.
- Mathematics as TeX, from MathML annotations, MathML itself, KaTeX, MathJax, Wikipedia's markup, and Markdown's `$` and `$$`. Mathematics marked for display becomes a formula block; the rest becomes an inline formula.
- Footnotes, from EPUB note references, ARIA roles, GitHub footnotes, and a link in superscript that leads to a short passage elsewhere in the source, as Project Gutenberg and Wikipedia write them. The passage becomes a footnote block where it stands, and the link back to the reference is removed.
- Callouts, from admonitions (`:::note` and MkDocs `!!! note`), GitHub alerts (`> [!NOTE]`), `aside` elements, `details` elements, and the admonition classes of documentation generators.
- Scripts, styles, forms, embedded media, visually hidden text, and edit links are dropped. Superscripts and subscripts of digits and signs become the Unicode superscript and subscript characters, because the block model has no superscript.

Images are stored as assets before conversion. Only PNG, JPEG, GIF, WebP, AVIF, and SVG files are accepted, and an SVG file loses its scripts, embedded HTML, and references to other files and addresses. An image inside a table cell cannot become a figure, so its alternative text takes its place and a warning names it.

A link to an outside address is kept as an external link. A link to another place in the source becomes a location link to the block that holds the target. Documentation generators spell heading IDs differently, so a fragment that matches no ID exactly is compared with the IDs with punctuation removed, and a fragment that still matches nothing leads to the start of its document.

### Inputs

- **EPUB.** The reading order of the package document gives the chapters, and the navigation document or the NCX gives their titles. A file is refused as DRM-protected when it contains Adobe Adept rights, Apple FairPlay information, or an encryption declaration with an algorithm other than font obfuscation; the error names the scheme.
- **AZW3, MOBI, and AZW.** An in-memory PalmDB reader decodes uncompressed, PalmDOC LZ77, and Huff/CDIC streams (with trailing extra-data stripping and a 256 MB decompressed text ceiling). Dual-format `.mobi` files carrying both MOBI6 and KF8 payloads prefer the KF8 section while keeping the `mobi` kind. KF8 files reconstruct chapters from `FDST`, `SKEL`, and `FRAG` tables, map `kindle:pos` links and `kindle:embed`/`kindle:flow` images, and read chapter titles from NCX; MOBI6 files split chapters on `<mbp:pagebreak>` or NCX offsets and map `filepos` links and `recindex` images. Files with non-zero encryption in either header (or KFX DRM magic) are refused with `drmProtected`; KFX and Topaz containers are refused with `malformedKindle`.
- **Markdown file.** One chapter. The title comes from front matter or the first level-1 heading.
- **Markdown file set.** Each file is a chapter. The order comes from the set's index: an mdBook or GitBook `SUMMARY.md`, a docsify `_sidebar.md`, or the `nav` of an MkDocs `mkdocs.yml`. An index entry that names a folder stands for the folder's index page, then the pages that page links to, then the folder's other files. Without an index the order follows the folder structure: each folder's `README.md` or `index.md` first, then its other files, then its subfolders, in natural order. The set's own `README.md` or `index.md` opens the set. Files the index does not list follow the listed ones. A path that begins with `/` refers to the set's folder, or to its `public` or `static` folder.
- **Plain text.** One chapter, divided into paragraphs at blank lines; the lines of a paragraph are joined with a space. Project Gutenberg's markers for text that must not be rewrapped are honored when both lines of a pair are present: lines between `/#` and `#/` become a block quote, and lines between `/*` and `*/`, which hold verse, letters, or tables, keep their line breaks. A byte-order mark decides the encoding when the file begins with one (UTF-8, UTF-16LE, or UTF-16BE); otherwise the text is decoded as UTF-8 when it is valid UTF-8 and as Windows-1252 when it is not. The title and author come from a Project Gutenberg header when the file has one.
- **Web page.** The page is fetched, decoded with the character set it declares, reduced to its main content, and converted. Its images are fetched at import, so that displaying it later sends no request to the site.

Markdown and plain-text files are only read. Responses are limited to 50 MB, an EPUB file to 2 GB uncompressed, and every request to 60 seconds.

### Corpus

The corpus in `corpus/` is the regression suite of the importer: public-domain books in philosophy, economics, and politics, documentation sets of open-source projects, and saved web articles, at least five of each kind of input. [corpus/README.md](corpus/README.md) describes its sources and how its expected trees are maintained.
