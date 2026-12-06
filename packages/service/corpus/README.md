# Import corpus

The corpus holds real documents of every kind of input that the importer reads, together with the block tree each one is expected to import to. `src/import/corpus.test.ts` imports every document listed in `corpus.json` and compares the result with its expected tree, line by line.

## Layout

| Path | Contents |
| --- | --- |
| `corpus.json` | Every document with its name, kind of input, path or address, source, and license. |
| `epub/`, `azw3/`, `mobi/`, `text/`, `markdown/`, `markdown-sets/` | The documents, by kind of input. |
| `<kind folder>/<name>.expected.jsonl` | The expected result: a header with the metadata, trust level, originals, and assets, then one line per warning, then each chapter followed by one line per top-level block. |
| `<kind folder>/<name>.responses/` | The network responses that the import of the document needs: the web pages and every remote image. `responses.json` lists them by address. |
| `licenses/` | The license texts of the sources whose licenses require them. |

The web articles exist only as recorded responses in `web/`, because a web page is imported by its address.

## Sources

The books are public-domain works from [Standard Ebooks](https://standardebooks.org) and [Project Gutenberg](https://www.gutenberg.org). The documentation sets are the documentation folders of mdBook, MkDocs, docsify, Vite, and Prettier at the commits named in `corpus.json`; the Vite set leaves out the blog and the images over 300 KB. The Markdown files are Ethereum Improvement Proposals, a Rust RFC, and the ripgrep user guide. The web articles are two Wikipedia articles, an MDN guide, a Rust blog post, and a Python HOWTO.

Each document remains under its own license, which `corpus.json` names. The Wikipedia articles and the MDN guide are licensed under Creative Commons Attribution-ShareAlike, and their expected trees, which reproduce their text, are under the same licenses.

## Maintenance

The expected trees were reviewed when they were added, and every change to one is reviewed as a change to the importer's behavior.

- `pnpm exec vitest run --project @margent/service src/import/corpus.test.ts` checks the corpus.
- `MARGENT_UPDATE_CORPUS=1` with the same command rewrites the expected trees from the current importer. Review the diff before committing it.
- `MARGENT_RECORD_CORPUS=1` also fetches from the real sites and records their responses, which replaces the recordings and is needed when a document is added that imports anything from the network. Without it, a request for an address that is not recorded fails the test.

A defect found in a real document adds that document, or a reduced form of it, to the corpus, as [Verification](../../../docs/implementation-plan.md#verification) describes.
