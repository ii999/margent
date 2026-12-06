// New source versions: observation of files read in place, checks on request, the move of the
// layer, earlier versions, and reading positions.
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compose, type Patch } from "@margent/document";
import type { RouteName, RouteResponse, ServerMessage } from "@margent/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHandlers, type HandlerResult, type Handlers, type Parts } from "./api.js";
import { HybridClock } from "./library/clock.js";
import { FileStorage } from "./library/file-storage.js";
import { Installation } from "./library/installation.js";
import { Library } from "./library/library.js";
import { createParts, createScriptedAgent } from "./testing/agent.js";
import { tryFileSymlink } from "./testing/symlink.js";
import { Versions } from "./versions.js";

const GUIDE = `# Guide

The first paragraph stays the same.

The second paragraph is about to change.

The third paragraph stays as well.
`;

let folder: string;
let file: string;
let libraryFolder: string;
let storage: FileStorage;
let library: Library;
let parts: Parts;
let versions: Versions;
let handlers: Handlers;
let messages: ServerMessage[];
let page: string;
/** The addresses the library fetched. */
let fetched: string[];

async function open(): Promise<void> {
  const installation = await Installation.open(folder);
  libraryFolder = installation.settings.library;
  storage = new FileStorage(installation.settings.library, installation.writerId);
  await storage.initialize();
  library = new Library({
    storage,
    installation,
    clock: new HybridClock(),
    fetch: (input) => {
      fetched.push(input instanceof Request ? input.url : String(input));
      return Promise.resolve(new Response(page, { headers: { "content-type": "text/html" } }));
    },
  });
  const agent = await createScriptedAgent({ withCredential: false });
  messages = [];
  const broadcast = (message: ServerMessage) => messages.push(message);
  parts = createParts(library, installation, broadcast, agent);
  versions = new Versions({
    library,
    documents: parts.documents,
    broadcast,
    log: () => undefined,
    quietPeriod: 50,
    watchRetry: 100,
  });
  handlers = createHandlers({ ...parts, versions });
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "margent-versions-"));
  file = join(folder, "guide.md");
  await writeFile(file, GUIDE);
  page = "";
  fetched = [];
  await open();
});
afterEach(async () => {
  versions.stop();
  await versions.settled();
  vi.restoreAllMocks();
  await rm(folder, { recursive: true, force: true });
});

async function importGuide(): Promise<{ sourceId: string; versionId: string }> {
  const imported = await library.import({ kind: "path", path: file });
  if (!imported.ok) throw new Error("The guide was not imported.");
  return { sourceId: imported.source.id, versionId: imported.source.versionId };
}

async function blockWith(sourceId: string, versionId: string, text: string): Promise<string> {
  const document = await library.source(sourceId, versionId);
  for (const chapter of document.chapters)
    for (const block of chapter.blocks)
      if (
        block.type === "paragraph" &&
        block.content.some((run) => "text" in run && run.text === text)
      )
        return block.id;
  throw new Error(`No block holds ${text}`);
}

function highlight(id: string, blockId: string, quote: string): Patch {
  return {
    id,
    author: "reader",
    trigger: { kind: "readerAction" },
    anchor: { blockId, quote },
    enabled: true,
    pinned: false,
    createdAt: 1,
    kind: "annotation",
    operation: "highlight",
  };
}

async function annotate(sourceId: string, versionId: string): Promise<void> {
  const first = await blockWith(sourceId, versionId, "The first paragraph stays the same.");
  const second = await blockWith(sourceId, versionId, "The second paragraph is about to change.");
  const committed = await handlers.submitTransaction(
    { sourceId },
    {
      versionId,
      transactionId: "annotate",
      transaction: {
        operations: [
          { type: "add", patch: highlight("kept", first, "stays the same") },
          { type: "add", patch: highlight("lost", second, "about to change") },
        ],
      },
    },
  );
  expect(committed.status).toBe(200);
}

