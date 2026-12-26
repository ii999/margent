import {
  blockText,
  inlineText,
  leavesOf,
  pointReferences,
  isGuideFold,
  type Patch,
  type PatchLayer,
  type ReadingView,
} from "@margent/document";
import { annotationText, type DocumentResponse } from "@margent/protocol";
import type { Translator } from "../i18n/i18n.js";

/** Book text and generated content remain literal when the notes are opened in a Markdown viewer. */
function literal(text: string): string {
  return text
    .replace(/&/gu, "&amp;")
    .replace(/\r\n?/gu, "\n")
    .replace(/[\\`*_{}[\]<>#!|~]/gu, "\\$&")
    .replace(/^(\s*)([-+=]|[0-9]+[.)])(?=\s|$)/gmu, "$1\\$2");
}
const quoted = (text: string) => "> " + literal(text).replaceAll("\n", "\n> ");

function viewText(t: Translator, view: ReadingView): string[] {
  const lines = [view.title];
  switch (view.type) {
    case "diagram": {
      const labels = new Map(view.nodes.map(({ id, label }) => [id, label]));
      for (const node of view.nodes)
        lines.push([node.label, node.note, node.source?.text].filter(Boolean).join(" · "));
      for (const edge of view.edges)
        lines.push(
          [labels.get(edge.from), edge.label, labels.get(edge.to)].filter(Boolean).join(" → "),
        );
      break;
    }
    case "chart":
      lines.push(
        view.columns.map(({ name, unit }) => [name, unit].filter(Boolean).join(" ")).join(" · "),
      );
      for (const row of view.rows)
        lines.push([row.label, ...row.cells.map(({ text }) => text)].join(" · "));
      break;
    case "compare":
      for (const passage of view.passages)
        lines.push([passage.label, passage.text, passage.note].filter(Boolean).join(" · "));
      break;
    case "diff":
      lines.push(t("view.original"), view.original, t("view.revised"), view.revised);
      break;
    case "quiz":
      lines.push(
        ...view.choices,
        [t("view.correctChoice"), view.choices[view.answer]].join(" · "),
        view.explanation,
      );
      break;
    case "checklist":
      lines.push(...view.items.map((item) => "☐ " + item));
      break;
    case "javascript":
    case "plot":
      lines.push(view.type === "javascript" ? view.code : view.expression);
      for (const parameter of view.parameters)
        lines.push(parameter.name + " = " + String(parameter.value));
      break;
    default:
      for (const panel of view.panels) {
        lines.push(panel.label);
        if (panel.text) lines.push(panel.text);
        if (panel.formula) lines.push(panel.formula);
        if (panel.view) lines.push(...viewText(t, panel.view));
      }
  }
  return lines;
}

function exportText(t: Translator, patch: Patch, rewrites: boolean, highlights: boolean) {
  if (patch.operation === "highlight" && (patch.author === "reader" ? highlights : patch.pinned))
    return "";
  if (patch.author === "agent" && patch.operation === "rewrite" && rewrites)
    return inlineText(patch.replacement);
  if (patch.pinned && (patch.operation === "insertBlocks" || patch.operation === "popover")) {
    const blocks = patch.operation === "popover" ? patch.body : patch.blocks;
    const lines = [];
    for (const leaf of leavesOf(blocks)) {
      if (leaf.type === "readingView") lines.push(...viewText(t, leaf.view));
      else lines.push(blockText(leaf));
    }
    return lines.join("\n\n");
  }
  return annotationText(patch);
}

/** Group notes by permanent source position, independent of temporary folds and reading order. */
export function compileNotes(
  t: Translator,
  book: DocumentResponse,
  layer: PatchLayer,
  rewrites: boolean,
  highlights: boolean,
) {
  const output = ["# " + literal(book.source.title)];
  if (book.source.authors.length) output.push(literal(book.source.authors.join(", ")));
  const locations = new Map<string, { index: number; chapter: number }>();
  for (const [chapter, entry] of book.chapters.entries())
    for (const [index, id] of entry.blockIds.entries()) locations.set(id, { index, chapter });
  const chapterName = (index: number) => {
    const entry = book.chapters[index];
    return entry
      ? entry.title || t("reader.untitledChapter", { number: index + 1 })
      : t("notes.detached");
  };
  const entries = layer.patches
    .flatMap((patch) => {
      const text = exportText(t, patch, rewrites, highlights);
      if (text === undefined) return [];
      const at = locations.get(patch.anchor.blockId);
      return [{ patch, text, chapter: at?.chapter ?? book.chapters.length, index: at?.index ?? 0 }];
    })
    .sort((a, b) => a.chapter - b.chapter || a.index - b.index);
  let previous = -1;
  for (const { patch, text, chapter } of entries) {
    if (previous !== chapter) {
      output.push("## " + literal(chapterName(chapter)));
      previous = chapter;
    }
    const author = t(`patch.author.${patch.author}`);
    const name = t(`patch.${patch.operation}`);
    output.push(`### ${author} · ${name}`);
    const from = patch.anchor.transformId ? t("patch.rewrite") : t("notes.reference");
    if ("points" in patch) {
      if (patch.previousVersion) output.push(t("reading.previous"));
      if ("range" in patch && (patch.operation === "overview" || patch.scope === "chapters")) {
        const titles = patch.range.chapters.map((a) =>
          chapterName(locations.get(a.blockId)?.chapter ?? -1),
        );
        output.push(literal(titles.join(" · ")));
      }
      if (patch.operation === "guide") output.push(literal(patch.goal));
      else if (
        patch.operation !== "overview" &&
        !(patch.operation === "argument" && patch.scope === "chapters")
      )
        output.push(literal(patch.anchor.quote));
      let number = 0;
      for (const [i, point] of patch.points.entries()) {
        const prefix: string[] = [];
        const step = patch.operation === "argument" ? patch.points[i] : undefined;
        const concept = patch.operation === "trace" ? patch.points[i] : undefined;
        if (step) {
          prefix.push(String(i + 1), t(`argument.${step.role}`));
          if (step.links.length)
            prefix.push(t("argument.related", { steps: step.links.join(", ") }));
        }
        if (concept) prefix.push(t(`trace.${concept.role}`));
        output.push([...prefix, literal(point.text)].join(" · "));
        if (isGuideFold(patch)) continue;
        for (const reference of pointReferences(point)) {
          const at = locations.get(reference.blockId);
          const where = at && at.chapter !== chapter ? chapterName(at.chapter) : from;
          output.push(`> **${literal(where)} · ${String(++number)}**\n${quoted(reference.quote)}`);
        }
      }
    } else {
      output.push(`> **${from}**\n${quoted(patch.anchor.quote)}`);
      if (text) output.push(literal(text));
    }
  }
  return { count: entries.length, markdown: output.join("\n\n") + "\n" };
}
