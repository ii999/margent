import { err, ok, type Result } from "./result.js";

export interface Parameter {
  readonly name: string;
  /** A localized caption for a control whose name is a code identifier. */
  readonly label?: string;
  readonly min: number;
  readonly max: number;
  readonly value: number;
  readonly step?: number;
}

export interface PlotView {
  readonly type: "plot";
  readonly title: string;
  readonly expression: string;
  /** The worked example's input, before the reader moves the cursor. */
  readonly initialX?: number;
  readonly min: number;
  readonly max: number;
  readonly parameters: readonly Parameter[];
}

const unary = new Map<string, (n: number) => number>([
  ["sin", Math.sin],
  ["cos", Math.cos],
  ["tan", Math.tan],
  ["asin", Math.asin],
  ["acos", Math.acos],
  ["atan", Math.atan],
  ["sinh", Math.sinh],
  ["cosh", Math.cosh],
  ["tanh", Math.tanh],
  ["sqrt", Math.sqrt],
  ["cbrt", Math.cbrt],
  ["abs", Math.abs],
  ["ln", Math.log],
  ["log", Math.log],
  ["log10", Math.log10],
  ["log2", Math.log2],
  ["exp", Math.exp],
  ["sign", Math.sign],
  ["floor", Math.floor],
  ["ceil", Math.ceil],
  ["round", Math.round],
]);

export function validParameters(parameters: readonly Parameter[]): boolean {
  const names = new Set<string>();
  for (const { name, min, max, value, step } of parameters) {
    if (
      !/^[a-zA-Z][a-zA-Z0-9_]*$/u.test(name) ||
      names.has(name) ||
      !Number.isFinite(max - min) ||
      min >= max ||
      !(value >= min && value <= max) ||
      (step !== undefined && !(step > 0 && step <= max - min))
    )
      return false;
    names.add(name);
  }
  return true;
}

type Evaluate = (x: number, values: readonly number[]) => number;
const operators = new Map<string, [number, (a: number, b: number) => number]>([
  ["+", [1, (a, b) => a + b]],
  ["-", [1, (a, b) => a - b]],
  ["*", [2, (a, b) => a * b]],
  ["/", [2, (a, b) => a / b]],
  ["%", [2, (a, b) => a % b]],
  ["^", [4, (a, b) => a ** b]],
  ["**", [4, (a, b) => a ** b]],
]);

/** Preserve the grouping used by the evaluator so a caption can show the same formula. */
export type PlotTerm =
  | { readonly kind: "atom"; readonly token: string }
  | { readonly kind: "group"; readonly body: PlotTerm }
  | { readonly kind: "unary"; readonly name: string; readonly body: PlotTerm }
  | {
      readonly kind: "binary";
      readonly operator: string;
      readonly left: PlotTerm;
      readonly right: PlotTerm;
    };

interface CompiledPlot {
  readonly evaluate: Evaluate;
  readonly term: PlotTerm;
}

/**
 * Parse the same small arithmetic language on the service and the client. Names refer only to
 * explicit numeric slots, constants or math functions. Exponentiation binds before unary minus.
 */
export function compilePlot(view: PlotView): Result<CompiledPlot, "range" | "expression"> {
  if (
    !(view.min < view.max) ||
    !Number.isFinite(view.max - view.min) ||
    (view.initialX !== undefined && !(view.initialX >= view.min && view.initialX <= view.max)) ||
    !validParameters(view.parameters)
  )
    return err("range");
  const variables = new Map<string, Evaluate>([
    ["x", (x) => x],
    ["pi", () => Math.PI],
    ["e", () => Math.E],
  ]);
  for (const [index, parameter] of view.parameters.entries()) {
    if (variables.has(parameter.name) || unary.has(parameter.name)) return err("expression");
    variables.set(parameter.name, (_, values) => values[index] ?? parameter.value);
  }
  // The length also bounds parse depth and the work to evaluate each plotted point.
  if (view.expression.length > 512) return err("expression");
  const tokens =
    view.expression
      .replaceAll("−", "-")
      .replaceAll("π", "pi")
      .match(/(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z][A-Za-z0-9_]*|\*\*|\S/gu) ?? [];
  let cursor = 0;
  function term(): CompiledPlot | undefined {
    const token = tokens[cursor++];
    if (!token) return undefined;
    if (token === "-" || token === "+") {
      const child = parse(3);
      if (!child) return undefined;
      return {
        evaluate: token === "+" ? child.evaluate : (x, values) => -child.evaluate(x, values),
        term: { kind: "unary", name: token, body: child.term },
      };
    }
    const fn = unary.get(token);
    if (token === "(" || fn) {
      if (fn && tokens[cursor++] !== "(") return undefined;
      const child = parse(1);
      if (!child || tokens[cursor++] !== ")") return undefined;
      return fn
        ? {
            evaluate: (x, values) => fn(child.evaluate(x, values)),
            term: { kind: "unary", name: token, body: child.term },
          }
        : { evaluate: child.evaluate, term: { kind: "group", body: child.term } };
    }
    const number = Number(token);
    const evaluate = Number.isFinite(number) ? () => number : variables.get(token);
    return evaluate ? { evaluate, term: { kind: "atom", token } } : undefined;
  }
  function parse(minPrecedence: number): CompiledPlot | undefined {
    let value = term();
    if (!value) return undefined;
    while (cursor < tokens.length) {
      const token = tokens[cursor] ?? "";
      const operator = operators.get(token);
      if (!operator || operator[0] < minPrecedence) break;
      cursor++;
      const [precedence, operation] = operator;
      const right = parse(precedence === 4 ? precedence : precedence + 1);
      if (!right) return undefined;
      const left: CompiledPlot = value;
      value = {
        evaluate: (x, values) => operation(left.evaluate(x, values), right.evaluate(x, values)),
        term: { kind: "binary", operator: token, left: left.term, right: right.term },
      };
    }
    return value;
  }
  const result = parse(1);
  return result && cursor === tokens.length ? ok(result) : err("expression");
}

export function plotFunction(view: PlotView): Result<Evaluate, "range" | "expression"> {
  const curve = compilePlot(view);
  return curve.ok ? ok(curve.value.evaluate) : curve;
}
