import {
  applyTransaction,
  createLayer,
  type Chapter,
  type Patch,
  type PatchLayer,
  type Transaction,
} from "@interleaf/document";
import type { BrowserContext, WebSocketRoute } from "@playwright/test";
import type {
  ClientMessage,
  NumberedTransaction,
  OperationMessage,
  OperationOutcome,
  OperationRequest,
  SubmitTransactionRequest,
} from "@interleaf/protocol";

export const sourceId = "source0001";
export const versionId = "version001";
export const passage =
  "The reader follows a passage through a changing document. Each observation stays beside the words it describes. ";
export const chapter: Chapter = {
  id: "chapter",
  title: "A fixed chapter",
  blocks: [
    ...Array.from({ length: 48 }, (_, index) => ({
      type: "paragraph" as const,
      id: `p${String(index)}`,
      content: [{ type: "text" as const, text: `${String(index)}. ${passage.repeat(3)}` }],
    })),
    {
      type: "table",
      id: "table",
      headerRows: 0,
      rows: [
        [
          { content: [{ type: "text", text: "Apple" }] },
          { content: [{ type: "text", text: "Banana" }] },
        ],
        [
          { content: [{ type: "text", text: "Cherry" }] },
          { content: [{ type: "text", text: "Date" }] },
        ],
      ],
    },
    {
      type: "paragraph",
      id: "source-links",
      content: [
        {
          type: "link",
          target: { kind: "location", blockId: "p40" },
          children: [{ type: "text", text: "Later passage" }],
        },
        { type: "text", text: " and " },
        {
          type: "link",
          target: { kind: "external", href: "https://example.com/reference" },
          children: [{ type: "text", text: "External reference" }],
        },
      ],
    },
  ],
};
export function header(id: string, block = "p2", author: "agent" | "reader" = "agent") {
  return {
    id,
    anchor: {
      blockId: block,
      quote: "The reader follows a passage",
      prefix: `${block.slice(1)}. `,
    },
    author,
    trigger: { kind: "readerAction" as const },
    enabled: true,
    pinned: false,
    createdAt: 1,
  };
}
export function inserted(id: string, block = "p2"): Patch {
  return {
    ...header(id, block),
    kind: "annotation",
    operation: "insertBlocks",
    blocks: [
      {
        type: "callout",
        id: `${id}-callout`,
        blocks: [
          {
            type: "paragraph",
            id: `${id}-text`,
            content: [{ type: "text", text: passage.repeat(7) }],
          },
        ],
      },
    ],
  };
}
export function rewritten(id: string, block = "p2"): Patch {
  return {
    ...header(id, block),
    kind: "transform",
    operation: "rewrite",
    replacement: [{ type: "text", text: passage.repeat(6) }],
  };
}
export function forms(): Patch[] {
  return (["agent", "reader"] as const).flatMap((author, index) => {
    const block = `p${String(index * 4 + 1)}`;
    const body = [
      {
        type: "paragraph" as const,
        id: `${author}-body`,
        content: [{ type: "text" as const, text: `${author} annotation content` }],
      },
    ];
    return [
      {
        ...header(`${author}-highlight`, block, author),
        kind: "annotation",
        operation: "highlight",
      },
      {
        ...header(`${author}-note`, block, author),
        kind: "annotation",
        operation: "marginNote",
        note: body,
      },
      {
        ...header(`${author}-popover`, block, author),
        kind: "annotation",
        operation: "popover",
        body,
      },
      { ...inserted(`${author}-insert`, block), author },
      { ...rewritten(`${author}-rewrite`, `p${String(index * 4 + 2)}`), author },
    ];
  });
}

