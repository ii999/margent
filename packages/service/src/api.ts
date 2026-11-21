// The handlers of the service interface's HTTP routes.
//
// The transport has validated the parameters and the body of a request against the route's schemas
// before a handler runs, so handlers rely on their types.

import type {
  SubscribeLayer,
  ErrorResponse,
  RouteBody,
  RouteName,
  RouteParams,
  RouteResponse,
  ServerMessage,
} from "@interleaf/protocol";
import type { AgentSettings } from "./agent/agent.js";
import type { Conversations } from "./agent/conversations.js";
import type { Operations } from "./agent/operations.js";
import type { Documents } from "./documents.js";
import type { Scanner } from "./gate/scan.js";
import type { Installation } from "./library/installation.js";
import type { Library } from "./library/library.js";

/**
 * The device whose reading positions a request reads and writes. Every client of this stage is the
 * desktop application on the computer the service runs on.
 */
export const DESKTOP_DEVICE = "desktop";

export type HandlerResult<Name extends RouteName> =
  | { readonly status: 200; readonly body: RouteResponse<Name> }
  | { readonly status: 202 | 204 }
  | { readonly status: 404 | 409 | 422 | 502; readonly body: ErrorResponse };

export type Handlers = {
  readonly subscribeLayer: (
    request: SubscribeLayer,
    deliver: (message: ServerMessage) => void,
  ) => Promise<boolean>;
  /** Called when no connection subscribes to the layer of `sourceId` any longer. */
  readonly releaseLayer: (sourceId: string) => void;
} & {
  readonly [Name in RouteName]: (
    params: RouteParams<Name>,
    body: RouteBody<Name>,
    clientId?: string,
  ) => Promise<HandlerResult<Name>>;
};

const NOT_FOUND = { status: 404, body: { error: "notFound" } } as const;

export interface Parts {
  readonly library: Library;
  readonly installation: Installation;
  readonly documents: Documents;
  readonly agent: AgentSettings;
  readonly operations: Operations;
  readonly conversations: Conversations;
  readonly scanner: Scanner;
  readonly broadcast: (message: ServerMessage) => void;
}

