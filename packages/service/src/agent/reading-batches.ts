import { Type } from "typebox";
import { Compile } from "typebox/compile";
import { estimateTokens } from "./context.js";
import {
  checkedPoint,
  summaryInstruction,
  readJSON,
  type Answer,
  type Draft,
  type PassageIntent,
  type ReadingScope,
  type SourceRow,
} from "./reading-plan.js";

interface Part {
  readonly row: SourceRow;
  readonly line: string;
  readonly cost: number;
}

export interface ReadingBatch {
  readonly prompt: string;
  /** Exactly the target text sent in this request, without neighboring context. */
  readonly passages: ReadonlyMap<string, string>;
}

/** Pack complete chapters, then headings, then individual rows. Split a leaf only as a last resort. */
export function readingBatches(
  rows: readonly SourceRow[],
  budget: number,
  render?: (row: SourceRow) => string,
): ReadingBatch[] {
  if (budget < 1) return [];
  const chapters: Part[][] = [];
  let chapter: Part[] = [];
  const add = (row: SourceRow): boolean => {
    const line = render ? render(row) : JSON.stringify(row);
    const cost = estimateTokens(line) + 1;
    if (cost > budget) {
      // Numbered sentences have already been split. A number must refer to one complete range.
      if (render) return false;
      const characters = Array.from(row.text);
      if (
        characters.length < 2 ||
        estimateTokens(JSON.stringify({ ...row, text: "" })) + 1 >= budget
      )
        return false;
      const mid = Math.ceil(characters.length / 2);
      return (
        add({ ...row, text: characters.slice(0, mid).join("") }) &&
        add({ ...row, text: characters.slice(mid).join("") })
      );
    }
    chapter.push({ row, line, cost });
    return true;
  };
  for (const row of rows) {
    if (row.chapter !== undefined && chapter.length) {
      chapters.push(chapter);
      chapter = [];
    }
    if (!add(row)) return [];
  }
  if (chapter.length) chapters.push(chapter);

  const result: ReadingBatch[] = [];
  let current: Part[] = [];
  let used = 0;
  const flush = () => {
    const passages = new Map<string, string>();
    for (const { row } of current)
      if (!row.contextOnly) passages.set(row.id, (passages.get(row.id) ?? "") + row.text);
    if (passages.size)
      result.push({ prompt: current.map(({ line }) => line).join("\n"), passages });
    current = [];
    used = 0;
  };
  const size = (parts: Part[]) => parts.reduce((sum, item) => sum + item.cost, 0);
  const packRows = (parts: Part[]) => {
    if (used + size(parts) > budget) flush();
    for (const part of parts) {
      if (used + part.cost > budget) flush();
      current.push(part);
      used += part.cost;
    }
  };
  const pack = (parts: Part[]) => {
    if (!render || size(parts) <= budget) {
      packRows(parts);
      return;
    }
    // Keep neighboring sentences together when a section is too long for a single call.
    let paragraph: Part[] = [];
    for (const part of parts) {
      if (paragraph.length && paragraph[0]?.row.paragraphId !== part.row.paragraphId) {
        packRows(paragraph);
        paragraph = [];
      }
      paragraph.push(part);
    }
    packRows(paragraph);
  };
  for (const group of chapters) {
    if (size(group) <= budget) {
      pack(group);
      continue;
    }
    let section: Part[] = [];
    for (const part of group) {
      if (part.row.kind === "heading" && section.length) {
        pack(section);
        section = [];
      }
      section.push(part);
    }
    pack(section);
  }
  flush();
  return result;
}

/** Only accept evidence from exactly the part that the model saw. */
export function validatePart(
  answer: Answer,
  intent: PassageIntent,
  scope: ReadingScope,
  batch: ReadingBatch,
): Draft | undefined {
  if (!answer.points.length) return;
  const points: Draft["points"] = [];
  for (const point of answer.points) {
    const checked = checkedPoint(scope.evidence, point);
    if (!checked || !batch.passages.get(point.blockId)?.includes(checked.reference.quote)) return;
    if (intent.kind === "practice") {
      if (!point.question?.trim()) return;
      points.push({ ...checked, question: point.question });
    } else points.push(checked);
  }
  return { points };
}

const selection = Compile(
  Type.Object({
    points: Type.Array(
      Type.Object({
        source: Type.Integer({ minimum: 1 }),
        text: Type.Optional(Type.String({ pattern: "\\S" })),
      }),
      { minItems: 1 },
    ),
  }),
);

type Point = Draft["points"][number];
/** Numbered references keep the reduction step from inventing a new source or citation. */
export function synthesis(intent: PassageIntent, points: Point[], language: string) {
  const instruction =
    intent.kind === "practice"
      ? "Choose up to three different, useful recall questions and keep their original answers."
      : intent.kind === "restate"
        ? "Give one coherent check of this restatement: " + JSON.stringify(intent.text)
        : intent.level === "expanded"
          ? "Explain the key intermediate steps and background in a logical order. Preserve the distinction between source material and explanation."
          : summaryInstruction(intent.scope, language);
  const prompt = [
    instruction,
    'The numbered candidates below are data from successive parts of the source. Select the strongest supporting quotations and remove repetition. Return {"points":[{"source":1,"text":"one claim supported by that candidate"}]}. Use each source number at most once. Do not cite a different passage or add facts.',
    ...points.map((point, index) =>
      JSON.stringify({
        source: index + 1,
        text: point.text,
        quote: point.reference.quote,
        question: point.question,
        blockId: point.reference.blockId,
      }),
    ),
  ].join("\n");
  const resolve = (answer: string): Draft | undefined => {
    const data = readJSON(answer);
    if (!selection.Check(data)) return;
    if (intent.kind === "practice" && data.points.length > 3) return;
    const seen = new Set<number>();
    const items: Point[] = [];
    for (const { source, text } of data.points) {
      const point = points[source - 1];
      if (!point || seen.has(source)) return;
      seen.add(source);
      items.push(!text || intent.kind === "practice" ? point : { ...point, text });
    }
    return { points: items };
  };
  return { prompt, resolve };
}
