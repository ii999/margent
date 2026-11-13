/**
 * Entry point of the prototype page. It renders the sample chapter as pages and
 * exposes `window.layoutPrototype.call(name, argsJson)`, through which the Swift
 * harness runs scenarios and receives JSON results.
 */

import { sampleChapter } from "./chapter";
import { defaultMeasureOptions, measure, type MeasureOptions } from "./measurement";
import {
  applySpec,
  checkRenderedPages,
  measureGalley,
  type PageSpec,
  paginate,
  type Pagination,
  renderPages,
} from "./paginator";
import {
  blockPointAt,
  mapSelection,
  probeLine,
  selectBetweenPoints,
  selectByOffsets,
} from "./selection";

function requireElement(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`The page has no element matching ${selector}`);
  return element;
}

const reader = requireElement(".reader");
const galley = requireElement(".galley");
const pagesHost = requireElement(".pages");
const measureHost = requireElement(".measure-host");

let current: Pagination | null = null;

function currentPagination(): Pagination {
  if (current === null) throw new Error("Paginate before running this scenario");
  return current;
}

interface PaginateRequest {
  readonly spec: PageSpec;
  readonly anchorBlockId?: string;
}

export interface BoundaryCase {
  readonly kind: "divided" | "between-blocks";
  /** The page before the boundary; the boundary lies between it and the next page. */
  readonly page: number;
  readonly endBlockId: string;
  readonly startBlockId: string;
}

function boundaries(pagination: Pagination): BoundaryCase[] {
  const cases: BoundaryCase[] = [];
  for (let page = 0; page + 1 < pagination.pages.length; page++) {
    const last = pagination.pages[page]?.fragments.at(-1);
    const first = pagination.pages[page + 1]?.fragments[0];
    if (last === undefined || first === undefined) continue;
    cases.push({
      kind: last.blockId === first.blockId ? "divided" : "between-blocks",
      page,
      endBlockId: last.blockId,
      startBlockId: first.blockId,
    });
  }
  return cases;
}

async function runPaginate(request: PaginateRequest) {
  await document.fonts.ready;
  applySpec(reader, request.spec);
  const started = performance.now();
  const geometry = measureGalley(galley, sampleChapter);
  const measured = performance.now();
  const anchorIndex =
    request.anchorBlockId === undefined
      ? 0
      : sampleChapter.findIndex((block) => block.id === request.anchorBlockId);
  if (anchorIndex < 0) throw new Error(`No block has the id ${String(request.anchorBlockId)}`);
  const pagination = paginate(geometry, request.spec, { blockIndex: anchorIndex, line: 0 });
  const paginated = performance.now();
  renderPages(
    pagesHost,
    pagination,
    sampleChapter,
    pagination.pages.map((page) => page.index),
  );
  const checks = checkRenderedPages(pagesHost, pagination);
  const rendered = performance.now();
  current = pagination;
  return {
    spec: request.spec,
    anchorBlockId: sampleChapter[anchorIndex]?.id,
    contentWidth: pagination.contentWidth,
    contentHeight: pagination.contentHeight,
    pageCount: pagination.pages.length,
    timingMs: {
      galley: measured - started,
      paginate: paginated - measured,
      renderAndCheck: rendered - paginated,
    },
    pages: pagination.pages.map((page) => ({
      page: page.index + 1,
      usedHeight: Math.round(page.usedHeight * 100) / 100,
      forcedReason: page.forcedReason,
      fragments: page.fragments.map((fragment) => {
        const total = pagination.geometry[fragment.blockIndex]?.lineCount ?? 0;
        return fragment.endLine - fragment.firstLine === total
          ? fragment.blockId
          : `${fragment.blockId}[${String(fragment.firstLine)}-${String(fragment.endLine)}/${String(total)}]`;
      }),
    })),
    lines: {
      maxCutDeviationPx: Math.max(...geometry.map((block) => block.cutDeviation)),
      minLineGapPx: Math.min(
        ...geometry
          .filter((block) => block.divisible && block.lineCount > 1)
          .map((block) => block.minLineGap),
      ),
      blocks: geometry.map((block) => ({
        id: block.id,
        lines: block.lineCount,
        lineHeight: block.lineHeight,
        cutDeviation: Math.round(block.cutDeviation * 100) / 100,
        height: Math.round(block.height * 100) / 100,
      })),
    },
    boundaries: boundaries(pagination),
    checks,
    passed:
      checks.partialLines.length === 0 &&
      checks.coverageErrors.length === 0 &&
      checks.lineCountMismatches.length === 0 &&
      checks.overfullPages.length === 0 &&
      checks.widowOrphanViolations.length === 0 &&
      checks.headingAtPageEnd.length === 0 &&
      checks.anchorRespected,
  };
}

