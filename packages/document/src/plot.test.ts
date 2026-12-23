import { expect, it } from "vitest";
import { plotFunction, type PlotView } from "./plot.js";

it("evaluates arithmetic with right-associative powers, variables and real-domain gaps", () => {
  const plot: PlotView = {
    type: "plot",
    title: "",
    expression: "-x^2 + 2^3^2 - a*sin(pi/2) + sqrt(x)",
    min: -5,
    max: 5,
    parameters: [{ name: "a", min: 0, max: 8, value: 1 }],
  };
  const result = plotFunction(plot);
  if (!result.ok) throw new Error(result.error);
  expect(result.value(4, [3])).toBe(-16 + 512 - 3 + 2);
  expect(result.value(-1, [1])).toBeNaN();
  expect(plotFunction({ ...plot, parameters: [...plot.parameters, ...plot.parameters] }).ok).toBe(
    false,
  );
});
