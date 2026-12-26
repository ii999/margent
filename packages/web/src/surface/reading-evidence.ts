import {
  arrangementId,
  matchQuote,
  pointReferences,
  isGuideFold,
  type OverviewPatch,
  type ArgumentPatch,
  type TracePatch,
  type DetailPatch,
  type GuidePatch,
  type Patch,
} from "@margent/document";
import type { Translator } from "../i18n/i18n.js";
import { routeTitle } from "../reader/reading-time.js";
import { guideLocations } from "../reader/reading-outline.js";
import { earlierQuestions } from "../reader/trace-history.js";
import { placeTopLayerPopover } from "../lib/compact.js";
import { rangeAt } from "./position.js";
import { citeSource } from "./excerpt.js";
import type { PatchView } from "./patches.js";
import { button, label, margin } from "./patch-elements.js";

type ReadingContent = ArgumentPatch | TracePatch | DetailPatch | GuidePatch | OverviewPatch;

export function markAnalysis(
  element: HTMLElement,
  patch: ArgumentPatch | TracePatch,
  t: Translator,
  showStep?: PatchView["showStep"],
) {
  const rows = element.querySelectorAll<HTMLElement>("p[data-leaf]");
  for (const [index, point] of patch.points.entries()) {
    const row = rows[index];
    if (!row) continue;
    if (!("links" in point)) {
      row.dataset["readingRole"] = t(`trace.${point.role}`);
      continue;
    }
    row.dataset["readingRole"] = String(index + 1) + " · " + t(`argument.${point.role}`);
    if (!point.links.length) continue;
    const links = document.createElement("span");
    links.className = "argument-links";
    links.dataset["len"] = "0";
    links.setAttribute("aria-label", t("argument.related", { steps: point.links.join(", ") }));
    links.append("↖");
    for (const number of point.links) {
      if (!showStep) {
        links.append(" " + String(number));
        continue;
      }
      const control = button(String(number), () => {
        showStep(patch, number - 1);
      });
      control.title = t("argument.show", { number });
      control.setAttribute("aria-label", control.title);
      links.append(control);
    }
    row.append(links);
  }
}

/** Notes at the relevant passages disappear with the analysis. The evidence link
 * resolves the full selector even if a rewrite has changed the displayed prose. */
function argumentNotes(
  patch: ArgumentPatch,
  view: PatchView,
  leaf: (id: string) => HTMLElement | null,
  textAt: (id: string) => string | undefined,
) {
  const { t } = view;
  for (const [index, point] of patch.points.entries()) {
    if (point.role !== "assumption" && point.role !== "gap" && point.role !== "limit") continue;
    const original = leaf(point.reference.blockId);
    if (!original) continue;
    const note = document.createElement("details");
    note.className = "margin-note argument-note";
    note.dataset["author"] = "agent";
    note.dataset["shownPatch"] = patch.id;
    note.dataset["len"] = "0";
    const summary = document.createElement("summary");
    summary.textContent = t(`argument.${point.role}`);
    const text = document.createElement("p");
    text.textContent = point.text;
    note.append(summary, text);
    for (const [i, reference] of pointReferences(point).entries()) {
      const link = document.createElement("a");
      link.href = "#" + reference.blockId;
      link.dataset["target"] = reference.blockId;
      link.dataset["location"] = "";
      link.textContent = t("reading.evidence", { number: i + 1 });
      citeSource(link, reference);
      note.append(link);
    }
    const show = view.showStep;
    if (show)
      note.append(
        button(t("argument.show", { number: index + 1 }), () => {
          show(patch, index);
        }),
      );
    margin(original).append(note);
    const current = textAt(point.reference.blockId);
    const match = current && matchQuote(current, point.reference);
    if (!match || match.kind !== "found") continue;
    // In a paginated paragraph the end of the block can be several screens away.
    // Put a zero-length control at the cited sentence, outside the source projection.
    const at = rangeAt(original, match.range.start);
    const containingLink = at.startContainer.parentElement?.closest("a,button");
    if (containingLink && original.contains(containingLink)) at.setStartBefore(containingLink);
    const popup = document.createElement("div");
    popup.className = "patch-popover argument-popup";
    popup.popover = "auto";
    popup.setAttribute("role", "dialog");
    popup.setAttribute("aria-label", summary.textContent);
    popup.dataset["len"] = "0";
    popup.dataset["author"] = "agent";
    popup.append(label(summary.textContent), text.cloneNode(true));
    if (show)
      popup.append(
        button(t("argument.show", { number: index + 1 }), () => {
          popup.hidePopover();
          show(patch, index);
        }),
      );
    popup.append(
      button(t("action.close"), () => {
        popup.hidePopover();
      }),
    );
    original.closest("article")?.append(popup);
    const marker = button(String(index + 1), (event) => {
      event.stopPropagation();
      if (popup.matches(":popover-open")) {
        popup.hidePopover();
        return;
      }
      popup.showPopover();
      const { left, top } = placeTopLayerPopover(popup, marker.getBoundingClientRect());
      popup.style.left = String(left) + "px";
      popup.style.top = String(top) + "px";
      view.measure?.(patch, "open");
    });
    marker.title = String(index + 1) + " · " + summary.textContent;
    marker.className = "argument-marker";
    marker.setAttribute("aria-haspopup", "dialog");
    marker.setAttribute("aria-label", marker.title);
    at.insertNode(marker);
    note.dataset["inline"] = "";
  }
}

