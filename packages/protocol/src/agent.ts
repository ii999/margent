/**
 * The agent: the model providers the reader has given a credential, the model the service uses,
 * and operations on a selection.
 *
 * An operation expresses the reader’s intent at a source anchor. The client starts it with an
 * action, and the service streams the result to every client that subscribes to the source's
 * layer: `operationStarted` reserves a place for it, `operationOutput` carries each portion of the
 * text, and `operationEnded` reports the outcome. Streamed text is provisional. A completed result
 * becomes one transaction of the layer, numbered and sent like any other, except a popover, which
 * is no patch until the reader pins it. An operation that fails or is cancelled leaves nothing.
 *
 * No message of this interface carries a credential. The native shell hands credentials to the
 * service over its own channel, and the service reports only which providers have one.
 */

import { Type, type Static } from "typebox";
import { Id, SessionId } from "./library.js";
import { AnchorSchema, BlockSchema } from "./layer.js";
import { PreviewView } from "./reading-view.js";
import { SourcePosition } from "./document.js";

/** The ID of a model provider in pi's catalog, such as `anthropic`. */
export const ProviderId = Type.String({ pattern: "^[a-z0-9][a-z0-9-]{0,49}$" });

/** A model of a provider. */
export const ModelChoice = Type.Object({
  provider: ProviderId,
  id: Type.String({ minLength: 1, maxLength: 200 }),
});
export type ModelChoice = Static<typeof ModelChoice>;

/** A provider the product offers, and the reader's state with it. */
export const ProviderStatus = Type.Object({
  id: ProviderId,
  name: Type.String(),
  subscription: Type.Optional(Type.Boolean()),
  /** Whether the shell has handed the service a credential for the provider. */
  hasCredential: Type.Boolean(),
  /** Whether the reader has agreed to the notice about content sent to the provider. */
  agreed: Type.Boolean(),
  /**
   * For an endpoint the reader added in the shell, which speaks the OpenAI Chat Completions API,
   * the address requests go to.
   */
  endpoint: Type.Optional(Type.Object({ baseUrl: Type.String() })),
});
export type ProviderStatus = Static<typeof ProviderStatus>;

export const ModelSummary = Type.Object({
  provider: ProviderId,
  id: Type.String(),
  name: Type.String(),
  /** The context window in tokens. */
  contextWindow: Type.Integer({ minimum: 0 }),
});
export type ModelSummary = Static<typeof ModelSummary>;

/**
 * The agent's configuration as the reader sees it. `model` is the model operations use: the
 * reader's choice while its provider has a credential, otherwise the default model of the first
 * provider with a credential, or `null` when no provider has one. `chosen` is the reader's choice
 * as stored, which may name a provider that no longer has a credential.
 */
export const AgentStatus = Type.Object({
  providers: Type.Array(ProviderStatus),
  model: Type.Union([ModelChoice, Type.Null()]),
  chosen: Type.Union([ModelChoice, Type.Null()]),
  /** The models of the providers that have a credential. */
  models: Type.Array(ModelSummary),
  /**
   * Endpoints the reader added in the shell that the service left out because a field breaks
   * its rules, by their ID and name where those are valid, and the field: `endpoint` when the
   * entry is not an endpoint at all.
   */
  refusedEndpoints: Type.Array(
    Type.Object({
      id: Type.Union([Type.String(), Type.Null()]),
      name: Type.Union([Type.String(), Type.Null()]),
      problem: Type.Union([
        Type.Literal("endpoint"),
        Type.Literal("id"),
        Type.Literal("name"),
        Type.Literal("baseUrl"),
        Type.Literal("models"),
      ]),
    }),
  ),
});
export type AgentStatus = Static<typeof AgentStatus>;

/** Chooses the model, or returns to the default with `null`. */
export const SetModelRequest = Type.Object({ model: Type.Union([ModelChoice, Type.Null()]) });
export type SetModelRequest = Static<typeof SetModelRequest>;

