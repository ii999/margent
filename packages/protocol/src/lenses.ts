import { Type, type Static } from "typebox";
import { Id, SessionId } from "./library.js";
import { RuleParameters, RULE_LIMIT, RULE_WORDING_LIMIT } from "./rules.js";

/** Templates carry instructions and references to editable profile entries, never book content. */
export const LensRule = Type.Object(
  {
    parameters: RuleParameters,
    wording: Type.String({ maxLength: RULE_WORDING_LIMIT }),
  },
  { additionalProperties: false },
);
export const LensInput = Type.Object(
  {
    name: Type.String({ pattern: "\\S", maxLength: 150 }),
    goal: Type.String({ pattern: "\\S", maxLength: 4000 }),
    profileIds: Type.Array(SessionId, { uniqueItems: true }),
    rules: Type.Array(LensRule, { maxItems: RULE_LIMIT }),
  },
  { additionalProperties: false },
);
export type LensInput = Static<typeof LensInput>;
export const ReadingLens = Type.Object(
  { ...LensInput.properties, id: Id },
  { additionalProperties: false },
);
export type ReadingLens = Static<typeof ReadingLens>;
export const LensRecord = Type.Object(
  { id: Id, lens: Type.Union([LensInput, Type.Null()]) },
  { additionalProperties: false },
);
export type LensRecord = Static<typeof LensRecord>;