/** Shows only the given pages, side by side, as a spread. */
function showPages(request: { pages: number[] }) {
  const pagination = currentPagination();
  renderPages(pagesHost, pagination, sampleChapter, request.pages);
  pagesHost.classList.add("spread");
  return { pages: request.pages };
}

function showAllPages() {
  const pagination = currentPagination();
  renderPages(
    pagesHost,
    pagination,
    sampleChapter,
    pagination.pages.map((page) => page.index),
  );
  pagesHost.classList.remove("spread");
  return { pages: pagination.pages.length };
}

const scenarios = {
  paginate: runPaginate,
  showPages,
  showAllPages,
  probe: (request: { page: number; blockId: string; line: number; fraction: number }) =>
    probeLine(pagesHost, request.page, request.blockId, request.line, request.fraction),
  pointAt: (request: { x: number; y: number }) => blockPointAt(pagesHost, request.x, request.y),
  selection: () => mapSelection(pagesHost, sampleChapter),
  selectPoints: (request: { from: { x: number; y: number }; to: { x: number; y: number } }) => {
    selectBetweenPoints(request.from, request.to);
    return mapSelection(pagesHost, sampleChapter);
  },
  selectOffsets: (request: {
    start: { page: number; blockId: string; offset: number };
    end: { page: number; blockId: string; offset: number };
  }) => {
    selectByOffsets(pagesHost, request.start, request.end);
    return mapSelection(pagesHost, sampleChapter);
  },
  clearSelection: () => {
    window.getSelection()?.removeAllRanges();
    return null;
  },
  /** The size of the visible content; the hidden galley and measurement host are excluded. */
  documentSize: () => {
    const pages = pagesHost.getBoundingClientRect();
    return { width: pages.right + window.scrollX, height: pages.bottom + window.scrollY };
  },
  fragmentRanges: (request: { page: number }) =>
    Array.from(
      pagesHost.querySelectorAll<HTMLElement>(
        `.page[data-page-index="${String(request.page)}"] .fragment`,
      ),
    ).map((fragment) => ({
      blockId: fragment.dataset["blockId"],
      textStart: Number(fragment.dataset["textStart"]),
      textEnd: Number(fragment.dataset["textEnd"]),
    })),
  measure: async (request: Partial<MeasureOptions>) => {
    await document.fonts.ready;
    pagesHost.replaceChildren();
    return measure(measureHost, { ...defaultMeasureOptions, ...request });
  },
  environment: () => ({
    userAgent: navigator.userAgent,
    devicePixelRatio: window.devicePixelRatio,
  }),
} satisfies Record<string, (request: never) => unknown>;

type ScenarioName = keyof typeof scenarios;

function isScenarioName(name: string): name is ScenarioName {
  return Object.hasOwn(scenarios, name);
}

async function call(name: string, argsJson: string): Promise<string> {
  if (!isScenarioName(name)) throw new Error(`Unknown scenario: ${name}`);
  const scenario = scenarios[name] as (request: unknown) => unknown;
  const result: unknown = await scenario(JSON.parse(argsJson));
  return JSON.stringify(result);
}

declare global {
  interface Window {
    layoutPrototype: { call: typeof call };
  }
}

window.layoutPrototype = { call };

await runPaginate({ spec: { fontSize: 18, pageWidth: 480, pageHeight: 680, padding: 36 } });
