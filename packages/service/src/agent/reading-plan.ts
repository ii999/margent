import { randomUUID } from "node:crypto";
import {
  arrangementTime,
  overlappingGoals,
  pointReferences,
  blockAnchor,
  blockText,
  chapterAnchor,
  chooseDetail,
  compose,
  indexLeafBlocks,
  leavesOf,
  sectionsOf,
  switchPatches,
  unitBlocks,
  type Anchor,
  type Block,
  type Chapter,
  type Patch,
  type PatchLayer,
  type ReadingPoint,
  type SourceVersion,
  type Transaction,
} from "@margent/document";
import type { ReadingIntent } from "@margent/protocol";
import { Type, type Static } from "typebox";
import { Compile } from "typebox/compile";
import { answerEvidence, sourceExcerpt, type AnswerEvidence } from "./evidence.js";
import { isCjkLanguage } from "./policy.js";

const text = Type.String({ minLength: 1, pattern: "\\S" });
const reference = Type.Object({ blockId: text, quote: text, text, question: Type.Optional(text) });
const PointList = Type.Array(reference);
const Plan = Type.Object({
  points: PointList,
});
const check = Compile(Plan);

export type PassageIntent = Exclude<ReadingIntent, { kind: "guide" }>;
export type Answer = Static<typeof Plan>;
export interface Draft {
  points: (ReadingPoint & { question?: string })[];
  fold?: { blockId: string; summary: string; scope: "chapter" | "section" }[];
  order?: string[][];
  chapterOrder?: string[];
}

export interface ReadingScope {
  readonly chapter: Chapter;
  readonly anchor: Anchor;
  readonly rows: readonly SourceRow[];
  readonly evidence: AnswerEvidence;
  readonly targets: ReadonlySet<string>;
  readonly groups: ReadonlyMap<string, readonly Block[]>;
  readonly chapterStarts: ReadonlyMap<string, Anchor>;
  readonly chapterBodies: ReadonlyMap<string, readonly Block[]>;
}

export interface SourceRow {
  readonly id: string;
  readonly text: string;
  readonly kind: string;
  readonly chapter?: string;
  readonly level?: number;
  readonly flagged?: true;
  readonly contextOnly?: true;
  readonly paragraphId?: string;
}

export function readingScope(
  source: SourceVersion,
  intent: ReadingIntent,
  readable: ReadonlySet<string>,
  flagged: ReadonlySet<string>,
): ReadingScope | undefined {
  const leaves = indexLeafBlocks(source);
  const chapterId =
    intent.kind === "detail" ? leaves.get(intent.blockId)?.chapterId : intent.chapterId;
  const chapter = source.chapters.find((entry) => entry.id === chapterId);
  if (!chapter) return;
  const chapters =
    intent.kind === "guide" && intent.scope === "document" ? source.chapters : [chapter];
  const groups = new Map<string, readonly Block[]>();
  const chapterStarts = new Map<string, Anchor>();
  const chapterBodies = new Map<string, readonly Block[]>();
  const rows: SourceRow[] = [];
  const targets = new Set<string>();
  const collect = (entry: Chapter, blocks: readonly Block[], contextOnly = false) => {
    const start = chapterAnchor(entry);
    for (const leaf of leavesOf(blocks)) {
      if (!readable.has(leaf.id) || !blockText(leaf).trim()) continue;
      if (!contextOnly) targets.add(leaf.id);
      rows.push({
        id: leaf.id,
        kind: leaf.type,
        text: blockText(leaf),
        ...(leaf.id === start?.blockId && { chapter: entry.title }),
        ...(leaf.type === "heading" && { level: leaf.level }),
        ...(flagged.has(leaf.id) && { flagged: true }),
        ...(contextOnly && { contextOnly: true }),
      });
    }
  };
  if (intent.kind === "practice" || intent.kind === "restate") {
    const selected = intent.selection;
    if (selected) {
      const all = [...leavesOf(chapter.blocks)];
      const i = all.findIndex((leaf) => leaf.id === selected.blockId);
      if (i < 0) return;
      collect(chapter, all.slice(Math.max(0, i - 2), i), true);
      collect(chapter, all.slice(i, i + 1));
      collect(chapter, all.slice(i + 1, i + 3), true);
    } else collect(chapter, chapter.blocks);
    const first = targets.values().next().value;
    const start = first && leaves.get(first);
    const anchor = start && blockAnchor(start.block);
    if (anchor) chapterStarts.set(anchor.blockId, anchor);
  } else if (intent.kind === "detail") {
    const blocks = unitBlocks(chapter, intent.scope, intent.blockId);
    // A summary must never hide a part of the work the model was not allowed to read.
    if (!blocks || [...leavesOf(blocks)].some(({ id }) => !readable.has(id))) return;
    if (intent.scope === "paragraph") {
      const all = [...leavesOf(chapter.blocks)];
      const i = all.findIndex(({ id }) => id === intent.blockId);
      collect(chapter, all.slice(Math.max(0, i - 2), i), true);
      collect(chapter, blocks);
      collect(chapter, all.slice(i + 1, i + 3), true);
    } else collect(chapter, blocks);
  } else {
    for (const entry of chapters) {
      const start = chapterAnchor(entry);
      if (!start || !readable.has(start.blockId)) continue;
      chapterStarts.set(start.blockId, start);
      if (
        intent.scope === "document" &&
        [...leavesOf(entry.blocks)].every(({ id }) => readable.has(id))
      )
        chapterBodies.set(start.blockId, entry.blocks);
      collect(entry, entry.blocks);
      for (const { heading, start, end } of sectionsOf(entry).byHeading.values()) {
        if (
          !readable.has(heading.id) ||
          ![...leavesOf(entry.blocks.slice(start, end))].every(({ id }) => readable.has(id))
        )
          continue;
        groups.set(heading.id, entry.blocks.slice(start, end));
      }
    }
  }
  const targetId =
    intent.kind === "detail"
      ? intent.blockId
      : intent.kind !== "guide" && intent.selection
        ? intent.selection.blockId
        : chapterStarts.keys().next().value;
  const target = targetId && leaves.get(targetId);
  const anchor = target && blockAnchor(target.block);
  if (!anchor || !targets.has(anchor.blockId)) return;
  return {
    chapter,
    anchor,
    rows,
    targets,
    groups,
    chapterStarts,
    chapterBodies,
    evidence: answerEvidence(leaves, (id) => targets.has(id), undefined, true),
  };
}

