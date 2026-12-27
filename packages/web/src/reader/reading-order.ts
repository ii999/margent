import {
  blockAnchor,
  chapterTitleLength,
  permute,
  sectionsOf,
  type Chapter,
  type Section,
  type SectionMove,
} from "@margent/document";
import type { OutlineChapter } from "@margent/protocol";

/** Unwrap single title headings to find the native siblings that can share
 * their order with sections brought in from another chapter. */
export function indexSections(
  chapter: Chapter,
  sources: readonly Chapter[],
  current: OutlineChapter | undefined,
  moves: readonly SectionMove[],
) {
  const sections = new Map<string, Section>();
  const originals = new Map<string, Chapter>();
  const families = new Map<string, readonly Section[]>();
  const transferred = new Set(moves.map((m) => m.section.blockId));
  const fixed = new Set<string>();
  let receiving: readonly Section[] = [];
  for (const source of sources) {
    const tree = sectionsOf(source);
    const remaining = tree.roots.filter((node) => !transferred.has(node.heading.id));
    const last = remaining[0];
    if (last && remaining.length === 1 && tree.roots[0]?.start === 0) fixed.add(last.heading.id);
    if (source.id === chapter.id) {
      receiving = tree.roots;
      while (receiving.length === 1 && receiving[0]?.children.length)
        receiving = receiving[0].children;
    }
    for (const [id, section] of tree.byHeading) {
      sections.set(id, section);
      originals.set(id, source);
    }
    for (const [id, siblings] of tree.siblings) families.set(id, siblings);
  }
  const title = chapterTitleLength(chapter) > 0 ? chapter.blocks[0]?.id : undefined;
  const ids = (current?.headings ?? []).flatMap(({ nested, blockId }) =>
    !nested && sections.has(blockId) && !(blockId === title && fixed.has(blockId)) ? [blockId] : [],
  );
  // Preserve placements if an edition adds a new wrapper around the chapter.
  for (const move of moves) {
    if (!move.before || originals.get(move.before.blockId)?.id !== chapter.id) continue;
    receiving = families.get(move.before.blockId) ?? receiving;
    break;
  }
  const groups = new Map<readonly Section[], string[]>();
  const peers = new Map<string, string[]>();
  for (const id of ids) {
    const family = transferred.has(id) ? receiving : families.get(id);
    if (!family) continue;
    const group = groups.get(family) ?? [];
    group.push(id);
    groups.set(family, group);
    peers.set(id, group);
  }
  return { sections, originals, ids, peers, fixed };
}

export function sectionAnchor(sections: ReadonlyMap<string, Section>, id: string) {
  const node = sections.get(id);
  const anchor = node && blockAnchor(node.heading);
  if (!anchor) throw new Error("Cannot locate a section heading.");
  return anchor;
}

/** Represent a drag across source boundaries as native permutations and the
 * placements between them. Neither operation changes the stored source tree. */
export function placeSections(
  moves: readonly SectionMove[],
  sections: ReadonlyMap<string, Section>,
  siblings: readonly string[],
  order: readonly string[],
) {
  const participating = new Set(siblings);
  const incoming = new Map(
    moves.filter((m) => participating.has(m.section.blockId)).map((m) => [m.section.blockId, m]),
  );
  if (!incoming.size) return;
  const next = permute(siblings, order);
  if (!next) throw new Error("The section order is no longer available.");
  const placed: SectionMove[] = [];
  let before: SectionMove["before"];
  for (const id of [...next].reverse()) {
    const move = incoming.get(id);
    if (move)
      placed.push({
        section: move.section,
        destination: move.destination,
        ...(before && { before }),
      });
    else before = sectionAnchor(sections, id);
  }
  const native = (id: string) => !incoming.has(id);
  const current = siblings.filter(native);
  const desired = next.filter(native);
  return {
    moves: [...moves.filter((m) => !incoming.has(m.section.blockId)), ...placed.reverse()],
    order: desired.some((id, i) => id !== current[i]) ? desired : [],
  };
}

/** If the heading an imported section preceded departs, keep that section
 * in its chosen chapter instead of dragging it along to the third chapter. */
export function removePlacement(
  moves: readonly SectionMove[],
  sections: ReadonlyMap<string, Section>,
  moving: string,
) {
  const removed = new Set<string>();
  const collect = (node: Section) => {
    removed.add(node.heading.id);
    for (const child of node.children) collect(child);
  };
  const section = sections.get(moving);
  if (section) collect(section);
  return moves
    .filter((m) => m.section.blockId !== moving)
    .map((move) =>
      move.before && removed.has(move.before.blockId)
        ? { section: move.section, destination: move.destination }
        : move,
    );
}
