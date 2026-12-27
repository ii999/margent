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
 * Fallback token ceiling tier for document context, reader memory, reading tools, and standing
 * rewrite rules. Within the chosen tier's ceiling, tasks assemble full needed structure and trim
 * by priority only on overflow:
 * - `"low"`: tight ceilings for lower token usage (32k context fallback).
 * - `"medium"` (default): balanced fallback ceilings (120k context fallback).
 * - `"high"`: generous ceilings for large sections and books (256k context fallback).
 * - `"max"`: no fixed token cap; bounded only by the active model's context window minus reserved
 *   output budget.
 */
export const TokenBudgetTier = Type.Union([
  Type.Literal("low"),
  Type.Literal("medium"),
  Type.Literal("high"),
  Type.Literal("max"),
]);
export type TokenBudgetTier = Static<typeof TokenBudgetTier>;

export const DEFAULT_TOKEN_BUDGET_TIER: TokenBudgetTier = "medium";

/**
 * The budget mode, the switches of the low-budget mode, and the optional token budget tier
 * (defaulting to `"medium"` when omitted by older clients).
 */
export const BudgetSettings = Type.Object({
  mode: BudgetMode,
  proactive: Type.Optional(Type.Boolean()),
  lowBudget: Type.Object({
    /** The scan of imported untrusted sources for instructions aimed at the agent. */
    importScan: Type.Boolean(),
    /** The application of standing rewrite rules further ahead than the next screens. */
    rulesAhead: Type.Boolean(),
    markers: Type.Optional(Type.Boolean()),
    prepared: Type.Optional(Type.Boolean()),
  }),
  /** Fallback token ceiling tier configured under Advanced budget settings (default `"medium"`). */
  tokenBudget: Type.Optional(TokenBudgetTier),
});
export type BudgetSettings = Static<typeof BudgetSettings>;

export function assistanceLevel(budget: BudgetSettings): "off" | "marker" | "prepared" {
  if (budget.proactive === false) return "off";
  if (budget.mode === "high" || budget.lowBudget.prepared) return "prepared";
  return budget.lowBudget.markers === false ? "off" : "marker";
}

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
