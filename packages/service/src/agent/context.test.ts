import type { Chapter, SourceVersion } from "@interleaf/document";
import { describe, expect, it } from "vitest";
import { assembleContext, type ContextRequest } from "./context.js";

function chapter(index: number, paragraphs: number): Chapter {
  return {
    id: `c${String(index)}`,
    title: `Chapter ${String(index)}`,
    blocks: Array.from({ length: paragraphs }, (_, paragraph) => ({
      type: "paragraph" as const,
      id: `c${String(index)}p${String(paragraph)}`,
      content: [
        {
          type: "text" as const,
          text: `Text of chapter ${String(index)} part ${String(paragraph)}.`,
        },
      ],
    })),
  };
}

const source: SourceVersion = { id: "v", chapters: [chapter(1, 4), chapter(2, 4), chapter(3, 4)] };

function request(overrides: Partial<ContextRequest>): ContextRequest {
  return {
    sourceId: "s",
    source,
    title: "Book",
    fiction: false,
    selectionBlockId: "c2p1",
    scope: "document",
    contextWindow: 1_000_000,
    ...overrides,
  };
}

describe("context assembly", () => {
  it("uses the whole document as the prefix when it fits", () => {
    const context = assembleContext(request({}));
    expect(context.prefix).toContain("chapter 1 part 0");
    expect(context.prefix).toContain("chapter 3 part 3");
    expect(context.readSoFar).toBe("");
    expect(context.surrounding).toContain("[c2p1]");
  });

  it("uses the selection's chapter for short operations", () => {
    const context = assembleContext(request({ scope: "chapter" }));
    expect(context.prefix).toContain("chapter 2 part 3");
    expect(context.prefix).not.toContain("chapter 1");
    expect(context.prefix).not.toContain("chapter 3");
  });

  it("ends the prefix of fiction at the chapter boundary before the reading position", () => {
    const context = assembleContext(
      request({ fiction: true, selectionBlockId: "c2p0", positionBlockId: "c2p2" }),
    );
    expect(context.prefix).toContain("chapter 1 part 3");
    expect(context.prefix).not.toContain("chapter 2");
    expect(context.readSoFar).toContain("chapter 2 part 2");
    expect(context.readSoFar).not.toContain("chapter 2 part 3");
    const everything = `${context.prefix}${context.readSoFar}${context.surrounding}`;
    expect(everything).not.toContain("chapter 2 part 3");
    expect(everything).not.toContain("chapter 3");
  });

  it("keeps the cached prefix of fiction while the reader moves within a chapter", () => {
    const early = assembleContext(request({ fiction: true, selectionBlockId: "c2p0" }));
    const later = assembleContext(request({ fiction: true, selectionBlockId: "c2p3" }));
    expect(later.prefix).toBe(early.prefix);
    expect(later.cacheKey).toBe(early.cacheKey);
    const next = assembleContext(request({ fiction: true, selectionBlockId: "c3p0" }));
    expect(next.cacheKey).not.toBe(early.cacheKey);
  });

  it("falls back to the table of contents and the selection's chapter when the text does not fit", () => {
    const context = assembleContext(request({ contextWindow: 120 }));
    expect(context.prefix).toContain("<contents>");
    expect(context.prefix).toContain("[c2p1]");
    expect(context.prefix).not.toContain("chapter 3 part");
  });

  it("lists in the table of contents of fiction no heading or chapter beyond the reading position", () => {
    const withHeadings: SourceVersion = {
      id: "v",
      chapters: [
        chapter(1, 4),
        {
          ...chapter(2, 4),
          blocks: [
            { type: "heading", id: "c2h0", level: 2, content: [{ type: "text", text: "Arrival" }] },
            ...chapter(2, 4).blocks,
            {
              type: "heading",
              id: "c2h1",
              level: 2,
              content: [{ type: "text", text: "Betrayal" }],
            },
            ...chapter(2, 4).blocks.map((block) => ({ ...block, id: `${block.id}b` })),
          ],
        },
        chapter(3, 4),
      ],
    };
    const context = assembleContext(
      request({ source: withHeadings, fiction: true, positionBlockId: "c2p2", contextWindow: 60 }),
    );
    expect(context.prefix).toContain("<contents>");
    expect(context.prefix).toContain("Arrival");
    expect(context.prefix).not.toContain("Betrayal");
    expect(context.prefix).not.toContain("Chapter 3");
  });
});
