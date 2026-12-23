import { useMemo, useState } from "react";
import type { Translator } from "../../i18n/i18n.js";

function record(line: string) {
  const [title, ...fields] = line.split(/\s+\|\s+/u);
  if (!title?.trim() || !fields.length) return;
  const cells = new Map<string, string>();
  for (const field of fields) {
    const pair = /^([^:：]+)[:：]\s*(.+)$/u.exec(field);
    const label = pair?.[1]?.trim();
    const value = pair?.[2]?.trim();
    if (!label || !value || cells.has(label)) return;
    cells.set(label, value);
  }
  return { title, cells };
}

/** Align repeated fields without interpreting their values or evaluating markup. */
function comparison(text: string) {
  const lines = text.split(/\r?\n/u);
  const first = record(lines[0] ?? "");
  if (!first) return;
  const columns = [...first.cells.keys()];
  const rows = [first];
  for (const line of lines.slice(1)) {
    const row = record(line);
    if (row?.cells.size !== columns.length || !columns.every((key) => row.cells.has(key))) break;
    rows.push(row);
  }
  if (rows.length < 2) return;
  return { columns, rows, summary: lines.slice(rows.length).join("\n") };
}

export function ExperimentOutput({ text, t }: { text: string; t: Translator }) {
  const table = useMemo(() => comparison(text), [text]);
  const [raw, setRaw] = useState(false);
  if (!table) return <pre>{text}</pre>;
  return (
    <div className="view-comparison-output">
      {raw ? (
        <pre>{text}</pre>
      ) : (
        <>
          <div className="view-output-rows">
            <table aria-label={t("view.comparison")}>
              <thead>
                <tr>
                  <th scope="col">{t("view.item")}</th>
                  {table.columns.map((column) => (
                    <th key={column} scope="col">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map(({ title, cells }, i) => (
                  <tr key={i}>
                    <th scope="row">{title}</th>
                    {table.columns.map((column) => (
                      <td key={column}>
                        <span aria-hidden>{column}</span>
                        <span>{cells.get(column)}</span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {table.summary && <div className="view-output-summary">{table.summary}</div>}
        </>
      )}
      <button
        type="button"
        className="view-quiet"
        onClick={() => {
          setRaw(!raw);
        }}
      >
        {t(raw ? "view.comparison" : "view.originalOutput")}
      </button>
    </div>
  );
}