/** The body of a handler's answer of status 200. */
function bodyOf<Name extends RouteName>(
  result: HandlerResult<Name>,
): NonNullable<RouteResponse<Name>> {
  if (!("body" in result) || result.status !== 200 || result.body === null)
    throw new Error(`Status ${String(result.status)}`);
  return result.body as NonNullable<RouteResponse<Name>>;
}

async function until<T>(read: () => T | undefined, timeout = 5_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() - started > timeout) throw new Error("Timed out.");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function updated(): Extract<ServerMessage, { type: "sourceUpdated" }> | undefined {
  return messages.find(
    (message): message is Extract<ServerMessage, { type: "sourceUpdated" }> =>
      message.type === "sourceUpdated",
  );
}

it("makes a version after an edit of an observed file, moving the layer and keeping the earlier one", async () => {
  const { sourceId, versionId } = await importGuide();
  await annotate(sourceId, versionId);
  await versions.start();
  expect(messages.some((message) => message.type === "sourceUpdated")).toBe(false);

  await writeFile(file, GUIDE.replace("is about to change", "has changed its wording"));
  const event = await until(updated);
  expect(event).toMatchObject({
    sourceId,
    previousVersionId: versionId,
    reanchored: 1,
    detached: 1,
    rulesLeft: 0,
  });
  await versions.settled();

  const listed = await handlers.versions({ sourceId }, null);
  expect(bodyOf(listed).versions.map((entry) => entry.current)).toEqual([false, true]);
  const current = await parts.documents.current(sourceId);
  expect(current?.versionId).toBe(event.versionId);
  const states = compose(
    await library.source(sourceId, event.versionId),
    current?.layer ?? {
      patches: [],
    },
  ).patches;
  expect(states.get("kept")?.status).not.toBe("detached");
  expect(states.get("lost")?.status).toBe("detached");

  // The earlier version and its layer stay readable, and no client changes them.
  const earlier = await handlers.versionLayer({ sourceId, versionId }, null);
  expect(
    compose(await library.source(sourceId, versionId), bodyOf(earlier).layer).patches.get("lost")
      ?.status,
  ).toBe("attached");
  expect((await handlers.versionDocument({ sourceId, versionId }, null)).status).toBe(200);
  const lost = current?.layer.patches.find((patch) => patch.id === "lost");
  const located = await handlers.locate({ sourceId, blockId: lost?.anchor.blockId ?? "" }, null);
  expect(bodyOf(located).versionId).toBe(versionId);
  expect(
    await handlers.submitTransaction(
      { sourceId },
      {
        versionId,
        transactionId: "late",
        transaction: { operations: [{ type: "setEnabled", patchId: "kept", enabled: false }] },
      },
    ),
  ).toMatchObject({ status: 409, body: { error: "versionMismatch", versionId: event.versionId } });
});

it("summarizes an earlier version with its own title, which prompts built from its layer use", async () => {
  const { sourceId, versionId } = await importGuide();
  await writeFile(file, GUIDE.replace("# Guide", "# Handbook"));
  const answer = bodyOf(await handlers.updateSource({ sourceId }, null));
  if (answer.outcome !== "updated") throw new Error("No version was made.");
  expect(await library.summary(sourceId)).toMatchObject({
    versionId: answer.source.versionId,
    title: "Handbook",
  });
  expect(await library.summary(sourceId, versionId)).toMatchObject({ versionId, title: "Guide" });
  expect(await library.summary(sourceId, "missing000")).toBeUndefined();
});

it("makes no version for the same bytes or an edit that changes no block, and none for a missing origin", async () => {
  const { sourceId } = await importGuide();
  expect(await handlers.updateSource({ sourceId }, null)).toMatchObject({
    body: { outcome: "unchanged" },
  });
  await writeFile(file, `${GUIDE}\n\n\n`);
  expect(await handlers.updateSource({ sourceId }, null)).toMatchObject({
    body: { outcome: "unchanged" },
  });
  await rm(file);
  expect(await handlers.updateSource({ sourceId }, null)).toMatchObject({
    body: { outcome: "failed", error: { kind: "notFound" } },
  });
  expect((await library.versionList(sourceId))?.length).toBe(1);
});