/** An in-memory protocol peer used only by browser tests. */
export async function library(context: BrowserContext, patches: readonly Patch[] = []) {
  const created = createLayer(patches);
  if (!created.ok) throw new Error("Invalid fixture layer");
  let layer: PatchLayer = created.value;
  let sequence = 0;
  const sockets = new Set<WebSocketRoute>();
  const log: NumberedTransaction[] = [];
  const submissions: SubmitTransactionRequest[] = [];
  const operationRequests: OperationRequest[] = [];
  /** Running operations, which a window that subscribes receives from their beginning. */
  const running = new Map<string, { started: OperationMessage; text: string }>();
  const broadcast = (message: OperationMessage) => {
    for (const socket of sockets) socket.send(JSON.stringify(message));
  };
  const apply = (transaction: Transaction, transactionId: string = crypto.randomUUID()) => {
    const result = applyTransaction(layer, transaction);
    if (!result.ok) return result;
    layer = result.value.layer;
    sequence += 1;
    const numbered = { sequence, transactionId, transaction };
    log.push(numbered);
    for (const socket of sockets)
      socket.send(
        JSON.stringify({
          type: "layerTransaction",
          sourceId,
          versionId,
          epoch: "test",
          transaction: numbered,
        }),
      );
    return result;
  };
  await context.routeWebSocket("**/events", (socket) => {
    socket.onMessage((raw) => {
      const message = JSON.parse(String(raw)) as ClientMessage;
      if (message.type === "subscribeLayer") {
        sockets.add(socket);
        if (message.after?.epoch === "test")
          socket.send(
            JSON.stringify({
              type: "layerTransactions",
              sourceId,
              versionId,
              epoch: "test",
              transactions: log.filter((entry) => entry.sequence > (message.after?.sequence ?? 0)),
            }),
          );
        else
          socket.send(
            JSON.stringify({
              type: "layerSnapshot",
              snapshot: { sourceId, versionId, epoch: "test", sequence, layer },
            }),
          );
        for (const [operationId, operation] of running) {
          socket.send(JSON.stringify(operation.started));
          if (operation.text !== "")
            socket.send(
              JSON.stringify({
                type: "operationOutput",
                operationId,
                sourceId,
                offset: 0,
                text: operation.text,
              }),
            );
        }
      }
      if (message.type === "unsubscribeLayer") sockets.delete(socket);
    });
    socket.onClose(() => {
      sockets.delete(socket);
    });
    socket.send(JSON.stringify({ type: "hello", protocolVersion: 1 }));
  });
  await context.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/transactions")) {
      const body = route.request().postDataJSON() as SubmitTransactionRequest;
      submissions.push(body);
      const result = apply(body.transaction, body.transactionId);
      await route.fulfill({
        status: result.ok ? 200 : 409,
        json: result.ok
          ? { epoch: "test", sequence }
          : { error: "transactionRejected", ...result.error },
      });
    } else if (path.endsWith("/operations")) {
      operationRequests.push(route.request().postDataJSON() as OperationRequest);
      await route.fulfill({ json: { operationId: `op${String(operationRequests.length)}` } });
    } else if (path.endsWith("/position")) await route.fulfill({ status: 204 });
    else if (path.includes("/chapters/")) await route.fulfill({ json: { versionId, chapter } });
    else
      await route.fulfill({
        json: {
          source: {
            id: sourceId,
            versionId,
            kind: "plainText",
            title: "A fixed chapter",
            authors: ["Source author"],
            origin: { kind: "path", path: "/fixture.txt" },
            importedAt: 1,
            trust: "untrusted",
            trustBasis: "default",
            fiction: false,
            fictionBasis: "importer",
          },
          chapters: [{ id: chapter.id, title: chapter.title, headings: [] }],
        },
      });
  });
  /** Plays the service's part in operation `operationId` of request `index`. */
  const operation = (operationId: string, request: OperationRequest) => ({
    start(form: "popover" | "insertBlocks" | "rewrite", targetWords: number) {
      const started: OperationMessage = {
        type: "operationStarted",
        operationId,
        sourceId,
        versionId,
        transactionId: request.transactionId,
        action: request.action,
        form,
        anchor: request.selection.anchor,
        targetWords,
      };
      running.set(operationId, { started, text: "" });
      broadcast(started);
    },
    output(text: string) {
      const current = running.get(operationId);
      if (current === undefined) throw new Error("The operation is not running");
      broadcast({
        type: "operationOutput",
        operationId,
        sourceId,
        offset: current.text.length,
        text,
      });
      current.text += text;
    },
    end(outcome: OperationOutcome, transaction?: Transaction) {
      running.delete(operationId);
      if (transaction !== undefined) apply(transaction, request.transactionId);
      broadcast({ type: "operationEnded", operationId, sourceId, outcome });
    },
  });
  return {
    apply,
    submissions,
    operationRequests,
    operation,
    get layer() {
      return layer;
    },
  };
}
