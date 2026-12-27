import type { PlotView, Parameter } from "./plot.js";
import { inlineText, type Table } from "./model.js";
import { err, ok, type Result } from "./result.js";

/** A view captures the source values it used. Reader interactions are local to the client. */
export interface ReadingViewBlock {
  readonly type: "readingView";
  readonly id: string;
  readonly view: ReadingView;
}

export interface ChartCell {
  readonly text: string;
  readonly value: number | null;
  /** Start of the original cell in the table's plain-text projection. */
  readonly offset: number;
}

export interface ChartRow {
  readonly label: string;
  readonly cells: readonly ChartCell[];
}

export interface ChartView {
  readonly type: "chart";
  readonly title: string;
  readonly blockId: string;
  readonly style: "bar" | "line";
  readonly columns: readonly { readonly name: string; readonly unit: string }[];
  readonly rows: readonly ChartRow[];
}

export interface SourceExcerpt {
  readonly blockId: string;
  readonly text: string;
  readonly offset: number;
}

export interface ComparisonView {
  readonly type: "compare";
  readonly title: string;
  readonly passages: readonly (SourceExcerpt & {
    readonly label: string;
    readonly note?: string;
  })[];
}

export interface DiffView {
  readonly type: "diff";
  readonly title: string;
  readonly blockId: string;
  readonly original: string;
  readonly revised: string;
  readonly otherBlockId?: string;
}

/** A local Markdown link resolved in the same readable source as the enclosing answer. */
export interface StudyReference {
  /** The beginning of the link in the panel text or quiz explanation. */
  readonly at: number;
  readonly blockId: string;
  readonly quote?: { readonly text: string; readonly offset: number };
}

export interface QuizView {
  readonly type: "quiz";
  readonly title: string;
  readonly choices: readonly string[];
  readonly answer: number;
  readonly explanation: string;
  readonly references?: readonly StudyReference[];
}

export interface ChecklistView {
  readonly type: "checklist";
  readonly title: string;
  readonly items: readonly string[];
}

export interface DiagramView {
  readonly type: "diagram";
  readonly title: string;
  readonly nodes: readonly {
    readonly id: string;
    readonly label: string;
    readonly note?: string;
    readonly source?: SourceExcerpt;
  }[];
  readonly edges: readonly {
    readonly from: string;
    readonly to: string;
    readonly label?: string;
  }[];
}

export interface ScriptView {
  readonly type: "javascript";
  readonly title: string;
  readonly code: string;
  readonly blockId?: string;
  readonly parameters: readonly Parameter[];
}
export type Activity =
  | ChartView
  | ComparisonView
  | DiffView
  | PlotView
  | QuizView
  | ChecklistView
  | DiagramView
  | ScriptView;

export interface Panel {
  readonly label: string;
  readonly text?: string;
  readonly formula?: string;
  readonly references?: readonly StudyReference[];
  readonly view?: Activity;
}

export interface LayoutView {
  readonly type: "steps" | "tabs" | "columns" | "stack" | "disclosure";
  readonly title: string;
  readonly panels: readonly Panel[];
}

export type ReadingView = Activity | LayoutView;

export interface ChartRequest {
  readonly title: string;
  readonly style?: "bar" | "line";
  readonly labelColumn?: number;
  readonly valueColumns?: readonly number[];
}

export type ChartError = "columns" | "values" | "size";

/** Keep units in the original text. Never turn an empty cell, a date or a footnote into zero. */
function numericCell(text: string): { value: number; unit: string } | undefined {
  const match =
    /^([+\-−]?)([$£€¥₹]?)\s*([+\-−]?)((?:(?:\d{1,3}(?:[,\u00a0\u202f]\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*([%％]?)$/u.exec(
      text.trim(),
    );
  if (!match) return undefined;
  // The sign can precede the currency symbol, as in −$5, or follow it.
  const [, outer = "", currency = "", inner = "", digits = "", percent = ""] = match;
  if ((outer && inner) || (currency && percent)) return undefined;
  const sign = /[-−]/u.test(outer + inner) ? "-" : "";
  const value = Number(sign + digits.replaceAll(/[ ,\u00a0\u202f]/gu, ""));
  return Number.isFinite(value) ? { value, unit: currency + (percent ? "%" : "") } : undefined;
}

/** Select only numeric columns, retaining missing values as gaps and source offsets for every row. */
export function chartFromTable(table: Table, request: ChartRequest): Result<ChartView, ChartError> {
  const label = request.labelColumn ?? 0;
  const first = table.rows[table.headerRows];
  if (!first?.[label]) return err("columns");
  const selected = request.valueColumns ?? first.map((_, i) => i).filter((i) => i !== label);
  if (
    !selected.length ||
    selected.includes(label) ||
    new Set(selected).size !== selected.length ||
    selected.some((index) => first[index] === undefined)
  )
    return err("columns");

  const units = new Map<number, string>();
  const invalid = new Set<number>();
  const header: string[] = [];
  const rows: ChartRow[] = [];
  let offset = 0;
  for (const [rowIndex, row] of table.rows.entries()) {
    const cells = row.map((cell) => {
      const text = inlineText(cell.content);
      const start = offset;
      offset += text.length + 1;
      return { text, offset: start };
    });
    if (row.length === 0) offset++;
    if (rowIndex < table.headerRows) {
      for (const index of selected) {
        const name = cells[index]?.text.trim();
        if (name) header[index] = header[index] ? `${header[index]} / ${name}` : name;
      }
      continue;
    }
    const key = cells[label];
    if (!key) return err("columns");
    rows.push({
      label: key.text,
      cells: selected.map((index) => {
        const cell = cells[index];
        if (!cell) {
          invalid.add(index);
          return { text: "", value: null, offset: key.offset };
        }
        const number = numericCell(cell.text);
        if (number) {
          if (units.has(index) && units.get(index) !== number.unit) invalid.add(index);
          units.set(index, number.unit);
        } else if (!/^(?:|[-–—]|n\/?a|null|\.\.\.)$/iu.test(cell.text.trim())) {
          invalid.add(index);
        }
        return { ...cell, value: number?.value ?? null };
      }),
    });
  }
  const valid = selected.filter((index) => !invalid.has(index) && units.has(index));
  if (!valid.length || (request.valueColumns && valid.length !== selected.length))
    return err("values");
  const keep = selected.map((index) => !invalid.has(index) && units.has(index));
  return ok({
    type: "chart",
    title: request.title,
    blockId: table.id,
    style: request.style ?? (rows.length > 24 ? "line" : "bar"),
    columns: valid.map((index) => ({
      name: header[index] ?? String(index + 1),
      unit: units.get(index) ?? "",
    })),
    rows: rows.map((row) => ({ ...row, cells: row.cells.filter((_, index) => keep[index]) })),
  });
}