export function createHandlers(parts: Parts): Handlers {
  const { library, installation, documents, agent, operations, conversations, scanner, broadcast } =
    parts;
  const memory = library.readerMemory;
  const memoryChanged = (part: "profile" | "history") => {
    broadcast({ type: "readerMemoryChanged", part });
  };
  return {
    subscribeLayer: async (request, deliver) => {
      const found = await documents.subscribe(request, deliver, () => {
        conversations.replay(request.sourceId, deliver);
      });
      if (found) await conversations.open(request.sourceId);
      return found;
    },
    releaseLayer: (sourceId) => {
      documents.release(sourceId);
    },
    submitTransaction: async (params, body) => {
      const result = await documents.submit(params.sourceId, body);
      if (
        result.status === 200 &&
        body.transaction.operations.some((operation) => operation.type !== "add")
      ) {
        await operations.removeUnusedFetched(params.sourceId);
      }
      return result;
    },
    library: async () => ({ status: 200, body: { sources: await library.list() } }),

    importSource: async (_params, body) => {
      const response = await library.import(body.input);
      if (response.ok) {
        await scanner.afterImport(response.source.id);
        broadcast({ type: "libraryChanged" });
        const source = await library.summary(response.source.id);
        return { status: 200, body: { ...response, source: source ?? response.source } };
      }
      return { status: 200, body: response };
    },

    setSourceTrust: async (params, body) => {
      const source = await library.setTrust(params.sourceId, body.trust);
      if (source === undefined) {
        return NOT_FOUND;
      }
      broadcast({ type: "libraryChanged" });
      return { status: 200, body: { source } };
    },

    setSourceFiction: async (params, body) => {
      const source = await library.setFiction(params.sourceId, body.fiction);
      if (source === undefined) {
        return NOT_FOUND;
      }
      broadcast({ type: "libraryChanged" });
      return { status: 200, body: { source } };
    },

    startOperation: (params, body) => operations.start(params.sourceId, body),
    cancelOperation: (params) => Promise.resolve(operations.cancel(params.operationId)),
    pinPopover: (params, body) => operations.pin(params.operationId, body.transactionId),
    dismissPopover: (params) => operations.dismiss(params.operationId),
    allowPopoverItem: (params, body) => operations.allowInPopover(params.operationId, body.itemId),
    allowPatchItem: (params, body) =>
      operations.allowInPatch(params.sourceId, params.patchId, body),
    listConversations: ({ sourceId }) => conversations.list(sourceId),
    startConversation: ({ sourceId }, body, clientId) =>
      conversations.start(sourceId, body, clientId),
    getConversation: ({ sourceId, conversationId }) => conversations.get(sourceId, conversationId),
    sendConversationMessage: ({ sourceId, conversationId }, body, clientId) =>
      conversations.send(sourceId, conversationId, body, clientId),
    cancelConversation: ({ conversationId }) =>
      Promise.resolve(conversations.cancel(conversationId)),
    deleteConversation: ({ sourceId, conversationId }) =>
      conversations.delete(sourceId, conversationId),
    allowConversationItem: ({ sourceId, conversationId, messageId }, { itemId }) =>
      conversations.allow(sourceId, conversationId, messageId, itemId),

    scanSource: async (params) => {
      const started = await scanner.start(params.sourceId);
      switch (started) {
        case "started":
          return { status: 202 };
        case "notFound":
          return NOT_FOUND;
        case "notNeeded":
        case "noCredential":
          return { status: 409, body: { error: started } };
      }
    },

    agent: () => Promise.resolve({ status: 200, body: agent.status() }),

    setModel: async (_params, body) => {
      if (!(await agent.setModel(body.model))) {
        return NOT_FOUND;
      }
      broadcast({ type: "agentChanged" });
      return { status: 200, body: agent.status() };
    },

    document: async (params) => {
      const document = await library.document(params.sourceId, DESKTOP_DEVICE);
      if (document !== undefined) {
        await conversations.open(params.sourceId, true);
        await operations.removeUnusedFetched(params.sourceId);
      }
      return document === undefined ? NOT_FOUND : { status: 200, body: document };
    },

    chapter: async (params) => {
      const chapter = await library.chapter(params.sourceId, params.chapterId);
      return chapter === undefined ? NOT_FOUND : { status: 200, body: chapter };
    },

    locate: async (params) => {
      const chapterId = await library.locate(params.sourceId, params.blockId);
      return chapterId === undefined ? NOT_FOUND : { status: 200, body: { chapterId } };
    },

    setPosition: async (params, body) => {
      const outcome = await library.setPosition(
        params.sourceId,
        DESKTOP_DEVICE,
        body.versionId,
        body.position,
      );
      switch (outcome) {
        case "stored":
          return { status: 204 };
        case "notFound":
          return NOT_FOUND;
        case "unresolved":
          return { status: 422, body: { error: "positionUnresolved" } };
      }
    },

    readerProfile: async () => ({ status: 200, body: { entries: [...(await memory.profile())] } }),

    addProfileEntry: async (_params, body) => {
      const result = await memory.addEntry(body);
      if (result.kind === "profileFull") return { status: 409, body: { error: result.kind } };
      if (result.kind === "added") memoryChanged("profile");
      return { status: 200, body: { entry: result.entry } };
    },

    updateProfileEntry: async ({ entryId }, body) => {
      const entry = await memory.updateEntry(entryId, body);
      if (entry === undefined) return NOT_FOUND;
      memoryChanged("profile");
      return { status: 200, body: { entry } };
    },

    deleteProfileEntry: async ({ entryId }) => {
      if (!(await memory.deleteEntry(entryId))) return NOT_FOUND;
      memoryChanged("profile");
      return { status: 204 };
    },

    readingHistory: async () => ({ status: 200, body: await memory.historySummary() }),

    deleteHistoryRecord: async ({ recordId }) => {
      if (!(await memory.deleteHistoryRecord(recordId))) return NOT_FOUND;
      memoryChanged("history");
      return { status: 204 };
    },

    clearHistory: async () => {
      await memory.clearHistory();
      memoryChanged("history");
      return { status: 204 };
    },

    explainedTerms: async ({ sourceId, versionId }) => {
      if ((await library.versionTitle(sourceId, versionId)) === undefined) return NOT_FOUND;
      return { status: 200, body: { terms: await memory.explainedTerms(sourceId, versionId) } };
    },

    reportPause: async ({ sourceId }, { versionId, blockId }) => {
      const found = await library.hasVersionBlock(sourceId, versionId, blockId);
      if (found === undefined) return NOT_FOUND;
      if (!found) return { status: 422, body: { error: "blockNotFound" } };
      await memory.record({ kind: "paused", sourceId, versionId, blockId });
      memoryChanged("history");
      return { status: 204 };
    },

    settings: () => Promise.resolve({ status: 200, body: installation.settings }),

    setBudget: async (_params, body) => {
      const settings = await installation.setBudget(body);
      broadcast({ type: "settingsChanged" });
      return { status: 200, body: settings };
    },

    setGate: async (_params, body) => {
      const settings = await installation.setGate(body);
      broadcast({ type: "settingsChanged" });
      return { status: 200, body: settings };
    },

    setOwnWriting: async (_params, body) => {
      const settings = await installation.setOwnWriting(body.ownWriting);
      broadcast({ type: "settingsChanged" });
      broadcast({ type: "libraryChanged" });
      return { status: 200, body: settings };
    },
  };
}