/** What the reader selected, as the client classifies it. */
export const SelectionKind = Type.Union([
  Type.Literal("word"),
  Type.Literal("prose"),
  Type.Literal("table"),
  Type.Literal("formula"),
  Type.Literal("code"),
  Type.Literal("character"),
]);
export type SelectionKind = Static<typeof SelectionKind>;

export const Action = Type.Union([
  Type.Literal("explain"),
  Type.Literal("meaning"),
  Type.Literal("background"),
  Type.Literal("example"),
  Type.Literal("paraphrase"),
  Type.Literal("derivation"),
  Type.Literal("symbols"),
  Type.Literal("walkthrough"),
  Type.Literal("translation"),
  Type.Literal("failureAnalysis"),
  Type.Literal("character"),
]);
export type Action = Static<typeof Action>;

/**
 * Where the result of an operation lands: a temporary popover on the selection, blocks inserted
 * after the selection's block, or a rewrite of the selected passage in place.
 */
export const LandingForm = Type.Union([
  Type.Literal("popover"),
  Type.Literal("insertBlocks"),
  Type.Literal("rewrite"),
]);
export type LandingForm = Static<typeof LandingForm>;

/** The default action and the further actions that the selection bar offers for each kind. */
export const SELECTION_ACTIONS: Readonly<
  Record<SelectionKind, { readonly default: Action; readonly further: readonly Action[] }>
> = {
  word: { default: "meaning", further: ["explain", "background", "example"] },
  prose: { default: "explain", further: ["background", "example", "paraphrase"] },
  table: { default: "explain", further: ["background", "example"] },
  formula: { default: "explain", further: ["derivation", "symbols", "example"] },
  code: { default: "explain", further: ["walkthrough", "translation", "failureAnalysis"] },
  character: { default: "character", further: ["meaning", "explain"] },
};

export const LANDING_FORMS: Readonly<Record<Action, LandingForm>> = {
  explain: "insertBlocks",
  meaning: "popover",
  background: "insertBlocks",
  example: "insertBlocks",
  paraphrase: "rewrite",
  derivation: "insertBlocks",
  symbols: "popover",
  walkthrough: "insertBlocks",
  translation: "rewrite",
  failureAnalysis: "insertBlocks",
  character: "popover",
};

/** Whether the selection bar offers `action` for a selection of `kind`. */
export function offersAction(kind: SelectionKind, action: Action): boolean {
  const actions = SELECTION_ACTIONS[kind];
  return actions.default === action || actions.further.includes(action);
}

/**
 * Starts an operation on a selection of the source's version `versionId`. The service commits the
 * result under `transactionId`, which the client chooses as for a transaction it submits, so the
 * client records the result in its undo history. `position` is the client's reading position,
 * which bounds the text of a source marked as fiction. `language` names the programming language
 * of a translation. Paraphrases and translations keep the document's language; every other result
 * is written in `readerLanguage`.
 */
export const OperationRequest = Type.Object({
  versionId: Id,
  transactionId: Type.String({ minLength: 1, maxLength: 200 }),
  action: Action,
  selection: Type.Object({
    kind: SelectionKind,
    anchor: AnchorSchema,
    /** The selected text as displayed. */
    text: Type.String({ minLength: 1, maxLength: 20_000 }),
  }),
  position: Type.Optional(SourcePosition),
  language: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
  /** The reader's interface language as a BCP 47 tag, in which explanations are written. */
  readerLanguage: Type.String({ minLength: 2, maxLength: 35 }),
  /** The window's reading session, in which the service counts the start for measurement. */
  readingSession: Type.Optional(SessionId),
});
export type OperationRequest = Static<typeof OperationRequest>;

export const OperationResponse = Type.Object({ operationId: Type.String() });
export type OperationResponse = Static<typeof OperationResponse>;

/**
 * Why an operation did not start. Nothing was sent to a model provider.
 *
 * - `noCredential`: no provider has a credential, so there is no model to call.
 * - `versionMismatch`: `versionId` is not the source's current version.
 * - `anchorUnresolved`: the selection's anchor does not resolve in the layer the service holds.
 * - `actionNotOffered`: the action is not offered for the kind of selection, or a translation
 *   names no language.
 */
