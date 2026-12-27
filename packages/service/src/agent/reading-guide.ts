import {
  blockText,
  matchQuote,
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
import {
  TraceRoleSchema,
  ArgumentRoleSchema,
  type ReadingIntent,
  type ReadingResult,
} from "@margent/protocol";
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
import { planPath, type RouteSeed } from "./reading-path.js";
import { reviewAnalysis } from "./reading-analysis.js";
import { checkQuantities } from "./reading-quantities.js";

type StructureIntent = Extract<
  ReadingIntent,
  { kind: "guide" | "detail" | "trace" | "argument" | "overview" }
>;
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
    Type.Object({
      source: sentenceNumber,
      through: Type.Optional(number),
      text: nonempty,
      role: Type.Optional(Type.Union([TraceRoleSchema, ArgumentRoleSchema])),
      links: Type.Optional(Type.Array(number, { uniqueItems: true })),
      why: Type.Optional(nonempty),
      prerequisite: Type.Optional(nonempty),
    }),
  ),
  first: Type.Optional(Type.Array(nonempty, { uniqueItems: true })),
  fold: folds,
});
const guide = Compile(guideSchema);
const singleSentence = Compile(
  Type.Object(
    {
      points: Type.Array(
        Type.Object({ source: number, text: nonempty }, { additionalProperties: false }),
      ),
    },
    { additionalProperties: false },
  ),
);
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
    indexSiblings(chapter.blocks);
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
    (patch) =>
      (patch.operation === "reorder" || patch.operation === "layout") &&
      patch.enabled &&
      patch.trigger.kind !== "goal",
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
    const blocks = scope.chapterBodies.get(first);
    if (blocks) addUnit("chapter", chapter.title, first, blocks, chapterPeers);
  }
  for (const chapter of source.chapters) {
    if (!scope.groups.size) break;
    const tree = sectionsOf(chapter);
    const visit = (siblings: typeof tree.roots) => {
      const groups = new Map<string, Unit[]>();
      for (const section of siblings) {
        const { heading } = section;
        const body = scope.groups.get(heading.id);
        if (body) {
          // A moved root has a fixed slot in its destination. Reordering its
          // original siblings cannot change that slot.
          const owner = scope.transfers?.owners.get(heading.id) ?? chapter.id;
          const peers = groups.get(owner) ?? [];
          groups.set(owner, peers);
          addUnit("section", blockText(heading), heading.id, body, peers);
        }
        visit(section.children);
      }
      for (const [owner, peers] of groups) arrange(peers, base?.headingOrder.get(owner));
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
  return { passages, units, rows, byBlock, render, previousParagraph };
}

type Index = ReturnType<typeof indexPassages>;

/** A priority list is expanded to a stable permutation within each original sibling group.
 * Cross-chapter and parent/child moves cannot be expressed. */
function resolveGuide(
  index: Index,
  answer: Guide,
  allowed: Set<number>,
  fold: Fold[],
  intent: StructureIntent,
  focus: ReadonlySet<number>,
): Draft | "missingSelection" | undefined {
  const analysis = intent.kind === "trace" || intent.kind === "argument";
  if (intent.kind !== "guide" && (answer.first?.length || answer.fold?.length)) return;
  const seeds: RouteSeed[] = [];
  const points: Draft["points"] = [];
  const claims = new Set<string>();
  const cited = new Set<Unit>();
  let citedSelection = focus.size === 0;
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
    if (claims.has(key)) {
      if (intent.kind === "argument") return;
      continue;
    }
    claims.add(key);
    const ranges = new Map<SourceRow, TextRange>();
    let last: SourceRow | undefined;
    for (let id = source; id <= through; id++) {
      const passage = index.passages.get(id);
      if (!passage || !allowed.has(id)) return;
      if (focus.has(id)) citedSelection = true;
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
    seeds.push({
      point: points.length,
      first: source,
      last: through,
      ...(point.why && { why: point.why.trim() }),
      ...(point.prerequisite && { prerequisite: point.prerequisite.trim() }),
    });
    if (analysis && !point.role) return;
    points.push({
      text,
      ...(analysis && point.role && { role: point.role }),
      ...(intent.kind === "argument" && { links: point.links ?? [] }),
      reference,
      ...(continuation.length > 0 && { continuation }),
    });
  }
  if (points.length && !citedSelection) return "missingSelection";
  if (intent.kind === "argument" || intent.kind === "overview") return { points };
  if (intent.kind === "trace") {
    // Use the author's order, even after the reader has moved a chapter or section.
    const ordered = seeds
      .sort((a, b) => a.first - b.first)
      .flatMap(({ point }) => points[point] ?? []);
    return { points: ordered };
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
  if (intent.kind === "guide")
    draft.path = planPath(index.passages, index.previousParagraph, seeds, intent.minutes);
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
    intent.kind === "overview"
      ? `Synthesize these selected chapters in 3–6 short connected sentences (${goalSize} total). Give one concrete thought per point. Prefer a reason, example or qualification to an announcement, such as a count of reasons. Explain at least one substantive reason whenever a main conclusion is supported by several. Start with the central question or development. Show how the account progresses and how later ideas qualify earlier ones. Compare passages before generalizing. Where a later chapter distinguishes two cases, do not attribute a property specific to one case to both. Use evidence from across the selection. For a few chapters, cover each substantive chapter. Skip title pages and publication details. Distinguish speakers and preserve exceptions. If the chapters are unrelated, describe their separate contributions. Avoid lists of examples. Do not request roles, links, folds or a new order.`
      : intent.kind === "argument"
        ? "Reconstruct the central argument of " +
          (intent.scope === "selection"
            ? "the reader’s exact selection. Use nearby text to explain what establishes or qualifies it. Discuss only that argument, without summarizing the chapter. Cite the selected sentence itself at least once. Aim for 3–5 steps, each citing just one or two sentences"
            : intent.scope === "chapters"
              ? "the selected chapters in 4–8 steps. Connect their arguments only where supported and include evidence from different chapters when they develop the same claim"
              : "this " + intent.scope + " in 4–8 steps") +
          ". Prefer a short chain. Lead with the author's main claim. Identify its premises, the logical transition, the strongest relevant evidence and any counterexample, objection, reply or explicit limit. Where the author tests a rule with an example that contradicts it, identify the counterexample and what the author concludes from it. If an opponent is quoted, separate their objection and the author's reply. Cite the smallest span sufficient for each step, usually one or two sentences. Close with the precise conclusion the author can draw, preserving its scope. Include an unstated necessary assumption or a gap only when the cited reasoning warrants it, and explicitly mark this as your interpretation. Never manufacture an objection or present a quoted opponent's view as the author's. If the source contains no argument, return an empty points array."
        : intent.kind === "trace"
          ? "Trace the selected concept in its intended sense through the supplied work. Give 3–6 concise points in the author's original order, fewer if evidence is sparse. Start with the earliest substantive introduction you can support and include the first explicit definition if there is one. Distinguish a definition from a passing mention. Include the selected occurrence in context, then show how the author applies, qualifies, contrasts or revises the idea. Explain any explicit difference from the ordinary use of the term. Use one short sentence per point. Keep an example from another chapter in its own point with its own citation. Identify a connection to a related idea when supported. Preserve differences between the author's view and those of critics or editors. Skip tables of contents, indexes and editorial introductions. Do not invent a change of meaning, repeat a point, mention the reader's history or claim to have searched outside the supplied text."
          : intent.kind === "guide"
            ? `Answer in 3–5 short, connected points (${goalSize} total). Begin with the example or conclusion the reader wants first. Give each part of the goal a distinct answer, including the underlying principle, its reasons and its limits when relevant. When two passages make the same case, use the more informative one. A question is not an assertion. Distinguish hypothetical conditions from what the author says. Distinguish the author’s judgments from the views they quote.`
            : intent.level === "summary"
              ? summaryInstruction(intent.scope, language)
              : `Help the reader through the hardest parts of this ${intent.scope}. Choose 3–5 places where an inference, distinction, example or term needs unpacking (${expansionSize} total). Use fewer for a short passage. Explain the missing step and why it matters in everyday language, in source order. The original remains directly below. Do not retell the whole chapter, inventory its examples or praise the argument. Clearly mark any inference of your own.`;
  return [
    instruction,
    'Use direct prose. Avoid introductory labels, stock transitions, internal IDs and Markdown. Return {"points":[{"source":1,"text":"one claim supported by that numbered sentence"}]}. Cite a sentence again only when it supports a distinct part of the answer.',
    "Check each claim against its own citation, including every exception and qualification. Use precise contemporary wording for classifications, never adding an unsupported rank. Check the interpretation against the author's examples. Copy original technical and historical units of measure verbatim. Ordinary time words like years and days should be translated naturally. Never substitute a similar-looking unit or convert a quantity. Retain exact quantities, using unscaled decimal digits for large counts written in words. Check every place value and comparison against the citation. Never turn a qualitative likelihood into a numerical estimate. Keep the degree of certainty and who is making each claim clear.",
    intent.kind === "overview" || (intent.kind === "detail" && intent.level === "summary")
      ? 'Cite exactly one numbered sentence per point in "source". Omit "through". Narrow the point to what that sentence directly supports. Use a separate point with its own source number for a qualification in another passage.'
      : 'Each point must be supported by its citation. For consecutive sentences use two JSON integers as in {"source":12,"through":14,"text":"..."}. Use the smallest complete span. Keep to one paragraph where possible. A span may continue directly into adjacent prose, never across a heading, a chapter or a missing number.',
    ...(intent.kind === "argument"
      ? [
          'Every point must include "role" and "links". Choose role from claim (main thesis), premise (stated reason), evidence (observation), assumption (implicit premise you infer), inference (reasoning step), counterexample, objection, reply, limit (author’s own qualification), gap (a conclusion you judge under-supported), conclusion. Omit absent roles. Give the main claim or conclusion even in a short argument.',
          'Number steps by their order in the answer starting at 1. "links" is an array of earlier step numbers this step draws on, challenges, qualifies or answers. Give an empty array to independent claims. For example the third step might have "links":[1,2]. Include only direct links, normally one or two per step. Never put source sentence numbers in links. Do not request folds or a new reading order. Write one short sentence per step. Avoid repeating the same claim at the end.',
        ]
      : []),
    ...(intent.kind === "trace"
      ? [
          'Every point also needs a "role". Use "introduction" for the first substantive discussion, "definition" only for an explicit definition, "use" for an application, "development" for a refinement, "contrast" for a distinction or opposing view, "example" for an illustration, or "limit" for a qualification. Return {"points":[]} if unrelated. Never request a new order or folds.',
        ]
      : []),
    ...(intent.kind === "guide"
      ? [
          'For each point include "why": a short reading instruction explaining why to read that passage at this stage and how it connects to the previous one. If an unfamiliar prerequisite is needed, include "prerequisite": a one-sentence explanation drawn from the evidence. Distinguish the author’s terms from everyday usage. Prefer the strongest few excerpts and avoid repeating the same reason. Write both fields in the reader’s language.',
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
  const timing =
    intent.kind === "guide" && intent.minutes
      ? "The reader has " +
        String(intent.minutes) +
        " minutes for source passages. Prioritize essential evidence in that time. Use short, self-contained spans. The reader will calculate timing from the source."
      : "";
  const focusText =
    "selection" in intent
      ? "The reader selected " +
        JSON.stringify(intent.selection.quote) +
        " in " +
        JSON.stringify(scope.chapter.title) +
        "."
      : "";
  const boundary = scope.range
    ? "Use only these selected passages. The chapters can be nonconsecutive. Do not fill gaps from other chapters or from your own knowledge."
    : "";
  const header = [goal, timing, focusText, boundary, memory].join("\n");
  const instruction = answerInstruction(intent, language);
  const summary = intent.kind === "detail" && intent.level === "summary";
  const answerSchema = intent.kind === "overview" || summary ? singleSentence : guide;
  const foldPrompt = intent.kind === "guide" ? foldInstruction : "";
  const bodyBudget = budget - estimateTokens([header, instruction, foldPrompt].join("\n")) - 128;
  if (bodyBudget < 128) return overflow;
  const index = indexPassages(source, layer, scope, bodyBudget);
  const selectedIds: number[] = [];
  let rewritten = false;
  if ("selection" in intent) {
    const row = scope.rows.find((row) => row.id === scope.anchor.blockId);
    if (!row) return invalid;
    const match = matchQuote(row.text, scope.anchor);
    rewritten = match.kind !== "found" && !!scope.anchor.transformId;
    if (match.kind !== "found" && !rewritten) return invalid;
    for (const [n, passage] of index.passages) {
      if (passage.row !== row) continue;
      if (
        match.kind === "found" &&
        (passage.range.end <= match.range.start || passage.range.start >= match.range.end)
      )
        continue;
      selectedIds.push(n);
    }
  }
  const selectionHint = rewritten
    ? "The reader selected rewritten wording. Use the corresponding original paragraph, sentence(s) " +
      selectedIds.join(", ") +
      ". Cite that original and distinguish it from the rewrite."
    : selectedIds.length
      ? "The selection is in sentence(s) " + selectedIds.join(", ") + "."
      : "";
  const batches = readingBatches(
    index.rows,
    bodyBudget - estimateTokens(selectionHint),
    index.render,
  );
  const first = batches[0];
  if (!first) return overflow;
  const fold: Fold[] = [];
  const candidates = new Set(selectedIds);
  for (const n of selectedIds) {
    for (const adjacent of [n - 1, n + 1]) {
      if (index.passages.get(n)?.row === index.passages.get(adjacent)?.row)
        candidates.add(adjacent);
    }
  }
  const focus = new Set(selectedIds);
  const finish = async (answer: Guide, allowed: Set<number>, material: string) => {
    let draft = resolveGuide(index, answer, allowed, fold, intent, focus);
    if (draft === "missingSelection") {
      const correction =
        "The previous answer omitted the selected passage. Cite at least one of the indicated selection sentences directly, or return an empty points array if the passage does not support the requested analysis.\n" +
        material;
      if (estimateTokens(correction) > budget) return overflow;
      const reply = await complete(correction);
      if (typeof reply !== "string") return reply;
      const next = readJSON(reply);
      if (!guide.Check(next)) return invalid;
      draft = resolveGuide(index, next, allowed, fold, intent, focus);
      if (draft === "missingSelection")
        return { kind: "failed" as const, reason: "noEvidence" as const };
    }
    if (!draft) return invalid;
    // A longer synopsis can duplicate claims across multiple points. Recheck
    // only its citations, without repeating the source scan.
    const condense =
      summary &&
      (draft.points.length > 2 ||
        draft.points.some((p) =>
          isCjkLanguage(language) ? p.text.length > 110 : p.text.split(/\s+/u).length > 60,
        ));
    if (
      (condense ||
        intent.kind === "trace" ||
        intent.kind === "argument" ||
        intent.kind === "overview" ||
        (intent.kind === "guide" &&
          (intent.scope === "chapters" || scope.range?.transfers?.length))) &&
      draft.points.length
    ) {
      const verified = await reviewAnalysis(
        draft,
        language,
        budget,
        complete,
        (reference) => {
          const numbers = index.byBlock.get(reference.blockId);
          const first = numbers?.[0];
          const start = first && index.passages.get(first);
          if (!start) return {};
          const match = matchQuote(start.row.text, reference);
          const selected =
            match.kind === "found"
              ? numbers.find((n) => (index.passages.get(n)?.range.end ?? 0) > match.range.start)
              : undefined;
          // An opening pronoun often refers to the end of the preceding paragraph.
          // These sentences clarify the subject and are never themselves cited.
          const before: string[] = [];
          if (selected !== undefined) {
            for (const n of [selected - 1, selected - 2]) {
              const previous = index.passages.get(n);
              if (
                !previous ||
                (previous.row !== start.row &&
                  index.previousParagraph.get(start.row.id) !== previous.row.id)
              )
                break;
              before.unshift(previous.row.text.slice(previous.range.start, previous.range.end));
            }
          }
          return {
            headings: start.units.length
              ? start.units.map((u) => u.title)
              : [scope.titles.get(reference.blockId) ?? scope.chapter.title],
            ...(before.length && { before: before.join(" ") }),
          };
        },
        intent.kind === "guide" ? { goal: intent.goal } : { condense },
      );
      if ("kind" in verified) return verified;
      return checkQuantities(verified, budget, complete);
    }
    return checkQuantities(draft, budget, complete);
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
  const rows = "Numbered source sentences. Blank lines separate paragraphs. " + selectionHint;
  // On long sources, separate evidence selection from reasoning about the reading path.
  if (
    batches.length === 1 &&
    (intent.kind === "detail" || estimateTokens(first.prompt) <= 12_000)
  ) {
    const numbers = new Set([...first.passages.keys()].map(Number));
    const material = [instruction, foldPrompt, header, rows, first.prompt].join("\n");
    const result = await request<Guide>(material, answerSchema);
    if ("kind" in result) return result;
    if (!collectFolds(result.data, numbers)) return invalid;
    return finish(result.data, numbers, material);
  }
  for (const [i, batch] of batches.entries()) {
    progress(i, batches.length);
    const numbers = new Set([...batch.passages.keys()].map(Number));
    const focus =
      intent.kind === "argument"
        ? "the central thesis, its necessary premises, inferential steps, examples and counterexamples, objections, replies, scope limits, and conclusion, especially near the reader's selection"
        : intent.kind === "trace"
          ? "the selected concept: its earliest substantive introduction and first definition, its meaning at the selected occurrence, later developments, related arguments, exceptions and contrasting uses. Look for synonyms and distinguish the author's ideas from commentary, contents lists and indexes"
          : intent.kind === "guide"
            ? "the reader's goal, including essential context, restrictions, examples and contrary evidence"
            : intent.kind === "overview"
              ? "the strongest claims or events in each selected chapter, their essential qualifications, and the relationship between chapters"
              : intent.level === "summary"
                ? "the central claims or events and their essential qualifications"
                : "the main inferences and difficult passages that need explanation";
    const scanPrompt = `Read part ${String(i + 1)} of ${String(batches.length)}. Locate the strongest primary evidence for ${focus}. Prefer the author's own argument to editorial summaries. Select up to ${intent.kind === "argument" || intent.kind === "overview" ? "20" : "12"} sentences. Return {"passages":[1,2]} using numbers from this part or an empty array if irrelevant. Do not write the answer yet.`;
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
    for (const n of [...numbers].sort((a, b) => a - b)) {
      const passage = index.passages.get(n);
      if (!passage) throw Error("A selected sentence is missing.");
      const { row, range, units } = passage;
      const paragraph = paragraphs.get(row) ?? {
        within: units.length
          ? Object.fromEntries(units.map((unit) => [unit.name, unit.title]))
          : { chapter: scope.titles.get(row.id) ?? scope.chapter.title },
        sentences: {},
      };
      paragraph.sentences[n] = row.text.slice(range.start, range.end);
      paragraphs.set(row, paragraph);
    }
    return [
      instruction,
      header,
      selectionHint,
      "Selected paragraphs. Each 'within' maps enclosing unit IDs to their titles. Sentence numbers are the keys of 'sentences'.",
      ...[...paragraphs.values()].map((row) => JSON.stringify(row)),
    ].join("\n");
  };
  const prompt = assemble(joined);
  const fits = estimateTokens(prompt) <= budget;
  const material = fits ? prompt : assemble(candidates);
  const result = await request<Guide>(material, answerSchema);
  if ("kind" in result) return result;
  return finish(result.data, fits ? joined : candidates, material);
}
