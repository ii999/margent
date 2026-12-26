import { expect, it } from "vitest";
import { planPath } from "./reading-path.js";

it("budgets overlapping evidence once without dropping the tail of a claim or absorbing an unrelated paragraph", () => {
  const phrases = ["An opening.", "The example.", "The qualification.", "Other material."];
  const passages = new Map(
    phrases.map((text, i) => [
      i + 1,
      {
        row: { id: "p" + String(i), kind: "paragraph", text },
        range: { start: 0, end: text.length },
        units: [],
      },
    ]),
  );
  const route = planPath(
    passages,
    new Map([
      ["p1", "p0"],
      ["p2", "p1"],
    ]),
    [
      { point: 0, first: 1, last: 2, why: "Start with the example." },
      { point: 1, first: 2, last: 3, prerequisite: "The example has a limit." },
    ],
    1,
  );
  expect(route.omitted).toBe(0);
  expect(route.steps).toMatchObject([
    {
      point: 0,
      from: { quote: "An opening." },
      to: { quote: "The qualification." },
      seconds: 2,
      why: "Start with the example.",
      prerequisite: "The example has a limit.",
    },
  ]);
});
