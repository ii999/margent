import { parseArgs } from "node:util";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyTransaction,
  blockText,
  childBlocks,
  isLeafBlock,
  type Paragraph,
  type Block,
  type Patch,
  type SourceVersion,
} from "@interleaf/document";
import { HybridClock, latestOf } from "./library/clock.js";
import { FileStorage } from "./library/file-storage.js";
import { Installation } from "./library/installation.js";
import { Library } from "./library/library.js";
import { acquireLibraryLock } from "./library/lock.js";
import { ID_PATTERN } from "./library/ids.js";
import { describeError } from "./diagnostics.js";

const WRITER = "prepared00";
const PREFIX = "prepared-";

/** Demonstration patches anchored to the imported document's paragraphs. */
export function preparedPatches(document: SourceVersion): Patch[] {
  const paragraphs: Paragraph[] = [];
  const visit = (blocks: readonly Block[]): void => {
    for (const block of blocks) {
      if (block.type === "paragraph" && blockText(block).trim()) paragraphs.push(block);
      if (!isLeafBlock(block)) visit(childBlocks(block));
    }
  };
  for (const chapter of document.chapters) visit(chapter.blocks);
  const first = paragraphs[0];
  if (first === undefined)
    throw new Error("The source needs a nonempty paragraph for a prepared layer.");
  const patches: Patch[] = [];
  const paragraph = (id: string, text: string): Block => ({
    type: "paragraph",
    id,
    content: [{ type: "text", text }],
  });
  for (const [index, author] of (["agent", "reader"] as const).entries()) {
    const block = paragraphs[index] ?? first;
    const anchor = { blockId: block.id, quote: blockText(block) };
    const header = {
      anchor,
      author,
      trigger:
        author === "agent" ? { kind: "conversation" as const } : { kind: "readerAction" as const },
      enabled: true,
      pinned: true,
      createdAt: index,
    };
    const id = `${PREFIX}${author}`;
    patches.push(
      { ...header, id: `${id}-highlight`, kind: "annotation", operation: "highlight" },
      {
        ...header,
        id: `${id}-popover`,
        kind: "annotation",
        operation: "popover",
        body: [paragraph(`${id}-body`, `Demonstration ${author} popover.`)],
      },
      {
        ...header,
        id: `${id}-margin`,
        kind: "annotation",
        operation: "marginNote",
        note: [paragraph(`${id}-note`, `Demonstration ${author} margin note.`)],
      },
      {
        ...header,
        id: `${id}-insert`,
        kind: "annotation",
        operation: "insertBlocks",
        blocks: [
          {
            type: "callout",
            id: `${id}-callout`,
            blocks: [paragraph(`${id}-explanation`, `Demonstration ${author} explanation.`)],
          },
          {
            type: "codeListing",
            id: `${id}-code`,
            language: "typescript",
            code: 'const reading = "thoughtful";',
          },
        ],
      },
      {
        ...header,
        anchor:
          index === 1 && block === first
            ? {
                blockId: block.id,
                quote: "Demonstration agent rewrite.",
                transformId: `${PREFIX}agent-rewrite`,
              }
            : anchor,
        id: `${id}-rewrite`,
        kind: "transform",
        operation: "rewrite",
        replacement: [{ type: "text", text: `Demonstration ${author} rewrite.` }],
      },
    );
  }
  const header = {
    author: "reader" as const,
    trigger: { kind: "readerAction" as const },
    enabled: true,
    pinned: true,
    createdAt: 2,
  };
  patches.push(
    {
      ...header,
      id: `${PREFIX}on-rewrite`,
      anchor: {
        blockId: first.id,
        transformId: `${PREFIX}agent-rewrite`,
        quote: "Demonstration agent rewrite.",
      },
      kind: "annotation",
      operation: "marginNote",
      note: [paragraph("prepared-dependent-note", "A demonstration note on rewritten text.")],
    },
    {
      ...header,
      id: `${PREFIX}covered`,
      anchor: { blockId: first.id, quote: blockText(first) },
      kind: "annotation",
      operation: "marginNote",
      note: [
        paragraph(
          "prepared-covered-note",
          "A demonstration note on source text covered by a rewrite.",
        ),
      ],
    },
    {
      ...header,
      id: `${PREFIX}detached`,
      anchor: {
        blockId: first.id,
        quote: `${blockText(first)}\nA passage absent from this paragraph.`,
      },
      kind: "annotation",
      operation: "highlight",
    },
  );
  return patches;
}

export async function prepareLayer(
  root: string,
  sourceId: string,
  dataFolder: string,
): Promise<void> {
  if (!ID_PATTERN.test(sourceId))
    throw new Error("The source ID must contain ten lowercase letters or digits.");
  const installation = await Installation.open(dataFolder);
  const locked = await acquireLibraryLock(root, installation.writerId);
  if (!locked.ok)
    throw new Error("The library is in use. Stop its service before preparing a layer.");
  try {
    const writer = installation.writerId === WRITER ? "prepared01" : WRITER;
    const storage = new FileStorage(root, writer);
    const clock = new HybridClock();
    const library = new Library({ storage, installation, clock });
    const versionId = await library.currentVersion(sourceId);
    if (versionId === undefined) throw new Error("The source does not exist in this library.");
    const layer = await library.loadLayer(sourceId, versionId);
    const patches = preparedPatches(await storage.readDocument(sourceId, versionId));
    const applied = applyTransaction(layer, {
      operations: [
        ...layer.patches
          .filter((patch) => patch.id.startsWith(PREFIX))
          .map((patch) => ({ type: "remove" as const, patchId: patch.id })),
        ...patches.map((patch) => ({ type: "add" as const, patch })),
      ],
    });
    if (!applied.ok)
      throw new Error(
        `The prepared layer conflicts with existing patches (${applied.error.reason.kind}).`,
      );
    // The prepared patches follow every earlier record of the same patches, however far ahead.
    const ids = new Set(patches.map(({ id }) => id));
    const superseded = (await storage.readRecords(sourceId, { maintain: false })).filter(
      (record) =>
        record.kind === "patches" &&
        record.versionId === versionId &&
        record.states.some(({ patchId }) => ids.has(patchId)),
    );
    await storage.appendRecord(sourceId, {
      kind: "patches",
      versionId,
      writer,
      ...clock.tickAfter(latestOf(superseded)),
      states: patches.map((patch) => ({ patchId: patch.id, patch, erase: true })),
    });
  } finally {
    await locked.lock.release();
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      library: { type: "string" },
      source: { type: "string" },
      "data-folder": { type: "string" },
    },
  });
  if (!values.library || !values.source)
    throw new Error(
      "Usage: prepare-layer --library <folder> --source <id> [--data-folder <installation folder>]",
    );
  const root = resolve(values.library);
  await prepareLayer(root, values.source, resolve(values["data-folder"] ?? dirname(root)));
  process.stdout.write("Prepared demonstration layer.\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    process.stderr.write(`${describeError(error)}\n`);
    process.exitCode = 1;
  });
}