it("checks a file without fetching its remote images until its files changed", async () => {
  await writeFile(file, `${GUIDE}\n![A chart](https://images.example.com/chart.png)\n`);
  const { sourceId } = await importGuide();
  expect(fetched).toEqual(["https://images.example.com/chart.png"]);
  fetched = [];
  expect(await handlers.updateSource({ sourceId }, null)).toMatchObject({
    body: { outcome: "unchanged" },
  });
  expect(fetched).toEqual([]);
  await writeFile(
    file,
    `${GUIDE.replace("as well", "too")}\n![A chart](https://images.example.com/chart.png)\n`,
  );
  expect(await handlers.updateSource({ sourceId }, null)).toMatchObject({
    body: { outcome: "updated" },
  });
  expect(fetched).toEqual(["https://images.example.com/chart.png"]);
});

it("reads no text of a Markdown set whose folder was replaced by a link to another", async () => {
  const set = join(folder, "set");
  const other = join(folder, "other");
  await mkdir(set);
  await mkdir(other);
  await writeFile(join(set, "index.md"), "# Set\n\nThe set's own page.\n");
  await writeFile(join(other, "index.md"), "# Other\n\nText from another folder.\n");
  const imported = await library.import({ kind: "path", path: set });
  if (!imported.ok) throw new Error("The set was not imported.");
  await rename(set, join(folder, "moved"));
  await symlink(other, set, "junction");
  expect(await handlers.updateSource({ sourceId: imported.source.id }, null)).toMatchObject({
    body: { outcome: "failed", error: { kind: "outsideFolder" } },
  });
  expect((await library.versionList(imported.source.id))?.length).toBe(1);
  // Nor is a file that the folder's path now leads to.
  await rm(set);
  if (!(await tryFileSymlink(join(other, "index.md"), set))) {
    await copyFile(join(other, "index.md"), set);
  }
  expect(await handlers.updateSource({ sourceId: imported.source.id }, null)).toMatchObject({
    body: { outcome: "failed", error: { kind: "outsideFolder" } },
  });
});

it("binds a Markdown set written before its folder was kept at its first check", async () => {
  const set = join(folder, "set");
  const other = join(folder, "other");
  await mkdir(set);
  await mkdir(other);
  await writeFile(join(set, "index.md"), "# Set\n\nThe set's own page.\n");
  await writeFile(join(other, "index.md"), "# Other\n\nText from another folder.\n");
  const imported = await library.import({ kind: "path", path: set });
  if (!imported.ok) throw new Error("The set was not imported.");
  const { id: sourceId, versionId } = imported.source;
  const toml = join(libraryFolder, "sources", sourceId, "versions", versionId, "version.toml");
  const stored = await readFile(toml, "utf8");
  expect(stored).toMatch(/^folder = /mu);
  await writeFile(toml, stored.replace(/^folder = .*\n/mu, ""));
  await open();
  // A first check that finds a file at the folder's path fails and binds nothing.
  await rename(set, join(folder, "moved"));
  if (!(await tryFileSymlink(join(other, "index.md"), set))) {
    await copyFile(join(other, "index.md"), set);
  }
  expect(await handlers.updateSource({ sourceId }, null)).toMatchObject({
    body: { outcome: "failed", error: { kind: "outsideFolder" } },
  });
  await rm(set);
  await rename(join(folder, "moved"), set);
  expect(await handlers.updateSource({ sourceId }, null)).toMatchObject({
    body: { outcome: "unchanged" },
  });
  await rename(set, join(folder, "moved"));
  await symlink(other, set, "junction");
  expect(await handlers.updateSource({ sourceId }, null)).toMatchObject({
    body: { outcome: "failed", error: { kind: "outsideFolder" } },
  });
});

it("finds an edit made while the service was not running when it starts", async () => {
  const { sourceId, versionId } = await importGuide();
  await writeFile(file, GUIDE.replace("as well", "too"));
  await open();
  await versions.start();
  expect(updated()).toMatchObject({ sourceId, previousVersionId: versionId });
  expect((await library.versionList(sourceId))?.length).toBe(2);
});

