# @margent/web

The web core is the interface that every client hosts: the library, the settings, and the reader. The service serves it, and it reaches the library only through the [service interface](../service/README.md#service-interface). [Web core](../../docs/implementation-plan.md#web-core) in the implementation plan lists its parts.

## Structure

| Path | Contents |
| --- | --- |
| `src/App.tsx` | The device's preferences, the events connection, and the two screens. The screen follows the address fragment, `#/` for the library and `#/read/<source>` for a document, so that the shell can reload the web core after a restart of the service and return to the same document. |
| `src/library/` | The library, import, the mark for the reader's own writing, and the settings. |
| `src/reader/` | The reader. `ReaderScreen.tsx` connects its parts. Each `use…` module owns one concern, such as the selection, the chat, the reader's own annotations, navigation between chapters, or the state that the native shell shows. |
| `src/surface/` | The document surface, which renders blocks and manages its part of the DOM itself. |
| `src/i18n/` | Interface copy in English and Simplified Chinese. |
| `src/shell.ts` | The native shell's services: file and folder selection, the device's preferences, and opening outside addresses. The [protocol package](../protocol/src/shell.ts) defines its messages. |
| `src/components/ui/` | Controls in the manner of shadcn/ui, built on Radix and styled with Tailwind CSS. |

React renders everything around the document. The document surface does not use React, because placeholders with predicted heights and a passage held in place need direct control over the elements of each block.

## Document surface

The surface shows one chapter at a time in the scrolling view. Each block is an element with its block ID; blocks outside the view are not laid out (`content-visibility: auto`) and keep the height that `HeightEstimator` predicts, with Pretext for text. The text of a leaf block, read in document order, spells out its plain-text projection, except for formulas, footnote references, and line breaks, which carry the length of their projection in `data-len`. A position in the view therefore maps to an offset in the source text, which is how the passage at the top of the view becomes a reading position.

The document text uses named font families with a line height in pixels and `overflow-wrap: break-word`, and no CSS property that changes line breaking, because Pretext's predictions match WebKit's layout only under those conditions. When a block above the top of the view changes height, the surface moves the scroll offset by the same amount, so the passage the reader is looking at stays in place. Formulas are rendered with KaTeX when they first come near the view.

## Interface copy

Every message is in `src/i18n/messages/en.json` and `src/i18n/messages/zh-Hans.json` under the same key. A message may hold `{name}` placeholders; one that depends on a count has the keys `<key>.one` and `<key>.other`. `pnpm lint` runs `scripts/check-messages.mjs`, which fails when a key, or a placeholder of a message, exists in one language only. The reader chooses the language in the settings; without a choice, the interface uses the first of the system's preferred languages that it offers, and English when it offers none of them; the native shell follows the same rule.
