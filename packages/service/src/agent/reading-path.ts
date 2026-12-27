import {
  selectorFor,
  type Anchor,
  type ReadingPath,
  type ReadingStep,
  type TextRange,
} from "@margent/document";
import type { SourceRow } from "./reading-plan.js";

interface Passage {
  readonly row: SourceRow;
  readonly range: TextRange;
  readonly units: readonly object[];
}

export interface RouteSeed {
  point: number;
  first: number;
  last: number;
  why?: string;
  prerequisite?: string;
}

/** Planning estimates for the source language. Count an ideograph once even next to Latin words. */
export function readingMilliseconds(text: string): number {
  let characters = 0;
  const prose = text.replace(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu,
    () => {
      characters++;
      return " ";
    },
  );
  const words = prose.match(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  return Math.max(1, characters * 200 + words * 300);
}

/**
 * Reserve complete cited spans first. Give each stop context in both directions, never
 * charging twice for the same sentence, crossing a section boundary or cutting a claim.
 * With no time limit, show the cited paragraphs. An explicit budget can extend the route
 * as far as the surrounding section. The model never estimates lengths or writes excerpts.
 */
export function planPath(
  passages: ReadonlyMap<number, Passage>,
  previousParagraph: ReadonlyMap<string, string>,
  seeds: readonly RouteSeed[],
  minutes?: number,
): ReadingPath {
  const taken = new Set<number>();
  const costs = new Map<number, number>();
  const cost = (id: number, p: Passage) => {
    const cached = costs.get(id);
    if (cached !== undefined) return cached;
    const value = readingMilliseconds(p.row.text.slice(p.range.start, p.range.end));
    costs.set(id, value);
    return value;
  };
  const seconds = (ms: number) => Math.ceil(ms / 1000);
  const steps: (RouteSeed & { ms: number; left: boolean; right: boolean })[] = [];
  let left = minutes === undefined ? Infinity : minutes * 60;
  let omitted = 0;
  for (const seed of seeds) {
    // Two distinct points can share part of a quotation. Preserve the union
    // and the earlier stop's priority, charging only for new source text.
    const overlap = steps.filter((s) => s.first <= seed.last && s.last >= seed.first);
    const first = Math.min(seed.first, ...overlap.map((s) => s.first));
    const last = Math.max(seed.last, ...overlap.map((s) => s.last));
    let ms = 0;
    for (let n = first; n <= last; n++) {
      const passage = passages.get(n);
      if (!passage) throw new Error("Missing citation in a reading path.");
      ms += cost(n, passage);
    }
    const additional = seconds(ms) - overlap.reduce((total, s) => total + seconds(s.ms), 0);
    if (additional > left) {
      omitted++;
      continue;
    }
    for (let n = first; n <= last; n++) taken.add(n);
    left -= additional;
    const prior = overlap[0];
    if (prior) {
      prior.first = first;
      prior.last = last;
      prior.ms = ms;
      if (!prior.prerequisite && seed.prerequisite) prior.prerequisite = seed.prerequisite;
      for (const entry of overlap.slice(1)) steps.splice(steps.indexOf(entry), 1);
    } else steps.push({ ...seed, ms, left: true, right: true });
  }
  const extend = (step: (typeof steps)[number], side: "left" | "right") => {
    const edge = side === "left" ? step.first : step.last;
    const id = edge + (side === "left" ? -1 : 1);
    const p = passages.get(id),
      before = passages.get(edge);
    if (
      !p ||
      !before ||
      taken.has(id) ||
      p.row.kind === "heading" ||
      (p.row !== before.row &&
        (side === "left"
          ? previousParagraph.get(before.row.id) !== p.row.id
          : previousParagraph.get(p.row.id) !== before.row.id)) ||
      (minutes === undefined && p.row !== before.row) ||
      (before.row !== p.row &&
        (p.units.at(-1) !== before.units.at(-1) ||
          p.row.kind !== "paragraph" ||
          before.row.kind !== "paragraph"))
    )
      return false;
    const ms = step.ms + cost(id, p);
    const additional = seconds(ms) - seconds(step.ms);
    if (additional > left) return false;
    left -= additional;
    taken.add(id);
    step.ms = ms;
    if (side === "left") step.first = id;
    else step.last = id;
    return true;
  };
  while (steps.some((s) => s.left || s.right)) {
    for (const step of steps) {
      if (step.left) step.left = extend(step, "left");
      if (step.right) step.right = extend(step, "right");
    }
  }
  const anchor = (id: number): Anchor => {
    const passage = passages.get(id);
    if (!passage) throw new Error("Missing boundary in a reading path.");
    return { blockId: passage.row.id, ...selectorFor(passage.row.text, passage.range) };
  };
  return {
    ...(minutes !== undefined && { minutes }),
    omitted,
    steps: steps.map(({ point, first, last, ms, why, prerequisite }): ReadingStep => ({
      point,
      from: anchor(first),
      to: anchor(last),
      seconds: seconds(ms),
      ...(why && { why }),
      ...(prerequisite && { prerequisite }),
    })),
  };
}
