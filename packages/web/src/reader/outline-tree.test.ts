import type { OutlineChapter } from "@margent/protocol";
import { describe, expect, it } from "vitest";
import { buildOutlineTree, defaultExpandedFolders } from "./outline-tree.js";

function chapter(
  id: string,
  title: string,
  options: {
    readonly path?: string;
    readonly headings?: readonly { blockId: string; level: 1 | 2 | 3 | 4; text: string }[];
  } = {},
): OutlineChapter {
  return {
    id,
    title,
    ...(options.path === undefined ? {} : { path: options.path }),
    headings: [...(options.headings ?? [])],
    blockIds: [`${id}-b1`],
    characters: 100,
    substitution: false,
    gloss: false,
    codeTranslation: [],
  };
}

const untitled = (index: number): string => `Chapter ${String(index + 1)}`;

describe("buildOutlineTree", () => {
  it("groups nested Markdown paths into folders while preserving chapter order", () => {
    const chapters = [
      chapter("c1", "Welcome", { path: "README.md" }),
      chapter("c2", "Getting Started", { path: "guide/getting-started.md" }),
      chapter("c3", "HMR API", {
        path: "guide/api/hmr.md",
        headings: [
          { blockId: "h1", level: 1, text: "HMR API" },
          { blockId: "h2", level: 2, text: "Lifecycle" },
          { blockId: "h4", level: 4, text: "Deep detail" },
        ],
      }),
      chapter("c4", "Build Options", { path: "config/build.md" }),
    ];

    const tree = buildOutlineTree(chapters, "c3", "", untitled);
    expect(tree.hasFolders).toBe(true);
    expect(tree.hasPaths).toBe(true);
    expect(tree.matchedFiles).toBe(4);
    expect(
      tree.nodes.map((node) => (node.kind === "folder" ? `dir:${node.path}` : node.title)),
    ).toEqual(["Welcome", "dir:guide", "dir:config"]);

    const guide = tree.nodes[1];
    expect(guide?.kind).toBe("folder");
    if (guide?.kind === "folder") {
      expect(guide.fileCount).toBe(2);
      expect(guide.containsCurrent).toBe(true);
      const api = guide.children[1];
      expect(api?.kind).toBe("folder");
      if (api?.kind === "folder") {
        expect(api.path).toBe("guide/api");
        expect(api.containsCurrent).toBe(true);
        const hmr = api.children[0];
        expect(hmr?.kind).toBe("file");
        if (hmr?.kind === "file") {
          // Deduplicates leading heading matching chapter title and excludes level 4 headings.
          expect(hmr.headings.map((h) => h.text)).toEqual(["Lifecycle"]);
        }
      }
    }
  });

  it("matches search queries against relative paths, titles, and headings", () => {
    const chapters = [
      chapter("c1", "Overview", { path: "guide/intro.md" }),
      chapter("c2", "Hot Updates", {
        path: "guide/api/hmr.md",
        headings: [{ blockId: "h2", level: 2, text: "Custom Events" }],
      }),
      chapter("c3", "Config", { path: "config/options.md" }),
    ];

    const byPath = buildOutlineTree(chapters, "c1", "api/hmr", untitled);
    expect(byPath.matchedFiles).toBe(1);
    expect(byPath.allFolderPaths).toEqual(["guide", "guide/api"]);

    const byHeading = buildOutlineTree(chapters, "c1", "custom events", untitled);
    expect(byHeading.matchedFiles).toBe(1);
    const guide = byHeading.nodes[0];
    expect(guide?.kind).toBe("folder");
    if (guide?.kind === "folder") {
      const api = guide.children[0];
      if (api?.kind === "folder") {
        const hmr = api.children[0];
        if (hmr?.kind === "file") {
          expect(hmr.forceExpandHeadings).toBe(true);
          expect(hmr.headings.map((h) => h.text)).toEqual(["Custom Events"]);
        }
      }
    }
  });

  it("expands all folders for small sets and only active ancestors for large sets", () => {
    const small = [
      chapter("c1", "Intro", { path: "guide/intro.md" }),
      chapter("c2", "Server", { path: "config/server.md" }),
    ];
    const smallTree = buildOutlineTree(small, "c1", "", untitled);
    expect([...defaultExpandedFolders(smallTree, small.length)]).toEqual(["guide", "config"]);

    const large = Array.from({ length: 15 }, (_, index) =>
      chapter(`c${String(index)}`, `Doc ${String(index)}`, {
        path: index < 8 ? `guide/doc-${String(index)}.md` : `reference/doc-${String(index)}.md`,
      }),
    );
    const largeTree = buildOutlineTree(large, "c10", "", untitled);
    expect([...defaultExpandedFolders(largeTree, large.length)]).toEqual(["reference"]);
  });
});
