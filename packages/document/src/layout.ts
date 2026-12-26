import type { LayoutPatch, OrderSequence, OrderTarget, PatchLayer } from "./patch.js";
import type { PatchOperation, Transaction } from "./transaction.js";

export function activeLayout(layer: PatchLayer): LayoutPatch | undefined {
  return layer.patches.findLast((p): p is LayoutPatch => p.enabled && p.operation === "layout");
}

/** Capture the permutations in application order without retaining any agent patch IDs. */
export function snapshotOrders(layer: PatchLayer): OrderSequence[] {
  const orders = [...(activeLayout(layer)?.orders ?? [])];
  for (const patch of layer.patches) {
    if (patch.enabled && patch.operation === "reorder") {
      const { scope, anchor, following } = patch;
      orders.push({ scope, anchor, following });
    }
  }
  return orders;
}

/** Selecting a saved order is a single undo step, independent of any guide or personal notes. */
export function applyLayout(layer: PatchLayer, layout?: LayoutPatch): Transaction {
  const operations: PatchOperation[] = [];
  for (const p of layer.patches) {
    if (p.enabled && (p.operation === "layout" || p.operation === "reorder"))
      operations.push({ type: "setEnabled", patchId: p.id, enabled: false });
  }
  if (layout) operations.push({ type: "setEnabled", patchId: layout.id, enabled: true });
  return { operations };
}

/** Include only slots between the source and destination of a move. */
export function rangeOrder<T>(items: readonly T[], from: T, to: T): T[] {
  const start = items.indexOf(from),
    end = items.indexOf(to);
  if (start === end || start < 0 || end < 0) return [];
  return start < end
    ? [...items.slice(start + 1, end + 1), from]
    : [from, ...items.slice(end, start)];
}

export function layoutTargets(patch: LayoutPatch): OrderTarget[] {
  return [
    ...patch.moves.flatMap((m) => [m.section, m.destination, ...(m.before ? [m.before] : [])]),
    ...patch.groups.flatMap((g) => g.chapters),
    ...patch.orders.flatMap((o) => [o.anchor, ...o.following]),
  ];
}
