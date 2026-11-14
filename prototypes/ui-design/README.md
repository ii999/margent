# Interface design prototype

This prototype answers how the reading interface looks and behaves: how the three authors of a displayed document are told apart, where each [landing form](../../docs/interaction-patterns.md#landing-form) sits, and how the controls of the stage 1 [interaction patterns](../../docs/interaction-patterns.md) work with a pointer and on a phone.

It is a static page with no build step and no connection to the service or to a model. The documents are samples, and every agent answer is scripted. Where no answer is scripted, the page says so in place of an answer.

## Running it

From the repository root:

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory prototypes/ui-design
```

Then open <http://localhost:4173>. Adding `#smith` or `#pg` to the address opens one of the two sample documents directly.

The dark bar at the top belongs to the prototype and not to the product. Its walkthrough menu sets up each interaction and states what to click, and its switches change the device frame and the interface language.

## What it covers

| Area | Shown in the prototype |
| --- | --- |
| Authors | The source in a serif face, agent content in a sans-serif face marked in teal, and the reader's content in Kaiti or an italic face marked in amber, in every landing form. |
| Selection | The selection bar with a default action for a word, a passage, and code, the reader's highlight and note, and a question field. |
| Landing forms | Highlight and marker, temporary popover with pinning, margin note and anchored conversation, inserted block, and in-place replacement. |
| Rules | Preview on one block, promotion to the chapter or the document, and the rule list behind a toolbar button, with pause, scope, deletion with undo, and creation of a rule from the list. |
| Appearance | Light, sepia, and dark themes, text size, and three styles each for inserted blocks and for margin notes, all in the appearance menu of the reader. The chosen styles are kept in the browser's local storage. |
| Inspecting the original | The origin badge with peek while held, comparison on a click, and switching a change off. |
| Verification | A verified code listing, and a listing whose rewrite failed and fell back to the source with its diagnostic. |
| Location links | The preview card below the current block, or below the reply for a link in the chat, the jump, and the return button. |
| Paginated view | Pages turned from the edges of the view, the arrows at its foot, or the arrow keys, with the margin showing the notes of the current page. The prototype lays the pages out as overflow columns; it does not contain the product's paginator. |
| Settings | Model providers with the notice that precedes a credential, the budget mode with its switches, the checks on untrusted content, the reader profile, access from a phone, the check for a newer release, the interface language, and the privacy text. |
| Untrusted content | An outside link in agent output that was blocked, with the reason and the option to display it, and a passage that the import scan flagged, with its mark and explanation. |
| Detached notes | A source update on the sample documentation page, the notice above the document, the toolbar button that lists the detached notes with the text each quoted, re-anchoring a note to a new selection, and deletion with undo. |
| Release notice | The notice of a newer release at the top of the library, with the link to the download. |
| Access from a phone | The list of paired devices with revocation, the pairing window with a code to scan and a pairing code, and the phone's screens before a computer is paired and while it cannot be reached. Pairing is an [open decision](../../docs/directions.md#connection-between-mobile-and-desktop); these screens show one proposal for it. |
| Layouts | A desktop window with a margin column, and a narrow layout in which notes fold under their paragraph and the selection bar docks at the bottom. |
| Languages | The interface in English and in Simplified Chinese. |

The source update, the pairing, and the phone's connection are simulated, and the page labels each simulation where it happens. A blocked image and a detached transform patch are not shown.

## Sample content

The book excerpt is from Adam Smith, *An Inquiry into the Nature and Causes of the Wealth of Nations* (1776), which is in the public domain. Its paragraph divisions are those of the prototype. The documentation page was written for the prototype.
