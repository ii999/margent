/**
 * The import corpus: every document in `corpus/corpus.json` imports to the block tree kept
 * beside it in `<kind folder>/<name>.expected.jsonl`, which was reviewed when it was added.
 *
 * Network access is replayed from `<kind folder>/<name>.responses/`. Set
 * `MARGENT_RECORD_CORPUS=1` to fetch from the real sites and record the responses, and
 * `MARGENT_UPDATE_CORPUS=1` to rewrite the expected trees; both are reviewed before commit.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Block, Inline } from "@margent/document";
import { describe, expect, test } from "vitest";
import { importSource, type ImportedSource, type InputKind } from "./index.js";
import { recordingFetch, replayFetch, type Recorder } from "./testing/recorded-fetch.js";

interface Entry {
  readonly name: string;
  readonly kind: InputKind;
  readonly path?: string;
  readonly url?: string;
}

const corpus = fileURLToPath(new URL("../../corpus/", import.meta.url));
const { entries } = JSON.parse(readFileSync(path.join(corpus, "corpus.json"), "utf8")) as {
  entries: Entry[];
};
const record = process.env["MARGENT_RECORD_CORPUS"] === "1";
const update = record || process.env["MARGENT_UPDATE_CORPUS"] === "1";

function kindFolder(entry: Entry): string {
  if (entry.path !== undefined) {
    return entry.path.split("/")[0] ?? "";
  }
  return "web";
}

const refuseNetwork: typeof globalThis.fetch = (input) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return Promise.reject(new Error(`Unrecorded network request for ${url}.`));
};

const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  quot: '"',
};

/** Replaces character and predefined entity references, as an XML parser reads them. */
function decodeXmlReferences(text: string): string {
  return text.replace(
    /&(?:#x([0-9a-f]+)|#([0-9]+)|([a-z]+));/giu,
    (reference, hex, decimal, name) =>
      typeof hex === "string"
        ? String.fromCodePoint(Number.parseInt(hex, 16))
        : typeof decimal === "string"
          ? String.fromCodePoint(Number.parseInt(decimal, 10))
          : (XML_ENTITIES[String(name)] ?? reference),
  );
}

async function filesUnder(target: string): Promise<string[]> {
  const info = await stat(target);
  if (!info.isDirectory()) {
    return [target];
  }
  const out: string[] = [];
  for (const entry of await readdir(target, { withFileTypes: true })) {
    out.push(...(await filesUnder(path.join(target, entry.name))));
  }
  return out.sort();
}

/** The content digest and modification time of every file of an input on disk. */
async function fingerprint(target: string): Promise<Map<string, string>> {
  const prints = new Map<string, string>();
  for (const file of await filesUnder(target)) {
    const bytes = await readFile(file);
    const info = await stat(file);
    prints.set(file, `${createHash("sha256").update(bytes).digest("hex")} ${String(info.mtimeMs)}`);
  }
  return prints;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The imported source as JSON Lines: a header, then each chapter followed by its blocks. */
function serialize(source: ImportedSource): string {
  // The resolved folder of a Markdown set is an absolute path of this computer.
  const { origin, ...rest } = source.metadata;
  const metadata = { ...rest };
  delete metadata.folder;
  const lines: unknown[] = [
    {
      metadata: {
        ...metadata,
        origin:
          origin.kind === "path"
            ? { kind: "path", path: path.relative(corpus, origin.path).split(path.sep).join("/") }
            : origin,
      },
      trust: source.trust,
      originals: source.originals.map((file) => ({
        path: file.path,
        size: file.bytes.byteLength,
        sha256: sha256(file.bytes),
      })),
      assets: source.assets.map((asset) => ({
        name: asset.name,
        mediaType: asset.mediaType,
        size: asset.bytes.byteLength,
      })),
    },
    ...source.warnings.map((warning) => ({ warning })),
  ];
  for (const chapter of source.version.chapters) {
    lines.push({ chapter: { id: chapter.id, title: chapter.title } });
    for (const block of chapter.blocks) {
      lines.push({ block });
    }
  }
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}

function* blocksOf(blocks: readonly Block[]): Generator<Block> {
  for (const block of blocks) {
    yield block;
    if (block.type === "list") {
      for (const item of block.items) {
        yield* blocksOf(item.blocks);
      }
    } else if (
      block.type === "blockQuote" ||
      block.type === "footnote" ||
      block.type === "callout"
    ) {
      yield* blocksOf(block.blocks);
    }
  }
}

function* inlinesOf(nodes: readonly Inline[]): Generator<Inline> {
  for (const node of nodes) {
    yield node;
    if (node.type === "emphasis" || node.type === "strong" || node.type === "link") {
      yield* inlinesOf(node.children);
    }
  }
}

function inlineContent(block: Block): readonly Inline[] {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return block.content;
    case "figure":
      return block.caption;
    case "table":
      return block.rows.flatMap((row) => row.flatMap((cell) => cell.content));
    default:
      return [];
  }
}

/** Compares line by line, so that a failure names the first line that differs. */
function expectSameLines(actual: string, expected: string, file: string): void {
  const actualLines = actual.split("\n");
  const expectedLines = expected.split("\n");
  const index = actualLines.findIndex((line, position) => line !== expectedLines[position]);
  if (index === -1 && actualLines.length === expectedLines.length) {
    return;
  }
  const at = index === -1 ? Math.min(actualLines.length, expectedLines.length) : index;
  expect.fail(
    `${file} differs at line ${String(at + 1)}\n- expected: ${expectedLines[at] ?? "(end)"}\n+ actual:   ${actualLines[at] ?? "(end)"}`,
  );
}

describe("import corpus", () => {
  test("holds regression documents for every kind of input", () => {
    const counts = new Map<string, number>();
    for (const entry of entries) {
      counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1);
    }
    for (const kind of ["epub", "markdown", "markdownSet", "plainText", "webPage"]) {
      expect(counts.get(kind) ?? 0, kind).toBeGreaterThanOrEqual(5);
    }
    for (const kind of ["azw3", "mobi"]) {
      expect(counts.get(kind) ?? 0, kind).toBeGreaterThanOrEqual(3);
    }
  });

  test.each(entries.map((entry) => [entry.name, entry] as const))(
    "%s imports to its expected tree",
    async (_name, entry) => {
      const folder = path.join(corpus, kindFolder(entry));
      const recording = path.join(folder, `${entry.name}.responses`);
      const expectedFile = path.join(folder, `${entry.name}.expected.jsonl`);
      let recorder: Recorder | undefined;
      let network = refuseNetwork;
      if (record) {
        recorder = recordingFetch(recording);
        network = recorder.fetch;
      } else if (existsSync(recording)) {
        network = await replayFetch(recording);
      }
      // The importer turns a failed image request into a warning, so failures are collected
      // here, where they cannot be stored as expected output.
      const failedRequests: string[] = [];
      const fetch: typeof globalThis.fetch = async (input, init) => {
        try {
          return await network(input, init);
        } catch (error) {
          failedRequests.push(error instanceof Error ? error.message : String(error));
          throw error;
        }
      };
      const inputPath = entry.path === undefined ? undefined : path.join(corpus, entry.path);
      const before = inputPath === undefined ? undefined : await fingerprint(inputPath);

      const result = await importSource(
        inputPath === undefined
          ? { kind: "address", url: entry.url ?? "" }
          : { kind: "path", path: inputPath },
        { versionId: "v", importedAt: 0, ownWriting: [], fetch },
      );
      if (!result.ok) {
        expect.fail(`import failed: ${JSON.stringify(result.error)}`);
      }
      expect(failedRequests, "requests without a recorded response").toEqual([]);
      const source = result.value;
      expect(source.metadata.kind).toBe(entry.kind);
      if (recorder !== undefined) {
        await recorder.save();
      }

      // The reader's own files are read and never written.
      if (inputPath !== undefined && before !== undefined) {
        expect(await fingerprint(inputPath)).toEqual(before);
      }

      const blockIds = new Set<string>();
      const allBlocks = source.version.chapters.flatMap((chapter) => [...blocksOf(chapter.blocks)]);
      for (const block of allBlocks) {
        expect(blockIds.has(block.id), `duplicate block ID ${block.id}`).toBe(false);
        blockIds.add(block.id);
      }

      // Every figure names a local asset, and nothing refers to a remote resource.
      const assetNames = new Set(source.assets.map((asset) => asset.name));
      if (source.metadata.cover !== undefined) {
        expect(assetNames.has(source.metadata.cover), "cover names a stored asset").toBe(true);
      }
      for (const asset of source.assets) {
        expect(asset.name).toMatch(/^[0-9a-f]{32}\.(png|jpg|gif|webp|avif|svg)$/u);
        if (asset.mediaType === "image/svg+xml") {
          const text = decodeXmlReferences(new TextDecoder().decode(asset.bytes));
          expect(text).not.toMatch(
            /<script|<foreignObject|\son[a-z]+\s*=|(?:href|src)\s*=\s*["'](?!#|data:image\/)|@import/iu,
          );
          for (const [, target = ""] of text.matchAll(/url\(\s*["']?\s*([^"'\s)]*)/giu)) {
            expect(target, "SVG style reference").toMatch(/^(#|data:image\/)/iu);
          }
        }
      }
      let locationLinks = 0;
      const chapterOf = new Map<string, string>();
      for (const chapter of source.version.chapters) {
        for (const block of blocksOf(chapter.blocks)) {
          chapterOf.set(block.id, chapter.id);
        }
      }
      let crossChapterLinks = 0;
      let footnoteRefs = 0;
      let firstFootnoteId: string | undefined;
      let hasIndexLocationLink = false;
      for (const chapter of source.version.chapters) {
        for (const block of blocksOf(chapter.blocks)) {
          if (block.type === "figure") {
            expect(assetNames.has(block.asset), `figure ${block.id} names a stored asset`).toBe(
              true,
            );
          }
          for (const node of inlinesOf(inlineContent(block))) {
            if (node.type === "link" && node.target.kind === "external") {
              expect(node.target.href).toMatch(/^(https?|mailto):/iu);
            }
            if (node.type === "link" && node.target.kind === "location") {
              locationLinks += 1;
              expect(blockIds.has(node.target.blockId), `link target ${node.target.blockId}`).toBe(
                true,
              );
              if (
                node.children.some(
                  (child) => child.type === "text" && child.text.trim() === "Index",
                )
              ) {
                hasIndexLocationLink = true;
              }
              if (chapterOf.get(node.target.blockId) !== chapter.id) {
                crossChapterLinks += 1;
              }
            }
            if (node.type === "footnoteReference") {
              footnoteRefs += 1;
              firstFootnoteId ??= node.footnoteId;
              const target = allBlocks.find((candidate) => candidate.id === node.footnoteId);
              expect(target?.type, `footnote ${node.footnoteId}`).toBe("footnote");
            }
          }
        }
      }
      if (entry.name === "hume-enquiry-mobi") {
        expect(footnoteRefs, "Hume MOBI6 footnotes converted").toBe(34);
        const firstFootnote = allBlocks.find((block) => block.id === firstFootnoteId);
        expect(firstFootnote?.type).toBe("footnote");
        const firstFootnoteJson = JSON.stringify(firstFootnote);
        expect(firstFootnoteJson).toContain("It is probable");
        expect(firstFootnoteJson).toContain("But admitting");
        expect(firstFootnoteJson).toContain("To be ingenuous");
        expect(hasIndexLocationLink, "Hume front-matter Index link preserved").toBe(true);
        expect(
          source.version.chapters[1]?.blocks[0]?.type,
          "Hume Section I opening stays a paragraph",
        ).toBe("paragraph");
      }
      if (entry.name === "ricardo-principles-mobi") {
        expect(
          allBlocks.some((block) => block.type === "footnote"),
          "Ricardo MOBI6 has no false-positive footnotes",
        ).toBe(false);
      }
      if (
        entry.kind === "epub" ||
        entry.kind === "azw3" ||
        entry.kind === "mobi" ||
        entry.kind === "webPage"
      ) {
        expect(
          source.warnings.filter(
            (warning) => warning.kind === "imageUnavailable" || warning.kind === "imageInTable",
          ),
        ).toEqual([]);
      }
      if (entry.kind === "markdownSet") {
        expect(locationLinks).toBeGreaterThan(0);
        expect(crossChapterLinks, "links between the files of the set").toBeGreaterThan(0);
      }

      const actual = serialize(source);
      if (update) {
        await writeFile(expectedFile, actual);
        return;
      }
      expectSameLines(
        actual,
        await readFile(expectedFile, "utf8"),
        path.relative(corpus, expectedFile),
      );
    },
    120_000,
  );
});
