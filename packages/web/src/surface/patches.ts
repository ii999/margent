import {
  indexLeafBlocks,
  type ComposedDocument,
  type PatchLayer,
  type SourceVersion,
  type Patch,
} from "@interleaf/document";
import type { FlaggedPassage } from "@interleaf/protocol";
import type { Translator } from "../i18n/i18n.js";
import { PROVISIONAL_PREFIX } from "../reader/operations.js";
import { wrapProjection } from "./position.js";
import { renderChapter, type RenderContext } from "./render.js";

export interface PatchView {
  readonly source: SourceVersion;
  /**
   * The number of words each running operation's result is expected to have, by the ID of its
   * provisional patch, for the place reserved before its first words arrive.
   */
  readonly streaming: ReadonlyMap<string, number>;
  readonly layer: PatchLayer;
  readonly composed: ComposedDocument;
  readonly flagged?: readonly FlaggedPassage[];
  readonly t: Translator;
  readonly inspect: (patch: Patch) => void;
  readonly toggle: (patch: Patch) => void;
  readonly pin: (patch: Patch) => void;
  readonly threadHost: (id: string) => HTMLElement | undefined;
  readonly visibleThreads: ReadonlySet<string>;
  readonly threads: (hosts: Map<string, HTMLElement>) => void;
  readonly follow: (patch: Patch) => void;
  readonly dismiss: (patch: Patch) => void;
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
    if (patch.author === "agent")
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
    const badge = button(t("patch.origin"), () => {
      if (!held) comparison.hidden = !comparison.hidden;
    });
    badge.className = "origin-badge";
    badge.title = t("patch.peekHint");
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
    comparison.append(
      label(t("patch.source")),
      label(t("patch.rewrite")),
      sourceCopy,
      rewriteCopy,
      button(t("patch.disable"), () => {
        view.toggle(patch);
      }),
      button(t("patch.close"), () => {
        comparison.hidden = true;
      }),
    );
    let held = false;
    let timer = 0;
    const peek = (on: boolean): void => {
      if (original.hidden === !on) return;
      original.hidden = !on;
      element.hidden = on;
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
        (on ? original : element).animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140 });
    };
    badge.addEventListener("pointerdown", (event) => {
      held = false;
      badge.setPointerCapture(event.pointerId);
      timer = window.setTimeout(() => {
        held = true;
        peek(true);
      }, 180);
    });
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"])
      badge.addEventListener(event, () => {
        clearTimeout(timer);
        peek(false);
      });
    wrapper.addEventListener("pointermove", (event) => {
      peek(event.altKey);
    });
    wrapper.addEventListener("pointerleave", () => {
      peek(false);
    });
    wrapper.addEventListener("keydown", (event) => {
      if (event.key === "Alt") peek(true);
    });
    const release = (event: KeyboardEvent): void => {
      if (event.key === "Alt") peek(false);
    };
    // Abort listeners when this rendered subtree is removed by the next layer update.
    window.addEventListener("keyup", release, { signal: lifecycle.signal });
    window.addEventListener(
      "blur",
      () => {
        peek(false);
      },
      { signal: lifecycle.signal },
    );
    lifecycle.signal.addEventListener("abort", () => {
      clearTimeout(timer);
    });
    wrapper.append(badge, element, original, comparison);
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
        button(t(patch.pinned ? "patch.unpin" : "patch.pin"), () => {
          view.pin(patch);
        }),
        button(t("action.dismiss"), () => {
          popup.hidePopover();
          if (!patch.pinned) view.dismiss(patch);
        }),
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
        popup.style.left = `${String(Math.max(12, Math.min(rect.left, window.innerWidth - popup.offsetWidth - 12)))}px`;
        popup.style.top = `${String(Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - popup.offsetHeight - 12)))}px`;
      };
    }
    if (decoration.type === "conversation") {
      const host = view.threadHost(decoration.conversationId) ?? document.createElement("div");
      const details = host.closest("details") ?? document.createElement("details");
      details.className = "margin-note";
      details.dataset["author"] = "reader";
      details.dataset["len"] = "0";
      const summary = document.createElement("summary");
      summary.textContent = t("patch.conversation");
      host.dataset["thread"] = decoration.conversationId;
      hosts.set(decoration.conversationId, host);
      details.replaceChildren(summary, host);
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
    if (patch.operation === "insertBlocks" && state.status === "attached") {
      const words = view.streaming.get(patch.id);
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
          addFollow(element, patch);
          element.append(
            button(t("patch.editDetails"), () => {
              view.inspect(patch);
            }),
          );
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
        popup.style.left = `${String(Math.max(12, Math.min(rect.left, window.innerWidth - popup.offsetWidth - 12)))}px`;
        popup.style.top = `${String(Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - popup.offsetHeight - 12)))}px`;
      },
      { signal: lifecycle.signal },
    );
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
function button(text: string, action: () => void): HTMLButtonElement {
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
