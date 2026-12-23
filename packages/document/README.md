# @margent/document

The document package holds the block model of a source, the anchors that locate passages in it, the patch layer with its transactions, the composition of the displayed document, the mapping of positions between the displayed document and the source, and the re-anchoring of patches. It performs no I/O and uses no DOM or Node.js API, and no function reads a clock or a random source: callers supply every ID and timestamp. The service and every client therefore run the same code on the same inputs and obtain the same results.

## Interface

Callers hold immutable values and call pure functions. A source version, a patch layer, and a transaction are plain data. `applyTransaction(layer, transaction)` returns either a new layer together with the inverse transaction or a typed rejection, and `compose(source, layer, options)` returns the displayed document.

The alternative was a document object that holds the source and the layer, applies transactions to itself, caches its composition, and emits change events to subscribers. It was rejected for the following reasons:

- The service validates a transaction, persists it, numbers it, and broadcasts it, and each client applies the broadcast transaction to its own copy. With values, all of them apply the same transaction value with the same function, and the layer that results is a value that can be compared, persisted, or discarded. Change notification belongs to the service's documents and the client's connection, which already own numbering and transport; a second event mechanism inside the model would duplicate theirs.
- Undo submits the inverse of a transaction. When `applyTransaction` returns the inverse as a value, a client keeps its undo history as a list of transactions and needs no access to the internals of a document object.
- Peek and comparison show views that differ from the shared layer. A pure `compose` takes local switch overrides as an argument, so these views never touch the layer. A stateful document would need a separate view state or copies of itself.
- The properties the package guarantees, such as "a transaction followed by its inverse restores the layer", are statements about values, so they are checked directly with deep equality on generated inputs.

The cost is that a caller recomposes after each change, which is linear in the size of the source and layer it passes. A caller that needs incremental updates can memoize composition per chapter without changing this interface.

Fallible functions return `Result<T, E>`, which is `{ ok: true, value }` or `{ ok: false, error }` with a discriminated error type, and never throw for invalid input.

## Model

A `SourceVersion` is a list of chapters, and each chapter is a tree of blocks. Every block has an ID that is unique within the version and stays the same for its life; the importer assigns the IDs, and a new version gets new ones.

| Block | Content |
| --- | --- |
| `paragraph` | Inline content. |
| `heading` | Level 1 to 6 and inline content. |
| `codeListing` | Code text and an optional language. |
| `figure` | Path of the local image asset, alt text, and caption as inline content. |
| `table` | Rows of cells holding inline content; the first `headerRows` rows are header rows. |
| `formula` | TeX source of displayed mathematics on a line of its own. |
| `thematicBreak` | Nothing. |
| `readingView` | A validated interactive explanation with a title and any source values needed to display it. A plot can open at the input used in a worked example (`initialX`). Parameter labels can be translated independently of the names used in expressions and code. |
| `list` | Ordered or unordered, an optional start number, and items that hold blocks. |
| `blockQuote` | Blocks. |
| `footnote` | Blocks. Inline content refers to a footnote by its block ID. |
| `callout` | Blocks set off from the text, such as an explanation a patch inserts or an admonition in documentation. |

The first eight are leaf blocks, which hold text. The last four are containers. Inline content consists of `text`, `emphasis`, `strong`, `inlineCode`, `link` (to an outside address, or a location link to a block of the same source), `footnoteReference`, `lineBreak`, and `inlineFormula` (TeX source).

Every node type takes a type parameter for extra fields. Source content adds none, and composed content adds an `origin` to every node, so one family of types describes both.

### Plain-text projection

Every leaf block has a plain-text projection, the text that anchors quote and that all offsets in this package count, in UTF-16 code units as JavaScript strings do.

| Block | Projection |
| --- | --- |
| `paragraph`, `heading` | The projection of its inline content. |
| `codeListing` | The code, unchanged. |
| `figure` | The projection of its caption. The alt text and asset are not part of it. |
| `table` | The projections of the cells of a row joined by a tab, and the rows joined by a line feed. |
| `formula` | The TeX source. |
| `thematicBreak` | The empty string. |
| `readingView` | The title. Local controls and their current values have no effect on text offsets. |

The projection of inline content concatenates its nodes: `text` and `inlineCode` contribute their text, `inlineFormula` its TeX source, `lineBreak` a line feed, a `footnoteReference` nothing, and `emphasis`, `strong`, and `link` the projection of their children. Containers have no projection; anchors and positions always refer to leaf blocks.

## Anchors

An `Anchor` names a leaf block and quotes a fragment of its text after the W3C TextQuoteSelector: `quote`, with optional `prefix` and `suffix` for the text immediately before and after it. Without `transformId` the quotation is taken from the source text of the block, and with it from the text that the named transform patch produces for the block.

`resolveAnchor(source, layer, anchor)` returns the exact range of the quotation or one of these errors:

| Error | Meaning |
| --- | --- |
| `blockNotFound` | The source has no leaf block with the ID. |
| `transformNotFound` | `transformId` names no transform patch on the block. |
| `transformDetached` | The transform exists but is detached, so it has no text. |
| `emptyQuote` | The quotation contains nothing but whitespace. |
| `notFound` | The quotation occurs nowhere in the text. |
| `ambiguous` | The quotation occurs several times and the context singles out none; every candidate is listed with its block, range, and up to 32 characters of text on each side. |

Matching is tolerant, because language models reproduce text inexactly. Text and quotation are compared after normalization: a run of whitespace of any kind (spaces, tabs, line breaks, no-break spaces, and the other Unicode spaces) becomes one space; soft hyphens, zero-width spaces and joiners, word joiners, and byte order marks are ignored; straight, curly, and low single quotation marks and the modifier apostrophe match one another, as do the double quotation marks; and the hyphen-minus, hyphen, non-breaking hyphen, figure dash, en dash, em dash, horizontal bar, and minus sign match one another. Guillemets are not unified. Matching is case-sensitive. Each normalized character keeps the range of original text it came from, so a match maps back to exact offsets, and whitespace at either end of the quotation is ignored, so a resolved range never begins or ends with whitespace.

A quotation that occurs exactly once resolves to that occurrence whatever its prefix and suffix. When it occurs several times, overlapping occurrences included, the prefix must match the end of the text before an occurrence and the suffix the start of the text after it, ignoring whitespace between the context and the quotation; the quotation resolves when exactly one occurrence agrees. The candidates of an `ambiguous` error are the occurrences that agree with the context or, when none does, all occurrences.

`createAnchor(source, layer, selection)` turns a selected range of the source text or of a transform's text into an anchor. It leaves whitespace at either end of the selection out of the quotation, quotes the rest exactly, and adds 32 characters of context on each side, doubling the context until the anchor resolves to the selection alone. The whole text on both sides always singles out the selection, so creation succeeds for every selection that contains a visible character.

## Patches

