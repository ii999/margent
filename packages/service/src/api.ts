// The handlers of the service interface's HTTP routes.
//
// The transport has validated the parameters and the body of a request against the route's schemas
// before a handler runs, so handlers rely on their types.

import {
  routes,
  type ReadingWindow,
  type SubscribeLayer,
  type ErrorResponse,
  type RouteBody,
  type RouteName,
  type RouteParams,
  type RouteResponse,
  type ServerMessage,
  type SharedMessage,
} from "@margent/protocol";
import type { VoiceService } from "./voice/service.js";
import type { AgentSettings } from "./agent/agent.js";
import type { Conversations } from "./agent/conversations.js";
import type { Operations } from "./agent/operations.js";
import type { Documents } from "./documents.js";
import type { Scanner } from "./gate/scan.js";
import type { Installation } from "./library/installation.js";
import type { Library } from "./library/library.js";
import { Measurement } from "./measurement/measurement.js";
import { ReadingSearch, ReadingSearchCleanupError } from "./reading-search.js";
import { SourceRemovedError } from "./library/storage.js";
import type { Rules } from "./rules/rules.js";
import { Versions } from "./versions.js";

/** Persistent position key shared by all windows on the desktop loopback listener. */
export const DESKTOP_DEVICE = "desktop";

export type HandlerResult<Name extends RouteName> =
  | {
      readonly status: Name extends "createRule" ? 201 : 200;
      readonly body: RouteResponse<Name>;
    }
  | { readonly status: 202 | 204 }
  | { readonly status: 403 | 404 | 409 | 410 | 422 | 502; readonly body: ErrorResponse };

/** One events connection of a window, which receives the messages meant for that window alone. */
export interface EventsConnection {
  /** Unique among the connections of this run of the service. */
  readonly id: number;
  readonly deliver: (message: ServerMessage) => void;
}

export type Handlers = {
  readonly voice?: VoiceService;
  readonly subscribeLayer: (
    request: SubscribeLayer,
    deliver: (message: ServerMessage) => void,
    connection: EventsConnection,
  ) => Promise<boolean>;
  /** Called when a connection unsubscribes from the layer of `sourceId` or closes. */
  readonly unsubscribeLayer: (sourceId: string, connection: EventsConnection) => void;
  /** Called when no connection subscribes to the layer of `sourceId` any longer. */
  readonly releaseLayer: (sourceId: string) => void;
  /** The enrollment of a phone was revoked. */
  readonly revokeDevice: (deviceId: string) => void;
  /** A window reported its view of a source it subscribes to. */
  readonly readingWindow: (message: ReadingWindow, connection: EventsConnection) => void;
} & {
  readonly [Name in RouteName]: (
    params: RouteParams<Name>,
    body: RouteBody<Name>,
    clientId?: string,
    deviceId?: string,
  ) => Promise<HandlerResult<Name>>;
};

const NOT_FOUND = { status: 404, body: { error: "notFound" } } as const;

/** The work after a source gained a version: the import scan of an untrusted version, and rules. */
export async function afterVersion(
  sourceId: string,
  versionId: string,
  scanner: Scanner,
  rules: Rules,
): Promise<void> {
  rules.wake();
  await scanner.afterImport(sourceId, versionId);
}

export interface Parts {
  readonly voice?: VoiceService;
  readonly library: Library;
  readonly installation: Installation;
  readonly documents: Documents;
  readonly agent: AgentSettings;
  readonly operations: Operations;
  readonly conversations: Conversations;
  readonly scanner: Scanner;
  readonly rules: Rules;
  /** Measurement of reading; created here, without an application version, when absent. */
  readonly measurement?: Measurement;
  readonly broadcast: (message: SharedMessage) => void;
  /** New versions of sources; created here without observation when absent. */
  readonly versions?: Versions;
  readonly log?: (message: string) => void;
}

