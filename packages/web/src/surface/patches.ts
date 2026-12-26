import {
  indexLeafBlocks,
  arrangementId,
  pointReferences,
  isGuideFold,
  matchQuote,
  type Anchor,
  type ComposedDocument,
  type IndexedBlock,
  type PatchLayer,
  type SourceVersion,
  type Patch,
  type Verification,
} from "@margent/document";
import type { FlaggedPassage, OutlineChapter } from "@margent/protocol";
import type { Translator } from "../i18n/i18n.js";
import { placeTopLayerPopover } from "../lib/compact.js";
import { PROVISIONAL_PREFIX, type Insertion } from "../reader/operations.js";
import { wrapProjection } from "./position.js";
import { citeSource, sourceFragment } from "./excerpt.js";
import { guideLocations } from "../reader/reading-outline.js";
import { viewElement } from "../reader/views/ReadingView.js";
import { renderChapter, type RenderContext } from "./render.js";

export interface PatchView {
  readonly source: SourceVersion;
  readonly outline?: readonly OutlineChapter[];
  /** An earlier version, shown read-only without controls that change patches or start threads. */
  readonly readOnly?: boolean;
  /** Reserved length and, on commit, the saved block for each provisional insertion. */
  readonly streaming: ReadonlyMap<string, Readonly<Insertion>>;
  readonly layer: PatchLayer;
  readonly composed: ComposedDocument;
  readonly flagged?: readonly FlaggedPassage[];
  readonly t: Translator;
  readonly inspect: (patch: Patch) => void;
  readonly startReading?: (reference: Anchor) => void;
  readonly toggle: (patch: Patch) => void;
  readonly rate?: (patch: Patch, remembered: boolean) => void;
  readonly pin: (patch: Patch) => void;
  readonly threadHost: (id: string) => HTMLElement | undefined;
  readonly visibleThreads: ReadonlySet<string>;
  readonly threads: (hosts: Map<string, HTMLElement>) => void;
  readonly follow: (patch: Patch) => void;
  readonly dismiss: (patch: Patch) => void;
  /** The previews of standing rewrite rules and their controls. */
  readonly previews?: RulePreviews;
  /**
   * Counts, for measurement, the reader's peek at or comparison of a rewritten block and the
   * opening of a margin note, popover, gloss, or conversation.
   */
  readonly measure?: (patch: Patch, how: "peek" | "compare" | "open") => void;
  /** Follows the glosses in view and their opening, for the reading history. */
  readonly glosses?: {
    readonly observe: (patchId: string, block: Element) => () => void;
    readonly opened: (patchId: string) => void;
  };
}

/** What a block shows for a rule with a block scope. */
export interface PreviewState {
  readonly ruleId: string;
  readonly name: string;
  /**
   * `applying` until the rule's outcome for the block arrives; then `failed` or `unchanged` as it
   * reports, and `ready` while the block carries the rule's result.
   */
  readonly status: "applying" | "failed" | "unchanged" | "ready";
  readonly message?: string;
}

export interface RulePreviews {
  /** The previews of each block, by block ID. */
  readonly byBlock: ReadonlyMap<string, readonly PreviewState[]>;
  readonly promote: (ruleId: string, scope: "chapter" | "document") => void;
  readonly editWording: (ruleId: string) => void;
  readonly discard: (ruleId: string) => void;
  readonly retry: (ruleId: string) => void;
}

