/**
 * Standing rewrite rules: a transformation that the reader defines once and that the service
 * applies to every matching block in the rule's scope.
 *
 * A rule names one of four predefined kinds with its parameters and may carry wording that the
 * reader adds to the kind's instruction. A rule with a block scope is a preview, which applies to
 * that block alone; promotion widens the scope to the block's chapter or to the document. The
 * service applies a rule lazily to the screens near each window's reading position, and further
 * ahead as the budget mode allows, and commits each result as agent patches whose trigger names
 * the rule. `ruleCandidates` decides which blocks a kind can modify, so the web core and the
 * service agree.
 */

import {
  indexLeafBlocks,
  type IndexedBlock,
  type Inline,
  type LeafBlock,
  type SourceVersion,
} from "@margent/document";
import { Type, type Static, type TSchema } from "typebox";
import { Id, SessionId } from "./library.js";

function object<Properties extends Record<string, TSchema>>(properties: Properties) {
  return Type.Object(properties, { additionalProperties: false });
}

const BlockId = Type.String({ minLength: 1, maxLength: 200 });

/** The ID of a rule: a lowercase version-4 UUID that the service generates. */
export const RuleId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
});

/**
 * The programming languages a code translation can target, by key, with the name shown to the
 * reader and the language tags of code listings that name the same language.
 */
export const CODE_LANGUAGES = {
  javascript: { name: "JavaScript", aliases: ["javascript", "js", "mjs", "cjs", "node"] },
  typescript: { name: "TypeScript", aliases: ["typescript", "ts", "mts", "cts"] },
  python: { name: "Python", aliases: ["python", "py", "python3"] },
  rust: { name: "Rust", aliases: ["rust", "rs"] },
  go: { name: "Go", aliases: ["go", "golang"] },
  java: { name: "Java", aliases: ["java"] },
  kotlin: { name: "Kotlin", aliases: ["kotlin", "kt"] },
  csharp: { name: "C#", aliases: ["csharp", "c#", "cs"] },
  cpp: { name: "C++", aliases: ["cpp", "c++", "cxx", "cc", "hpp"] },
  c: { name: "C", aliases: ["c", "h"] },
  swift: { name: "Swift", aliases: ["swift"] },
  ruby: { name: "Ruby", aliases: ["ruby", "rb"] },
  php: { name: "PHP", aliases: ["php"] },
  shell: { name: "Shell", aliases: ["shell", "sh", "bash", "zsh", "console", "shellscript"] },
} as const satisfies Readonly<
  Record<string, { readonly name: string; readonly aliases: readonly string[] }>
>;
export type CodeLanguage = keyof typeof CODE_LANGUAGES;

const CODE_LANGUAGE_KEYS = Object.keys(CODE_LANGUAGES) as CodeLanguage[];

/** The key of the language that a code listing's language tag names, if the product knows it. */
export function codeLanguageOf(tag: string | undefined): CodeLanguage | undefined {
  if (tag === undefined) return undefined;
  const normalized = tag.trim().toLowerCase();
  return CODE_LANGUAGE_KEYS.find((key) =>
    (CODE_LANGUAGES[key].aliases as readonly string[]).includes(normalized),
  );
}

export const CodeLanguageSchema = Type.Unsafe<CodeLanguage>(
  Type.Union(CODE_LANGUAGE_KEYS.map((key) => Type.Literal(key))),
);

export const GlossSubject = Type.Union([
  Type.Literal("terms"),
  Type.Literal("people"),
  Type.Literal("works"),
  Type.Literal("events"),
]);
export type GlossSubject = Static<typeof GlossSubject>;

/** A BCP 47 language tag, such as `zh-Hans`. */
export const LanguageTag = Type.String({ minLength: 2, maxLength: 35, pattern: "^[A-Za-z0-9-]+$" });

/**
 * The kind of a rule and its parameters.
 *
 * - `substitution` replaces the project names, paths, configuration values, versions, and commands
 *   in examples with the reader's, taken from the environment entries of the reader profile.
 * - `codeTranslation` rewrites a code listing in the programming language `language`.
 * - `gloss` adds a short gloss to the first occurrence of each term, person, work, or event of the
 *   chosen `subjects`, optionally written in `language`.
 * - `alongside` shows a paraphrase of a paragraph, or its translation into `language`, after it.
 */
export const RuleParameters = Type.Union([
  object({ kind: Type.Literal("substitution") }),
  object({ kind: Type.Literal("codeTranslation"), language: CodeLanguageSchema }),
  object({
    kind: Type.Literal("gloss"),
    fading: Type.Optional(Type.Boolean()),
    subjects: Type.Array(GlossSubject, { minItems: 1, maxItems: 4, uniqueItems: true }),
    language: Type.Optional(LanguageTag),
  }),
  object({
    kind: Type.Literal("alongside"),
    mode: Type.Literal("paraphrase"),
    adaptive: Type.Optional(Type.Boolean()),
  }),
  object({
    kind: Type.Literal("alongside"),
    mode: Type.Literal("translation"),
    adaptive: Type.Optional(Type.Boolean()),
    language: LanguageTag,
  }),
]);
export type RuleParameters = Static<typeof RuleParameters>;
export type RuleKind = RuleParameters["kind"];