export function createHandlers(parts: Parts): Handlers {
  const {
    library,
    installation,
    documents,
    agent,
    operations,
    conversations,
    scanner,
    rules,
    broadcast,
  } = parts;
  const measurement =
    parts.measurement ??
    new Measurement({ library, installation, log: parts.log ?? (() => undefined) });
  const versions =
    parts.versions ??
    new Versions({
      library,
      documents,
      broadcast,
      log: parts.log ?? (() => undefined),
      afterUpdate: (sourceId, versionId) => afterVersion(sourceId, versionId, scanner, rules),
      exclusive: (sourceId, work) => rules.exclusive(sourceId, work),
    });
  const memory = library.readerMemory;
  const readingSearch = new ReadingSearch(library, installation, parts.log);
  memory.onChanged = (part) => {
    broadcast({ type: "readerMemoryChanged", part });
  };
  // The service's parts registered their own listeners when they were created, so they have
  // stopped the source's work by the time the windows hear of the removal.
  library.onSourceRemoved((sourceId) => {
    broadcast({ type: "sourceRemoved", sourceId });
    broadcast({ type: "libraryChanged" });
  });
  return answeringRemovedSources(library, {
    ...(parts.voice && { voice: parts.voice }),
    subscribeLayer: async (request, deliver, connection) => {
      const found = await documents.subscribe(request, deliver, (versionId) => {
        conversations.replay(request.sourceId, deliver);
        rules.replay(request.sourceId, deliver);
        rules.openSession(request.sourceId, versionId, connection);
      });
      if (found) await conversations.open(request.sourceId);
      return found;
    },
    unsubscribeLayer: (sourceId, connection) => {
      rules.closeSession(sourceId, connection);
    },
    releaseLayer: (sourceId) => {
      documents.release(sourceId);
      operations.cancelSuggestions(sourceId);
    },
    revokeDevice: (deviceId) => {
      operations.cancelDevice(deviceId);
      conversations.cancelDevice(deviceId);
    },
    readingWindow: (message, connection) => {
      rules.readingWindow(message, connection);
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
    library: async () => {
      const { sources, unreadable } = await library.listing();
      return {
        status: 200,
        body: { sources, ...(unreadable.length === 0 ? {} : { unreadable }) },
      };
    },
    searchReading: async (_params, body) => {
      const result = await readingSearch.find(body);
      if (body.sourceId !== undefined && library.isSourceRemoved(body.sourceId))
        return SOURCE_REMOVED;
      return result === undefined ? NOT_FOUND : { status: 200, body: result };
    },

    importSource: async (_params, body) => {
      const response = await library.import(body.input);
      if (response.ok) {
        await scanner.afterImport(response.source.id);
        await versions.refresh();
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

    removeSource: async ({ sourceId }) => {
      if (!(await library.removeSource(sourceId))) return NOT_FOUND;
      readingSearch.finishRemoval();
      return { status: 200, body: null };
    },

    setSourceFiction: async (params, body) => {
      const source = await library.setFiction(params.sourceId, body.fiction);
      if (source === undefined) {
        return NOT_FOUND;
      }
      broadcast({ type: "libraryChanged" });
      return { status: 200, body: { source } };
    },

    listLenses: async () => ({ status: 200, body: { lenses: await library.lenses() } }),
    saveLens: async (_params, body) => ({ status: 200, body: await library.saveLens(body) }),
    deleteLens: async ({ lensId }) =>
      (await library.deleteLens(lensId)) ? { status: 204 } : NOT_FOUND,
    readingTask: ({ sourceId }, body, _clientId, deviceId) =>
      operations.read(sourceId, body, rules, deviceId),
    cancelReadingTask: ({ sourceId, transactionId }) =>
      Promise.resolve(operations.cancelReading(sourceId, transactionId)),
    startOperation: ({ sourceId }, body, _clientId, deviceId) =>
      operations.start(sourceId, body, deviceId),
    cancelOperation: (params) => Promise.resolve(operations.cancel(params.operationId)),
    pinPopover: (params, body) => operations.pin(params.operationId, body.transactionId),
    dismissPopover: (params) => operations.dismiss(params.operationId),
    allowPopoverItem: (params, body) => operations.allowInPopover(params.operationId, body.itemId),
    allowPatchItem: (params, body) =>
      operations.allowInPatch(params.sourceId, params.patchId, body),
    listConversations: ({ sourceId }) => conversations.list(sourceId),
    startConversation: ({ sourceId }, body, clientId, deviceId) =>
      conversations.start(sourceId, body, clientId, deviceId),
    getConversation: ({ sourceId, conversationId }) => conversations.get(sourceId, conversationId),
    sendConversationMessage: ({ sourceId, conversationId }, body, clientId, deviceId) =>
      conversations.send(sourceId, conversationId, body, clientId, deviceId),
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
      rules.wake();
      return { status: 200, body: agent.status() };
    },

    document: async (params, _body, _client, deviceId = DESKTOP_DEVICE) => {
      const document = await library.document(params.sourceId, deviceId);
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
      const located = await library.locate(params.sourceId, params.blockId);
      return located === undefined ? NOT_FOUND : { status: 200, body: located };
    },

    updateSource: async (params) => {
      const outcome = await versions.update(params.sourceId);
      return outcome === undefined ? NOT_FOUND : { status: 200, body: outcome };
    },

    versions: async (params) => {
      const list = await library.versionList(params.sourceId);
      return list === undefined ? NOT_FOUND : { status: 200, body: { versions: list } };
    },

    versionDocument: async (params) => {
      const document = await library.versionDocument(params.sourceId, params.versionId);
      return document === undefined ? NOT_FOUND : { status: 200, body: document };
    },

    versionChapter: async (params) => {
      const chapter = await library.chapter(params.sourceId, params.chapterId, params.versionId);
      return chapter === undefined ? NOT_FOUND : { status: 200, body: chapter };
    },

    versionLayer: async (params) => {
      const layer = await library.versionLayer(params.sourceId, params.versionId);
      return layer === undefined
        ? NOT_FOUND
        : { status: 200, body: { versionId: params.versionId, layer } };
    },

    setPosition: async (params, body, _client, deviceId = DESKTOP_DEVICE) => {
      const outcome = await library.setPosition(
        params.sourceId,
        deviceId,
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
      return { status: 200, body: { entry: result.entry } };
    },

    updateProfileEntry: async ({ entryId }, body) => {
      const entry = await memory.updateEntry(entryId, body);
      if (entry === undefined) return NOT_FOUND;
      return { status: 200, body: { entry } };
    },

    deleteProfileEntry: async ({ entryId }) => {
      if (!(await memory.deleteEntry(entryId))) return NOT_FOUND;
      return { status: 204 };
    },

    readingHistory: async () => ({ status: 200, body: await memory.historySummary() }),

    deleteHistoryRecord: async ({ recordId }) => {
      if (!(await memory.deleteHistoryRecord(recordId))) return NOT_FOUND;
      return { status: 204 };
    },

    clearHistory: async () => {
      await memory.clearHistory();
      return { status: 204 };
    },

    explainedTerms: async ({ sourceId, versionId }) => {
      if ((await library.versionTitle(sourceId, versionId)) === undefined) return NOT_FOUND;
      return { status: 200, body: await memory.explainedTerms(sourceId, versionId) };
    },

    reportGloss: ({ sourceId }, body) => rules.reportGloss(sourceId, body),
    listRules: ({ sourceId }) => rules.list(sourceId),
    createRule: ({ sourceId }, body) => rules.create(sourceId, body),
    updateRule: ({ sourceId, ruleId }, body) => rules.update(sourceId, ruleId, body),
    deleteRule: ({ sourceId, ruleId }) => rules.delete(sourceId, ruleId),
    retryRule: ({ sourceId, ruleId }) => rules.retry(sourceId, ruleId),

    reportPause: async ({ sourceId }, { id, versionId, blockId }) => {
      const found = await library.hasVersionBlock(sourceId, versionId, blockId);
      if (found === undefined) return NOT_FOUND;
      if (!found) return { status: 422, body: { error: "blockNotFound" } };
      await memory.record({ kind: "paused", sourceId, versionId, blockId }, id);
      return { status: 204 };
    },

    reportMeasurements: async (_params, { events }) => {
      await measurement.record(events);
      return { status: 204 };
    },
    measurementReport: async (_params, period) => ({
      status: 200,
      body: await measurement.report(period),
    }),
    measurementExport: async (_params, period) => ({
      status: 200,
      body: await measurement.export(period),
    }),
    usageSummary: async (_params, period) => ({
      status: 200,
      body: await measurement.usage(period),
    }),

    settings: () => Promise.resolve({ status: 200, body: installation.settings }),

    setBudget: async (_params, body, _client, deviceId = DESKTOP_DEVICE) => {
      const settings =
        deviceId === DESKTOP_DEVICE
          ? await installation.setBudget(body)
          : await installation.setMobileBudget(body);
      if (!settings) return { status: 403, body: { error: "forbidden" } };
      operations.cancelSuggestions();
      broadcast({ type: "settingsChanged" });
      rules.wake();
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
  });
}

const SOURCE_REMOVED = { status: 410, body: { error: "sourceRemoved" } } as const;

/**
 * Answers every route that names a removed source with status 410, also when the source was
 * removed while the request ran, so that a client tells a removed source from one that is not
 * available now and receives no content of a removed source.
 */
function answeringRemovedSources(library: Library, handlers: Handlers): Handlers {
  const answering: Record<string, unknown> = { ...handlers };
  for (const name of Object.keys(routes) as RouteName[]) {
    const handler = handlers[name] as (
      params: unknown,
      body: unknown,
      clientId?: string,
      deviceId?: string,
    ) => Promise<HandlerResult<RouteName>>;
    answering[name] = async (
      params: unknown,
      body: unknown,
      clientId?: string,
      deviceId?: string,
    ): Promise<HandlerResult<RouteName>> => {
      const sourceId =
        typeof params === "object" &&
        params !== null &&
        "sourceId" in params &&
        typeof params.sourceId === "string"
          ? params.sourceId
          : undefined;
      const operation = typeof params === "object" && params !== null && "operationId" in params;
      if (sourceId === undefined && !operation) return handler(params, body, clientId, deviceId);
      if (sourceId === undefined) {
        // A route that names an operation acts on that operation's one source, whose removal
        // storage may know before the library does.
        try {
          return await handler(params, body, clientId, deviceId);
        } catch (error) {
          if (error instanceof SourceRemovedError) return SOURCE_REMOVED;
          throw error;
        }
      }
      if (library.isSourceRemoved(sourceId)) return SOURCE_REMOVED;
      let result: HandlerResult<RouteName>;
      try {
        result = await handler(params, body, clientId, deviceId);
      } catch (error) {
        // A request whose reads failed because the source's files were erased meanwhile, or whose
        // write storage refused for the removal of this source, which it knows before the library
        // does. The removal of another source that the request read fails it as any error does.
        if (error instanceof ReadingSearchCleanupError) throw error;
        if (
          library.isSourceRemoved(sourceId) ||
          (error instanceof SourceRemovedError && error.sourceId === sourceId)
        )
          return SOURCE_REMOVED;
        throw error;
      }
      // A successful removal is answered as the route defines; any other answer about a source
      // that is removed, such as a removal that found another writer's record first, says so.
      const removedHere = name === "removeSource" && result.status === 200;
      return !removedHere && library.isSourceRemoved(sourceId) ? SOURCE_REMOVED : result;
    };
  }
  return answering as Handlers;
}
