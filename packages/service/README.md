# @interleaf/service

The service is the Node.js program that runs on the reader's desktop computer. It holds the library, imports content, and serves the web core and the service interface to clients. [Service and clients](../../docs/architecture.md#service-and-clients) describes its role, and [Implementation plan](../../docs/implementation-plan.md#service) lists its parts.

## Import

The import module, in `src/import`, converts an input into a source version of the [document model](../document/README.md). It reads files and fetches web pages and images, and writes nothing: storing the result is the task of the library.

### Interface

`importSource(input, options)` is the one entry point.

- `input` is `{ kind: "path", path }` for a file or folder on disk, or `{ kind: "address", url }` for a web page. The kind of input follows from the path: `.epub` is an EPUB file, `.md`, `.markdown`, `.mdown`, and `.mkd` are Markdown files, `.txt` and `.text` are plain text, and a folder is a Markdown file set.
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
| `originals` | The files the content was read from: the EPUB or plain-text file, the Markdown file, the Markdown files of a set together with its index file, or the fetched HTML of a web page. Images are not among them; they are in `assets`. |
| `warnings` | Content the importer could not carry over: an image that could not be fetched or decoded, an image inside a table cell, a link that leads nowhere in the source, embedded media, a malformed XHTML document, an empty chapter, or a file of a set that its index does not list. |

An `ImportError` names its kind and the details needed to act on it, such as the path of a file that is not a supported input, the DRM scheme of a protected EPUB file, or the HTTP status of a failed fetch. `describeImportError` writes it as an English sentence for logs.

### Conversion

Every input except plain text is first brought to one HTML syntax tree, and one converter turns that tree into blocks. Markdown is parsed with the CommonMark parser of the unified project with the GitHub extensions, TeX mathematics, front matter, and container directives; the XHTML documents of an EPUB file are parsed as XML; and a web page is reduced to its main content by Mozilla's Readability, the reader mode of Firefox.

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
- **Markdown file.** One chapter. The title comes from front matter or the first level-1 heading.
- **Markdown file set.** Each file is a chapter. The order comes from the set's index: an mdBook or GitBook `SUMMARY.md`, a docsify `_sidebar.md`, or the `nav` of an MkDocs `mkdocs.yml`. An index entry that names a folder stands for the folder's index page, then the pages that page links to, then the folder's other files. Without an index the order follows the folder structure: each folder's `README.md` or `index.md` first, then its other files, then its subfolders, in natural order. The set's own `README.md` or `index.md` opens the set. Files the index does not list follow the listed ones. A path that begins with `/` refers to the set's folder, or to its `public` or `static` folder.
- **Plain text.** One chapter, divided into paragraphs at blank lines; the lines of a paragraph are joined with a space. The text is decoded as UTF-8 when it is valid UTF-8 and as Windows-1252 otherwise. The title and author come from a Project Gutenberg header when the file has one.
- **Web page.** The page is fetched, decoded with the character set it declares, reduced to its main content, and converted. Its images are fetched at import, so that displaying it later sends no request to the site.

Markdown and plain-text files are only read. Responses are limited to 50 MB, an EPUB file to 2 GB uncompressed, and every request to 60 seconds.

### Corpus

The corpus in `corpus/` is the regression suite of the importer: public-domain books in philosophy, economics, and politics, documentation sets of open-source projects, and saved web articles, at least five of each kind of input. [corpus/README.md](corpus/README.md) describes its sources and how its expected trees are maintained.