it("checks a web page on request and ignores changed markup around the same content", async () => {
  page = `<html><head><title>Notes</title></head><body><article><h1>Notes</h1><p>${"A sentence that the page keeps. ".repeat(12)}</p><p>${"A sentence that the page drops. ".repeat(12)}</p></article></body></html>`;
  const imported = await library.import({ kind: "address", url: "https://example.com/notes" });
  if (!imported.ok) throw new Error("The page was not imported.");
  const sourceId = imported.source.id;
  page = page.replace("<article>", '<article class="restyled">');
  expect(await handlers.updateSource({ sourceId }, null)).toMatchObject({
    body: { outcome: "unchanged" },
  });
  page = page.replace(/A sentence that the page drops\. /gu, "A sentence that replaced it. ");
  expect(await handlers.updateSource({ sourceId }, null)).toMatchObject({
    body: { outcome: "updated", source: { versionCount: 2, observed: false } },
  });
});

it("runs the work after a move for the version it moved to, and again until a scan is recorded", async () => {
  page = `<html><head><title>Notes</title></head><body><article><h1>Notes</h1><p>${"A sentence that the page keeps. ".repeat(12)}</p><p>${"A sentence that the page drops. ".repeat(12)}</p></article></body></html>`;
  const imported = await library.import({ kind: "address", url: "https://example.com/notes" });
  if (!imported.ok) throw new Error("The page was not imported.");
  const sourceId = imported.source.id;
  const calls: [string, string][] = [];
  let failing = true;
  let credentialsKnown = (): void => undefined;
  versions.stop();
  versions = new Versions({
    library,
    documents: parts.documents,
    broadcast: (message) => messages.push(message),
    log: () => undefined,
    afterUpdate: (source, version) => {
      calls.push([source, version]);
      if (failing) throw new Error("The scan could not start.");
    },
    ready: new Promise<void>((resolve) => {
      credentialsKnown = resolve;
    }),
  });
  handlers = createHandlers({ ...parts, versions });

  page = page.replace(/A sentence that the page drops\. /gu, "A sentence that replaced it. ");
  const update = bodyOf(await handlers.updateSource({ sourceId }, null));
  if (update.outcome !== "updated") throw new Error("The page was not updated.");
  const versionId = update.source.versionId;
  // The work waits until the credentials are known.
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(calls).toEqual([]);
  credentialsKnown();
  await versions.settled();
  expect(calls).toEqual([[sourceId, versionId]]);

  // The version has no scan record, so the next check runs the work again.
  failing = false;
  expect(await handlers.updateSource({ sourceId }, null)).toMatchObject({
    body: { outcome: "unchanged" },
  });
  await versions.settled();
  expect(calls).toEqual([
    [sourceId, versionId],
    [sourceId, versionId],
  ]);

  await library.recordScan(sourceId, versionId, { outcome: "complete", flagged: [] });
  await handlers.updateSource({ sourceId }, null);
  await versions.settled();
  expect(calls).toHaveLength(2);
  // The work after a move keeps the outcome that the version has.
  await parts.scanner.afterImport(sourceId, versionId);
  expect((await library.summary(sourceId))?.scan).toEqual({ state: "complete", flagged: 0 });
});

it("keeps the earlier version current when the new version cannot be written", async () => {
  const { sourceId, versionId } = await importGuide();
  await annotate(sourceId, versionId);
  await writeFile(file, GUIDE.replace("is about to change", "has changed its wording"));
  const write = vi.spyOn(storage, "writeVersion").mockRejectedValueOnce(new Error("disk full"));
  await expect(handlers.updateSource({ sourceId }, null)).rejects.toThrow("disk full");
  expect(await library.currentVersion(sourceId)).toBe(versionId);
  expect((await parts.documents.current(sourceId))?.layer.patches).toHaveLength(2);
  // No record names the version that was not written.
  expect(await library.readerPatches(sourceId)).toHaveLength(2);

  // The records written before the failure belong to no version; a later update writes its own.
  write.mockRestore();
  expect(await handlers.updateSource({ sourceId }, null)).toMatchObject({
    body: { outcome: "updated", reanchored: 1, detached: 1 },
  });
  expect((await parts.documents.current(sourceId))?.layer.patches).toHaveLength(2);
});

