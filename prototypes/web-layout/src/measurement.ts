/**
 * Compares Pretext's predicted paragraph heights with WebKit's layout of the same
 * text. Each paragraph is painted with the CSS Pretext assumes: the same `font`
 * string, a pixel `line-height`, `overflow-wrap: break-word`, `white-space: normal`,
 * `word-break: normal` and default kerning, letter spacing and word spacing.
 */

import {
  layout,
  layoutWithLines,
  prepare,
  prepareWithSegments,
  type PreparedText,
} from "@chenglou/pretext";
import {
  materializeRichInlineLineRange,
  measureRichInlineStats,
  prepareRichInline,
  type PreparedRichInline,
  walkRichInlineLineRanges,
} from "@chenglou/pretext/rich-inline";
import { corpus, type CorpusKind, type CorpusParagraph } from "./corpus";
import { TextIndex } from "./lines";

export interface FamilySpec {
  /** The primary family the results are reported under. */
  readonly family: string;
  /** The CSS and canvas family list, with a named font for each script. */
  readonly stack: string;
  readonly corpora: readonly CorpusKind[];
}

/**
 * A control run: the same comparison with one setting changed, to show which
 * departures from Pretext's assumptions produce errors and how large they are.
 */
export interface ControlSpec {
  readonly name: string;
  /** CSS declarations applied to the painted paragraphs only; Pretext does not see them. */
  readonly domStyle?: Readonly<Record<string, string>>;
  readonly families: readonly FamilySpec[];
  readonly widths?: readonly number[];
}

export interface MeasureOptions {
  readonly families: readonly FamilySpec[];
  readonly controls: readonly ControlSpec[];
  readonly sizes: readonly number[];
  readonly widths: readonly number[];
  readonly lineHeightRatio: number;
  readonly codeFamily: string;
  readonly codeScale: number;
}

const iowan: FamilySpec = {
  family: "Iowan Old Style",
  stack: '"Iowan Old Style", "Songti SC"',
  corpora: ["english", "mixed"],
};
const pingFang: FamilySpec = {
  family: "PingFang SC",
  stack: '"PingFang SC"',
  corpora: ["chinese", "mixed"],
};

export const defaultMeasureOptions: MeasureOptions = {
  families: [
    iowan,
    { family: "Charter", stack: '"Charter", "Songti SC"', corpora: ["english", "mixed"] },
    { family: "Avenir Next", stack: '"Avenir Next", "PingFang SC"', corpora: ["english", "mixed"] },
    {
      family: "Helvetica Neue",
      stack: '"Helvetica Neue", "PingFang SC"',
      corpora: ["english", "mixed"],
    },
    { family: "Georgia", stack: '"Georgia", "Songti SC"', corpora: ["english", "mixed"] },
    pingFang,
    { family: "Songti SC", stack: '"Songti SC"', corpora: ["chinese", "mixed"] },
  ],
  controls: [
    { name: "text-wrap: pretty", domStyle: { "text-wrap": "pretty" }, families: [iowan, pingFang] },
    { name: "hyphens: auto", domStyle: { hyphens: "auto" }, families: [iowan] },
    {
      name: "overflow-wrap: normal",
      domStyle: { "overflow-wrap": "normal" },
      families: [iowan, pingFang],
    },
    {
      name: "text-rendering: optimizeLegibility",
      domStyle: { "text-rendering": "optimizeLegibility" },
      families: [iowan, pingFang],
    },
    {
      name: "system-ui family",
      families: [
        { family: "system-ui", stack: "system-ui", corpora: ["english", "chinese", "mixed"] },
      ],
    },
    {
      name: "fractional widths",
      families: [iowan, pingFang],
      widths: [200.3, 280.7, 333.33, 479.9],
    },
  ],
  sizes: [14, 16, 18, 22, 28, 36],
  widths: [200, 280, 360, 480, 640],
  lineHeightRatio: 1.6,
  codeFamily: '"Menlo"',
  codeScale: 0.875,
};

export interface CaseResult {
  readonly variant: string;
  readonly family: string;
  readonly paragraph: string;
  readonly kind: CorpusKind;
  readonly size: number;
  readonly width: number;
  readonly lineHeight: number;
  readonly predictedHeight: number;
  readonly predictedLines: number;
  readonly actualHeight: number;
  readonly actualLines: number;
}

