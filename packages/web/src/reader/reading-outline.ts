import type { Arrangement, Anchor } from "@margent/document";
import type { OutlineChapter } from "@margent/protocol";

/** Keep navigation, progress and chapter prefetch in the displayed order without changing the source. */
export function readingOutline(
  source: readonly OutlineChapter[],
  view?: Arrangement,
): readonly OutlineChapter[] {
  if (
    !view ||
    (!view.headingOrder.size && view.chapterOrder.every((id, i) => source[i]?.id === id))
  )
    return source;
  const byId = new Map(source.map((chapter) => [chapter.id, chapter]));
  return view.chapterOrder.flatMap((id) => {
    const chapter = byId.get(id);
    if (!chapter) return [];
    const order = view.headingOrder.get(id);
    if (!order || order.every((key, i) => chapter.headings[i]?.blockId === key)) return [chapter];
    const groups = new Map<string, string[]>();
    const preface: string[] = [];
    let group = preface;
    const top = new Set(order);
    for (const key of chapter.blockIds) {
      if (top.has(key)) {
        group = [];
        groups.set(key, group);
      }
      group.push(key);
    }
    const blockIds = [...preface, ...order.flatMap((key) => groups.get(key) ?? [])];
    const headingsById = new Map(chapter.headings.map((heading) => [heading.blockId, heading]));
    return [
      { ...chapter, blockIds, headings: blockIds.flatMap((key) => headingsById.get(key) ?? []) },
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
