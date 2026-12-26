import {
  blockText,
  chapterAnchor,
  childBlocks,
  isLeafBlock,
  compose,
  leavesOf,
  sectionsOf,
  selectorFor,
  trimRange,
  type Block,
  type PatchLayer,
  type SourceVersion,
  type TextRange,
} from "@margent/document";
import type { ReadingIntent, ReadingResult } from "@margent/protocol";
import { Type, type Static } from "typebox";
import { Compile } from "typebox/compile";
import { estimateTokens } from "./context.js";
import { isCjkLanguage } from "./policy.js";
import { readingBatches } from "./reading-batches.js";
import {
  readJSON,
  summaryInstruction,
  type Draft,
  type ReadingScope,
  type SourceRow,
} from "./reading-plan.js";
import { checkQuantities } from "./reading-quantities.js";

type StructureIntent = Extract<ReadingIntent, { kind: "guide" | "detail" }>;
type Failure = Extract<ReadingResult, { kind: "failed" }>;
type Fold = NonNullable<Draft["fold"]>[number];

interface Passage {
  readonly row: SourceRow;
  readonly range: TextRange;
  readonly units: Unit[];
}
interface Unit {
  readonly name: string;
  readonly kind: "chapter" | "section";
  readonly title: string;
  readonly blockId: string;
  readonly peers: Unit[];
  readonly start: number;
  readonly end: number;
}

const number = Type.Integer({ minimum: 1 });
const nonempty = Type.String({ pattern: "\\S" });
const folds = Type.Optional(Type.Array(Type.Object({ unit: nonempty, summary: nonempty })));
const scanSchema = Type.Object({
  passages: Type.Array(number, { uniqueItems: true }),
  fold: folds,
});
const scan = Compile(scanSchema);
type Scan = Static<typeof scanSchema>;
const sentenceNumber = Type.Union([
  number,
  Type.String({ pattern: "^[1-9][0-9]*(?: through [1-9][0-9]*)?$" }),
]);
const guideSchema = Type.Object({
  points: Type.Array(
    Type.Object({ source: sentenceNumber, through: Type.Optional(number), text: nonempty }),
  ),
  first: Type.Optional(Type.Array(nonempty, { uniqueItems: true })),
  fold: folds,
});
const guide = Compile(guideSchema);
type Guide = Static<typeof guideSchema>;
const sentences = new Intl.Segmenter("und", { granularity: "sentence" });

/** Keep numbered evidence local to this request. Only a source selector, never a model
 * transcription or a transient number, is saved in a reader's layer. */