export interface Stats {
  readonly cases: number;
  readonly exact: number;
  readonly meanErrorPx: number;
  readonly maxErrorPx: number;
  readonly meanErrorLines: number;
  readonly maxErrorLines: number;
  /** Cases where Pretext predicted more lines than WebKit laid out. */
  readonly over: number;
  /** Cases where Pretext predicted fewer lines than WebKit laid out. */
  readonly under: number;
}

export interface Mismatch extends CaseResult {
  /** First line on which the two layouts break differently. */
  readonly firstDifferentLine: number;
  readonly pretextLineEnd: string;
  readonly webkitLineEnd: string;
  /** Pretext's width for its version of that line, and WebKit's width for the same text. */
  readonly pretextLineWidth: number;
  readonly webkitWidthOfPretextLine: number;
}

export interface FamilyAvailability {
  readonly family: string;
  readonly available: boolean;
}

export interface MeasureReport {
  readonly options: MeasureOptions;
  readonly availability: readonly FamilyAvailability[];
  readonly byFamily: Record<string, Record<string, Stats>>;
  readonly bySize: Record<string, Stats>;
  readonly overall: Stats;
  readonly heightNotMultipleOfLineHeight: number;
  readonly mismatches: readonly Mismatch[];
  readonly controls: readonly {
    name: string;
    families: string[];
    stats: Stats;
    examples: readonly Mismatch[];
  }[];
  readonly timing: { prepareMs: number; layoutMs: number; domMs: number };
}

/** A family is available when it changes the width of a test string against two fallbacks. */
export function familyAvailable(family: string): boolean {
  const context = document.createElement("canvas").getContext("2d");
  if (context === null) throw new Error("Canvas 2D is unavailable");
  const sample = "abcdefghijklmnopqrstuvwxyz ABCDEFGHIJKLM 0123456789 汉字排版测试";
  return ["monospace", "serif"].some((fallback) => {
    context.font = `32px ${fallback}`;
    const base = context.measureText(sample).width;
    context.font = `32px "${family}", ${fallback}`;
    return context.measureText(sample).width !== base;
  });
}

function stats(results: readonly CaseResult[]): Stats {
  let sumPx = 0;
  let maxPx = 0;
  let sumLines = 0;
  let maxLines = 0;
  let exact = 0;
  let over = 0;
  let under = 0;
  for (const result of results) {
    const px = Math.abs(result.predictedHeight - result.actualHeight);
    const lines = Math.abs(result.predictedLines - result.actualLines);
    sumPx += px;
    maxPx = Math.max(maxPx, px);
    sumLines += lines;
    maxLines = Math.max(maxLines, lines);
    if (lines === 0) exact++;
    if (result.predictedLines > result.actualLines) over++;
    if (result.predictedLines < result.actualLines) under++;
  }
  const n = Math.max(results.length, 1);
  return {
    cases: results.length,
    exact,
    meanErrorPx: sumPx / n,
    maxErrorPx: maxPx,
    meanErrorLines: sumLines / n,
    maxErrorLines: maxLines,
    over,
    under,
  };
}

function bodyFont(size: number, stack: string): string {
  return `${String(size)}px ${stack}`;
}

function codeFont(size: number, options: MeasureOptions, stack: string): string {
  return `${String(Math.round(size * options.codeScale))}px ${options.codeFamily}, ${stack}`;
}

function paint(
  paragraph: CorpusParagraph,
  size: number,
  width: number,
  lineHeight: number,
  stack: string,
  options: MeasureOptions,
  domStyle: Readonly<Record<string, string>>,
): HTMLDivElement {
  const element = document.createElement("div");
  element.className = "measure-case";
  for (const [property, value] of Object.entries(domStyle)) {
    element.style.setProperty(property, value);
  }
  element.style.font = bodyFont(size, stack);
  element.style.lineHeight = `${String(lineHeight)}px`;
  element.style.width = `${String(width)}px`;
  for (const run of paragraph.runs) {
    if (run.code === true) {
      const code = document.createElement("code");
      code.style.font = codeFont(size, options, stack);
      code.style.lineHeight = "1";
      code.textContent = run.text;
      element.append(code);
    } else {
      element.append(run.text);
    }
  }
  return element;
}

type Prepared =
  { kind: "plain"; prepared: PreparedText } | { kind: "rich"; prepared: PreparedRichInline };