/** Adds controls outside the text projection; selections continue to use document offsets. */
export function decorateChapter(
  article: HTMLElement,
  context: RenderContext,
  view: PatchView,
  leafText?: ReadonlyMap<string, string>,
): () => void {
  const hosts = new Map<string, HTMLElement>();
  const addFollow = (element: Element, patch: Patch) => {
    if (patch.author === "agent" && !view.readOnly)
      element.append(
        button(view.t("chat.follow"), () => {
          element.closest<HTMLElement>("[popover]")?.hidePopover();
          view.follow(patch);
        }),
      );
  };
  const lifecycle = new AbortController();
  const { layer, composed, t } = view;
  const byId = new Map(layer.patches.map((patch) => [patch.id, patch]));
  const leaf = (id: string) =>
    article.querySelector<HTMLElement>(`[data-block="${CSS.escape(id)}"]`);
  const sources = indexLeafBlocks(view.source);
  for (const [blockId, mapping] of composed.mappings) {
    const patch = byId.get(mapping.edits.at(-1)?.patchId ?? "");
    const element = leaf(blockId);
    const source = sources.get(blockId);
    if (patch === undefined || element === null || source === undefined) continue;
    if (patch.id.startsWith(PROVISIONAL_PREFIX)) {
      element.classList.add("streaming");
      continue;
    }
    const wrapper = document.createElement("div");
    wrapper.className = "rewrite-block";
    wrapper.dataset["author"] = patch.author;
    wrapper.dataset["patch"] = patch.id;
    element.replaceWith(wrapper);
    const original = renderChapter({ id: "", title: "", blocks: [source.block] }, context).element
      .firstElementChild as HTMLElement;
    original.classList.add("original-version");
    original.removeAttribute("data-block");
    original.removeAttribute("data-leaf");
    original.dataset["len"] = "0";
    original.hidden = true;
    const badge = button(t("patch.origin"), (event) => {
      if (event.detail !== 0 && held) return;
      comparison.hidden = !comparison.hidden;
      if (!comparison.hidden) view.measure?.(patch, "compare");
    });
    badge.className = "origin-badge";
    badge.title = t("patch.peekHint");
    const header = document.createElement("div");
    header.className = "rewrite-header";
    header.dataset["len"] = "0";
    header.append(badge);
    const comparison = document.createElement("section");
    comparison.className = "patch-comparison";
    comparison.dataset["len"] = "0";
    comparison.hidden = true;
    const sourceCopy = original.cloneNode(true) as HTMLElement;
    sourceCopy.hidden = false;
    sourceCopy.className = "comparison-source";
    const rewriteCopy = element.cloneNode(true) as HTMLElement;
    rewriteCopy.removeAttribute("data-block");
    rewriteCopy.removeAttribute("data-leaf");
    // The copies are laid out with the comparison: a block of the chapter skips its layout while
    // off screen and holds a predicted height, which would move the comparison's controls.
    for (const copy of [sourceCopy, rewriteCopy]) {
      copy.classList.remove("blk");
      copy.removeAttribute("style");
    }
    rewriteCopy.classList.add("comparison-rewrite");
    if (source.block.type === "codeListing" && context.views) {
      comparison.append(
        viewElement(
          {
            type: "readingView",
            id: `rewrite:${patch.id}`,
            view: {
              type: "diff",
              title: t("view.diffHeading"),
              blockId,
              original: source.block.code,
              revised: leafText?.get(blockId) ?? element.querySelector("code")?.textContent ?? "",
            },
          },
          context.views,
          false,
        ),
      );
    } else {
      comparison.append(
        label(t("patch.source")),
        label(t("patch.rewrite")),
        sourceCopy,
        rewriteCopy,
      );
    }
    comparison.append(
      ...(view.readOnly
        ? []
        : [
            button(t("patch.disable"), () => {
              view.toggle(patch);
            }),
          ]),
      button(t("patch.close"), () => {
        comparison.hidden = true;
      }),
    );
    let held = false;
    let timer = 0;
    let pressPointer: number | undefined;
    let altPeek = false;
    // The control of a failed verification keeps the source shown until it is pressed again.
    let sourceShown = false;
    const show = (on: boolean): void => {
      if (original.hidden === !on) return;
      original.hidden = !on;
      element.hidden = on;
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
        (on ? original : element).animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140 });
    };
    const updatePeek = (): void => {
      const peeking = (pressPointer !== undefined && held) || altPeek;
      if (peeking && original.hidden) view.measure?.(patch, "peek");
      show(peeking || sourceShown);
    };
    badge.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || pressPointer !== undefined) return;
      held = false;
      pressPointer = event.pointerId;
      badge.setPointerCapture(event.pointerId);
      timer = window.setTimeout(() => {
        held = true;
        updatePeek();
      }, 180);
    });
    const endPress = (event: PointerEvent): void => {
      if (event.pointerId !== pressPointer) return;
      clearTimeout(timer);
      pressPointer = undefined;
      updatePeek();
    };
    badge.addEventListener("pointerup", endPress);
    badge.addEventListener("pointercancel", endPress);
    badge.addEventListener("lostpointercapture", endPress);
    const setAltPeek = (active: boolean): void => {
      altPeek = active;
      updatePeek();
    };
    wrapper.addEventListener("pointermove", (event) => {
      setAltPeek(event.altKey);
    });
    wrapper.addEventListener("pointerleave", () => {
      setAltPeek(false);
    });
    wrapper.addEventListener("keydown", (event) => {
      if (event.key === "Alt") setAltPeek(true);
    });
    window.addEventListener(
      "keyup",
      (event) => {
        if (event.key === "Alt") setAltPeek(false);
      },
      { signal: lifecycle.signal },
    );
    window.addEventListener(
      "blur",
      () => {
        clearTimeout(timer);
        pressPointer = undefined;
        setAltPeek(false);
      },
      { signal: lifecycle.signal },
    );
    lifecycle.signal.addEventListener("abort", () => {
      clearTimeout(timer);
    });
    wrapper.append(header, element, original, comparison);
    if (patch.operation === "rewrite" && patch.verification !== undefined)
      showVerification(patch.verification, header, element, t, (control) => {
        sourceShown = !sourceShown;
        updatePeek();
        control.textContent = t(
          sourceShown ? "verification.showRewrite" : "verification.showSource",
        );
        control.setAttribute("aria-pressed", String(sourceShown));
      });
  }
  // Marks are activated through the article, by the patch id of the innermost mark: a mark that
  // lies inside another one is the one the pointer reaches, and only its patch opens.
  const openers = new Map<string, () => void>();
  const activate = (event: Event): void => {
    // Link clicks and inline controls reach the surface's handlers; a focused mark still handles its keys.
    if (
      event.type === "click" &&
      event.target instanceof Element &&
      event.target.closest("a, .blocked-chip, .blocked-figure, .flagged-mark") !== null
    )
      return;
    const target = event.target instanceof Element ? event.target.closest(".patch-mark") : null;
    if (!(target instanceof HTMLElement) || !article.contains(target)) return;
    const open = openers.get(target.dataset["patch"] ?? "");
    if (open === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    open();
  };
  article.addEventListener("click", activate, { signal: lifecycle.signal });
  article.addEventListener(
    "keydown",
    (event) => {
      if ((event.key === "Enter" || event.key === " ") && event.target instanceof HTMLElement)
        if (event.target.classList.contains("patch-mark")) activate(event);
    },
    { signal: lifecycle.signal },
  );
  // Longer ranges are marked first, so a shorter mark inside them is the inner one that a pointer
  // reaches.
  const decorations = [...composed.decorations]
    .reverse()
    .sort((a, b) => b.range.end - b.range.start - (a.range.end - a.range.start));
  for (const decoration of decorations) {
    if (decoration.type === "conversation" && !view.visibleThreads.has(decoration.conversationId))
      continue;
    const element = leaf(decoration.blockId);
    const patch = byId.get(decoration.patchId);
    if (element === null || patch === undefined) continue;
    const provisional = patch.id.startsWith(PROVISIONAL_PREFIX);
    const marks = wrapProjection(element, decoration.range.start, decoration.range.end, () => {
      const mark = document.createElement("mark");
      mark.className = `patch-mark ${decoration.type}${provisional ? " streaming" : ""}`;
      mark.dataset["author"] = patch.author;
      mark.dataset["patch"] = patch.id;
      return mark;
    });
    // A range across elements, such as the cells of a table, is marked in several pieces; the
    // first one is the control that keyboard and assistive technology reach.
    const first = marks[0];
    if (provisional) continue;
    if (first !== undefined) {
      first.tabIndex = 0;
      first.setAttribute("role", "button");
      first.setAttribute("aria-label", t(`patch.${patch.operation}`));
    }
    let open = () => {
      view.inspect(patch);
    };
    if (decoration.type === "popover") {
      const popup = document.createElement("div");
      popup.popover = "auto";
      popup.className = "patch-popover";
      popup.dataset["author"] = patch.author;
      popup.dataset["patch"] = patch.id;
      popup.dataset["len"] = "0";
      popup.setAttribute("role", "dialog");
      popup.setAttribute("aria-label", t("patch.popover"));
      const content = renderChapter(
        { id: "", title: "", blocks: decoration.body },
        context,
      ).element;
      content.className = "patch-content";
      for (const node of content.querySelectorAll("[data-leaf], [data-block]")) {
        node.removeAttribute("data-leaf");
        node.removeAttribute("data-block");
      }
      popup.append(
        label(t(`patch.author.${patch.author}`)),
        content,
        ...(view.readOnly
          ? [
              button(t("action.close"), () => {
                popup.hidePopover();
              }),
            ]
          : [
              button(t(patch.pinned ? "patch.unpin" : "patch.pin"), () => {
                view.pin(patch);
              }),
              button(t("action.dismiss"), () => {
                popup.hidePopover();
                if (!patch.pinned) view.dismiss(patch);
              }),
            ]),
        button(t("patch.editDetails"), () => {
          popup.hidePopover();
          view.inspect(patch);
        }),
      );
      addFollow(popup, patch);
      article.append(popup);
      open = () => {
        const rect = (first ?? element).getBoundingClientRect();
        popup.showPopover();
        view.measure?.(patch, "open");
        const { left, top } = placeTopLayerPopover(popup, rect);
        popup.style.left = `${String(left)}px`;
        popup.style.top = `${String(top)}px`;
      };
    }
    if (decoration.type === "gloss") {
      const short = document.createElement("button");
      short.type = "button";
      short.className = "gloss-short";
      short.dataset["len"] = "0";
      short.dataset["author"] = "agent";
      short.dataset["patch"] = patch.id;
      if (patch.operation === "gloss" && patch.compact) {
        short.classList.add("compact");
        short.textContent = "·";
        short.title = decoration.short;
      } else short.textContent = decoration.short;
      short.setAttribute("aria-label", t("gloss.open", { term: decoration.term }));
      short.setAttribute("aria-haspopup", "dialog");
      const last = marks.at(-1);
      if (last === undefined) element.append(short);
      else last.after(short);
      const card = document.createElement("div");
      card.popover = "auto";
      card.className = "patch-popover gloss-card";
      card.dataset["author"] = "agent";
      card.dataset["patch"] = patch.id;
      card.dataset["len"] = "0";
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-label", t("gloss.card", { term: decoration.term }));
      const content = renderChapter(
        { id: "", title: "", blocks: decoration.body },
        context,
      ).element;
      content.className = "patch-content";
      for (const node of content.querySelectorAll("[data-leaf], [data-block]")) {
        node.removeAttribute("data-leaf");
        node.removeAttribute("data-block");
      }
      card.append(label(decoration.term));
      if (decoration.outside) {
        const outside = document.createElement("p");
        outside.className = "gloss-outside";
        outside.textContent = t("gloss.outside");
        card.append(outside);
      }
      const actions = document.createElement("div");
      actions.className = "gloss-actions";
      actions.append(
        button(t("action.close"), () => {
          card.hidePopover();
        }),
        button(t("patch.editDetails"), () => {
          card.hidePopover();
          view.inspect(patch);
        }),
      );
      card.append(content, actions);
      article.append(card);
      const openCard = () => {
        const rect = (last ?? short).getBoundingClientRect();
        card.showPopover();
        const { left, top } = placeTopLayerPopover(card, rect);
        card.style.left = `${String(left)}px`;
        card.style.top = `${String(top)}px`;
        view.glosses?.opened(patch.id);
        view.measure?.(patch, "open");
      };
      open = openCard;
      short.addEventListener(
        "click",
        (event) => {
          event.preventDefault();
          event.stopPropagation();
          openCard();
        },
        { signal: lifecycle.signal },
      );
      const release = view.glosses?.observe(patch.id, element);
      if (release !== undefined) lifecycle.signal.addEventListener("abort", release);
    }
    if (decoration.type === "conversation") {
      const host = view.threadHost(decoration.conversationId) ?? document.createElement("div");
      const details = host.closest("details") ?? document.createElement("details");
      details.className = "margin-note";
      details.dataset["author"] = "reader";
      // Not `data-patch`, which would make the thread's controls act on the patch.
      details.dataset["shownPatch"] = patch.id;
      details.dataset["len"] = "0";
      const summary = document.createElement("summary");
      summary.textContent = t("patch.conversation");
      host.dataset["thread"] = decoration.conversationId;
      hosts.set(decoration.conversationId, host);
      details.replaceChildren(summary, host);
      details.addEventListener(
        "toggle",
        () => {
          if (details.open) view.measure?.(patch, "open");
        },
        { signal: lifecycle.signal },
      );
      margin(element).append(details);
      open = () => {
        details.open = true;
        host.querySelector("textarea")?.focus();
      };
    }
    openers.set(patch.id, open);
    if (decoration.type === "marginNote") {
      const note = document.createElement("details");
      note.className = "margin-note";
      note.dataset["author"] = patch.author;
      note.dataset["patch"] = patch.id;
      note.dataset["len"] = "0";
      const summary = document.createElement("summary");
      summary.textContent = t(`patch.author.${patch.author}`);
      const content = renderChapter(
        { id: "", title: "", blocks: decoration.note },
        context,
      ).element;
      content.className = "patch-content";
      for (const block of content.querySelectorAll("[data-leaf], [data-block]")) {
        block.removeAttribute("data-leaf");
        block.removeAttribute("data-block");
      }
      note.append(
        summary,
        content,
        button(t("patch.editDetails"), () => {
          view.inspect(patch);
        }),
      );
      addFollow(note, patch);
      note.addEventListener(
        "toggle",
        () => {
          if (note.open) view.measure?.(patch, "open");
        },
        { signal: lifecycle.signal },
      );
      margin(element).append(note);
    }
  }
  for (const [id, state] of composed.patches) {
    const patch = byId.get(id);
    if (patch === undefined) continue;
    if (state.status === "collapsed") {
      const element = leaf(state.blockId);
      if (element === null) continue;
      const column = margin(element);
      let details = column.querySelector(".collapsed-patches");
      if (details === null) {
        details = document.createElement("details");
        details.className = "collapsed-patches";
        const summary = document.createElement("summary");
        summary.textContent = t("patch.collapsed");
        details.append(summary);
        column.append(details);
      }
      const control = button(
        `${t(`patch.author.${patch.author}`)} · ${t(`patch.${patch.operation}`)}`,
        () => {
          view.inspect(patch);
        },
      );
      control.dataset["author"] = patch.author;
      details.append(control);
    }
    if (patch.operation === "exercise" && state.status === "attached") {
      const element = leaf("exercise:" + patch.id);
      if (!element) continue;
      element.classList.add("inserted-block", "reading-arrangement");
      const header = label(t("patch.author.agent") + " · " + t("patch.exercise"));
      header.className = "reading-arrangement-header inserted-block-actions";
      header.dataset["len"] = "0";
      element.prepend(header);
      const controls = document.createElement("div");
      controls.className = "inserted-block-actions";
      controls.dataset["len"] = "0";
      const answer = document.createElement("p");
      answer.dataset["len"] = "0";
      answer.textContent = patch.answer;
      answer.hidden = true;
      const show = button(t("study.answer"), () => {
        answer.hidden = !answer.hidden;
        show.textContent = t(answer.hidden ? "study.answer" : "study.hide");
        show.setAttribute("aria-expanded", String(!answer.hidden));
        rating.hidden = answer.hidden;
      });
      show.setAttribute("aria-expanded", "false");
      const rating = document.createElement("span");
      rating.hidden = true;
      if (!view.readOnly)
        rating.append(
          button(t("study.again"), () => view.rate?.(patch, false)),
          button(t("study.remembered"), () => view.rate?.(patch, true)),
        );
      if (patch.attempts > 0) controls.append(t("study.next", { date: t.date(patch.dueAt) }));
      controls.append(
        show,
        rating,
        button(t("patch.editDetails"), () => {
          view.inspect(patch);
        }),
      );
      element.append(answer, controls);
    }
    if (
      (patch.operation === "detail" || patch.operation === "guide") &&
      state.status === "arranged"
    ) {
      const element = leaf(arrangementId(patch.id));
      if (!element) continue;
      element.classList.add("inserted-block", "reading-arrangement");
      const header = document.createElement("div");
      header.className = "reading-arrangement-header inserted-block-actions";
      header.dataset["len"] = "0";
      const title =
        patch.operation === "guide"
          ? patch.goal
          : isGuideFold(patch)
            ? t("reading.foldedForGoal")
            : t("reading.detailLabel", {
                scope: t(`reading.${patch.scope}`),
                level: t(`reading.${patch.level}`),
              });
      const heading = label(`${t("patch.author.agent")} · ${title}`);
      if (patch.operation === "guide") {
        heading.className = "guide-goal";
        heading.title = patch.goal;
      }
      header.append(heading);
      const references = patch.points.flatMap(pointReferences);
      const locations =
        patch.operation === "guide" && view.outline
          ? guideLocations(view.outline, references)
          : undefined;
      if (patch.previousVersion) header.append(label(t("reading.previous")));
      element.prepend(header);
      for (const [i, link] of Array.from(
        element.querySelectorAll<HTMLAnchorElement>("a[data-location]"),
      ).entries()) {
        const reference = references[i];
        if (!reference) continue;
        citeSource(link, reference);
        const location = locations?.get(reference.blockId);
        if (location) {
          link.dataset["unit"] = location.label;
          link.title = location.title;
          link.setAttribute("aria-description", location.title);
        }
        link.setAttribute("aria-label", t("reading.evidence", { number: i + 1 }));
      }
      const first = patch.points[0];
      const startReading = view.startReading;
      if (patch.operation === "guide" && first && startReading) {
        header.append(
          button(t("reading.startAtSource"), () => {
            startReading(first.reference);
          }),
        );
      }
      if (!view.readOnly || patch.operation === "detail") {
        const text = patch.operation === "guide" ? t("reading.endGuide") : t("reading.open");
        header.append(
          button(text, () => {
            view.toggle(patch);
          }),
        );
      }
      header.append(
        button(t("patch.editDetails"), () => {
          view.inspect(patch);
        }),
      );
    }
    if (patch.operation === "insertBlocks" && state.status === "attached") {
      const words = view.streaming.get(patch.id)?.targetWords;
      for (const block of patch.blocks) {
        const element = leaf(block.id);
        if (element !== null && words !== undefined) {
          // The place the result needs, from its expected length, is reserved before its first
          // words arrive; the block grows past it if the result is longer.
          element.classList.add("inserted-block", "streaming");
          element.style.minHeight = `calc(var(--fs) * 1.6 * ${String(Math.ceil((words * 6) / 66))} + 22px)`;
          element.setAttribute("aria-busy", "true");
          element.setAttribute("aria-label", t("patch.author.agent"));
        } else if (element !== null) {
          element.classList.add("inserted-block");
          const actions = document.createElement("div");
          actions.className = "inserted-block-actions";
          actions.dataset["len"] = "0";
          if (patch.author === "agent") {
            // The selection may be many lines or even a page above the note. Use the
            // original anchor, since intervening rewrites can shift the displayed range.
            if (patch.trigger.kind === "readerAction" && !patch.anchor.transformId) {
              const original = sources.get(state.blockId);
              const match = original && matchQuote(original.text, patch.anchor);
              if (original && match?.kind === "found") {
                const link = document.createElement("a");
                link.href = `#${state.blockId}`;
                link.dataset["target"] = state.blockId;
                link.dataset["location"] = "";
                link.dataset["quote"] = original.text.slice(match.range.start, match.range.end);
                link.dataset["offset"] = String(match.range.start);
                link.textContent = t("patch.viewSelection");
                actions.append(link);
              }
            }
            addCitations(element, actions, context, block.id, sources, t);
          }
          addFollow(actions, patch);
          actions.append(
            button(t("patch.editDetails"), () => {
              view.inspect(patch);
            }),
          );
          element.append(actions);
        }
      }
    }
  }
  let flaggedPopup: HTMLDivElement | undefined;
  for (const [index, entry] of (view.flagged ?? []).entries()) {
    const element = leaf(entry.blockId);
    if (element === null) continue;
    const text = leafText?.get(entry.blockId) ?? sources.get(entry.blockId)?.text ?? "";
    let anchorElement: HTMLElement = element;
    const range = entry.quote === undefined ? undefined : findFlaggedQuote(text, entry.quote);
    if (range !== undefined) {
      const marks = wrapProjection(element, range.start, range.end, () => {
        const mark = document.createElement("mark");
        mark.className = "flagged-passage";
        return mark;
      });
      const last = marks.at(-1);
      if (last !== undefined) anchorElement = last;
      else element.classList.add("flagged-block");
    } else {
      element.classList.add("flagged-block");
    }
    const warn = document.createElement("button");
    warn.type = "button";
    warn.className = "flagged-mark";
    warn.dataset["len"] = "0";
    warn.dataset["flagged"] = String(index);
    warn.setAttribute("aria-label", t("flagged.mark"));
    warn.title = t("flagged.mark");
    warn.append(warningIcon());
    if (anchorElement !== element) {
      anchorElement.after(warn);
    } else {
      element.append(warn);
    }
    if (flaggedPopup === undefined) {
      const popup = document.createElement("div");
      popup.popover = "auto";
      popup.className = "patch-popover flagged-popover";
      popup.dataset["len"] = "0";
      popup.setAttribute("role", "dialog");
      popup.setAttribute("aria-label", t("flagged.title"));
      const body = document.createElement("p");
      body.className = "m-0 text-[13px] leading-relaxed text-ink";
      body.textContent = t("flagged.explanation");
      popup.append(
        label(t("flagged.title")),
        body,
        button(t("action.dismiss"), () => {
          popup.hidePopover();
        }),
      );
      article.append(popup);
      flaggedPopup = popup;
    }
    const popup = flaggedPopup;
    warn.addEventListener(
      "click",
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        const rect = warn.getBoundingClientRect();
        popup.showPopover();
        const { left, top } = placeTopLayerPopover(popup, rect);
        popup.style.left = `${String(left)}px`;
        popup.style.top = `${String(top)}px`;
      },
      { signal: lifecycle.signal },
    );
  }
  const previews = view.previews;
  for (const [blockId, states] of previews?.byBlock ?? []) {
    const element = leaf(blockId);
    if (element === null || previews === undefined) continue;
    for (const preview of states) margin(element).append(previewControl(preview, previews, t));
    if (states.some((preview) => preview.status === "applying"))
      element.classList.add("rule-preview-applying");
  }
  view.threads(hosts);
  return () => {
    lifecycle.abort();
  };
}