/** A block scope makes a rule a preview on that block. */
export const RuleScope = Type.Union([
  object({ kind: Type.Literal("block"), blockId: BlockId }),
  object({ kind: Type.Literal("chapter"), chapterId: BlockId }),
  object({
    kind: Type.Literal("passages"),
    blockIds: Type.Array(BlockId, { minItems: 1, uniqueItems: true }),
  }),
  object({ kind: Type.Literal("document") }),
]);
export type RuleScope = Static<typeof RuleScope>;

/** The most characters of wording that the reader adds to a rule's instruction. */
export const RULE_WORDING_LIMIT = 1000;
/** The most rules a source holds. */
export const RULE_LIMIT = 50;

const RuleWording = Type.String({ maxLength: RULE_WORDING_LIMIT });

export const RuleState = Type.Union([Type.Literal("active"), Type.Literal("paused")]);
export type RuleState = Static<typeof RuleState>;

export const Rule = object({
  id: RuleId,
  profileIds: Type.Optional(Type.Array(Type.String(), { uniqueItems: true })),
  /** The source version the rule applies to. */
  versionId: Id,
  parameters: RuleParameters,
  wording: RuleWording,
  scope: RuleScope,
  state: RuleState,
  /**
   * The SHA-256, in lowercase hexadecimal, of the canonical JSON of `{ parameters, wording }`. A
   * result computed under another revision is recomputed.
   */
  revision: Type.String({ pattern: "^[0-9a-f]{64}$" }),
  /** Milliseconds since the epoch. */
  createdAt: Type.Number(),
  updatedAt: Type.Number(),
});
export type Rule = Static<typeof Rule>;

/**
 * A block on which a rule's latest result failed and that waits for the reader to apply the rule
 * again, with the reason.
 */
export const RuleBlockFailure = object({
  ruleId: RuleId,
  blockId: BlockId,
  message: Type.Optional(Type.String({ maxLength: 2000 })),
});
export type RuleBlockFailure = Static<typeof RuleBlockFailure>;

/**
 * The rules of the source's current version, and the blocks on which they failed. A failure stays
 * until the reader applies the rule again, also across windows and when the document is reopened.
 */
export const RulesResponse = object({
  versionId: Id,
  rules: Type.Array(Rule),
  failures: Type.Array(RuleBlockFailure),
  /** Session-local presentation of existing glosses. Stored patches retain the complete explanation. */
  glosses: Type.Optional(
    Type.Array(
      object({
        patchId: Type.String(),
        display: Type.Union([
          Type.Literal("full"),
          Type.Literal("compact"),
          Type.Literal("hidden"),
        ]),
      }),
    ),
  ),
});
export type RulesResponse = Static<typeof RulesResponse>;

/**
 * Creates a rule on the source's version `versionId`. A block scope previews it on that block; a
 * chapter or document scope makes it take effect at once.
 */
export const CreateRuleRequest = object({
  versionId: Id,
  parameters: RuleParameters,
  wording: RuleWording,
  scope: RuleScope,
  /** The window's reading session, in which the service counts the new rule for measurement. */
  readingSession: Type.Optional(SessionId),
});
export type CreateRuleRequest = Static<typeof CreateRuleRequest>;

/**
 * Changes a rule's wording, scope, or state; at least one of them is present, whether or not the
 * body names a reading session. A change from paused to active counts as a start in
 * `readingSession`.
 */
export const UpdateRuleRequest = Type.Object(
  {
    wording: Type.Optional(RuleWording),
    scope: Type.Optional(RuleScope),
    state: Type.Optional(RuleState),
    readingSession: Type.Optional(SessionId),
  },
  {
    additionalProperties: false,
    anyOf: [{ required: ["wording"] }, { required: ["scope"] }, { required: ["state"] }],
  },
);
export type UpdateRuleRequest = Static<typeof UpdateRuleRequest>;

export const RuleResponse = object({ rule: Rule });
export type RuleResponse = Static<typeof RuleResponse>;

/**
 * Why a rule could not be created or changed.
 *
 * - `versionMismatch`: `versionId` is not the source's current version.
 * - `noCredential`: no model is available, so a new rule could not apply.
 * - `notCandidate`: a block scope names a block that the rule's kind cannot modify.
 * - `scopeNotFound`: the scope names a block or chapter that the version does not have.
 * - `tooManyRules`: the source already holds `RULE_LIMIT` rules.
 */
