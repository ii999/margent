/**
 * Settings of the service installation.
 */

import { Type, type Static } from "typebox";

/**
 * How much the product spends on model calls it makes on its own initiative. Operations the reader
 * starts are never limited by it.
 */
export const BudgetMode = Type.Union([Type.Literal("high"), Type.Literal("low")]);
export type BudgetMode = Static<typeof BudgetMode>;

/**
 * The budget mode and the switches of the low-budget mode, one for each kind of call the product
 * makes on its own initiative. In the high-budget mode every kind runs.
 */
export const BudgetSettings = Type.Object({
  mode: BudgetMode,
  lowBudget: Type.Object({
    /** The scan of imported untrusted sources for instructions aimed at the agent. */
    importScan: Type.Boolean(),
    /** The application of standing rewrite rules further ahead than the next screens. */
    rulesAhead: Type.Boolean(),
  }),
});
export type BudgetSettings = Static<typeof BudgetSettings>;

/** The kinds of action in agent output that the gate on untrusted content checks. */
export const GatedKind = Type.Union([Type.Literal("link"), Type.Literal("image")]);
export type GatedKind = Static<typeof GatedKind>;

/** Whether the gate's checks are on for each kind of action. All are on by default. */
export const GateSettings = Type.Object({ link: Type.Boolean(), image: Type.Boolean() });
export type GateSettings = Static<typeof GateSettings>;

export const Settings = Type.Object({
  /** The library folder. */
  library: Type.String(),
  /** Absolute paths of the folders and files that the reader has marked as their own writing. */
  ownWriting: Type.Array(Type.String()),
  budget: BudgetSettings,
  gate: GateSettings,
});
export type Settings = Static<typeof Settings>;

/** Replaces the list of folders and files marked as the reader's own writing. */
export const OwnWritingRequest = Type.Object({
  ownWriting: Type.Array(Type.String({ minLength: 1 }), { maxItems: 1000 }),
});
export type OwnWritingRequest = Static<typeof OwnWritingRequest>;
