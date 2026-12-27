import type { Arrangement } from "@margent/document";
import type { OutlineChapter } from "@margent/protocol";
import { expect, it } from "vitest";
import { readingOutline } from "./reading-outline.js";

it("leaves a chapter's contents unchanged when only another chapter is arranged", () => {
  const chapter: OutlineChapter = {
    id: "second",
    title: "Second",
    headings: [
      { blockId: "part", level: 1, text: "Part" },
      { blockId: "detail", level: 4, text: "Detail" },
      { blockId: "quoted", level: 2, text: "Quoted heading", nested: true },
    ],
    blockIds: ["part", "detail", "quoted"],
    characters: 100,
    substitution: false,
    gloss: false,
    codeTranslation: [],
  };
  const view = (order: string[]): Arrangement => ({
    chapterOrder: ["second"],
    hiddenBy: new Map(),
    headingOrder: new Map([["second", order]]),
  });
  expect(readingOutline([chapter], view(["part", "detail"]))[0]).toBe(chapter);
  expect(readingOutline([chapter], view(["detail", "part"]))[0]).toMatchObject({
    showAllHeadings: true,
    blockIds: ["detail", "quoted", "part"],
  });
});
