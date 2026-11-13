# Interleaf

Interleaf is a reading application in which an AI agent talks with a reader about the e-book, web page, or document they are reading, and changes the displayed content directly. The agent inserts explanations next to difficult passages, rewrites paragraphs, collapses sections that do not matter to the reader, and applies reader-specified rules across the whole text. The source text is never modified: every change is a reversible patch on top of it, and the reader can always see who wrote each statement.

The product consists of a desktop application, which holds the library and runs the agent, and mobile applications that connect to it. macOS and iOS are the first platforms.

## Repository contents

The repository is a pnpm workspace. [Implementation plan](docs/implementation-plan.md#repository-layout) describes what each package owns.

| Path | Contents |
| --- | --- |
| [docs/](docs/README.md) | The concept, the design principles, the terms, and the design documents in reading order. |
| [packages/document](packages/document) | The document model, anchors, the patch layer, and view composition. It performs no I/O. |
| [packages/protocol](packages/protocol) | The schemas of the service interface. It performs no I/O. |
| [packages/service](packages/service) | The Node.js service that holds the library and runs the agent. |
| [packages/web](packages/web) | The web core that every client hosts. |
| [apps/](apps) | The native shells, built with Xcode. |
| [prototypes/](prototypes) | Programs that test technical questions the design depends on. Each one has a README that states the question and how to run it. |

## Requirements

The service is a TypeScript program for Node.js 22.19 or newer, and the project uses pnpm as its package manager. `package.json` records both. The macOS shell needs Xcode.

## Commands

Run every command from the repository root.

| Purpose | Command |
| --- | --- |
| Setup | `pnpm install` |
| Format | `pnpm format`, or `pnpm format:check` to check without writing |
| Lint | `pnpm lint` |
| Typecheck | `pnpm typecheck` |
| Test | `pnpm test` |
| Build | `pnpm build` |

Prettier formats code and configuration. Markdown files are written by hand and are not formatted by it.

## Versioning

The project follows [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html). `package.json` holds the version, and `CHANGELOG.md` follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/).

## License

Interleaf is licensed under the [Apache License 2.0](LICENSE).