function indexPassages(
  source: SourceVersion,
  layer: PatchLayer,
  scope: ReadingScope,
  budget: number,
) {
  // Two prose paragraphs may support one claim. Do not join across a chapter,
  // heading, list item, note or other container boundary.
  const previousParagraph = new Map<string, string>();
  const indexSiblings = (blocks: readonly Block[]) => {
    let previous: string | undefined;
    for (const block of blocks) {
      if (previous && block.type === "paragraph" && scope.targets.has(block.id))
        previousParagraph.set(block.id, previous);
      previous = block.type === "paragraph" ? block.id : undefined;
      if (block.type === "list") {
        for (const item of block.items) indexSiblings(item.blocks);
      } else if (!isLeafBlock(block)) indexSiblings(childBlocks(block));
    }
  };
  for (const chapter of source.chapters) {
    if (scope.chapterStarts.size || chapter.id === scope.chapter.id) indexSiblings(chapter.blocks);
  }
  const passages = new Map<number, Passage>();
  const byBlock = new Map<string, number[]>();
  const rows: SourceRow[] = [];
  for (const row of scope.rows) {
    const ids: number[] = [];
    const add = (start: number, end: number) => {
      const range = trimRange(row.text, { start, end });
      if (range.start === range.end) return;
      const text = row.text.slice(range.start, range.end);
      // A punctuation-free block can itself be longer than the model's window.
      if (estimateTokens(text) > Math.min(1024, Math.floor(budget / 3)) && text.length > 2) {
        const mid = range.start + Math.floor(text.length / 2);
        const split = /[\uDC00-\uDFFF]/u.test(row.text.charAt(mid)) ? mid + 1 : mid;
        add(range.start, split);
        add(split, range.end);
        return;
      }
      const n = passages.size + 1;
      passages.set(n, { row, range, units: [] });
      rows.push({
        id: String(n),
        text,
        kind: row.kind,
        paragraphId: row.id,
        ...(!ids.length && row.chapter !== undefined && { chapter: row.chapter }),
      });
      ids.push(n);
    };
    for (const { index, segment } of sentences.segment(row.text))
      add(index, index + segment.length);
    byBlock.set(row.id, ids);
  }
  const units = new Map<string, Unit>();
  const addUnit = (
    kind: Unit["kind"],
    title: string,
    blockId: string,
    blocks: readonly Block[],
    peers: Unit[],
  ) => {
    const ids = [...leavesOf(blocks)].flatMap(({ id }) => byBlock.get(id) ?? []);
    const start = ids[0],
      end = ids.at(-1);
    if (!start || !end) return;
    const parent = passages.get(start)?.units.at(-1);
    if (start === parent?.start && end === parent.end) return;
    const name = (kind === "chapter" ? "C" : "S") + String(units.size + 1);
    const unit = { kind, name, title, blockId, peers, start, end };
    units.set(name, unit);
    peers.push(unit);
    for (const id of ids) passages.get(id)?.units.push(unit);
  };
  const chapterPeers: Unit[] = [];
  // A new goal supersedes older goals, but must respect the order of unrelated manual moves.
  const manual = layer.patches.filter(
    (patch) => patch.operation === "reorder" && patch.enabled && patch.trigger.kind !== "goal",
  );
  const base = manual.length ? compose(source, { patches: manual }) : undefined;
  function arrange(peers: Unit[], order: readonly string[] | undefined) {
    if (!order) return;
    const slots = new Map(order.map((id, index) => [id, index]));
    peers.sort((a, b) => (slots.get(a.blockId) ?? 0) - (slots.get(b.blockId) ?? 0));
  }
  const starts = new Map<string, string>();
  for (const chapter of source.chapters) {
    if (!scope.chapterStarts.size) break;
    const first = chapterAnchor(chapter)?.blockId;
    if (!first || !scope.chapterStarts.has(first)) continue;
    starts.set(chapter.id, first);
    if (scope.chapterBodies.has(first))
      addUnit("chapter", chapter.title, first, chapter.blocks, chapterPeers);
    const tree = sectionsOf(chapter);
    const visit = (siblings: typeof tree.roots) => {
      const peers: Unit[] = [];
      for (const section of siblings) {
        const { heading } = section;
        const body = scope.groups.get(heading.id);
        if (body) addUnit("section", blockText(heading), heading.id, body, peers);
        visit(section.children);
      }
      arrange(peers, base?.headingOrder.get(chapter.id));
    };
    visit(tree.roots);
  }
  arrange(
    chapterPeers,
    base?.chapterOrder.flatMap((id) => starts.get(id) ?? []),
  );
  const render = ({ id, text, chapter }: SourceRow) => {
    const n = Number(id);
    const passage = passages.get(n);
    const headings =
      passage?.units
        .filter((unit) => unit.start === n)
        .map((unit) => unit.name + " " + JSON.stringify(unit.title)) ?? [];
    if (chapter !== undefined && !headings.length) headings.push(JSON.stringify(chapter));
    const separate = passages.get(n - 1)?.row !== passage?.row;
    return [
      ...(separate ? [""] : []),
      ...headings,
      id + (passage?.row.flagged ? " flagged" : "") + " " + JSON.stringify(text),
    ].join("\n");
  };
  return { passages, units, rows, render, previousParagraph };
}

type Index = ReturnType<typeof indexPassages>;

/** A priority list is expanded to a stable permutation within each original sibling group.
 * Cross-chapter and parent/child moves cannot be expressed. */
