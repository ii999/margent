# Content Formats and Rendering

Interleaf depends on being able to change content while it is displayed. This document describes which e-book formats allow that, how those formats are rendered, the problems that render-time changes cause, and where text measurement outside the DOM can reduce their cost.

## Formats built on web technology

Blog posts and online documentation are web pages, and the mainstream reflowable e-book formats also store their content as HTML and CSS.

- **EPUB** is a ZIP archive of XHTML, CSS, images, and fonts, with metadata files that describe the table of contents and the reading order. EPUB 3 builds on HTML5 and CSS and may include SVG, MathML, and JavaScript.
- **AZW3 (KF8)**, the Kindle format, stores a subset of HTML5 and CSS3 in an Amazon container. The older MOBI format uses a much older HTML dialect.
- **Kobo kepub** and **Apple .ibooks** are EPUB with proprietary extensions.

Markdown converts directly to HTML, so Markdown files fit the same pipeline. DRM-free MOBI and AZW3 files can be parsed in JavaScript without native code. The [foliate-js](https://github.com/johnfactotum/foliate-js) library, for example, reads EPUB, MOBI, KF8 (AZW3), and FB2, although its README describes its interface as unstable.

## Formats outside the web stack

- **Fixed-layout formats** such as PDF, DjVu, XPS, and the comic archives CBZ and CBR define the appearance of every page in advance. Content cannot reflow, so inserting text is impractical.
- **KFX**, the newer Kindle format, is a binary format based on Amazon Ion. Its content is preprocessed for Amazon's typesetting engine and is no longer HTML.
- **FB2** is semantic XML without style information. The reader application decides the appearance.
- **Plain text** carries no markup, and the reader application typesets it.

## Rendering engines

A web-based content format does not imply a browser engine. Reader applications fall into two groups.

Some render each chapter as a web page in a browser engine and add pagination on top. Apple Books uses WebKit, and the calibre viewer uses Qt WebEngine. Readium-based readers such as Thorium run in a browser engine, as does the epub.js library.

Others use a dedicated typesetting engine that implements a subset of HTML and CSS. Examples are Adobe RMSDK, which many e-ink devices use for EPUB, crengine in KOReader, the EPUB layout in MuPDF, and Amazon's own engine on Kindle devices.

Dedicated engines exist mainly because of pagination and performance. Browsers are designed for continuous scrolling, and pagination in a web view usually relies on CSS multi-column layout, which makes widow and orphan control, images that cross pages, and page numbering awkward. E-ink devices also have limited processing power. Each engine supports a different range of CSS, which is why the same EPUB looks different across readers.

## Changing content at render time

In a browser engine, a loaded chapter is a DOM tree. Inserting text and images, replacing words, and changing styles work as they do on any web page, and the engine reflows and repaginates automatically.

### Who makes the change

The reader application can change content freely when it is under the developer's control. Existing products do this widely: Kindle Word Wise inserts short definitions above difficult words and increases line spacing to fit them, bilingual reading tools insert a translation after each paragraph, Kobo wraps each sentence in a span to track the reading position, and Readium injects its own CSS and scripts into every chapter.

A book can also change itself, because EPUB 3 permits JavaScript. This path is unreliable. Script support is optional in the specification, many readers disable scripts or block network access, and the reflowable Kindle format does not support scripts.

### Where the change is made

1. **Rewriting the source before it loads.** The XHTML is transformed before it reaches the rendering engine, for example by intercepting resource requests and returning modified HTML. This needs no scripting and also works with dedicated engines that cannot run scripts. It suits static changes to a whole chapter.
2. **Manipulating the DOM after it loads.** An injected script adds, removes, and changes nodes at any time. This suits changes triggered by interaction.
3. **Overlays that leave the DOM unchanged.** User style sheets change fonts and spacing, the CSS Custom Highlight API draws highlights, `::before` and `::after` pseudo-elements insert text, and absolutely positioned layers show floating content. These have the fewest side effects.

### Problems to handle

- **Reading position drift.** Inserted content changes the page count and the start and end of every page. A reading position must be anchored to the content and resolved to a page again after each reflow. Existing readers use EPUB CFI or a node and character offset for this. Interleaf uses the [anchors of its document model](architecture.md#anchoring).
- **Anchors broken by injected content.** CFI values and annotation positions are computed against the original DOM. Injected nodes change node indices and text offsets. Injected nodes are therefore marked and skipped during position calculation, and the original document remains the reference. Replacing source text also requires a mapping from the original text to the new text.
- **Reflow cost.** A DOM change in a long chapter can reflow the whole chapter, which is noticeable on e-ink devices. Changes are batched and, where possible, applied before the chapter is shown.
- **Whole-book page numbers.** Each chapter is a separate document, usually rendered in its own iframe. Dynamic content makes the total page count change at any time. The page number is either treated as an estimate or replaced by a percentage or another layout-independent unit.

## Text measurement without the DOM

[Pretext](https://github.com/chenglou/pretext) is a JavaScript library that measures and lays out multi-line text without the DOM. It measures text segments once with the browser's canvas font engine and caches the widths. Computing the line count and height for a given width is then arithmetic and triggers no reflow. It can also lay out one line at a time with a different width per line, and it supports mixed fonts and fixed-width inline boxes such as images.

### Uses in a reading application

- **Predicting the size of injected content.** The height of a translation or note is known before it is inserted, so the displacement of later content and the new page breaks can be computed in advance. This removes the cycle of inserting, reading layout, and adjusting, which is the most expensive pattern in DOM manipulation.
- **Estimating the page count of chapters that are not loaded.** Chapter text is measured in the background to produce a close estimate of the total page count.
- **Supplying placeholder sizes to the browser.** With `content-visibility: auto` and `contain-intrinsic-size`, the browser skips layout for off-screen paragraphs and uses the predicted height as the placeholder.
- **Full custom layout.** The application computes every line itself and draws the text with absolutely positioned elements or a canvas. A change to one paragraph then requires recomputing only that paragraph and shifting the ones after it. Pagination and widow and orphan control are under the application's control.

### Limits

- Pretext handles line breaking of inline text only. Margins, lists, tables, floats, images, and nested blocks must be implemented separately. Supporting arbitrary EPUB CSS on top of it amounts to writing a typesetting engine.
- Predictions can differ from the browser's rendering. Pretext models default wrapping and expects the rendered text to use `overflow-wrap: break-word`, which is not the CSS default. `hyphens: auto`, `text-wrap: balance` or `pretty`, `font-feature-settings`, and custom `word-spacing` change the result. The `system-ui` font is measured inaccurately on macOS.
- It provides no visual ordering for bidirectional text, supports hyphenation only through soft hyphens inserted beforehand, and its documentation does not cover vertical text or ruby.
- Text measurement is one cost among several. Style calculation, painting, image decoding, and iframe loading remain, and under CSS multi-column pagination a single change still re-fragments the whole chapter.
- Pretext's README states no benchmark figures, so the gains need to be measured on the target devices.

## Consequences for the product

A product that changes content heavily at render time needs a browser engine, because dedicated engines accept only changes made before loading. The original document has to remain the single reference for positions, with injected content treated as a removable layer derived from it.

The [first platforms](directions.md#product-decisions) are macOS and iOS, followed by Windows and Android. The application hosts the system web view in a native shell on each platform, so it runs on WebKit on macOS and iOS and on a Chromium-based web view on Windows and Android. Text layout differs between engines, so placeholder prediction, pagination, and any custom layout need to be checked on each one. Dedicated reading devices such as Kindle and Kobo are outside the product's scope, so their rendering engines and the performance limits of e-ink hardware do not constrain the design. Pretext measures `system-ui` inaccurately on macOS, so the product's typography uses named font families.

Pretext fits two roles. When the browser lays out content that keeps the publisher's styles, Pretext serves as an estimator alongside CSS containment and batched DOM writes. When the product controls the structure of the content, as it does with a normalized document model and its own typography, a custom layout built on Pretext becomes practical and makes dynamic rewriting much cheaper. The product has chosen such a model and requires a paginated view. Its [paginator](architecture.md#pagination) places blocks on pages itself, reads line boundaries from the browser's layout, and uses Pretext to estimate what has not been laid out.