A patch records its ID, anchor, author (`agent` or `reader`), trigger (`conversation`, `rule` with the rule's ID, `proactive`, or `readerAction`), whether it is pinned, whether it is switched on (`enabled`), and its creation time in milliseconds since the Unix epoch. Its kind and operation are one of the following.

| Kind | Operation | Content |
| --- | --- | --- |
| transform | `rewrite` | Inline content that replaces the quoted passage, producing a derived version of the block. |
| annotation | `highlight` | None. |
| annotation | `marginNote` | Blocks shown in the margin beside the passage. |
| annotation | `insertBlocks` | Callouts, figures, tables, and code listings shown after the anchor's block. |
| annotation | `popover` | Blocks of a popover on the passage that the reader has kept. |

A rewrite replaces the content in the resolved range and keeps the rest of the block's structure. When the range lies inside one `emphasis`, `strong`, or `link` node without covering all of it, the replacement goes inside that node and takes its formatting; otherwise it replaces whole nodes. A footnote reference at either end of the range is kept. A rewrite cannot divide an inline formula, cannot span two cells of a table, and replaces the text of a code listing or formula block only with text and line breaks; a rewrite that breaks one of these rules is detached with the reason `rewriteFailed`.

A `PatchLayer` holds the patches of one source version ordered by creation time and then by ID. The order is canonical, so two layers with the same patches are deeply equal, and it decides the order in which several annotations on one block are displayed. `createLayer` builds a layer from patches in any order, such as patches loaded from storage.

### Stacking

A transform anchored to the text of an earlier transform depends on it, and the transforms on a block form a chain that starts at the source: the first transform quotes the source text, and each later one quotes the text of the one before it. Only one transform may follow each step of the chain; a later transform with the same base is detached with the reason `chainConflict`. An annotation may quote the source text or the text of any transform in the chain.

A block is displayed in the version that the longest switched-on prefix of its chain produces. Every patch of the layer is reported with one of these states:

| State | Meaning |
| --- | --- |
| `active` | A transform whose text is displayed or rewritten further by displayed transforms. |
| `attached` | An annotation displayed at a range of the displayed text of its block. |
| `off` | A patch that is switched off. |
| `inactive` | A transform that is switched on but follows a switched-off transform in its chain. |
| `collapsed` | An annotation that is switched on but not displayed. Either the transform text it quotes is not displayed (`transformOff`), or a displayed transform rewrote the passage it quotes (`rewritten`). It is shown as an indicator in the margin and never attached to text it was not written about. |
| `detached` | A patch whose block, quotation, or dependency does not resolve, with the reason. It stays in the layer. |

An annotation on an earlier version of a block stays attached while the transforms after that version leave its passage alone; its range is shifted to the displayed text.

## Transactions

Every change to a layer is a `Transaction`, a list of operations that `applyTransaction` applies in order, completely or not at all. A rejection names the index of the operation at fault and a typed reason.

| Operation | Purpose |
| --- | --- |
| `add` | Records a new patch: a reader's highlight or note, or an agent result. |
| `remove` | Deletes a patch. Patches anchored to it stay in the layer and become detached, so that the reader's notes on deleted agent text are never lost silently. |
| `replace` | Swaps a patch for a new value with the same ID. It carries a recomputed transform, the re-anchored dependents of a transform, and an edit of a note. |
| `setEnabled` | Switches a patch on or off in the shared layer. |
| `setPinned` | Pins or unpins a patch. |

Switching and pinning are operations of their own so that these frequent reader actions never carry, and so never overwrite, content that another client changed in the meantime. `remove` and `replace` accept an `expected` patch and are rejected with `conflict` when the patch differs from it; `setEnabled` and `setPinned` are rejected with `unchanged` when the patch already has the value. Every inverse that `applyTransaction` returns uses these conditions, so an undo whose patch another client has changed since is rejected rather than reverting that change. Applying a transaction and then its inverse restores the previous layer exactly.

`add` and `replace` also reject a patch whose quotation is empty. The structure of the patches a transaction adds or replaces is checked once, on the layer the whole transaction produces, together with the patches anchored to a replaced patch: a transaction is rejected when such a patch's `transformId` names a patch that is not a transform on the same block, when its dependencies form a cycle, or when it is a second transform on the same step of a chain. A `transformId` that names no patch in the layer is accepted, and the patch is detached until the transform exists, in the same way as after `remove`. Because the checks apply to the result and not to each step, the inverse of an accepted transaction is always accepted on the layer it produced. These checks need only the layer, so a client that holds part of a source applies broadcast transactions with the same function as the service. Whether an anchor resolves against the source is checked with `resolveAnchor` before a transaction is built; composition reports a patch whose anchor stops resolving as detached.

## Composition

`compose(source, layer, options)` returns a `ComposedDocument`:

- `chapters`: the displayed block tree. Every node, down to list items, table cells, and inline nodes, carries an `origin`, which is `{ author: "source" }` or `{ author, patchId }` for content a patch produced. A block displayed in a transformed version names the last displayed transform, and inside it the replaced inline nodes name the transform that wrote them while the rest name the source. Code listings and formula blocks have no inline nodes, so a rewritten one is attributed to its transform as a whole. Blocks that `insertBlocks` patches add follow their block in layer order.
- `decorations`: highlights, margin notes, and popovers with their patch, origin, block, and range in the displayed text.
- `patches`: the state of every patch, in layer order.
- `mappings`: for every leaf block, the length of its source and displayed text and the displayed rewrites, which position mapping and the comparison view use.

`options.enabled` overrides whether patches are switched on, by patch ID, for the local views of peek and comparison. With an empty layer, or with every patch switched off, the composed content equals the source and every node names the source.

A client that holds only some chapters of a source composes them alone; patches on blocks outside them are reported as detached with `blockNotFound`.

## Position mapping

The source is the reference for reading positions. `toSourcePosition(composed, position)` maps a position in the displayed text of a block, or in content a patch added, to a `SourcePosition` (block ID and offset in the source text), and `toDisplayPosition(composed, sourcePosition)` maps back.

- Text outside every displayed rewrite maps to the same character of the source.
- A position inside the replacement of a rewrite maps to the start of the source passage the rewrite replaced. The rewrites of a chain are first merged into edits of the source text that do not overlap, so a later rewrite that takes part of an earlier one's text and part of the source counts as one rewrite of the whole source passage they cover. A source location therefore maps to the view and back to itself whenever it is a location that some displayed position maps to.
- Content that patches add is skipped. A position in inserted blocks maps where the displayed end of the block they follow maps, which is the end of the block's source text unless a rewrite ends the block, and a position in a margin note or popover maps to the start of the passage it annotates.

`anchorPosition(source, sourcePosition)` expresses a source position as an anchor that quotes up to 32 characters starting at the position, or ending at it when only whitespace follows, so that a reading position can be stored and moved to another version; `resolvePosition` returns the position. A position inside whitespace resolves to the start of the next word, or to the end of the last word of the block.

## Re-anchoring

`moveLayer(layer, target)` moves a layer to another source version, whose block IDs differ. Every patch comes back, either re-anchored or detached; a detached patch keeps its former anchor, so the passage it referred to can still be shown. A source anchor is relocated by `relocateAnchor`, which resolves the quotation, in this order, to its only occurrence in the whole version, within the block that has the anchor's block ID when it exists and resolves there, or to the only occurrence in the whole version that agrees with the anchor's context. An anchor on a transform's text follows its transform to the block it moved to and resolves against the transform's text in the new version. A re-anchored patch quotes the matched text exactly, with fresh context. A patch is reported as detached exactly when composing the new version reports it as detached; the reason is the relocation error when the quotation was not found, and otherwise the reason composition gives.

`reanchorDependents(source, layer, transformId)` re-anchors the patches that depend on a transform to its current text after the transform was recomputed, and the dependents of dependent transforms in turn. It returns a transaction of `replace` operations for the anchors that change, which is applied and undone like any other, and the outcome for every dependent.
