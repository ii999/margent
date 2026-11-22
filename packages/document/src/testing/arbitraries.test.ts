import fc from "fast-check";
import { expect, it } from "vitest";
import { compose } from "../compose.js";
import { sourceAndLayerArb } from "./arbitraries.js";

// The property tests are only as strong as the layers they generate, so the generator has to
// reach chains, transform-anchored annotations, and every patch state.
it("generates layers with chains, transform-anchored annotations, and every patch state", () => {
  const samples = fc.sample(sourceAndLayerArb, { numRuns: 300, seed: 1 });
  const operations = new Set<string>();
  const statuses = new Set<string>();
  let chained = 0;
  let onTransform = 0;
  for (const { source, layer } of samples) {
    const states = compose(source, layer).patches;
    for (const patch of layer.patches) {
      operations.add(patch.operation);
      statuses.add(states.get(patch.id)?.status ?? "missing");
      if (patch.anchor.transformId !== undefined) {
        if (patch.kind === "transform") chained++;
        else onTransform++;
      }
    }
  }
  expect([...operations].sort()).toEqual([
    "gloss",
    "highlight",
    "insertBlocks",
    "marginNote",
    "popover",
    "rewrite",
  ]);
  expect([...statuses].sort()).toEqual([
    "active",
    "attached",
    "collapsed",
    "detached",
    "inactive",
    "off",
  ]);
  expect(chained).toBeGreaterThan(20);
  expect(onTransform).toBeGreaterThan(20);
});