function prepareParagraph(
  paragraph: CorpusParagraph,
  size: number,
  stack: string,
  options: MeasureOptions,
): Prepared {
  const onlyRun = paragraph.runs.length === 1 ? paragraph.runs[0] : undefined;
  if (onlyRun !== undefined && onlyRun.code !== true) {
    return { kind: "plain", prepared: prepare(onlyRun.text, bodyFont(size, stack)) };
  }
  return {
    kind: "rich",
    prepared: prepareRichInline(
      paragraph.runs.map((run) => ({
        text: run.text,
        font: run.code === true ? codeFont(size, options, stack) : bodyFont(size, stack),
      })),
    ),
  };
}

function predictLines(prepared: Prepared, width: number, lineHeight: number): number {
  return prepared.kind === "plain"
    ? layout(prepared.prepared, width, lineHeight).lineCount
    : measureRichInlineStats(prepared.prepared, width).lineCount;
}

/** Pretext's lines for one case, as text and width. */
function pretextLines(
  paragraph: CorpusParagraph,
  size: number,
  width: number,
  lineHeight: number,
  stack: string,
  options: MeasureOptions,
): { text: string; width: number }[] {
  const onlyRun = paragraph.runs.length === 1 ? paragraph.runs[0] : undefined;
  if (onlyRun !== undefined && onlyRun.code !== true) {
    const prepared = prepareWithSegments(onlyRun.text, bodyFont(size, stack));
    return layoutWithLines(prepared, width, lineHeight).lines.map((line) => ({
      text: line.text,
      width: line.width,
    }));
  }
  const prepared = prepareRichInline(
    paragraph.runs.map((run) => ({
      text: run.text,
      font: run.code === true ? codeFont(size, options, stack) : bodyFont(size, stack),
    })),
  );
  const lines: { text: string; width: number }[] = [];
  walkRichInlineLineRanges(prepared, width, (range) => {
    const line = materializeRichInlineLineRange(prepared, range);
    lines.push({
      text: line.fragments
        .map((fragment) => (fragment.gapBefore > 0 ? " " : "") + fragment.text)
        .join(""),
      width: line.width,
    });
  });
  return lines;
}

/** WebKit's lines for a painted case, read character by character. */
function webkitLines(element: HTMLElement, lineHeight: number): string[] {
  const index = new TextIndex(element);
  const top = element.getBoundingClientRect().top;
  const text = index.nodes.map((node) => node.data).join("");
  const lines: string[] = [];
  const range = document.createRange();
  let currentLine = 0;
  let current = "";
  for (let offset = 0; offset < index.length; offset++) {
    const rect = index.charRect(offset, range);
    const line =
      rect === null ? currentLine : Math.floor(((rect.top + rect.bottom) / 2 - top) / lineHeight);
    if (line !== currentLine) {
      lines.push(current);
      current = "";
      currentLine = line;
    }
    current += text[offset] ?? "";
  }
  lines.push(current);
  return lines;
}

function naturalWidth(text: string, reference: HTMLElement): number {
  const span = document.createElement("span");
  span.style.font = reference.style.font;
  span.style.whiteSpace = "pre";
  span.textContent = text.trimEnd();
  reference.parentElement?.append(span);
  const width = span.getBoundingClientRect().width;
  span.remove();
  return width;
}

function diagnose(
  result: CaseResult,
  paragraph: CorpusParagraph,
  element: HTMLDivElement,
  stack: string,
  options: MeasureOptions,
): Mismatch {
  const predicted = pretextLines(
    paragraph,
    result.size,
    result.width,
    result.lineHeight,
    stack,
    options,
  );
  const actual = webkitLines(element, result.lineHeight);
  let line = 0;
  while (
    line < Math.min(predicted.length, actual.length) &&
    (predicted[line]?.text.trim() ?? "") === (actual[line]?.trim() ?? "")
  ) {
    line++;
  }
  const pretextLine = predicted[line];
  const tail = (text: string | undefined) => (text ?? "").trimEnd().slice(-24);
  return {
    ...result,
    firstDifferentLine: line,
    pretextLineEnd: tail(pretextLine?.text),
    webkitLineEnd: tail(actual[line]),
    pretextLineWidth: pretextLine?.width ?? 0,
    webkitWidthOfPretextLine:
      pretextLine === undefined ? 0 : naturalWidth(pretextLine.text, element),
  };
}

interface CaseRun {
  readonly results: CaseResult[];
  readonly mismatches: Mismatch[];
  readonly heightNotMultipleOfLineHeight: number;
  readonly timing: { prepareMs: number; layoutMs: number; domMs: number };
}