export function decorateReading(
  patch: ReadingContent,
  view: PatchView,
  byId: ReadonlyMap<string, Patch>,
  leaf: (id: string) => HTMLElement | null,
  textAt: (id: string) => string | undefined,
) {
  const { t } = view;
  if (patch.operation === "argument") argumentNotes(patch, view, leaf, textAt);
  const element = leaf(arrangementId(patch.id));
  if (!element) return;
  element.classList.add("inserted-block", "reading-arrangement");
  const header = document.createElement("div");
  header.className = "reading-arrangement-header inserted-block-actions";
  header.dataset["len"] = "0";
  const title =
    patch.operation === "guide"
      ? patch.goal
      : patch.operation === "overview"
        ? t("patch.overview")
        : patch.operation === "argument"
          ? t(`argument.${patch.scope}`)
          : patch.operation === "trace"
            ? t("patch.trace") + " · " + patch.anchor.quote
            : isGuideFold(patch)
              ? t("reading.foldedForGoal")
              : t("reading.detailLabel", {
                  scope: t(`reading.${patch.scope}`),
                  level: t(`reading.${patch.level}`),
                });
  const range =
    patch.operation === "overview" ||
    ((patch.operation === "argument" || patch.operation === "guide") && patch.scope === "chapters")
      ? patch.range
      : undefined;
  const complete =
    range && view.outline?.filter((c) => c.characters > 0).length === range.chapters.length;
  const coverage = range
    ? complete
      ? t("reading.document")
      : t.plural("range.count", range.chapters.length)
    : undefined;
  const heading = label([t("patch.author.agent"), coverage, title].filter(Boolean).join(" · "));
  if (patch.operation !== "detail") {
    heading.className = "guide-goal";
    const selected = new Set(range?.chapters.map((a) => a.blockId));
    const names = selected.size
      ? view.outline
          ?.filter((c) => selected.has(c.firstTextBlockId ?? c.blockIds[0] ?? ""))
          .map((c) => c.title)
      : undefined;
    heading.title = [title, ...(names ?? [])].join("\n");
  }
  header.append(heading);
  const references = patch.points.flatMap(pointReferences);
  const locations =
    patch.operation !== "detail" && view.outline
      ? guideLocations(view.outline, references)
      : undefined;
  if (patch.previousVersion) header.append(label(t("reading.previous")));
  element.prepend(header);
  const visits = new Map<string, string>();
  if (patch.operation === "argument" || patch.operation === "trace") {
    markAnalysis(element, patch, t, view.showStep);
  }
  if (patch.operation === "trace") {
    const history = view.traceHistory;
    if (history && !patch.previousVersion) {
      for (const { blockId, kind, time } of history.visits) {
        if (time < patch.createdAt && (!visits.has(blockId) || kind === "asked"))
          visits.set(blockId, t(`trace.${kind}`));
      }
      const questions = earlierQuestions(history.entries, patch, byId);
      if (questions.length) {
        const prompts = document.createElement("div");
        prompts.className = "trace-questions inserted-block-actions";
        prompts.dataset["len"] = "0";
        prompts.append(label(t("trace.previous")));
        for (const entry of questions)
          prompts.append(
            button(entry.title, () => {
              history.open(entry.id);
            }),
          );
        element.append(prompts);
      }
    }
  }
  for (const [i, link] of Array.from(
    element.querySelectorAll<HTMLAnchorElement>("a[data-location]"),
  ).entries()) {
    const reference = references[i];
    if (!reference) continue;
    citeSource(link, reference);
    const location = locations?.get(reference.blockId);
    const visit = visits.get(reference.blockId);
    if (visit) {
      link.dataset["visited"] = visit;
      visits.delete(reference.blockId);
    }
    if (location) {
      link.dataset["unit"] = location.label;
      link.title = location.title;
      link.setAttribute("aria-description", location.title);
    }
    link.setAttribute(
      "aria-label",
      [t("reading.evidence", { number: i + 1 }), visit].filter(Boolean).join(" · "),
    );
  }
  const first = patch.points[0];
  const startReading = view.startReading;
  if (
    patch.operation === "guide" &&
    patch.path &&
    view.inspectRoute &&
    !patch.previousVersion &&
    !view.readOnly
  ) {
    header.append(button(routeTitle(t, patch.path), () => view.inspectRoute?.(patch.id)));
  }
  if (patch.operation === "guide" && first && startReading) {
    header.append(
      button(t("reading.startAtSource"), () => {
        startReading(first.reference);
      }),
    );
  }
  if (!view.readOnly || patch.operation === "detail") {
    const text =
      patch.operation === "guide"
        ? t("reading.endGuide")
        : patch.operation === "detail"
          ? t("reading.open")
          : t("reading.hideAnalysis");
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
