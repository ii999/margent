import type { Patch } from "@margent/document";
import { describe, expect, it } from "vitest";
import { translator } from "../i18n/i18n.js";
import {
  buildScrubberMarkers,
  findNearbyMarkers,
  formatMarkerTitle,
  patchExcerpt,
} from "./ReadingScrubber.js";

function highlight(id: string, blockId: string, quote: string, enabled = true): Patch {
  return {
    id,
    kind: "annotation",
    operation: "highlight",
    author: "reader",
    trigger: { kind: "readerAction" },
    pinned: false,
    enabled,
    createdAt: 1,
    anchor: { blockId, quote, prefix: "", suffix: "" },
  };
}

function marginNote(
  id: string,
  blockId: string,
  noteText: string,
  author: "reader" | "agent" = "reader",
): Patch {
  return {
    id,
    kind: "annotation",
    operation: "marginNote",
    author,
    trigger: author === "reader" ? { kind: "readerAction" } : { kind: "conversation" },
    pinned: false,
    enabled: true,
    createdAt: 2,
    anchor: { blockId, quote: "quoted passage", prefix: "", suffix: "" },
    note: [
      {
        type: "paragraph",
        id: `${id}-n1`,
        content: [{ type: "text", text: noteText }],
      },
    ],
  };
}

function gloss(id: string, blockId: string, term: string, short: string): Patch {
  return {
    id,
    kind: "annotation",
    operation: "gloss",
    author: "agent",
    trigger: { kind: "conversation" },
    pinned: false,
    enabled: true,
    createdAt: 3,
    anchor: { blockId, quote: term, prefix: "", suffix: "" },
    term,
    short,
    body: [],
    outside: false,
  };
}

describe("ReadingScrubber marker helpers", () => {
  it("groups nearby same-author patches, ignores disabled patches, and prefers non-highlight primary patches", () => {
    const blockIds = Array.from({ length: 41 }, (_, i) => `b${String(i)}`);
    const markers = buildScrubberMarkers(blockIds, [
      highlight("h1", "b10", "First highlight"),
      marginNote("n1", "b10", "Key takeaway on comparative advantage"),
      highlight("h-disabled", "b20", "Disabled highlight", false),
      gloss("g1", "b10", "Rent", "Surplus paid to land"),
    ]);

    expect(markers).toHaveLength(2);
    const readerMarker = markers.find((marker) => marker.author === "reader");
    const agentMarker = markers.find((marker) => marker.author === "agent");
    expect(readerMarker?.primaryPatch.id).toBe("n1");
    expect(readerMarker?.patches).toHaveLength(2);
    expect(readerMarker?.blockId).toBe("b10");
    expect(agentMarker?.primaryPatch.id).toBe("g1");
    expect(agentMarker?.patches).toHaveLength(1);
  });

  it("extracts readable excerpts across patch operations", () => {
    expect(patchExcerpt(highlight("h1", "b0", "  Quoted   text\nline  "))).toBe("Quoted text line");
    expect(patchExcerpt(marginNote("n1", "b0", "My note\nwith detail"))).toBe(
      "My note with detail",
    );
    expect(patchExcerpt(gloss("g1", "b0", "Utility", "Measure of value"))).toBe(
      "Utility — Measure of value",
    );
  });

  it("formats single and grouped marker titles in English and Simplified Chinese", () => {
    const blockIds = ["b0", "b1", "b2"];
    const [readerMarker, agentMarker] = buildScrubberMarkers(blockIds, [
      highlight("h1", "b1", "Quote"),
      marginNote("n1", "b1", "Note"),
      gloss("g1", "b1", "Term", "Short"),
    ]);
    if (readerMarker === undefined || agentMarker === undefined) {
      throw new Error("Expected both reader and agent markers");
    }

    const en = translator("en");
    const zh = translator("zh-Hans");

    expect(formatMarkerTitle(readerMarker, en)).toBe("You · Margin note, Highlight (2)");
    expect(formatMarkerTitle(agentMarker, en)).toBe("Agent · Gloss");
    expect(formatMarkerTitle(readerMarker, zh)).toBe("你 · 旁注、高亮（2）");
    expect(formatMarkerTitle(agentMarker, zh)).toBe("智能体 · 注释");
  });

  it("finds nearby markers within pixel hit range ordered by distance", () => {
    const blockIds = Array.from({ length: 101 }, (_, i) => `b${String(i)}`);
    const markers = buildScrubberMarkers(blockIds, [
      highlight("h1", "b50", "At middle"),
      gloss("g1", "b51", "Term", "Right below middle"),
      highlight("h2", "b90", "Far away"),
    ]);

    const nearby = findNearbyMarkers(markers, 0.502, 500);
    expect(nearby.map((marker) => marker.id)).toEqual(["h1", "g1"]);
    expect(findNearbyMarkers(markers, 0.2, 500)).toEqual([]);
  });
});