export const RuleRejection = Type.Union([
  object({ error: Type.Literal("versionMismatch"), versionId: Id }),
  object({ error: Type.Literal("noCredential") }),
  object({ error: Type.Literal("notCandidate") }),
  object({ error: Type.Literal("scopeNotFound") }),
  object({ error: Type.Literal("tooManyRules") }),
]);
export type RuleRejection = Static<typeof RuleRejection>;

export const RuleBlockOutcome = Type.Union([
  Type.Literal("modified"),
  Type.Literal("unchanged"),
  Type.Literal("failed"),
]);
export type RuleBlockOutcome = Static<typeof RuleBlockOutcome>;

/** The service's messages about the rules of a subscribed source. */
export const RuleMessage = Type.Union([
  /** A rule of the source was created, changed, or deleted, here or by another writer. */
  object({ type: Type.Literal("rulesChanged"), sourceId: Id }),
  /** A model call that applies the rule to these blocks started. */
  object({
    type: Type.Literal("ruleApplying"),
    sourceId: Id,
    ruleId: RuleId,
    blockIds: Type.Array(BlockId, { minItems: 1 }),
  }),
  /**
   * The call on blocks `blockIds` ended with these results, which may cover fewer blocks or none,
   * as for a cancelled call. A `modified` block's patches are already in the layer.
   */
  object({
    type: Type.Literal("ruleApplied"),
    sourceId: Id,
    ruleId: RuleId,
    blockIds: Type.Array(BlockId),
    results: Type.Array(
      object({
        blockId: BlockId,
        outcome: RuleBlockOutcome,
        message: Type.Optional(Type.String({ maxLength: 2000 })),
      }),
    ),
  }),
  /**
   * The readiness of the receiving window's reading session: of the `total` blocks with an active
   * rule in scope that entered its view, `ready` had every such rule's result when they did. The
   * counts are those of the views the window reported for version `versionId`.
   */
  object({
    type: Type.Literal("ruleReadiness"),
    sourceId: Id,
    versionId: Id,
    ready: Type.Integer({ minimum: 0 }),
    total: Type.Integer({ minimum: 0 }),
  }),
]);
export type RuleMessage = Static<typeof RuleMessage>;

/**
 * The window's view of a source: the first and last leaf blocks in its viewport, and the last leaf
 * block within two viewport heights below it. The client sends it when the view settles after a
 * scroll, at most every 500 ms, and when the document opens.
 */
export const ReadingWindow = object({
  type: Type.Literal("readingWindow"),
  sourceId: Id,
  versionId: Id,
  view: object({ first: BlockId, last: BlockId }),
  ahead: BlockId,
});
export type ReadingWindow = Static<typeof ReadingWindow>;

function hasInlineCode(nodes: readonly Inline[]): boolean {
  return nodes.some((node) => {
    switch (node.type) {
      case "inlineCode":
        return true;
      case "emphasis":
      case "strong":
      case "link":
        return hasInlineCode(node.children);
      default:
        return false;
    }
  });
}

/** Whether a rule of the kind `parameters` names can modify `block`. */
export function isRuleCandidate(block: LeafBlock, parameters: RuleParameters): boolean {
  switch (parameters.kind) {
    case "codeTranslation":
      return block.type === "codeListing" && codeLanguageOf(block.language) !== parameters.language;
    case "substitution":
      switch (block.type) {
        case "codeListing":
          return true;
        case "paragraph":
          return hasInlineCode(block.content);
        case "table":
          return block.rows.some((row) => row.some((cell) => hasInlineCode(cell.content)));
        default:
          return false;
      }
    case "gloss":
    case "alongside":
      return block.type === "paragraph" && block.content.length > 0;
  }
}

const passageSets = new WeakMap<RuleScope, ReadonlySet<string>>();

/** Whether the indexed block lies in `scope`. */
export function inRuleScope(indexed: IndexedBlock, scope: RuleScope): boolean {
  switch (scope.kind) {
    case "block":
      return indexed.block.id === scope.blockId;
    case "passages": {
      let ids = passageSets.get(scope);
      if (!ids) {
        ids = new Set(scope.blockIds);
        passageSets.set(scope, ids);
      }
      return ids.has(indexed.block.id);
    }
    case "chapter":
      return indexed.chapterId === scope.chapterId;
    case "document":
      return true;
  }
}

/** The IDs of the leaf blocks in `scope` that a rule of `parameters` can modify, in document order. */
export function ruleCandidates(
  source: SourceVersion,
  parameters: RuleParameters,
  scope: RuleScope = { kind: "document" },
): string[] {
  const candidates: string[] = [];
  for (const indexed of indexLeafBlocks(source).values()) {
    if (inRuleScope(indexed, scope) && isRuleCandidate(indexed.block, parameters)) {
      candidates.push(indexed.block.id);
    }
  }
  return candidates;
}