function resolveGuide(
  index: Index,
  answer: Guide,
  allowed: Set<number>,
  fold: Fold[],
): Draft | undefined {
  const points: Draft["points"] = [];
  const claims = new Set<string>();
  const cited = new Set<Unit>();
  for (const point of answer.points) {
    // Carbon sometimes returns an explicit "12 through 14" span in the source field.
    const [source, end] =
      typeof point.source === "number"
        ? [point.source]
        : point.source.split(" through ").map(Number);
    if (!source || (end !== undefined && point.through !== undefined && end !== point.through))
      return;
    const through = point.through ?? end ?? source;
    if (through < source || !index.passages.has(through)) return;
    // One sentence can supply both a figure and the reason for it. Keep both claims
    // while omitting an exact repetition of a claim with the same evidence.
    const text = point.text.trim();
    const key = JSON.stringify([source, through, text]);
    if (claims.has(key)) continue;
    claims.add(key);
    const ranges = new Map<SourceRow, TextRange>();
    let last: SourceRow | undefined;
    for (let id = source; id <= through; id++) {
      const passage = index.passages.get(id);
      if (!passage || !allowed.has(id)) return;
      const { row, range, units } = passage;
      if (last && row !== last && index.previousParagraph.get(row.id) !== last.id) return;
      ranges.set(row, { start: ranges.get(row)?.start ?? range.start, end: range.end });
      last = row;
      for (const unit of units) cited.add(unit);
    }
    const [reference, ...continuation] = [...ranges].map(([row, range]) => ({
      blockId: row.id,
      ...selectorFor(row.text, range),
    }));
    if (!reference) return;
    points.push({
      text,
      reference,
      ...(continuation.length > 0 && { continuation }),
    });
  }
  const priorities = new Map<Unit[], Unit[]>();

  // The guide's points describe a reading path even if the model omits an order when
  // the relevant chapters already follow one another later in the book.
  const chapters = [...cited].filter((unit) => unit.kind === "chapter");
  const path = answer.first ?? (chapters.length > 1 ? chapters.map((unit) => unit.name) : []);
  for (const name of path) {
    // The model can echo a complete displayed label. A title alone cannot identify a unit.
    const unit =
      index.units.get(name) ?? [...cited].find((entry) => entry.name + " " + entry.title === name);
    if (!unit || !cited.has(unit)) return;
    const group = priorities.get(unit.peers) ?? [];
    if (group.includes(unit)) return;
    group.push(unit);
    priorities.set(unit.peers, group);
  }
  const draft: Draft = { points, fold };
  for (const [peers, first] of priorities) {
    const next = [...first, ...peers.filter((unit) => !first.includes(unit))];
    let end = next.length;
    while (end > 0 && next[end - 1] === peers[end - 1]) end--;
    if (end < 2) continue;
    const ids = next.slice(0, end).map((unit) => unit.blockId);
    if (peers[0]?.kind === "chapter") draft.chapterOrder = ids;
    else (draft.order ??= []).push(ids);
  }
  return draft;
}

const foldInstruction =
  'When the goal permits folding, for clearly unrelated material add "fold":[{"unit":"a C or S label","summary":"one short sentence on what this unit covers"}]. Use only complete labeled chapters (C) or sections (S), including all descendants. Prefer one parent over its children. Keep evidence, prerequisites and useful context open. Skip publication metadata, the contents list, title pages and notes.';

