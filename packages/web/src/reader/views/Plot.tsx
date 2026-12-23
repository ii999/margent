import { compilePlot, type PlotTerm, type Parameter, type PlotView } from "@margent/document";
import { RotateCcwIcon } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { Equation } from "./Equation.js";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceDot,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts";
import type { Translator } from "../../i18n/i18n.js";
import { ViewHeader, ViewRange } from "./Controls.js";
import { useControls, type ViewProps } from "./session.js";

const mathSymbols = new Map([
  ["alpha", "α"],
  ["beta", "β"],
  ["gamma", "γ"],
  ["delta", "δ"],
  ["epsilon", "ε"],
  ["theta", "θ"],
  ["lambda", "λ"],
  ["mu", "μ"],
  ["pi", "π"],
  ["rho", "ρ"],
  ["sigma", "σ"],
  ["tau", "τ"],
  ["phi", "φ"],
  ["omega", "ω"],
]);

/** Only compiled tokens go to KaTeX. Identifiers, operators and function names are
 * limited by the arithmetic grammar. Explicit grouping survives the conversion. */
function mathTex(term: PlotTerm): string {
  switch (term.kind) {
    case "atom": {
      const { token } = term;
      if (mathSymbols.has(token)) return "\\" + token + " ";
      if (/^[A-Za-z]/u.test(token) && token.length > 1)
        return "\\mathrm{" + token.replaceAll("_", "\\_") + "}";
      return token.replace(/^(.+)[Ee]([+-]?\d+)$/u, "\\left($1\\cdot 10^{$2}\\right)");
    }
    case "group":
      return "\\left(" + mathTex(term.body) + "\\right)";
    case "unary": {
      const body = mathTex(term.body);
      const name = term.name;
      if (name === "-" || name === "+") return name + body;
      if (name === "sqrt" || name === "cbrt")
        return (name === "sqrt" ? "\\sqrt{" : "\\sqrt[3]{") + body + "}";
      if (name === "abs") return "\\left|" + body + "\\right|";
      const op =
        name === "log"
          ? "\\ln"
          : name === "log2"
            ? "\\log_{2}"
            : name === "log10"
              ? "\\log_{10}"
              : "\\operatorname{" + name + "}";
      return op + "\\left(" + body + "\\right)";
    }
    case "binary": {
      const { left, right, operator } = term;
      const base = mathTex(left);
      if (operator === "^" || operator === "**") {
        const exponent = right.kind === "group" ? right.body : right;
        return "{" + base + "}^{" + mathTex(exponent) + "}";
      }
      if (operator === "/") return "\\frac{" + base + "}{" + mathTex(right) + "}";
      const op = operator === "*" ? "\\cdot " : operator === "%" ? "\\mathbin{\\%}" : operator;
      return base + op + mathTex(right);
    }
  }
}

function PlotHeader({ view, term }: { view: PlotView; term: PlotTerm }) {
  const tex = useMemo(() => mathTex(term), [term]);
  // Some saved titles already contain the formula. Typeset it once, in its original position.
  const compact = view.expression.replaceAll(/\s/gu, "");
  const literal = view.title.includes(view.expression) ? view.expression : compact;
  const at = /[+*/^()-]/u.test(literal) ? view.title.indexOf(literal) : -1;
  const equation = (
    <span
      className="view-expression"
      dir="ltr"
      role="math"
      title={view.expression}
      aria-label={at < 0 ? "y = " + view.expression : view.expression}
    >
      <Equation formula={at < 0 ? "y=" + tex : tex} inline />
    </span>
  );
  if (at >= 0)
    return (
      <ViewHeader
        title={
          <>
            {view.title.slice(0, at)}
            {equation}
            {view.title.slice(at + literal.length)}
          </>
        }
      />
    );
  return <ViewHeader title={view.title}>{equation}</ViewHeader>;
}

function ParameterName({ label }: { label: string }) {
  const parts = /^(.+?)\s*([（(][^()（）]+[)）])$/u.exec(label);
  return parts ? (
    <>
      {parts[1]}
      <span className="view-unit">{parts[2]}</span>
    </>
  ) : (
    label
  );
}

export function ParameterSliders({
  parameters,
  symbols,
  values,
  onChange,
  reset,
  comparison,
  t,
}: {
  parameters: readonly Parameter[];
  symbols?: ReadonlyMap<string, string>;
  values: readonly number[];
  onChange: (values: number[]) => void;
  reset?: () => void;
  comparison?: ReactNode;
  t: Translator;
}) {
  if (parameters.length === 0) return null;
  return (
    <div className="view-parameters">
      <div className="view-toolbar view-parameter-title">
        <strong>{t("view.parameters")}</strong>
        {comparison}
        <button
          type="button"
          className="view-quiet"
          onClick={
            reset ??
            (() => {
              onChange(parameters.map((p) => p.value));
            })
          }
        >
          <RotateCcwIcon size={14} aria-hidden />
          {t("view.reset")}
        </button>
      </div>
      {parameters.map(({ name, label, min, max, step, value: initial }, i) => (
        <label key={name} className="view-parameter">
          <span title={label ? name : undefined}>
            {symbols && (symbols.has(name) || (label && label !== name)) && (
              <span className="view-symbol" aria-hidden>
                {symbols.get(name) ?? name}
              </span>
            )}
            <ParameterName label={label ?? name} />
          </span>
          <ViewRange
            label={label ?? name}
            min={min}
            max={max}
            step={step ?? (max - min) / 200}
            value={values[i] ?? initial}
            onChange={(value) => {
              onChange(values.map((v, index) => (index === i ? value : v)));
            }}
          />
          <output>{values[i]?.toLocaleString(t.language, { maximumSignificantDigits: 6 })}</output>
        </label>
      ))}
    </div>
  );
}