/** Keep a summary readable in the space of a short passage, even for a long chapter. */
export function summaryInstruction(
  scope: "chapter" | "section" | "paragraph",
  language: string,
): string {
  if (scope === "paragraph")
    return "Summarize the claim in one shorter sentence, preserving essential conditions. Return one point.";
  const target = isCjkLanguage(language) ? "about 140–220 characters" : "about 80–120 words";
  return `Give a compact summary of this ${scope} in 3–4 short sentences (${target} total, excluding quotes). Use fewer for a short passage. Lead with the author's central claim or the decisive event, even when it comes late in the text. Put essential limits and exceptions next. Keep the minimum reasoning or example needed to understand the claim. Select a few representative claims. Give each a single point, skipping secondary themes that would need their own citations. Distinguish the author's position from views being criticized. Each quote must directly support its point.`;
}

export function readingInstruction(intent: PassageIntent, language: string): string {
  const common =
    'Return a JSON object with "points", an array of {"text":"one concise point in plain text","blockId":"id","quote":"a unique, verbatim, contiguous excerpt from that block"}. Support each point with one exact excerpt. Copy quotes in their original language including punctuation. No Markdown, URLs or markup. Never cite contextOnly rows.';
  if (intent.kind === "practice")
    return (
      common +
      " Create one to three short, open recall questions about the material already read. Add a question string to every point, with its answer in text. Prefer passages where the reader asked for help or paused. Give enough context to understand each question later. " +
      (intent.selection
        ? "Focus on the reader's selection: " + JSON.stringify(intent.selection.quote)
        : "")
    );
  if (intent.kind === "restate")
    return (
      common +
      " Check the reader's restatement against the source. State what they got right and explain any missing qualifiers, mistakes or overclaims. Never present the reader's words as the author's. Text to assess: " +
      JSON.stringify({ passage: intent.selection.quote, restatement: intent.text })
    );
  return (
    common +
    (intent.level === "summary"
      ? " " + summaryInstruction(intent.scope, language)
      : " Explain missing steps, examples and necessary background in order. Add to the original without repeating it. Explicitly distinguish background from the author's own claims.") +
    ` Focus on the ${intent.scope} starting at ${intent.blockId}.`
  );
}