function answerInstruction(intent: StructureIntent, language: string) {
  const cjk = isCjkLanguage(language);
  const goalSize = cjk ? "about 150–230 characters" : "about 90–130 words";
  const expansionSize = cjk ? "about 240–380 characters" : "about 140–220 words";
  const instruction =
    intent.kind === "guide"
      ? `Answer in 3–5 short, connected points (${goalSize} total). Begin with the example or conclusion the reader wants first. Give each part of the goal a distinct answer, including the underlying principle, its reasons and its limits when relevant. When two passages make the same case, use the more informative one. A question is not an assertion. Distinguish hypothetical conditions from what the author says. Distinguish the author’s judgments from the views they quote.`
      : intent.level === "summary"
        ? summaryInstruction(intent.scope, language)
        : `Help the reader through the hardest parts of this ${intent.scope}. Choose 3–5 places where an inference, distinction, example or term needs unpacking (${expansionSize} total). Use fewer for a short passage. Explain the missing step and why it matters in everyday language, in source order. The original remains directly below. Do not retell the whole chapter, inventory its examples or praise the argument. Clearly mark any inference of your own.`;
  return [
    instruction,
    'Use direct prose. Avoid introductory labels, stock transitions, internal IDs and Markdown. Return {"points":[{"source":1,"text":"one claim supported by that numbered sentence"}]}. Cite a sentence again only when it supports a distinct part of the answer.',
    "Check each claim against its own citation, including every exception and qualification. Use precise contemporary wording for classifications, never adding an unsupported rank. Check the interpretation against the author's examples. Preserve the original units of measure verbatim. Retain exact quantities, using unscaled decimal digits for large counts written in words. Check every place value and comparison against the citation. Never turn a qualitative likelihood into a numerical estimate. Keep the degree of certainty and who is making each claim clear.",
    'Each point must be supported by its citation. For consecutive sentences use two JSON integers as in {"source":12,"through":14,"text":"..."}. Use the smallest complete span. Keep to one paragraph where possible. A span may continue directly into adjacent prose, never across a heading, a chapter or a missing number.',
    ...(intent.kind === "guide"
      ? [
          'If nothing addresses the goal, return {"points":[]}. Write the points in the intended reading order. If they cite several chapters, those chapters will come first in order of first citation. Use "first":[] to keep the current order, especially if the reader asks for it. To specify a different order or move a single chapter or section to the front, include "first":["C4","C2"] using only cited unit IDs. A chapter moves with its contents. To start with a particular section inside it, include both IDs. Keep wrappers, titles and unrelated subheadings in place.',
        ]
      : []),
  ].join("\n");
}