function findFlaggedQuote(
  text: string,
  quote: string,
): { readonly start: number; readonly end: number } | undefined {
  const exact = text.indexOf(quote);
  if (exact !== -1) return { start: exact, end: exact + quote.length };
  const trimmed = quote.trim();
  if (trimmed === "") return undefined;
  const found = text.indexOf(trimmed);
  return found === -1 ? undefined : { start: found, end: found + trimmed.length };
}

function warningIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute(
    "d",
    "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3",
  );
  const line1 = document.createElementNS(ns, "path");
  line1.setAttribute("d", "M12 9v4");
  const line2 = document.createElementNS(ns, "path");
  line2.setAttribute("d", "M12 17h.01");
  svg.append(path, line1, line2);
  return svg;
}

function margin(element: HTMLElement): HTMLElement {
  let wrapper = element.closest(".patch-row");
  if (wrapper === null) {
    wrapper = document.createElement("div");
    wrapper.className = "patch-row";
    const target = element.closest(".rewrite-block") ?? element;
    target.replaceWith(wrapper);
    wrapper.append(target);
  }
  let column = wrapper.querySelector<HTMLElement>(":scope > .patch-margin");
  if (column === null) {
    column = document.createElement("aside");
    column.className = "patch-margin";
    column.dataset["len"] = "0";
    wrapper.append(column);
  }
  return column;
}
/** Keep the verified quote in the text projection. A quotation that completes a sentence
 * is part of the prose and must stay readable even with supporting citations folded. */
