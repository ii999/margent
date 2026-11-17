import { describe, expect, it } from "vitest";
import { applyTransaction, type Patch, type Transaction } from "@interleaf/document";
import type { ClientMessage, LayerSnapshot, SubmitTransactionRequest } from "@interleaf/protocol";
import { LayerSession } from "./layer-session.js";

const patch: Patch = {
  id: "note",
  kind: "annotation",
  operation: "marginNote",
  anchor: { blockId: "p", quote: "source" },
  author: "reader",
  trigger: { kind: "readerAction" },
  pinned: false,
  enabled: true,
  createdAt: 1,
  note: [{ id: "body", type: "paragraph", content: [{ type: "text", text: "A note" }] }],
};
const initial: LayerSnapshot = {
  sourceId: "source0001",
  versionId: "version001",
  epoch: "epoch",
  sequence: 0,
  layer: { patches: [] },
};
function setup(submit?: (body: SubmitTransactionRequest) => Promise<unknown>) {
  const sent: ClientMessage[] = [];
  const submitted: SubmitTransactionRequest[] = [];
  let reject = false;
  let fail = false;
  const session = new LayerSession(initial.sourceId, {
    send: (message) => {
      sent.push(message);
    },
    submit: (body) => {
      submitted.push(body);
      if (submit !== undefined) return submit(body);
      if (fail) return Promise.reject(new Error("Offline"));
      return reject
        ? Promise.reject(Object.assign(new Error("Rejected"), { status: 409 }))
        : Promise.resolve(null);
    },
  });
  session.receive({ type: "layerSnapshot", snapshot: initial });
  const echo = (sequence: number, body: SubmitTransactionRequest | undefined) => {
    if (body === undefined) throw new Error("No submitted transaction");
    session.receive({
      type: "layerTransaction",
      sourceId: initial.sourceId,
      versionId: initial.versionId,
      epoch: initial.epoch,
      transaction: { sequence, transactionId: body.transactionId, transaction: body.transaction },
    });
  };
  return {
    session,
    sent,
    submitted,
    echo,
    reject: () => {
      reject = true;
    },
    fail: (value: boolean) => {
      fail = value;
    },
  };
}