export async function readStructure(options: {
  source: SourceVersion;
  layer: PatchLayer;
  scope: ReadingScope;
  intent: StructureIntent;
  memory: string;
  language: string;
  budget: number;
  complete: (prompt: string) => Promise<string | Failure>;
  progress: (completed: number, total: number) => void;
}): Promise<Draft | Failure> {
  const { source, layer, scope, intent, memory, language, budget, complete, progress } = options;
  const invalid: Failure = { kind: "failed", reason: "invalidAnswer" };
  const overflow: Failure = { kind: "failed", reason: "context" };
  const goal = intent.kind === "guide" ? "Reader's goal: " + JSON.stringify(intent.goal) : "";
  const header = [goal, memory].join("\n");
  const instruction = answerInstruction(intent, language);
  const foldPrompt = intent.kind === "guide" ? foldInstruction : "";
  const bodyBudget = budget - estimateTokens([header, instruction, foldPrompt].join("\n")) - 128;
  if (bodyBudget < 128) return overflow;
  const index = indexPassages(source, layer, scope, bodyBudget);
  const batches = readingBatches(index.rows, bodyBudget, index.render);
  const first = batches[0];
  if (!first) return overflow;
  const fold: Fold[] = [];
  const candidates = new Set<number>();
  const finish = (answer: Guide, allowed: Set<number>) => {
    const draft = resolveGuide(index, answer, allowed, fold);
    return draft ? checkQuantities(draft, budget, complete) : invalid;
  };
  // A retry can fix the shape of the reply. An unfounded citation cannot change the book.
  const request = async <T>(
    prompt: string,
    schema: { Check: (data: unknown) => data is T },
  ): Promise<{ data: T } | Failure> => {
    for (const prefix of [
      "",
      "The previous response did not match the required JSON schema. Return the requested JSON only.\n",
    ]) {
      if (estimateTokens(prefix + prompt) > budget) return overflow;
      const reply = await complete(prefix + prompt);
      if (typeof reply !== "string") return reply;
      const data = readJSON(reply);
      if (schema.Check(data)) return { data };
    }
    return invalid;
  };
  const collectFolds = (answer: Guide | Scan, numbers: Set<number>) => {
    for (const { unit: name, summary } of answer.fold ?? []) {
      const unit = index.units.get(name);
      if (!unit) return false;
      if (numbers.has(unit.start) && numbers.has(unit.end))
        fold.push({ scope: unit.kind, blockId: unit.blockId, summary });
    }
    return true;
  };
  const rows = "Numbered source sentences. Blank lines separate paragraphs.";
  // On long sources, separate evidence selection from reasoning about the reading path.
  if (batches.length === 1 && (intent.kind !== "guide" || estimateTokens(first.prompt) <= 12_000)) {
    const numbers = new Set([...first.passages.keys()].map(Number));
    const result = await request<Guide>(
      [instruction, foldPrompt, header, rows, first.prompt].join("\n"),
      guide,
    );
    if ("kind" in result) return result;
    if (!collectFolds(result.data, numbers)) return invalid;
    return finish(result.data, numbers);
  }
  for (const [i, batch] of batches.entries()) {
    progress(i, batches.length);
    const numbers = new Set([...batch.passages.keys()].map(Number));
    const focus =
      intent.kind === "guide"
        ? "the reader's goal, including essential context, restrictions, examples and contrary evidence"
        : intent.level === "summary"
          ? "the central claims or events and their essential qualifications"
          : "the main inferences and difficult passages that need explanation";
    const scanPrompt = `Read part ${String(i + 1)} of ${String(batches.length)}. Locate the strongest primary evidence for ${focus}. Prefer the author's own argument to editorial summaries. Select up to 12 sentences. Return {"passages":[1,2]} using numbers from this part or an empty array if irrelevant. Do not write the answer yet.`;
    const result = await request<Scan>(
      [scanPrompt, foldPrompt, header, rows, batch.prompt].join("\n"),
      scan,
    );
    if ("kind" in result) return result;
    if (!collectFolds(result.data, numbers)) return invalid;
    for (const n of result.data.passages) {
      if (!numbers.has(n)) return invalid;
      candidates.add(n);
    }
  }
  if (!candidates.size) return { kind: "failed", reason: "noEvidence" };
  progress(batches.length, batches.length);
  const selected = [...candidates].sort((a, b) => a - b);
  // Include a sentence skipped between two selections from the same paragraph.
  // It can contain an exception, and a citation may span it only if the model saw it.
  const joined = new Set(selected);
  for (const n of selected) {
    if (candidates.has(n + 2) && index.passages.get(n)?.row === index.passages.get(n + 2)?.row)
      joined.add(n + 1);
  }
  const assemble = (numbers: Set<number>) => {
    const paragraphs = new Map<
      SourceRow,
      { within: Record<string, string>; sentences: Record<number, string> }
    >();
    for (const n of numbers) {
      const passage = index.passages.get(n);
      if (!passage) throw Error("A selected sentence is missing.");
      const { row, range, units } = passage;
      const paragraph = paragraphs.get(row) ?? {
        within: Object.fromEntries(units.map((unit) => [unit.name, unit.title])),
        sentences: {},
      };
      paragraph.sentences[n] = row.text.slice(range.start, range.end);
      paragraphs.set(row, paragraph);
    }
    return [
      instruction,
      header,
      "Selected paragraphs. Each 'within' maps enclosing unit IDs to their titles. Sentence numbers are the keys of 'sentences'.",
      ...[...paragraphs.values()].map((row) => JSON.stringify(row)),
    ].join("\n");
  };
  const prompt = assemble(joined);
  const fits = estimateTokens(prompt) <= budget;
  const result = await request<Guide>(fits ? prompt : assemble(candidates), guide);
  if ("kind" in result) return result;
  return finish(result.data, fits ? joined : candidates);
}
