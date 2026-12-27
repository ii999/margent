import type { Arrangement, Anchor } from "@margent/document";
import type { OutlineChapter } from "@margent/protocol";

/** Keep navigation, progress and chapter prefetch in the displayed order without changing the source. */
export function readingOutline(
  source: readonly OutlineChapter[],
  view?: Arrangement,
): readonly OutlineChapter[] {
  if (
    !view ||
    (!view.chapterGroups?.size &&
      !view.headingOrder.size &&
      view.chapterOrder.every((id, i) => source[i]?.id === id))
  )
    return source;
  const byId = new Map(source.map((chapter) => [chapter.id, chapter]));
  const headings = new Map(
    source.flatMap((chapter) =>
      chapter.headings.map((heading) => [heading.blockId, heading] as const),
    ),
  );
  const groups = new Map<string, string[]>();
  const prefixes = new Map<string, string[]>();
  // A transferred heading brings its entire run of leaves, including nested containers.
  for (const chapter of source) {
    if (!view.headingOrder.has(chapter.id)) continue;
    let group: string[] = [];
    prefixes.set(chapter.id, group);
    for (const key of chapter.blockIds) {
      const heading = headings.get(key);
      if (heading && !heading.nested) {
        group = [];
        groups.set(key, group);
      }
      group.push(key);
    }
  }
  return view.chapterOrder.flatMap((id) => {
    const chapter = byId.get(id);
    if (!chapter) return [];
    const order = view.headingOrder.get(id);
    const label = view.chapterGroups?.get(id);
    const base = label ? { ...chapter, group: label } : chapter;
    const movable = chapter.headings.filter((heading) => !heading.nested);
    if (
      !order ||
      (order.length === movable.length && order.every((key, i) => movable[i]?.blockId === key))
    )
      return [base];
    const blockIds = [
      ...(prefixes.get(id) ?? []),
      ...order.flatMap((key) => groups.get(key) ?? []),
    ];
    return [
      {
        ...base,
        blockIds,
        showAllHeadings: true,
        headings: blockIds.flatMap((key) => headings.get(key) ?? []),
      },
    ];
  });
}

/** Show the first heading that distinguishes the cited passages. Several printed chapters
 * can share one EPUB file, and their innermost headings can all be called "Part I". */
export function guideLocations(chapters: readonly OutlineChapter[], references: readonly Anchor[]) {
  const wanted = new Set(references.map(({ blockId }) => blockId));
  const paths = new Map<string, string[]>();
  for (const chapter of chapters) {
    if (!chapter.blockIds.some((id) => wanted.has(id))) continue;
    const headings = new Map(chapter.headings.filter((h) => !h.nested).map((h) => [h.blockId, h]));
    const branch: OutlineChapter["headings"] = [];
    for (const id of chapter.blockIds) {
      const heading = headings.get(id);
      if (heading) {
        while ((branch.at(-1)?.level ?? 0) >= heading.level) branch.pop();
        branch.push(heading);
      }
      if (wanted.has(id))
        paths.set(id, [
          chapter.title,
          ...branch.map((h) => h.text).filter((text) => text !== chapter.title),
        ]);
    }
  }
  const locations = new Map<string, { label: string; title: string }>();
  const first = paths.values().next().value;
  if (!first) return locations;
  let depth = 0;
  while (depth < first.length && [...paths.values()].every((path) => path[depth] === first[depth]))
    depth++;
  if ([...paths.values()].every((path) => path.length === depth)) return locations;
  for (const [id, path] of paths) {
    const name = path[depth] ?? path.at(-1);
    if (!name) continue;
    const number = /^((?:[IVXLCDM]+|\d+))\s*[:：]/u.exec(name)?.[1];
    const letters = Array.from(name);
    const label =
      number ?? (letters.length > 18 ? letters.slice(0, 17).join("").trimEnd() + "…" : name);
    const title = depth > 0 && path[0] && name !== path[0] ? path[0] + " · " + name : name;
    locations.set(id, { label, title });
  }
  return locations;
}