it("opens a new version at the passage of the position stored in the earlier one", async () => {
  const { sourceId, versionId } = await importGuide();
  const third = await blockWith(sourceId, versionId, "The third paragraph stays as well.");
  const document = await library.source(sourceId, versionId);
  const chapterId = document.chapters[0]?.id ?? "";
  expect(
    await handlers.setPosition(
      { sourceId },
      { versionId, position: { chapterId, blockId: third, offset: 4 } },
    ),
  ).toMatchObject({ status: 204 });
  await writeFile(file, `Opening words.\n\n${GUIDE}`);
  const outcome = bodyOf(await handlers.updateSource({ sourceId }, null));
  if (outcome.outcome !== "updated") throw new Error("No update.");
  const reopened = bodyOf(await handlers.document({ sourceId }, null));
  const newVersion = outcome.source.versionId;
  expect(reopened.position).toEqual({
    chapterId: (await library.source(sourceId, newVersion)).chapters[0]?.id,
    blockId: await blockWith(sourceId, newVersion, "The third paragraph stays as well."),
    offset: 4,
  });
});

it("moves the layer of a version whose records were not written when the layer is read", async () => {
  const { sourceId, versionId } = await importGuide();
  await annotate(sourceId, versionId);
  await writeFile(file, GUIDE.replace("is about to change", "has changed its wording"));
  const append = vi.spyOn(storage, "appendRecords").mockRejectedValueOnce(new Error("interrupted"));
  await expect(handlers.updateSource({ sourceId }, null)).rejects.toThrow("interrupted");
  append.mockRestore();
  const latest = await library.currentVersion(sourceId);
  expect(latest).not.toBe(versionId);

  // A service that starts again, or another computer that receives the version first, moves it.
  await open();
  const current = await parts.documents.current(sourceId);
  expect(current?.versionId).toBe(latest);
  expect(current?.layer.patches.map((patch) => patch.id).sort()).toEqual(["kept", "lost"]);
  // Moving it again writes nothing further.
  expect(await library.settleVersion(sourceId, latest ?? "")).toBeUndefined();
});

it("keeps an edit of a copied rule when an interrupted move is completed", async () => {
  const { sourceId, versionId } = await importGuide();
  await library.recordRules(sourceId, [
    {
      kind: "rule",
      rule: {
        id: "11111111-1111-4111-8111-111111111111",
        versionId,
        parameters: { kind: "alongside", mode: "paraphrase" },
        wording: "first wording",
        scope: { kind: "document" },
        state: "paused",
        revision: "a".repeat(64),
        createdAt: 1,
        updatedAt: 1,
      },
    },
  ]);
  await writeFile(file, GUIDE.replace("as well", "too"));
  // The rule copies are written, and the marker that completes the move is not.
  const original = storage.appendRecords.bind(storage);
  const append = vi
    .spyOn(storage, "appendRecords")
    .mockImplementation((id, records) =>
      records.some((record) => record.kind === "versionMoved")
        ? Promise.reject(new Error("interrupted"))
        : original(id, records),
    );
  await expect(handlers.updateSource({ sourceId }, null)).rejects.toThrow("interrupted");
  append.mockRestore();
  const latest = await library.currentVersion(sourceId);
  const copy = (await library.ruleSet(sourceId)).rules.find((rule) => rule.versionId === latest);
  if (copy === undefined) throw new Error("The rule was not copied.");

  expect(
    await handlers.updateRule({ sourceId, ruleId: copy.id }, { wording: "second wording" }),
  ).toMatchObject({ status: 200 });
  await open();
  await parts.documents.current(sourceId);
  expect((await library.ruleSet(sourceId)).rules.find((rule) => rule.id === copy.id)?.wording).toBe(
    "second wording",
  );
});