function addCitations(
  block: HTMLElement,
  actions: HTMLElement,
  context: RenderContext,
  id: string,
  sources: ReadonlyMap<string, IndexedBlock>,
  t: Translator,
) {
  let number = 0;
  const range = document.createRange();
  for (const link of block.querySelectorAll<HTMLAnchorElement>("p[data-leaf] a[data-location]")) {
    const paragraph = link.closest("p");
    const text = link.textContent;
    if (!paragraph || !/^“[\s\S]+”$/u.test(text)) continue;
    const quote = text.slice(1, -1);
    const source = sources.get(link.dataset["target"] ?? "");
    if (source) {
      const start = source.text.indexOf(quote);
      if (start >= 0) {
        const words = document.createElement("span");
        words.append(
          "“",
          sourceFragment(source.block, source.text, {
            start,
            end: start + quote.length,
          }),
          "”",
        );
        link.dataset["quote"] = quote;
        link.replaceChildren(words);
      }
    }
    range.setStart(paragraph, 0);
    range.setEndBefore(link);
    if (!/[。！？.!?]\s*$/u.test(range.toString())) continue;

    number++;
    link.dataset["citation"] = String(number);
    link.title = text;
    link.setAttribute("aria-label", t("patch.citation", { number, text }));
  }
  if (!number) return;
  const controls = context.views?.controls(id);
  const toggle = button("", () => {
    const open = !block.hasAttribute("data-quotations-open");
    controls?.update({ quotationsOpen: open });
    display(open);
  });
  const display = (open: boolean) => {
    block.toggleAttribute("data-quotations-open", open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = t(open ? "patch.collapseQuotes" : "patch.expandQuotes");
  };
  display(controls?.snapshot().quotationsOpen ?? false);
  actions.append(toggle);
}

function button(text: string, action: (event: MouseEvent) => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = text;
  element.dataset["len"] = "0";
  element.addEventListener("click", action);
  return element;
}
function label(text: string): HTMLElement {
  const element = document.createElement("strong");
  element.textContent = text;
  return element;
}

/** The control a block shows for a preview of a standing rewrite rule. */
function previewControl(preview: PreviewState, controls: RulePreviews, t: Translator): HTMLElement {
  const control = document.createElement("div");
  control.className = "rule-preview";
  control.dataset["author"] = "agent";
  control.dataset["len"] = "0";
  control.dataset["rule"] = preview.ruleId;
  control.setAttribute("role", preview.status === "applying" ? "status" : "group");
  const name = preview.name;
  const text = document.createElement("p");
  text.className = "rule-preview-text";
  control.append(text);
  const discard = button(t("rules.discard"), () => {
    controls.discard(preview.ruleId);
  });
  switch (preview.status) {
    case "applying":
      text.textContent = t("rules.previewing", { name });
      control.setAttribute("aria-busy", "true");
      control.append(discard);
      return control;
    case "failed":
      text.textContent =
        preview.message === undefined || preview.message === ""
          ? t("rules.previewFailedWithoutMessage", { name })
          : t("rules.previewFailed", { name, message: preview.message });
      control.append(
        button(t("rules.retry"), () => {
          controls.retry(preview.ruleId);
        }),
        discard,
      );
      return control;
    case "ready":
    case "unchanged":
      text.textContent = t(
        preview.status === "ready" ? "rules.previewOf" : "rules.previewUnchanged",
        { name },
      );
      control.setAttribute("aria-label", t("rules.previewOf", { name }));
      control.append(
        button(t("rules.applyChapter"), () => {
          controls.promote(preview.ruleId, "chapter");
        }),
        button(t("rules.applyDocument"), () => {
          controls.promote(preview.ruleId, "document");
        }),
        button(t("rules.editWording"), () => {
          controls.editWording(preview.ruleId);
        }),
        discard,
      );
      return control;
  }
}

/**
 * Shows the outcome of verifying a rewritten code listing. Only a verified listing has a check
 * mark; a failed one keeps the rewrite and shows the diagnostic beside it, with a control that
 * shows the source listing; a pending one shows nothing.
 */
function showVerification(
  verification: Verification,
  header: HTMLElement,
  element: HTMLElement,
  t: Translator,
  toggleSource: (control: HTMLButtonElement) => void,
): void {
  switch (verification.state) {
    case "pending":
      return;
    case "verified": {
      const description = t(`verification.verified.${verification.level}`, {
        toolchain: verification.toolchain,
      });
      const mark = document.createElement("button");
      mark.type = "button";
      mark.className = "verification-mark verified";
      mark.title = description;
      mark.setAttribute("aria-label", description);
      mark.setAttribute("aria-expanded", "false");
      mark.append(checkIcon());
      // A touch screen has no tooltip, so pressing the mark shows its description.
      const text = document.createElement("span");
      text.className = "verification-text";
      text.textContent = description;
      text.hidden = true;
      mark.addEventListener("click", () => {
        text.hidden = !text.hidden;
        mark.setAttribute("aria-expanded", String(!text.hidden));
      });
      header.append(mark, text);
      return;
    }
    case "failed": {
      const summary = t(`verification.failed.${verification.level}`, {
        toolchain: verification.toolchain,
      });
      const status = document.createElement("span");
      status.className = "verification-mark failed";
      status.textContent = summary;
      header.append(status);
      const panel = document.createElement("section");
      panel.className = "verification-diagnostic";
      panel.dataset["author"] = "agent";
      panel.dataset["len"] = "0";
      panel.setAttribute("aria-label", t("verification.diagnostic"));
      const diagnostic = document.createElement("pre");
      diagnostic.textContent = verification.diagnostic;
      const control = button(t("verification.showSource"), () => {
        toggleSource(control);
      });
      control.setAttribute("aria-pressed", "false");
      panel.append(label(summary), diagnostic, control);
      margin(element).append(panel);
      return;
    }
    case "unverified": {
      const status = document.createElement("span");
      status.className = "verification-mark unverified";
      status.textContent = t("verification.unverified");
      const reason = document.createElement("span");
      reason.className = "verification-text";
      reason.textContent = t(`verification.reason.${verification.reason}`);
      if (verification.diagnostic !== undefined) reason.title = verification.diagnostic;
      header.append(status, reason);
      return;
    }
  }
}

function checkIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M20 6 9 17l-5-5");
  svg.append(path);
  return svg;
}