export function readJSON(answer: string): unknown {
  try {
    return JSON.parse(
      answer
        .trim()
        .replace(/^```(?:json)?\s*/iu, "")
        .replace(/\s*```$/u, ""),
    );
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

export function parsePlan(answer: string): Answer | undefined {
  const data = readJSON(answer);
  return check.Check(data) ? data : undefined;
}

export function checkedPoint(
  evidence: AnswerEvidence,
  item: Answer["points"][number],
): ReadingPoint | undefined {
  const excerpt = sourceExcerpt(evidence, item.blockId, item.quote);
  if (!excerpt) return;
  return { text: item.text.trim(), reference: { blockId: item.blockId, quote: excerpt.text } };
}

export function planChange(
  source: SourceVersion,
  layer: PatchLayer,
  intent: ReadingIntent,
  scope: ReadingScope,
  draft: Draft,
  now: number,
  profileIds?: readonly string[],
): { patch: Patch; transaction: Transaction } | undefined {
  const goalId = randomUUID();
  const createdAt =
    intent.kind === "detail" || intent.kind === "guide" ? arrangementTime(layer, now) : now;
  const header = (anchor: Anchor) => ({
    id: randomUUID(),
    author: "agent" as const,
    enabled: true,
    pinned: false,
    createdAt,
    anchor,
    trigger:
      intent.kind === "guide"
        ? { kind: "goal" as const, goalId }
        : { kind: "readerAction" as const },
  });
  const { points } = draft;
  if (!points.length) return;
  if (intent.kind === "practice") {
    const exercises: Patch[] = [];
    for (const point of points) {
      const question = point.question?.trim();
      if (!question) return;
      exercises.push({
        ...header(point.reference),
        kind: "annotation",
        operation: "exercise",
        question,
        answer: point.text,
        attempts: 0,
        intervalDays: 0,
        dueAt: now,
      });
    }
    const first = exercises[0];
    if (!first) return;
    return {
      patch: first,
      transaction: { operations: exercises.map((patch) => ({ type: "add", patch })) },
    };
  }
  if (intent.kind === "restate") {
    const own = header(intent.selection);
    const response = header(intent.selection);
    const note: Patch = {
      ...own,
      author: "reader",
      kind: "annotation",
      operation: "marginNote",
      note: [
        {
          type: "paragraph",
          id: own.id + ".note",
          content: [{ type: "text", text: intent.text.trim() }],
        },
      ],
    };
    const feedback: Patch = {
      ...response,
      kind: "annotation",
      operation: "insertBlocks",
      blocks: [
        {
          type: "callout",
          id: response.id + ".feedback",
          blocks: points.map((point, index) => ({
            id: response.id + "." + String(index),
            type: "paragraph",
            content: [
              { type: "text", text: point.text + " " },
              {
                type: "link",
                target: { kind: "location", blockId: point.reference.blockId },
                children: [{ type: "text", text: "“" + point.reference.quote + "”" }],
              },
            ],
          })),
        },
      ],
    };
    return {
      patch: feedback,
      transaction: {
        operations: [
          { type: "add", patch: note },
          { type: "add", patch: feedback },
        ],
      },
    };
  }
  if (intent.kind === "detail") {
    const patch = {
      ...header(scope.anchor),
      kind: "arrangement",
      operation: "detail",
      scope: intent.scope,
      level: intent.level,
      points,
    } as const;
    return { patch, transaction: chooseDetail(layer, intent, patch, scope.chapter) };
  }
  const guide = {
    ...header(scope.anchor),
    kind: "arrangement",
    operation: "guide",
    scope: intent.scope,
    goal: intent.goal.trim(),
    points,
    ...(profileIds && { profileIds }),
  } as const;
  const additions: Patch[] = [guide];
  const references = points.flatMap(pointReferences);
  const important = new Set(references.map(({ blockId }) => blockId));
  for (const reference of references) {
    if (
      !additions.some(
        (patch) =>
          patch.operation === "highlight" &&
          patch.anchor.blockId === reference.blockId &&
          patch.anchor.quote === reference.quote &&
          patch.anchor.prefix === reference.prefix &&
          patch.anchor.suffix === reference.suffix,
      )
    )
      additions.push({ ...header(reference), kind: "annotation", operation: "highlight" });
  }
  const folded = new Set<string>();
  for (const fold of draft.fold ?? []) {
    const kind = fold.scope;
    const blocks = (kind === "chapter" ? scope.chapterBodies : scope.groups).get(fold.blockId);
    const heading = scope.evidence.sourceBlock(fold.blockId);
    if (!blocks || !heading || (kind === "section" && heading.type !== "heading")) return;
    const anchor = blockAnchor(heading);
    const leaves = [...leavesOf(blocks)];
    // Protect cited, unread and already hidden passages from a conflicting recommendation.
    if (
      !anchor ||
      leaves.some(
        (leaf) =>
          important.has(leaf.id) ||
          (blockText(leaf).trim() && !scope.targets.has(leaf.id)) ||
          folded.has(leaf.id),
      )
    )
      continue;
    for (const { id } of leaves) folded.add(id);
    additions.push({
      ...header(anchor),
      kind: "arrangement",
      operation: "detail",
      scope: kind,
      level: "summary",
      points: [{ text: fold.summary.trim(), reference: anchor }],
    });
  }
  if (draft.chapterOrder) {
    const [anchor, ...following] = draft.chapterOrder.flatMap(
      (id) => scope.chapterStarts.get(id) ?? [],
    );
    if (
      !anchor ||
      following.length + 1 !== draft.chapterOrder.length ||
      draft.chapterOrder.some((id) => !scope.chapterBodies.has(id))
    )
      return;
    additions.push({
      ...header(anchor),
      kind: "arrangement",
      operation: "reorder",
      scope: "chapter",
      following,
    });
  }
  for (const group of draft.order ?? []) {
    const anchors = group.flatMap((id) => {
      const leaf = scope.evidence.sourceBlock(id);
      return leaf?.type === "heading" && scope.groups.has(id) ? (blockAnchor(leaf) ?? []) : [];
    });
    const [anchor, ...following] = anchors;
    if (!anchor || group.length !== anchors.length) return;
    const order = {
      ...header(anchor),
      kind: "arrangement",
      operation: "reorder",
      scope: "section",
      following,
    } as const;
    if (compose(source, { patches: [order] }).patches.get(order.id)?.status !== "arranged") return;
    additions.push(order);
  }
  const previous = overlappingGoals(layer, guide);
  return {
    patch: guide,
    transaction: {
      operations: [
        ...switchPatches(previous, false),
        ...additions.map((patch) => ({ type: "add" as const, patch })),
      ],
    },
  };
}