it("rejects retrying a rule of an earlier version with versionMismatch", async () => {
  const { sourceId, versionId } = await importGuide();
  const ruleId = "11111111-1111-4111-8111-111111111111";
  await library.recordRules(sourceId, [
    {
      kind: "rule",
      rule: {
        id: ruleId,
        versionId,
        parameters: { kind: "alongside", mode: "paraphrase" },
        wording: "",
        scope: { kind: "document" },
        state: "active",
        revision: "a".repeat(64),
        createdAt: 1,
        updatedAt: 1,
      },
    },
  ]);
  await writeFile(file, GUIDE.replace("as well", "too"));
  const updated = bodyOf(await handlers.updateSource({ sourceId }, null));
  if (updated.outcome !== "updated") throw new Error("No update.");
  expect(await handlers.retryRule({ sourceId, ruleId }, null)).toEqual({
    status: 409,
    body: { error: "versionMismatch", versionId: updated.source.versionId },
  });
});

it("does not scan a version that a newer version replaced before credentials arrived", async () => {
  const { sourceId } = await importGuide();
  await writeFile(file, GUIDE.replace("as well", "too"));
  const first = bodyOf(await handlers.updateSource({ sourceId }, null));
  if (first.outcome !== "updated") throw new Error("No first update.");
  await writeFile(file, GUIDE.replace("as well", "also"));
  const second = bodyOf(await handlers.updateSource({ sourceId }, null));
  if (second.outcome !== "updated") throw new Error("No second update.");

  await parts.scanner.afterImport(sourceId, first.source.versionId);
  expect(await library.scanRecorded(sourceId, first.source.versionId)).toBe(false);
  await parts.scanner.afterImport(sourceId, second.source.versionId);
  expect(await library.scanRecorded(sourceId, second.source.versionId)).toBe(true);
});

it("does not restore records or patches of a copied rule deleted before a move finished", async () => {
  const { sourceId, versionId } = await importGuide();
  const blockId = await blockWith(sourceId, versionId, "The first paragraph stays the same.");
  const ruleId = "22222222-2222-4222-8222-222222222222";
  await library.recordRules(sourceId, [
    {
      kind: "rule",
      rule: {
        id: ruleId,
        versionId,
        parameters: { kind: "alongside", mode: "paraphrase" },
        wording: "",
        scope: { kind: "document" },
        state: "active",
        revision: "a".repeat(64),
        createdAt: 1,
        updatedAt: 1,
      },
    },
    {
      kind: "ruleResult",
      ruleId,
      versionId,
      blockId,
      key: "b".repeat(64),
      outcome: "unchanged",
      patchIds: [],
      glossary: [],
    },
    {
      kind: "ruleDecision",
      id: "dec-1",
      versionId,
      ruleId,
      text: "Keep phrasing plain.",
    },
  ]);
  await writeFile(file, GUIDE.replace("is about to change", "has changed"));
  const original = storage.appendRecords.bind(storage);
  const append = vi
    .spyOn(storage, "appendRecords")
    .mockImplementation((id, records) =>
      records.some((record) => record.kind === "versionMoved")
        ? Promise.reject(new Error("interrupted"))
        : original(id, records),
    );
  await expect(handlers.updateSource({ sourceId }, null)).rejects.toThrow("interrupted");
  append.mockRestore();

  const latest = await library.currentVersion(sourceId);
  const copy = (await library.ruleSet(sourceId)).rules.find((rule) => rule.versionId === latest);
  if (copy === undefined || latest === undefined) throw new Error("No copied rule.");
  // Delete the copied rule before the interrupted move completes.
  await library.recordRules(sourceId, [{ kind: "ruleDeleted", ruleId: copy.id }]);

  await open();
  await parts.documents.current(sourceId);
  const records = await storage.readRecords(sourceId, { maintain: false });
  expect(
    records.some(
      (record) =>
        (record.kind === "ruleResult" || record.kind === "ruleDecision") &&
        record.versionId === latest &&
        record.ruleId === copy.id,
    ),
  ).toBe(false);
});