export const OperationRejection = Type.Union([
  Type.Object({ error: Type.Literal("noCredential") }),
  Type.Object({ error: Type.Literal("versionMismatch"), versionId: Id }),
  Type.Object({ error: Type.Literal("anchorUnresolved") }),
  Type.Object({ error: Type.Literal("actionNotOffered") }),
]);
export type OperationRejection = Static<typeof OperationRejection>;

/**
 * How an operation ended.
 *
 * - `committed`: the result is the layer's transaction `sequence` of epoch `epoch`.
 * - `popover`: the result of a popover, which the requesting client shows until the reader pins
 *   or dismisses it.
 * - `failed`: nothing was committed. `provider` means the model provider refused or failed the
 *   request, and `message` is its explanation; `cutOff` means the answer stopped at the call's
 *   output limit, so it may be incomplete; `rejected` means the result could not be applied to
 *   the layer, because the selection changed while the model was writing; `sourceUpdated` means the
 *   source gained a new version, which the operation's selection does not belong to; `internal`
 *   is a defect of the service.
 * - `cancelled`: the reader cancelled it, and nothing was committed.
 */
export const OperationOutcome = Type.Union([
  Type.Object({ kind: Type.Literal("committed"), epoch: Type.String(), sequence: Type.Integer() }),
  Type.Object({ kind: Type.Literal("popover"), body: Type.Array(BlockSchema) }),
  Type.Object({
    kind: Type.Literal("failed"),
    reason: Type.Union([
      Type.Literal("provider"),
      Type.Literal("cutOff"),
      Type.Literal("rejected"),
      Type.Literal("sourceUpdated"),
      Type.Literal("internal"),
    ]),
    message: Type.Optional(Type.String()),
  }),
  Type.Object({ kind: Type.Literal("cancelled") }),
]);
export type OperationOutcome = Static<typeof OperationOutcome>;

/** The service's messages about the operations on a subscribed source. */
export const OperationMessage = Type.Union([
  Type.Object({
    type: Type.Literal("operationStarted"),
    operationId: Type.String(),
    sourceId: Id,
    versionId: Id,
    transactionId: Type.String(),
    action: Action,
    form: LandingForm,
    anchor: AnchorSchema,
    /** The length of the result the model is asked for, in words, for the placeholder. */
    targetWords: Type.Integer({ minimum: 1 }),
  }),
  /** A portion of the result's text, which begins at character `offset` of the text so far. */
  Type.Object({
    type: Type.Literal("operationOutput"),
    operationId: Type.String(),
    sourceId: Id,
    offset: Type.Integer({ minimum: 0 }),
    text: Type.String(),
    views: Type.Optional(Type.Array(PreviewView)),
  }),
  Type.Object({
    type: Type.Literal("operationEnded"),
    operationId: Type.String(),
    sourceId: Id,
    outcome: OperationOutcome,
  }),
  /**
   * Ends the state the service sends after it answers a subscription to the layer: an
   * `operationStarted`, and an `operationOutput` with the text so far, for each operation still
   * running, then this message with the popovers the service keeps for the source and the
   * outcomes of the operations that ended recently, other than as a popover. A client drops its
   * provisional state at the answer to the subscription and rebuilds it from these messages, so
   * that an operation that ended while the client was not subscribed leaves nothing behind, and
   * the window that started such an operation reports its outcome.
   */
  Type.Object({
    type: Type.Literal("operationsReplayed"),
    sourceId: Id,
    popovers: Type.Array(
      Type.Object({ operationId: Type.String(), body: Type.Array(BlockSchema) }),
    ),
    ended: Type.Array(
      Type.Object({
        operationId: Type.String(),
        transactionId: Type.String(),
        action: Action,
        outcome: OperationOutcome,
      }),
    ),
  }),
]);
export type OperationMessage = Static<typeof OperationMessage>;

/**
 * Marks a source as fiction or not, or returns it to the importer's suggestion with `null`.
 */
export const SourceFictionRequest = Type.Object({
  fiction: Type.Union([Type.Boolean(), Type.Null()]),
});
export type SourceFictionRequest = Static<typeof SourceFictionRequest>;