const INTERVALS = 240;

export function Plot(props: ViewProps<PlotView>) {
  const {
    view,
    session: { t },
  } = props;
  const [state, update] = useControls(props);
  const fn = useMemo(() => compilePlot(view), [view]);
  const initial = useMemo(() => view.parameters.map((p) => p.value), [view]);
  const values = state.values ?? initial;
  const changed = initial.some((value, i) => value !== values[i]);
  const samples = useMemo(() => {
    if (!fn.ok) return [];
    return Array.from({ length: INTERVALS + 1 }, (_, i) => {
      const x = view.min + (view.max - view.min) * (i / INTERVALS);
      const y = fn.value.evaluate(x, values);
      const previous = changed ? fn.value.evaluate(x, initial) : NaN;
      return {
        x,
        y: Number.isFinite(y) ? y : null,
        previous: Number.isFinite(previous) ? previous : null,
      };
    });
  }, [fn, view, values, changed, initial]);
  const format = useMemo(
    () => new Intl.NumberFormat(t.language, { maximumSignificantDigits: 5 }),
    [t.language],
  );
  if (!fn.ok)
    return (
      <>
        <ViewHeader title={view.title} />
        <div role="alert">{t("view.invalidPlot")}</div>
      </>
    );
  const initialX = view.initialX ?? view.min + (view.max - view.min) / 2;
  const x = state.x ?? initialX;
  // The example's exact input may lie between two of the points sampled for drawing.
  const y = fn.value.evaluate(x, values);
  const original = fn.value.evaluate(x, initial);
  const showValue = (value: number) =>
    Number.isFinite(value) ? format.format(value) : t("view.undefined");
  const reset = () => {
    update({ values: initial, x: initialX });
  };
  return (
    <>
      <PlotHeader view={view} term={fn.value.term} />
      {samples.some((sample) => sample.y !== null) ? (
        <div className="view-graph">
          <LineChart
            responsive
            width="100%"
            height="100%"
            data={samples}
            margin={{ top: 10, right: 10, bottom: 0, left: 2 }}
            onClick={({ activeTooltipIndex }) => {
              if (activeTooltipIndex == null) return;
              const point = samples[Number(activeTooltipIndex)];
              if (point) update({ x: point.x });
            }}
          >
            <CartesianGrid stroke="var(--line)" />
            <XAxis
              type="number"
              dataKey="x"
              domain={[view.min, view.max]}
              tickFormatter={(v: number) => format.format(v)}
              fontSize={12}
              axisLine={false}
              tick={{ fill: "var(--ink2)" }}
              tickLine={false}
            />
            <YAxis
              type="number"
              domain={["auto", "auto"]}
              width="auto"
              fontSize={12}
              tickFormatter={(v: number) => format.format(v)}
              tick={{ fill: "var(--ink2)" }}
              axisLine={false}
              tickLine={false}
            />
            <ReferenceLine y={0} stroke="var(--ink3)" />
            <ReferenceLine x={x} stroke="var(--ink3)" strokeDasharray="3 3" />
            {changed && (
              <Line
                dataKey="previous"
                type="linear"
                stroke="var(--ink3)"
                strokeDasharray="5 4"
                strokeWidth={1.6}
                dot={false}
                isAnimationActive={false}
              />
            )}
            <Line
              dataKey="y"
              type="linear"
              stroke="var(--agent)"
              strokeWidth={2.3}
              dot={false}
              isAnimationActive={false}
            />
            {Number.isFinite(y) && (
              <ReferenceDot
                x={x}
                y={y}
                r={4}
                fill="var(--agent)"
                stroke="var(--paper)"
                strokeWidth={1.5}
              />
            )}
          </LineChart>
        </div>
      ) : (
        <div role="status">{t("view.noCurve")}</div>
      )}
      <div className="view-plot-controls">
        <label className="view-parameter view-cursor">
          <span>x = {format.format(x)}</span>
          <ViewRange
            min={view.min}
            max={view.max}
            step="any"
            value={x}
            label={t("view.pickX")}
            valueText={format.format(x)}
            onChange={(next) => {
              update({ x: next });
            }}
          />
          <output>y = {showValue(y)}</output>
        </label>
        {!view.parameters.length && x !== initialX && (
          <button type="button" className="view-quiet view-reset-x" onClick={reset}>
            <RotateCcwIcon size={14} aria-hidden />
            {t("view.reset")}
          </button>
        )}
        <ParameterSliders
          parameters={view.parameters}
          symbols={mathSymbols}
          reset={reset}
          comparison={
            changed && (
              <span className="view-baseline">
                {t("view.initialCurve", { value: showValue(original) })}
              </span>
            )
          }
          values={values}
          t={t}
          onChange={(next) => {
            update({ values: next });
          }}
        />
      </div>
    </>
  );
}
