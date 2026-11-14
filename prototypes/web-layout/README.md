# Web layout prototypes

This package holds two prototypes that run in a WKWebView on macOS, the engine the Interleaf web core uses there. They answer two questions from milestone M0 of the [implementation plan](../../docs/implementation-plan.md#m0-workspace-and-verification):

1. **Paginator on WebKit.** Can the [paginator](../../docs/architecture.md#pagination) divide a text block at a line boundary by rendering it on both pages and clipping each copy to its own lines, with the line boundaries read from WebKit's layout? Does a selection across a page boundary resolve to one range, and does this hold at large text sizes and on narrow pages? If it does not, the paginated view falls back to CSS multi-column layout.
2. **Pretext measurement error.** How far do [Pretext](https://github.com/chenglou/pretext)'s predicted paragraph heights differ from WebKit's layout for the candidate font families, including Chinese text, when the text is painted with the CSS Pretext assumes?

Both prototypes are a Vite page (`index.html`, `src/`) driven by a Swift harness (`harness/`) that loads the built page into a WKWebView, runs scenarios through `callAsyncJavaScript`, prints JSON, and saves snapshots.

## Building and running

The commands need macOS with Xcode (Swift 6.2 or later) and the workspace dependencies installed. Run them from the repository root.

```sh
pnpm --filter @interleaf/prototype-web-layout build              # Vite build into prototypes/web-layout/dist
pnpm --filter @interleaf/prototype-web-layout harness            # all scenarios
pnpm --filter @interleaf/prototype-web-layout harness paginator  # one group: paginator, selection or measure
```

The `harness` script runs `swift run --package-path harness -c release layout-harness` in `prototypes/web-layout`, so the Swift package builds on first use. The harness accepts `--build DIR` (the Vite output, default `dist`) and `--out DIR` (results, default `out`), both relative to `prototypes/web-layout`. It opens a borderless window on screen for about 15 seconds, prints a summary to standard output, and writes these files to `out/`, which is git-ignored:

| File | Content |
| --- | --- |
| `paginator-<scenario>.json`, `.png` | Page assignment, line geometry, checks and timing for one scenario; a snapshot of all its pages. |
| `selection.json`, `selection-<scenario>-<method>.png` | Every selection case with its probe points, expected and observed ranges; snapshots of the mouse cases. |
| `measurement.json` | Every Pretext comparison, statistics by family, size and control, and a line-by-line diagnosis of each mismatch. |
| `report.json` | The summary the harness prints, when its output is redirected there. |

`pnpm --filter @interleaf/prototype-web-layout dev` serves the page for inspection in a browser, where it shows the sample chapter paginated at 18 px. Results from other engines say nothing about WebKit; the harness is the reference.

The page exposes one entry point, `window.layoutPrototype.call(name, argsJson)`, which runs a named scenario from `src/index.ts` and returns its result as JSON.

## Prototype 1: paginator on WebKit

### How it works

`src/chapter.ts` holds a sample chapter of 13 blocks: a chapter heading, three section headings, English paragraphs, a paragraph with inline code and emphasis, a Chinese paragraph, and a long paragraph of about 280 words. Each block has an id, and a text offset into a block counts characters of the concatenated text of its inline runs.

1. **Galley.** Every block is rendered once into a hidden column of the page's content width (`measureGalley` in `src/paginator.ts`). For each block the paginator reads its height and margins and its lines from `Range.getClientRects()` over each text node (`src/lines.ts`). The rectangles are grouped into lines by vertical position. The cut between two lines is the midpoint between the bottom of one line's rectangles and the top of the next, and the text offset at which each line starts is found by binary search over character rectangles.
2. **Filling pages.** `fillPage` places blocks from an anchor position until the next one no longer fits. A paragraph that does not fit is divided after the largest number of whole lines that fit, keeping at least two lines on each side of the break. A heading is never left as the last block of a page: it moves to the next page with the block that follows it. When an empty page has no compliant break, the page takes what fits and records the reason.
3. **Rendering.** Every fragment is a wrapper (`display: flow-root`) holding a complete copy of its block. A divided fragment's wrapper has the height of its lines and `overflow: clip`, and the block inside is moved up by a negative top margin equal to the cut above its first line. Both copies carry the whole text, so DOM ranges in either copy refer to the same block offsets.
4. **Selection.** `mapSelection` in `src/selection.ts` maps each end of the DOM selection to the fragment that contains it and measures the text offset from the start of that copy. It clamps the offset to the lines that copy shows. The result is `{ blockId, start, end }` when both ends lie in one block, and a pair of block points otherwise.

`checkRenderedPages` then verifies the rendered pages against WebKit's layout of the copies on the pages, not against the galley. Every line of every copy must be either fully inside or fully outside its clip, and each line of each block from the anchor on must be fully visible on exactly one page. Each copy must have as many lines as the galley. No page may be overfull, no divided part may have fewer than two lines, and no page may end with a heading unless the page records a forced break. A line's extent here is the union of its text rectangles, which span the fonts' full ascent and descent.

### Scenarios

Regular pages are 480 × 680 px with 36 px padding; narrow pages are 300 × 520 px with 20 px padding. The text uses `"Iowan Old Style", "PingFang SC"` with `line-height: 1.55` for paragraphs.

| Scenario | Font size | Pages | Divided page breaks | Result |
| --- | --- | --- | --- | --- |
| regular-18px | 18 px | 5 | 4 | all checks pass |
| regular-24px | 24 px | 8 | 6 | all checks pass |
| regular-36px | 36 px | 19 | 15 | all checks pass |
| regular-48px | 48 px | 32 | 25 | all checks pass |
| narrow-18px | 18 px | 9 | 7 | all checks pass |
| narrow-24px | 24 px | 16 | 13 | all checks pass |
| narrow-36px | 36 px | 37 | 32 | all checks pass; page 1 is forced |
| regular-18px-anchor-b07 | 18 px | 3 | 1 | all checks pass; page 1 begins with the Chinese paragraph |
| narrow-36px-anchor-b09 | 36 px | 20 | 19 | all checks pass; page 1 begins with the long paragraph |

No line crosses a clip edge in any scenario, and every line is fully visible on exactly one page. On the forced page, the 57.6 px chapter heading takes six lines, 432 px of the 480 px content box, and leaves no room for two lines of the next paragraph, so the heading stands alone on page 1. Measuring the galley takes 3 to 10 ms per chapter, filling pages under 1 ms, and rendering and checking up to 3 ms.

The snapshots were inspected at full resolution at the page boundaries of the 18 px, 48 px and narrow 36 px scenarios, in English and in Chinese. Each page ends and begins on a whole line with no partial glyphs, the text continues correctly across the turn, and Chinese line-start and line-end rules are kept.

Line geometry. For paragraphs, the smallest gap between the text rectangles of adjacent lines is 3.3 px at 18 px and 8.9 px at 48 px, so a cut always falls in empty space. The cuts match multiples of the line height to within 0.75 px (LayoutUnit rounding), except in the paragraph with inline code. There the Menlo rectangles widen the union of one line, which moves the midpoint cut by up to 5.8 px at 48 px. The cut still lies between the lines, and the block's height is still its line count times its line height, so the code did not grow the line box.

### Selection across a page boundary

The harness selects with synthesized mouse input (mouse-down, 24 drag events, mouse-up, created with `NSEvent.mouseEvent` and sent to the view under the point) and through the DOM API. For each mouse case, the expected range comes from `document.caretPositionFromPoint` at the two probe points.

| Scenario | Boundary | Method | Mapped range | Matches |
| --- | --- | --- | --- | --- |
| regular-18px | b05 divided, pages 1–2 | mouse drag | b05 17–186 | yes |
| regular-18px | b05 divided | DOM range between the same points | b05 17–186 | yes |
| regular-18px | b05 divided | DOM range by offsets in the two copies | b05 84–119 | yes |
| regular-18px | b05 divided | mouse drag ending in the bottom margin of page 1 | b05 17–104 (end clamped) | yes |
| regular-36px | b02 divided, pages 1–2 | mouse drag | b02 56–131 | yes |
| regular-36px | b02 divided | DOM range between the same points | b02 56–131 | yes |
| regular-36px | b02 divided | DOM range by offsets | b02 76–111 | yes |
| regular-36px | b02 divided | mouse drag ending in the bottom margin | b02 56–96 (end clamped) | yes |
| regular-36px | b06 → b07, pages 7–8 | mouse drag | b06:369 → b07:5 | yes |
| regular-36px | b06 → b07 | DOM range between the same points | b06:369 → b07:5 | yes |
| narrow-36px | b02 divided, pages 2–3 | mouse drag | b02 76–122 | yes |
| narrow-36px | b02 divided | DOM range between the same points | b02 76–122 | yes |
| narrow-36px | b02 divided | DOM range by offsets | b02 79–114 | yes |
| narrow-36px | b02 divided | mouse drag ending in the bottom margin | b02 76–93 | yes |
| narrow-36px | b01 → b02, pages 1–2 | mouse drag | b01:29 → b02:6 | yes |
| narrow-36px | b01 → b02 | DOM range between the same points | b01:29 → b02:6 | yes |

All 16 cases resolve to the expected block range, and the snapshots show the highlight on exactly the selected lines of both pages.

### Constraints the prototype established

- **Clip only divided blocks.** Headings use a line height below the font's ascent plus descent, so their glyphs extend past the block's box. Clipping a whole heading to its box cuts into its glyphs, so whole blocks are not clipped.
- **Move the copy with a negative margin, not relative positioning.** With `position: relative; top: -Npx`, WebKit painted a selection fill over the visible lines above the selection start in a copy shifted upward. A negative top margin inside a `display: flow-root` wrapper moves the layout position itself, and the highlight is correct.
- **Use `overflow: clip`.** It clips without creating a scroll container, so neither a selection drag nor a script can scroll a fragment and expose its hidden lines.
- **Clamp selection ends to the copy's visible lines.** A drag that ends below the last line of a page can resolve into the copy's clipped-away text: WebKit did so on regular pages, and resolved to a point on the last visible line on narrow pages. Clamping maps both to what the page shows.
- **`Selection.toString()` includes hidden text.** A selection across a divided block includes the clipped text of both copies (525 characters for a 169-character selection). Copying and sharing must use the mapped block range, and page furniture such as the folio needs `user-select: none` so that it does not join the selection.

The prototype does not cover pagination backward from the anchor, tables, figures, scaling or scrolling an indivisible block taller than a page, or relayout of a block that grows while streaming.

### Verdict

The paginator holds on WebKit. Dividing a block at line boundaries read from WebKit's layout, and clipping each copy to its own lines, leaves no partial line at any page edge from 18 px to 48 px on regular and narrow pages. Selections across a page boundary, inside the two copies of one divided block and between different blocks, resolve to one block range with real mouse input and through the DOM API. The CSS multi-column fallback is not needed.

## Prototype 2: Pretext measurement error

### Method

`src/measurement.ts` measures every paragraph of `src/corpus.ts` with Pretext 1.0.0 and lays out the same text in WebKit. The corpus has five English paragraphs, four Chinese paragraphs, and four mixed paragraphs that contain inline code, two of them mixing Chinese and English. Plain paragraphs go through `prepare` and `layout`. Mixed paragraphs go through `prepareRichInline` and `measureRichInlineStats`, with code runs in Menlo at 0.875 of the body size and `line-height: 1`, as Pretext's README prescribes for inline items.

Each painted paragraph uses the same `font` string as Pretext, a pixel `line-height` of `round(1.6 × size)`, `overflow-wrap: break-word`, `white-space: normal` and `word-break: normal`. Kerning, letter spacing and word spacing stay at their defaults, and `<html lang="en">` is set. Every family list names a font for each script. The Latin families fall back to Songti SC (serif families) or PingFang SC (sans families) for Chinese. The error is the difference between Pretext's height (line count × line height) and the element's laid-out height. Each family is run at sizes 14, 16, 18, 22, 28 and 36 px and widths 200, 280, 360, 480 and 640 px. All seven families are installed on the test machine.

### Results

| Family | Corpora | Cases | Exact line count | Mean error (px) | Max error (px) | Mean error (lines) | Max error (lines) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Iowan Old Style | English, mixed | 270 | 270 | 0 | 0 | 0 | 0 |
| Charter | English, mixed | 270 | 270 | 0 | 0 | 0 | 0 |
| Avenir Next | English, mixed | 270 | 270 | 0 | 0 | 0 | 0 |
| Helvetica Neue | English, mixed | 270 | 270 | 0 | 0 | 0 | 0 |
| Georgia | English, mixed | 270 | 270 | 0 | 0 | 0 | 0 |
| PingFang SC | Chinese, mixed | 240 | 240 | 0.005 | 0.016 | 0 | 0 |
| Songti SC | Chinese, mixed | 240 | 240 | 0 | 0 | 0 | 0 |
| **All** | | **1830** | **1830** | **0.0007** | **0.016** | **0** | **0** |

Pretext predicted WebKit's line count in every case. The only height differences are 1/64 px, one WebKit LayoutUnit, on a few PingFang SC paragraphs. Preparing all 366 paragraph and size combinations took 50 ms and laying out all 1830 cases took 2 ms, against 41 ms for WebKit to lay out the same elements.

### Controls

The same comparison was repeated with one setting changed in the painted text only, to confirm that the method detects differences and to show which departures from Pretext's assumptions cause error.

| Change | Families | Cases | Exact | Mean error (px) | Max error (px) | Max error (lines) | Direction |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `text-wrap: pretty` | Iowan Old Style, PingFang SC | 510 | 408 | 10.5 | 348 | 6 | WebKit lays out more lines in 102 cases |
| `hyphens: auto` | Iowan Old Style | 270 | 217 | 10.7 | 290 | 5 | WebKit lays out fewer lines in 52 cases |
| `overflow-wrap: normal` | Iowan Old Style, PingFang SC | 510 | 490 | 2.8 | 174 | 3 | WebKit lays out fewer lines in 20 cases |
| `text-rendering: optimizeLegibility` | Iowan Old Style, PingFang SC | 510 | 470 | 3.4 | 116 | 2 | WebKit lays out more lines in 40 cases, all PingFang SC Chinese text |
| `system-ui` as the family | system-ui | 390 | 390 | 0 | 0 | 0 | none |
| Fractional widths (200.3, 280.7, 333.33, 479.9 px) | Iowan Old Style, PingFang SC | 408 | 408 | 0 | 0.016 | 0 | none |

### Systematic causes

For every diagnosed mismatch, Pretext's width for its first divergent line equals WebKit's width for the same text. The errors therefore come from line-breaking behavior that Pretext does not model, not from glyph measurement:

- `text-wrap: pretty` moves words down to even out the last lines of a paragraph, which adds lines.
- `hyphens: auto` breaks words such as "coun-ters", which removes lines.
- Without `overflow-wrap: break-word`, a word longer than the line ("Internationalization," at 28 px in 200 px) overflows instead of breaking, which removes lines.
- `text-rendering: optimizeLegibility` makes PingFang SC lines hold one character fewer. English text in Iowan Old Style is unaffected. The diagnosis measures widths without the setting, so the exact cause, presumably font features that change the width of CJK punctuation, is not established.

Within the assumed CSS there was no systematic error for any family, size, width, script, or inline code. `system-ui` also measured exactly in this WKWebView, although Pretext's README warns that it is inaccurate on macOS. The product's typography uses named families regardless.

### Verdict

With the CSS Pretext assumes, its predictions in WebKit on macOS are exact in line count for all seven candidate families, in English, in Chinese, and in mixed text with inline code; the height error is at most 1/64 px. The reader's text CSS must keep `overflow-wrap: break-word` and must not use `text-wrap: pretty`, `hyphens: auto` or `text-rendering: optimizeLegibility` wherever Pretext's predictions are relied on. Each of these produced errors of 2 to 6 lines in the controls.

## Environment of the recorded results

The results above were recorded on 13 November 2026 on macOS 27.2 (build 26B123) on Apple silicon, with WebKit framework version 22625.2.8.11.9, Xcode 27.2 and Swift 6.4.2. The device pixel ratio was 2. The harness window was 1400 × 900 points.

Two harness details affect reproduction. Mouse events go directly to the view under the point, because events routed through `NSWindow.sendEvent` were dropped whenever another application kept the harness window from becoming key. Snapshots of a window that is not key show selections in WebKit's inactive selection colour, which is grey.