/**
 * Predicts and lays out every paragraph of the families' corpora at every size and
 * width. Up to `diagnoseLimit` mismatches are diagnosed line by line.
 */
function runCases(
  host: HTMLElement,
  variant: string,
  families: readonly FamilySpec[],
  widths: readonly number[],
  options: MeasureOptions,
  domStyle: Readonly<Record<string, string>>,
  diagnoseLimit: number,
): CaseRun {
  const results: CaseResult[] = [];
  const mismatches: Mismatch[] = [];
  const timing = { prepareMs: 0, layoutMs: 0, domMs: 0 };
  let heightNotMultipleOfLineHeight = 0;

  for (const spec of families) {
    const paragraphs = corpus.filter((paragraph) => spec.corpora.includes(paragraph.kind));
    const painted: {
      element: HTMLDivElement;
      result: Omit<CaseResult, "actualHeight" | "actualLines">;
      paragraph: CorpusParagraph;
    }[] = [];
    for (const paragraph of paragraphs) {
      for (const size of options.sizes) {
        const lineHeight = Math.round(size * options.lineHeightRatio);
        let started = performance.now();
        const prepared = prepareParagraph(paragraph, size, spec.stack, options);
        timing.prepareMs += performance.now() - started;
        for (const width of widths) {
          started = performance.now();
          const predictedLines = predictLines(prepared, width, lineHeight);
          timing.layoutMs += performance.now() - started;
          painted.push({
            element: paint(paragraph, size, width, lineHeight, spec.stack, options, domStyle),
            paragraph,
            result: {
              variant,
              family: spec.family,
              paragraph: paragraph.id,
              kind: paragraph.kind,
              size,
              width,
              lineHeight,
              predictedLines,
              predictedHeight: predictedLines * lineHeight,
            },
          });
        }
      }
    }

    const started = performance.now();
    host.replaceChildren(...painted.map((entry) => entry.element));
    const heights = painted.map((entry) => entry.element.getBoundingClientRect().height);
    timing.domMs += performance.now() - started;

    for (const [i, entry] of painted.entries()) {
      const actualHeight = heights[i] ?? 0;
      const actualLines = Math.round(actualHeight / entry.result.lineHeight);
      if (Math.abs(actualHeight - actualLines * entry.result.lineHeight) > 0.5) {
        heightNotMultipleOfLineHeight++;
      }
      const result: CaseResult = { ...entry.result, actualHeight, actualLines };
      results.push(result);
      if (actualLines !== result.predictedLines && mismatches.length < diagnoseLimit) {
        mismatches.push(diagnose(result, entry.paragraph, entry.element, spec.stack, options));
      }
    }
  }
  host.replaceChildren();
  return { results, mismatches, heightNotMultipleOfLineHeight, timing };
}

export function measure(host: HTMLElement, options: MeasureOptions): MeasureReport {
  const availability = options.families.map((spec) => ({
    family: spec.family,
    available: familyAvailable(spec.family),
  }));
  const baseline = runCases(
    host,
    "baseline",
    options.families,
    options.widths,
    options,
    {},
    Number.POSITIVE_INFINITY,
  );
  const results = baseline.results;

  const byFamily: Record<string, Record<string, Stats>> = {};
  for (const spec of options.families) {
    const own = results.filter((result) => result.family === spec.family);
    const entry: Record<string, Stats> = { all: stats(own) };
    for (const kind of spec.corpora)
      entry[kind] = stats(own.filter((result) => result.kind === kind));
    byFamily[spec.family] = entry;
  }
  const bySize: Record<string, Stats> = {};
  for (const size of options.sizes) {
    bySize[String(size)] = stats(results.filter((result) => result.size === size));
  }

  const controls = options.controls.map((control) => {
    const run = runCases(
      host,
      control.name,
      control.families,
      control.widths ?? options.widths,
      options,
      control.domStyle ?? {},
      5,
    );
    return {
      name: control.name,
      families: control.families.map((spec) => spec.family),
      stats: stats(run.results),
      examples: run.mismatches,
    };
  });

  return {
    options,
    availability,
    byFamily,
    bySize,
    overall: stats(results),
    heightNotMultipleOfLineHeight: baseline.heightNotMultipleOfLineHeight,
    mismatches: baseline.mismatches,
    controls,
    timing: baseline.timing,
  };
}