describe("LayerSession", () => {
  it("waits for the service echo, ignores duplicates, and resumes with the applied cursor", async () => {
    const { session, sent, submitted, echo } = setup();
    await session.change({ operations: [{ type: "add", patch }] });
    expect(session.layer.patches).toEqual([]);
    echo(1, submitted[0]);
    echo(1, submitted[0]);
    expect(session.layer.patches).toEqual([patch]);
    session.subscribe();
    expect(sent.at(-1)).toEqual({
      type: "subscribeLayer",
      sourceId: initial.sourceId,
      after: { epoch: "epoch", sequence: 1 },
    });
  });
  it("requests a snapshot on a gap or a transaction that cannot apply", () => {
    const { session, sent, echo } = setup();
    const body = {
      versionId: initial.versionId,
      transactionId: "other",
      transaction: { operations: [{ type: "add" as const, patch }] },
    };
    echo(2, body);
    expect(sent.at(-1)).toEqual({ type: "subscribeLayer", sourceId: initial.sourceId });
    expect(session.ready).toBe(false);
    session.receive({ type: "layerSnapshot", snapshot: initial });
    echo(1, { ...body, transaction: { operations: [{ type: "remove", patchId: "missing" }] } });
    expect(session.ready).toBe(false);
    expect(session.layer.patches).toEqual([]);
  });
  it("applies a catch-up batch in order and requests a fresh copy after an epoch change", () => {
    const { session, sent } = setup();
    session.receive({
      type: "layerTransactions",
      sourceId: initial.sourceId,
      versionId: initial.versionId,
      epoch: initial.epoch,
      transactions: [
        {
          sequence: 1,
          transactionId: "one",
          transaction: { operations: [{ type: "add", patch }] },
        },
        {
          sequence: 2,
          transactionId: "two",
          transaction: { operations: [{ type: "setEnabled", patchId: patch.id, enabled: false }] },
        },
      ],
    });
    expect(session.layer.patches[0]?.enabled).toBe(false);
    session.receive({
      type: "layerTransactions",
      sourceId: initial.sourceId,
      versionId: initial.versionId,
      epoch: "new",
      transactions: [],
    });
    expect(sent.at(-1)).toEqual({ type: "subscribeLayer", sourceId: initial.sourceId });
  });
  it("undoes only this window's changes and redoes with the returned inverse unchanged", async () => {
    const { session, submitted, echo } = setup();
    const transaction: Transaction = { operations: [{ type: "add", patch }] };
    await session.change(transaction);
    echo(1, submitted[0]);
    echo(2, {
      versionId: initial.versionId,
      transactionId: "other-window",
      transaction: { operations: [{ type: "add", patch: { ...patch, id: "other" } }] },
    });
    const applied = applyTransaction(initial.layer, transaction);
    if (!applied.ok) throw new Error("Fixture rejected");
    expect(await session.undo()).toBe(true);
    expect(submitted[1]?.transaction).toEqual(applied.value.inverse);
    echo(3, submitted[1]);
    expect(session.layer.patches.map((entry) => entry.id)).toEqual(["other"]);
    expect(await session.redo()).toBe(true);
    echo(4, submitted[2]);
    expect(session.layer.patches).toContainEqual(patch);
  });
  it("reports and drops a rejected inverse", async () => {
    const fixture = setup();
    await fixture.session.change({ operations: [{ type: "add", patch }] });
    fixture.echo(1, fixture.submitted[0]);
    fixture.reject();
    expect(await fixture.session.undo()).toBe(true);
    expect(fixture.session.error).toBe("rejected");
    expect(await fixture.session.undo()).toBe(false);
    expect(await fixture.session.redo()).toBe(false);
    expect(fixture.session.layer.patches).toEqual([patch]);
  });
  it("keeps an undo entry whose submission failed and takes a late echo of it as this window's", async () => {
    const fixture = setup();
    await fixture.session.change({ operations: [{ type: "add", patch }] });
    fixture.echo(1, fixture.submitted[0]);
    await fixture.session.change({
      operations: [{ type: "add", patch: { ...patch, id: "second" } }],
    });
    fixture.echo(2, fixture.submitted[1]);
    fixture.fail(true);
    expect(await fixture.session.undo()).toBe(true);
    expect(fixture.session.error).toBe("failed");
    fixture.fail(false);
    expect(await fixture.session.undo()).toBe(true);
    fixture.echo(3, fixture.submitted[3]);
    expect(fixture.session.layer.patches.map((entry) => entry.id)).toEqual(["note"]);
    expect(await fixture.session.undo()).toBe(true);
    fixture.echo(4, fixture.submitted[4]);
    expect(fixture.session.layer.patches).toEqual([]);

    // A failed request that the service committed after all: its echo consumes the entry.
    fixture.fail(true);
    expect(await fixture.session.redo()).toBe(true);
    fixture.echo(5, fixture.submitted[5]);
    expect(fixture.session.layer.patches.map((entry) => entry.id)).toEqual(["note"]);
    fixture.fail(false);
    expect(await fixture.session.redo()).toBe(true);
    fixture.echo(6, fixture.submitted[6]);
    expect(fixture.session.layer.patches.map((entry) => entry.id)).toEqual(["note", "second"]);
    expect(await fixture.session.redo()).toBe(false);
    expect(await fixture.session.undo()).toBe(true);
    fixture.echo(7, fixture.submitted[7]);
    expect(fixture.session.layer.patches.map((entry) => entry.id)).toEqual(["note"]);
  });
  it("keeps history ordered when a committed undo's HTTP response fails after newer changes", async () => {
    let holdNext = false;
    let failResponse: ((error: Error) => void) | undefined;
    const fixture = setup(() => {
      if (!holdNext) return Promise.resolve(null);
      holdNext = false;
      return new Promise((_, reject) => {
        failResponse = reject;
      });
    });
    await fixture.session.change({ operations: [{ type: "add", patch }] });
    fixture.echo(1, fixture.submitted[0]);
    await fixture.session.change({
      operations: [{ type: "add", patch: { ...patch, id: "second" } }],
    });
    fixture.echo(2, fixture.submitted[1]);

    holdNext = true;
    const undo = fixture.session.undo();
    fixture.echo(3, fixture.submitted[2]);
    expect(fixture.session.layer.patches.map((entry) => entry.id)).toEqual(["note"]);
    expect(await fixture.session.redo()).toBe(true);
    fixture.echo(4, fixture.submitted[3]);
    await fixture.session.change({
      operations: [{ type: "add", patch: { ...patch, id: "third" } }],
    });
    fixture.echo(5, fixture.submitted[4]);

    if (failResponse === undefined) throw new Error("No pending HTTP response");
    failResponse(new Error("HTTP response lost after the transaction committed"));
    expect(await undo).toBe(true);
    expect(fixture.session.error).toBeUndefined();
    expect(await fixture.session.undo()).toBe(true);
    expect(fixture.submitted[5]?.transaction.operations[0]).toMatchObject({
      type: "remove",
      patchId: "third",
    });
    fixture.echo(6, fixture.submitted[5]);
    expect(fixture.session.layer.patches.map((entry) => entry.id)).toEqual(["note", "second"]);
  });
});
