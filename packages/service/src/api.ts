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
import type { Operations } from "./agent/operations.js";
import type { Documents } from "./documents.js";
import type { Installation } from "./library/installation.js";
import type { Library } from "./library/library.js";

/**
 * The device whose reading positions a request reads and writes. Every client of this stage is the
 * desktop application on the computer the service runs on.
 */
export const DESKTOP_DEVICE = "desktop";

export type HandlerResult<Name extends RouteName> =
  | { readonly status: 200; readonly body: RouteResponse<Name> }
  | { readonly status: 204 }
  | { readonly status: 404 | 409 | 422; readonly body: ErrorResponse };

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
  ) => Promise<HandlerResult<Name>>;
};

const NOT_FOUND = { status: 404, body: { error: "notFound" } } as const;

export interface Parts {
  readonly library: Library;
  readonly installation: Installation;
  readonly documents: Documents;
  readonly agent: AgentSettings;
  readonly operations: Operations;
  readonly broadcast: (message: ServerMessage) => void;
}

export function createHandlers(parts: Parts): Handlers {
  const { library, installation, documents, agent, operations, broadcast } = parts;
  return {
    subscribeLayer: (request, deliver) => documents.subscribe(request, deliver),
    releaseLayer: (sourceId) => {
      documents.release(sourceId);
    },
    submitTransaction: (params, body) => documents.submit(params.sourceId, body),
    library: async () => ({ status: 200, body: { sources: await library.list() } }),

    importSource: async (_params, body) => {
      const response = await library.import(body.input);
      if (response.ok) {
        broadcast({ type: "libraryChanged" });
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
    dismissPopover: (params) => Promise.resolve(operations.dismiss(params.operationId)),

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

    settings: () => Promise.resolve({ status: 200, body: installation.settings }),

    setOwnWriting: async (_params, body) => {
      const settings = await installation.setOwnWriting(body.ownWriting);
      broadcast({ type: "settingsChanged" });
      broadcast({ type: "libraryChanged" });
      return { status: 200, body: settings };
    },
  };
}
