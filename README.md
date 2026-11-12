# Interleaf

Interleaf is a reading application in which an AI agent talks with a reader about the e-book, web page, or document they are reading, and changes the displayed content directly. The agent inserts explanations next to difficult passages, rewrites paragraphs, collapses sections that do not matter to the reader, and applies reader-specified rules across the whole text. The source text is never modified: every change is a reversible patch on top of it, and the reader can always see who wrote each statement.

The product consists of a desktop application, which holds the library and runs the agent, and mobile applications that connect to it. macOS and iOS are the first platforms.

## Repository contents

The repository holds the design documents. It contains no application code, so it has no setup, format, lint, typecheck, test, or build commands.

| Path | Contents |
| --- | --- |
| [docs/README.md](docs/README.md) | The concept, the design principles, the terms, and the list of design documents in reading order. |
| [package.json](package.json) | The project version and the required Node.js version. |
| [CHANGELOG.md](CHANGELOG.md) | The user-visible changes of each release. |
| [LICENSE](LICENSE) | The full text of the Apache License 2.0. |

## Requirements

The service that runs the agent is a TypeScript program for Node.js 22.19 or newer, and the project uses pnpm as its package manager. `package.json` records both.

## Versioning

The project follows [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html). `package.json` holds the version, and `CHANGELOG.md` follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/).

## License

Interleaf is licensed under the [Apache License 2.0](LICENSE).
