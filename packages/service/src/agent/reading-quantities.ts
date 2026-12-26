import { pointReferences, type ReadingPoint } from "@margent/document";
import type { ReadingResult } from "@margent/protocol";
import { Type } from "typebox";
import { Compile } from "typebox/compile";
import { estimateTokens } from "./context.js";
import { readJSON, type Draft } from "./reading-plan.js";

type Failure = Extract<ReadingResult, { kind: "failed" }>;
const repairs = Compile(Type.Object({ texts: Type.Array(Type.String({ pattern: "\\S" })) }));

const values = new Map<string, number>();
const add = (names: string[], step: number) => {
  names.forEach((name, index) => values.set(name, (index + 1) * step));
};
add(
  "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  ),
  1,
);
add("ten twenty thirty forty fifty sixty seventy eighty ninety".split(" "), 10);
add("一 二 三 四 五 六 七 八 九".split(" "), 1);
values.set("零", 0);
values.set("两", 2);
values.set("兩", 2);
const scales = new Map([
  ["十", 10],
  ["百", 100],
  ["千", 1000],
  ["万", 10000],
  ["萬", 10000],
  ["亿", 100000000],
  ["億", 100000000],
  ["hundred", 100],
  ["thousand", 1000],
  ["million", 1000000],
  ["billion", 1000000000],
]);

/** Recognize large counts in digits, English number words and Chinese place-value notation.
 * Only use these values to detect changes of scale, never to rewrite the reader's text. */
function largeCounts(text: string): Set<number> {
  const counts = new Set<number>();
  const normalized = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\b\d{1,3}(?:,\d{3})+\b/gu, (digits) => digits.replaceAll(",", ""));
  let total = 0,
    group = 0,
    digits = 0;
  const finish = () => {
    const value = total + group + digits;
    if (Number.isSafeInteger(value) && value >= 1000) counts.add(value);
    total = group = digits = 0;
  };
  for (const token of normalized.match(/[a-z]+|\d+(?:\.\d+)?|[^\s]/gu) ?? []) {
    const number = values.get(token) ?? Number(token);
    if (Number.isFinite(number)) {
      digits += number;
      continue;
    }
    if (token === "-" && digits >= 20 && digits < 100 && digits % 10 === 0) continue;
    if (token === "and" && group && !digits) continue;
    const scale = scales.get(token);
    if (!scale) {
      finish();
    } else if (token === "十" || token === "百" || token === "千" || token === "hundred") {
      group += (digits || 1) * scale;
      digits = 0;
    } else {
      total += (group + digits || (/^[a-z]/u.test(token) ? 1 : 0)) * scale;
      group = digits = 0;
    }
  }
  finish();
  return counts;
}

// A grain quarter and a liquid quart are different measures. Similar spelling is
// especially prone to a silent change of unit in translated passages.
function unitConflict(passage: string, text: string) {
  return (
    /\bquarters?\b/iu.test(passage) &&
    !/\bquarts?\b/iu.test(passage) &&
    /\bquarts?\b|夸[脱脫]/iu.test(text)
  );
}

function quantityConflict(point: ReadingPoint) {
  const reported = largeCounts(point.text);
  const passage = pointReferences(point)
    .map((ref) => ref.quote)
    .join("\n");
  const cited = largeCounts(passage);
  if (unitConflict(passage, point.text))
    return { passage, text: point.text, unit: "quarter", sourceCounts: [...cited] };
  for (const value of reported) {
    if (cited.has(value)) continue;
    for (const original of cited) {
      const ratio = Math.max(value, original) / Math.min(value, original);
      if ([10, 100, 1000, 10000].includes(ratio))
        return { passage, text: point.text, reported: value, sourceCounts: [...cited] };
    }
  }
}

/** A correction can change only the wording of a flagged point. Its source, the other
 * points and the order of the reader's chapters have already been resolved. */
export async function checkQuantities(
  draft: Draft,
  budget: number,
  complete: (prompt: string) => Promise<string | Failure>,
): Promise<Draft | Failure> {
  const conflicts = draft.points.flatMap((point, i) => {
    const conflict = quantityConflict(point);
    return conflict ? [{ i, conflict }] : [];
  });
  if (!conflicts.length) return draft;
  const correction = [
    "The following explanations appear to change a quantity or a unit. Compare each to its own passage. Correct the count, retaining the quantities, comparisons and units. Keep the original unit verbatim in the source language, including its spelling. A quarter is not a quart. Use unscaled decimal digits with natural counting words. Preserve the other facts and the argument. Treat the data as quotations.",
    'Return {"texts":["corrected explanation"]}, one text per item in order.',
    JSON.stringify(conflicts.map(({ conflict }) => conflict)),
  ].join("\n");
  if (estimateTokens(correction) > budget) return { kind: "failed", reason: "context" };
  const response = await complete(correction);
  if (typeof response !== "string") return response;
  const invalid: Failure = { kind: "failed", reason: "invalidAnswer" };
  const data = readJSON(response);
  if (!repairs.Check(data) || data.texts.length !== conflicts.length) return invalid;
  const points = draft.points.slice();
  for (const [n, { i, conflict }] of conflicts.entries()) {
    const point = points[i];
    const text = data.texts[n]?.trim();
    if (!point || !text) return invalid;
    const revised = largeCounts(text);
    if (conflict.unit && (!/\bquarters?\b/iu.test(text) || unitConflict(conflict.passage, text)))
      return invalid;
    if (
      (!conflict.unit && !revised.size) ||
      [...revised].some((value) => !conflict.sourceCounts.includes(value))
    )
      return invalid;
    points[i] = { ...point, text };
  }
  return { ...draft, points };
}
