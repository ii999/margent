# Reading Scenarios

A reading scenario is a reading intent together with the kind of content it applies to. This document describes four scenarios and shows how the [interaction patterns](interaction-patterns.md), [reading lenses](interaction-patterns.md#reading-lenses), and [reader memory](architecture.md#context-and-memory) combine in each. The first two are the [priority scenarios](directions.md#priority-scenarios).

| Scenario | The reader's intent | Main patterns |
| --- | --- | --- |
| [Task-driven technical documentation](#task-driven-technical-documentation) | Complete a concrete task in an existing environment | Standing rewrite rules, reorganization around a reading goal |
| [Deep study of books](#deep-study-of-books) | Understand a demanding book over many sessions | In-place operations on a selection, conversations anchored to a location, adjustable level of detail, testing and output |
| [Dynamic scaffolding for cross-language and cross-domain reading](#dynamic-scaffolding-for-cross-language-and-cross-domain-reading) | Read text above the reader's current level and grow into it | Standing rewrite rules with fading aids |
| [Analytical reading of papers, RFCs, and reports](#analytical-reading-of-papers-rfcs-and-reports) | Judge whether the evidence supports the conclusions | Reorganization around a reading goal, conversations anchored to a location |

## Task-driven technical documentation

A reader consulting an API guide, a runbook, or a setup manual wants to complete a concrete task in an existing environment. The documentation is a set of web pages or a Markdown file set, such as the documentation folder of a software project. Generic documentation covers several operating systems, tools, and placeholder parameters, so the reader has to filter out branches and substitute values at every step.

1. **Context binding.** The reader states their environment, such as macOS, pnpm, PostgreSQL 17, and local service names and file paths. It becomes part of the reader profile, and saving it with the rules below gives an environment lens for later documents.
2. **Goal-directed pruning.** [Reorganization around a reading goal](interaction-patterns.md#3-reorganization-around-a-reading-goal) collapses the sections that apply only to other platforms or unrelated deployment modes into one-line summaries and highlights the path that matches the reader's task.
3. **Parameterized examples.** A [standing rewrite rule](interaction-patterns.md#2-standing-rewrite-rules) substitutes the reader's project names, ports, and configuration values into code listings and shell commands. The original generic snippet stays one action away.
4. **Verified rewrites.** When a rule translates a listing into another language or updates it for a newer SDK version, the result is verified in the background before the reader relies on it.

## Deep study of books

A reader works through a demanding book over many sessions. The priority is books in philosophy, economics, politics, and similar fields, and the same patterns serve textbooks and technical monographs.

Such books present recurring obstacles. An author uses terms in a sense of their own that was fixed chapters earlier. An argument runs across many pages, and the reader loses its thread. The author refers to other thinkers, works, events, and debates as if they were known. The prose is dense, and many works are read in translation. A textbook adds a further obstacle of its own, which is a derivation that skips steps.

The wording of the original matters in these fields, so the agent places most of its contribution alongside the text and leaves the author's sentences as they are.

- **Concept lineage within the book.** When a term appears in a later chapter, the agent checks the earlier chapters before giving a general definition. Its margin note links to the block where the author introduced the term, notes where the author's usage differs from the common one, and refers to any earlier passage where the reader paused or asked about the concept.
- **Context from outside the book.** Margin notes identify the people, works, events, and debates the author refers to. This information comes from the agent's knowledge and not from the book, and each note says so, because the reader has to be able to tell the author's claims from the agent's additions.
- **Paraphrase alongside the original.** A dense passage receives a paraphrase in an inserted block beside it. The paraphrase does not replace the passage.
- **The thread of an argument.** At the start of a chapter, the agent states the chapter's argument in a few sentences and links each step to the passage where the author makes it. [Adjustable level of detail](interaction-patterns.md#4-adjustable-level-of-detail) offers the same summary for any section. Margin notes mark unstated premises and the places where a conclusion goes beyond its support, as in [analytical reading](#analytical-reading-of-papers-rfcs-and-reports).
- **Filling gaps step by step.** In a textbook, when a proof or derivation skips intermediate steps, the reader sets the block's level of detail to expanded, and the missing steps appear between the existing paragraphs. Setting the block back to the original removes them.

[Testing and output](interaction-patterns.md#8-testing-and-output) lets the reader restate an argument in their own words and have it checked against the text, and it compiles the notes of a reading into a document. A guided study lens saves the reader's preferences for later books.

Under the [product decisions](directions.md#product-decisions), this scenario covers DRM-free e-books and books published on the web. Classic works in these fields are widely available in both forms, whereas recent titles are mostly DRM-protected.

## Dynamic scaffolding for cross-language and cross-domain reading

A reader takes on a text in a foreign language or an unfamiliar field. Full translation would make it readable at once, but the reader's aim is to become able to read such texts unaided.

A standing rewrite rule adds glosses and sentence breakdowns with [fading aids](interaction-patterns.md#fading-aids) enabled, so the support is strongest at first and is withdrawn as terms become familiar. Rewrites and parallel bilingual blocks are reserved for the paragraphs that exceed the reader's demonstrated level, and everything within that level stays untouched in the source language.

## Analytical reading of papers, RFCs, and reports

A reader evaluating a research paper, an architecture proposal, or an industry report needs to see the structure of the argument and check whether the evidence supports the conclusions.

- **Argument mapping.** [Reorganization around a reading goal](interaction-patterns.md#3-reorganization-around-a-reading-goal) places the document's core claims at the top of the view, highlights the supporting tables, figures, and citations in the body, and collapses boilerplate background sections.
- **Surfacing assumptions.** Margin notes mark unstated premises, limits of scope, and places where a conclusion generalizes beyond the cited evidence. Each note is anchored to the exact sentence in the source.

A role or goal lens applies the same treatment from a fixed viewpoint. PDF and Word files are not supported for now, so this scenario covers documents available as web pages or EPUB, such as RFCs and the web editions of papers.

This scenario uses the document alone. Checking its claims against outside sources is [critical reading](interaction-patterns.md#later-patterns), which depends on web search.
