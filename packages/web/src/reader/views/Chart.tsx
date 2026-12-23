import type { ChartView } from "@margent/document";
import {
  ChartColumnIcon,
  ChartLineIcon,
  Table2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from "lucide-react";
import { useMemo, useRef, useLayoutEffect, useState } from "react";
import { Bar, CartesianGrid, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts";
import { ViewHeader, ViewRange, ViewSelect } from "./Controls.js";
import { useControls, type ViewProps } from "./session.js";

const seriesColors = ["var(--agent)", "var(--series-gold)", "var(--series-third)", "var(--warn)"];
function color(i: number) {
  return seriesColors[i] ?? `hsl(${String((i * 137) % 360)} 54% 49%)`;
}

export function Chart(props: ViewProps<ChartView>) {
  const {
    view,
    session: { t },
    links,
  } = props;
  const [state, update] = useControls(props);
  const style = state.style ?? view.style;
  // A percentage and a currency amount must not share a scale. The reader can switch
  // groups from the series list without losing the current row.
  const unit = state.unit ?? view.columns[0]?.unit ?? "";
  const hidden = state.hidden ?? [];
  const mixed = view.columns.some((column) => column.unit !== unit);
  const shownCount = view.columns.filter(
    (column, i) => column.unit === unit && !hidden.includes(i),
  ).length;
  const sort = state.sort ?? "";
  const rows = useMemo(() => {
    const ordered = view.rows.map((row, index) => ({ ...row, index }));
    if (sort !== "") {
      const column = Math.abs(Number(sort)) - 1;
      const direction = Math.sign(Number(sort));
      ordered.sort((a, b) => {
        const x = a.cells[column]?.value;
        const y = b.cells[column]?.value;
        if (x == null) return y == null ? 0 : 1;
        return y == null ? -1 : direction * (x - y);
      });
    }
    return ordered;
  }, [view.rows, sort]);
  const active = Math.max(
    0,
    rows.findIndex((row) => row.index === state.row),
  );
  const selected = rows[active];
  // Keep grouped bars wide enough to distinguish on a phone. The row slider still spans the table.
  const pageSize = Math.max(1, Math.min(16, Math.floor(28 / shownCount)));
  const start = style === "bar" ? Math.floor(active / pageSize) * pageSize : 0;
  const visible =
    style === "bar" && rows.length > pageSize ? rows.slice(start, start + pageSize) : rows;
  const valueLinks = useRef<(HTMLAnchorElement | null)[]>([]);
  const [inspect, setInspect] = useState<number>();
  useLayoutEffect(() => {
    if (inspect === undefined) return;
    valueLinks.current[inspect]?.click();
    setInspect(undefined);
  }, [inspect]);
  const select = (index: number) => {
    const row = rows[index];
    if (row) update({ row: row.index });
  };
  const format = useMemo(
    () => new Intl.NumberFormat(t.language, { notation: "compact", maximumSignificantDigits: 3 }),
    [t.language],
  );
  if (!selected) return <div role="alert">{t("view.empty")}</div>;
  return (
    <>
      <ViewHeader title={view.title}>
        <div className="view-switch view-chart-switch">
          {(["bar", "line"] as const).map((kind) => (
            <button
              type="button"
              key={kind}
              title={t(`view.${kind}`)}
              aria-label={t(`view.${kind}`)}
              aria-pressed={style === kind}
              onClick={() => {
                update({ style: kind });
              }}
            >
              {kind === "bar" ? (
                <ChartColumnIcon size={15} aria-hidden />
              ) : (
                <ChartLineIcon size={15} aria-hidden />
              )}
              <span>{t(`view.${kind}`)}</span>
            </button>
          ))}
        </div>
        <ViewSelect
          value={sort}
          aria-label={t("view.sort")}
          onChange={(event) => {
            update({ sort: event.currentTarget.value });
          }}
        >
          <option value="">{t("view.order")}</option>
          {view.columns.map(
            ({ name, unit: scale }, i) =>
              scale === unit && (
                <optgroup key={i} label={name}>
                  <option value={i + 1}>{t("view.ascending", { name })}</option>
                  <option value={-i - 1}>{t("view.descending", { name })}</option>
                </optgroup>
              ),
          )}
        </ViewSelect>
      </ViewHeader>
      <div className="view-graph">
        <ComposedChart
          responsive
          width="100%"
          height="100%"
          data={visible}
          margin={{ top: 10, right: 6, bottom: 0, left: 2 }}
          onClick={({ activeTooltipIndex }) => {
            if (activeTooltipIndex != null) select(start + Number(activeTooltipIndex));
          }}
        >
          <CartesianGrid vertical={false} stroke="var(--line)" />
          <XAxis
            dataKey="index"
            type="category"
            tickFormatter={(index: number) => {
              const name = view.rows[index]?.label ?? "";
              return name.length > 12 ? t("view.row", { number: index + 1 }) : name;
            }}
            fontSize={12}
            tick={{ fill: "var(--ink2)" }}
            axisLine={false}
            tickLine={false}
            minTickGap={14}
          />
          <YAxis
            width="auto"
            tickFormatter={(value: number) =>
              unit === "%" ? format.format(value) + unit : unit + format.format(value)
            }
            fontSize={12}
            tick={{ fill: "var(--ink2)" }}
            axisLine={false}
            tickLine={false}
          />
          {style === "line" && (
            <ReferenceLine x={selected.index} stroke="var(--ink3)" strokeDasharray="3 3" />
          )}
          {view.columns.map(({ name, unit: scale }, i) => {
            if (scale !== unit || hidden.includes(i)) return null;
            const key = `cells[${String(i)}].value`;
            return style === "bar" ? (
              <Bar
                key={key}
                dataKey={key}
                name={name}
                fill={color(i)}
                radius={[3, 3, 0, 0]}
                maxBarSize={44}
                onClick={(_, index) => {
                  select(start + index);
                  if (links) setInspect(i);
                }}
                isAnimationActive={false}
              />
            ) : (
              <Line
                key={key}
                dataKey={key}
                name={name}
                stroke={color(i)}
                strokeWidth={2}
                dot={rows.length <= 50}
                isAnimationActive={false}
              />
            );
          })}
        </ComposedChart>
      </div>
      {visible !== rows && (
        <div className="view-toolbar view-window">
          <button
            type="button"
            aria-label={t("view.previousRows")}
            disabled={start === 0}
            onClick={() => {
              select(start - pageSize);
            }}
          >
            <ChevronLeftIcon size={16} aria-hidden />
          </button>
          <span>{t("view.rows", { first: start + 1, last: start + visible.length })}</span>
          <button
            type="button"
            aria-label={t("view.nextRows")}
            disabled={start + pageSize >= rows.length}
            onClick={() => {
              select(start + pageSize);
            }}
          >
            <ChevronRightIcon size={16} aria-hidden />
          </button>
        </div>
      )}
      <div className="view-scrub">
        <strong>{selected.label || t("view.row", { number: selected.index + 1 })}</strong>
        {rows.length > 1 && (
          <ViewRange
            label={t("view.pickRow")}
            valueText={selected.label}
            min={0}
            max={rows.length - 1}
            value={active}
            onChange={select}
          />
        )}
        <span>
          {active + 1} / {rows.length}
        </span>
      </div>
      {mixed && <div className="view-note">{t("view.units")}</div>}
      <div className="view-legend">
        <div className="view-series">
          {view.columns.map(({ name, unit: scale }, i) => {
            const cell = selected.cells[i];
            const shown = unit === scale && !hidden.includes(i);
            return (
              <div key={i}>
                <button
                  type="button"
                  aria-pressed={shown}
                  disabled={shown && shownCount === 1}
                  onClick={() => {
                    if (unit !== scale) {
                      update({ unit: scale, hidden: [], sort: "", row: selected.index });
                    } else {
                      update({ hidden: shown ? [...hidden, i] : hidden.filter((j) => j !== i) });
                    }
                  }}
                >
                  <span className="view-swatch" style={{ backgroundColor: color(i) }} />
                  {name}
                  {mixed && scale && !name.includes(scale) ? " (" + scale + ")" : ""}
                </button>
                {shown &&
                  (links && cell?.text ? (
                    <a
                      href={`#${view.blockId}`}
                      data-target={view.blockId}
                      data-location=""
                      ref={(link) => {
                        valueLinks.current[i] = link;
                      }}
                      data-quote={cell.text}
                      data-offset={cell.offset}
                      aria-label={t("view.cell", { name, value: cell.text })}
                    >
                      {cell.text}
                    </a>
                  ) : (
                    <span>{cell?.text === "" ? "—" : (cell?.text ?? "—")}</span>
                  ))}
              </div>
            );
          })}
        </div>
        {links && (
          <a
            className="view-source"
            href={`#${view.blockId}`}
            data-target={view.blockId}
            data-location=""
          >
            <Table2Icon size={15} aria-hidden />
            {t("view.table")}
          </a>
        )}
      </div>
    </>
  );
}
