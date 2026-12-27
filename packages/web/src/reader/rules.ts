/**
 * The standing rewrite rules of one open document, as the service reports them.
 *
 * The session holds the document's rules, the blocks a rule is being applied to, and the latest
 * outcome this window observed for each rule and block. Failed outcomes are known only from the
 * `ruleApplied` messages that reach this window. A preview, a rule with a block scope, is
 * awaited from its creation until the service reports its outcome for the block.
 */

import type { ComposedDocument, LeafBlock, Patch, PatchLayer } from "@margent/document";
import {
  CODE_LANGUAGES,
  isRuleCandidate,
  type CodeLanguage,
  type CreateRuleRequest,
  type GlossSubject,
  type Rule,
  type RuleBlockOutcome,
  type RuleParameters,
  type ServerMessage,
  type UpdateRuleRequest,
} from "@margent/protocol";
import { call, ServiceError } from "../api.js";
import type { Translator } from "../i18n/i18n.js";

export const GLOSS_SUBJECTS: readonly GlossSubject[] = ["terms", "people", "works", "events"];

/** The languages offered for a translation alongside, as BCP 47 tags. */
export const TRANSLATION_LANGUAGES: readonly string[] = [
  "en",
  "zh-Hans",
  "zh-Hant",
  "ja",
  "ko",
  "fr",
  "de",
  "es",
  "it",
  "pt",
  "ru",
];

const CODE_LANGUAGE_KEYS = Object.keys(CODE_LANGUAGES) as CodeLanguage[];

/** The name of a language in the interface language, such as "Simplified Chinese". */
export function languageDisplayName(tag: string, interfaceLanguage: string): string {
  try {
    return new Intl.DisplayNames([interfaceLanguage], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

/** The name of a rule, derived from its parameters. Rules have no stored name. */
export function ruleName(t: Translator, parameters: RuleParameters): string {
  switch (parameters.kind) {
    case "substitution":
      return t("rules.name.substitution");
    case "codeTranslation":
      return t("rules.name.codeTranslation", {
        language: CODE_LANGUAGES[parameters.language].name,
      });
    case "gloss":
      return t("rules.name.gloss", {
        subjects: new Intl.ListFormat(t.language, { type: "conjunction" }).format(
          GLOSS_SUBJECTS.filter((subject) => parameters.subjects.includes(subject)).map((subject) =>
            t(`rules.subject.${subject}`),
          ),
        ),
      });
    case "alongside": {
      const name =
        parameters.mode === "paraphrase"
          ? t("rules.name.paraphrase")
          : t("rules.name.translation", {
              language: languageDisplayName(parameters.language, t.language),
            });
      return parameters.adaptive ? `${name} · ${t("rules.adapted")}` : name;
    }
  }
}

const WORDING_START = 60;

/** The beginning of a rule's wording, shortened at a word where it is long. */
export function wordingStart(wording: string): string {
  const text = wording.trim().replace(/\s+/gu, " ");
  if (text.length <= WORDING_START) return text;
  const cut = text.slice(0, WORDING_START);
  const space = cut.lastIndexOf(" ");
  return `${(space > WORDING_START / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The rule's name followed by the beginning of its wording. */
export function ruleTitle(t: Translator, rule: Pick<Rule, "parameters" | "wording">): string {
  const name = ruleName(t, rule.parameters);
  const start = wordingStart(rule.wording);
  return start === "" ? name : t("rules.withWording", { name, wording: start });
}

/** Which kinds of rule can modify at least one of `blocks`, and the code languages they can target. */
export interface KindOptions {
  readonly substitution: boolean;
  readonly codeTranslation: readonly CodeLanguage[];
  readonly gloss: boolean;
  readonly alongside: boolean;
}

export function kindOptions(blocks: Iterable<LeafBlock>): KindOptions {
  let substitution = false;
  let gloss = false;
  const languages = new Set<CodeLanguage>();
  for (const block of blocks) {
    substitution ||= isRuleCandidate(block, { kind: "substitution" });
    gloss ||= isRuleCandidate(block, { kind: "gloss", subjects: ["terms"] });
    for (const language of CODE_LANGUAGE_KEYS)
      if (isRuleCandidate(block, { kind: "codeTranslation", language })) languages.add(language);
  }
  return {
    substitution,
    codeTranslation: CODE_LANGUAGE_KEYS.filter((language) => languages.has(language)),
    gloss,
    // A paragraph is a candidate of gloss and alongside rules alike.
    alongside: gloss,
  };
}

export function hasKind(options: KindOptions): boolean {
  return (
    options.substitution || options.codeTranslation.length > 0 || options.gloss || options.alongside
  );
}

function isOfRule(patch: Patch, ruleId: string): boolean {
  return patch.trigger.kind === "rule" && patch.trigger.ruleId === ruleId;
}

/** The ID of the rule that produced the patch, if a rule did. */
export function ruleOf(patch: Patch): string | undefined {
  return patch.trigger.kind === "rule" ? patch.trigger.ruleId : undefined;
}

/**
 * The blocks of chapter `chapterId` that the enabled patches of a rule modify in the composed
 * document: a displayed transform, or an annotation displayed on its block.
 */
export function modifiedBlocks(
  ruleId: string,
  layer: PatchLayer,
  composed: ComposedDocument,
  chapterOf: ReadonlyMap<string, string>,
  chapterId: string | undefined,
): ReadonlySet<string> {
  const blocks = new Set<string>();
  for (const patch of layer.patches) {
    if (!isOfRule(patch, ruleId)) continue;
    const state = composed.patches.get(patch.id);
    if (state?.status !== "active" && state?.status !== "attached") continue;
    if (chapterOf.get(state.blockId) === chapterId) blocks.add(state.blockId);
  }
  return blocks;
}

/** The blocks that deleting the rule reverts: those any of its patches is anchored to. */
export function revertedBlocks(ruleId: string, layer: PatchLayer): ReadonlySet<string> {
  return new Set(
    layer.patches.filter((patch) => isOfRule(patch, ruleId)).map((patch) => patch.anchor.blockId),
  );
}

/** A message for a rule request that failed. */
export function describeRuleError(t: Translator, error: unknown): string {
  const code = error instanceof ServiceError ? error.code : undefined;
  switch (code) {
    case "noCredential":
    case "notCandidate":
    case "scopeNotFound":
    case "versionMismatch":
    case "notFound":
      return t(`rules.error.${code}`);
    case "tooManyRules":
      return t("rules.error.tooManyRules", { limit: 50 });
    default:
      return t("rules.error.unavailable");
  }
}

export interface BlockResult {
  readonly outcome: RuleBlockOutcome;
  readonly message?: string;
}

export interface RuleFailure {
  readonly blockId: string;
  readonly message?: string;
  /** The reader asked to apply it again, and no new outcome has arrived. */
  readonly retrying: boolean;
}

type GlossDisplay = "full" | "compact" | "hidden";

/** Apply familiarity only to the displayed copy so the full explanation can always be recovered. */
export function projectGlosses(
  layer: PatchLayer,
  displays: ReadonlyMap<string, GlossDisplay>,
): PatchLayer {
  const patches = layer.patches.map((patch): Patch => {
    if (patch.operation !== "gloss" || !patch.enabled) return patch;
    const display = patch.pinned ? "full" : displays.get(patch.id);
    if (!display || display === (patch.compact ? "compact" : "full")) return patch;
    if (display === "hidden") return { ...patch, enabled: false };
    if (display === "compact") return { ...patch, compact: true };
    const shown = { ...patch };
    delete shown.compact;
    return shown;
  });
  return patches.some((patch, index) => patch !== layer.patches[index]) ? { patches } : layer;
}

export class RuleSession {
  readonly #sourceId: string;
  readonly #listeners = new Set<() => void>();
  /** Blocks that a call of each rule is applying to, by rule ID. */
  readonly #applying = new Map<string, Set<string>>();
  /** The latest outcome for each block, by rule ID. */
  readonly #results = new Map<string, Map<string, BlockResult>>();
  /** Blocks whose first outcome for the rule is awaited, by rule ID. */
  readonly #awaited = new Map<string, Set<string>>();
  /** Failed blocks the reader asked to apply again, as `ruleId blockId`. */
  readonly #retrying = new Set<string>();
  #loads = 0;
  /** The version whose views the window reported last, whose readiness it shows. */
  #viewed: string | undefined;
  rules: readonly Rule[] | undefined;
  glosses: ReadonlyMap<string, GlossDisplay> = new Map();
  loadFailed = false;
  readiness: { readonly ready: number; readonly total: number } | undefined;

  constructor(sourceId: string) {
    this.#sourceId = sourceId;
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(): void {
    for (const listener of this.#listeners) listener();
  }

  /** Loads the rules. A load that started earlier never replaces the result of a later one. */
  async load(): Promise<void> {
    const load = ++this.#loads;
    try {
      const response = await call("listRules", { sourceId: this.#sourceId }, null);
      if (load !== this.#loads) return;
      this.rules = response?.rules ?? [];
      if (response?.glosses || this.glosses.size)
        this.glosses = new Map(
          response?.glosses?.map(({ patchId, display }) => [patchId, display]),
        );
      this.loadFailed = false;
      const ids = new Set(this.rules.map((rule) => rule.id));
      for (const map of [this.#applying, this.#results, this.#awaited])
        for (const id of map.keys()) if (!ids.has(id)) map.delete(id);
      // Failures recorded before this window followed the rule, such as in an earlier session of
      // the document. An outcome the window received itself is newer and stays.
      for (const failure of response?.failures ?? []) {
        const results = this.#results.get(failure.ruleId) ?? new Map<string, BlockResult>();
        if (!results.has(failure.blockId)) {
          results.set(failure.blockId, {
            outcome: "failed",
            ...(failure.message === undefined ? {} : { message: failure.message }),
          });
        }
        this.#results.set(failure.ruleId, results);
      }
    } catch (error) {
      if (load !== this.#loads) return;
      console.error("Could not load the rules of the document", error);
      this.loadFailed = true;
    }
    this.#notify();
  }

  /** Notes that the window reports its view of a version, whose readiness it then shows. */
  viewing(versionId: string): void {
    this.#viewed = versionId;
  }

  receive(message: ServerMessage): void {
    if (message.type === "hello") {
      // The service sends the calls in flight to a connecting window again, and its reading
      // session starts afresh.
      this.#applying.clear();
      this.readiness = undefined;
      void this.load();
      return;
    }
    if (!("sourceId" in message) || message.sourceId !== this.#sourceId) return;
    switch (message.type) {
      case "rulesChanged":
        void this.load();
        return;
      case "ruleApplying": {
        const blocks = this.#applying.get(message.ruleId) ?? new Set();
        for (const id of message.blockIds) blocks.add(id);
        this.#applying.set(message.ruleId, blocks);
        break;
      }
      case "ruleApplied": {
        // The call ended on all its blocks, also those that it left without a result.
        for (const id of message.blockIds) this.#applying.get(message.ruleId)?.delete(id);
        const results = this.#results.get(message.ruleId) ?? new Map<string, BlockResult>();
        for (const result of message.results) {
          this.#applying.get(message.ruleId)?.delete(result.blockId);
          this.#awaited.get(message.ruleId)?.delete(result.blockId);
          this.#retrying.delete(`${message.ruleId} ${result.blockId}`);
          results.set(result.blockId, {
            outcome: result.outcome,
            ...(result.message === undefined ? {} : { message: result.message }),
          });
        }
        this.#results.set(message.ruleId, results);
        break;
      }
      case "ruleReadiness":
        // The counts of a report about another version, such as one the window sent before it
        // moved to a new version, describe no view of this one.
        if (message.versionId !== this.#viewed) return;
        this.readiness = { ready: message.ready, total: message.total };
        break;
      default:
        return;
    }
    this.#notify();
  }

  /** The blocks that some rule is being applied to. */
  get applyingBlocks(): ReadonlySet<string> {
    const blocks = new Set<string>();
    for (const ids of this.#applying.values()) for (const id of ids) blocks.add(id);
    return blocks;
  }

  /** Whether the outcome of the rule for the block is awaited or being computed. */
  isApplying(ruleId: string, blockId: string): boolean {
    return (
      this.#awaited.get(ruleId)?.has(blockId) === true ||
      this.#applying.get(ruleId)?.has(blockId) === true
    );
  }

  result(ruleId: string, blockId: string): BlockResult | undefined {
    return this.#results.get(ruleId)?.get(blockId);
  }

  failures(ruleId: string): readonly RuleFailure[] {
    return [...(this.#results.get(ruleId) ?? [])]
      .filter(([, result]) => result.outcome === "failed")
      .map(([blockId, result]) => ({
        blockId,
        ...(result.message === undefined ? {} : { message: result.message }),
        retrying: this.#retrying.has(`${ruleId} ${blockId}`),
      }));
  }

  #await(ruleId: string, blockId: string): void {
    const blocks = this.#awaited.get(ruleId) ?? new Set();
    blocks.add(blockId);
    this.#awaited.set(ruleId, blocks);
  }

  #replace(rule: Rule): void {
    const rules = this.rules ?? [];
    this.rules = rules.some((entry) => entry.id === rule.id)
      ? rules.map((entry) => (entry.id === rule.id ? rule : entry))
      : [...rules, rule];
  }

  /**
   * The reading session in which the service counts a rule the reader creates or switches on, for
   * measurement.
   */
  readingSession: string | undefined;

  #session(): { readingSession?: string } {
    return this.readingSession === undefined ? {} : { readingSession: this.readingSession };
  }

  async create(request: CreateRuleRequest): Promise<Rule> {
    const response = await call(
      "createRule",
      { sourceId: this.#sourceId },
      { ...request, ...this.#session() },
    );
    if (response === null) throw new Error("The service answered a new rule without the rule.");
    const { rule } = response;
    this.#replace(rule);
    // The outcome can arrive before the answer to the request.
    if (rule.scope.kind === "block" && this.result(rule.id, rule.scope.blockId) === undefined)
      this.#await(rule.id, rule.scope.blockId);
    this.#notify();
    return rule;
  }

  async update(rule: Rule, body: UpdateRuleRequest): Promise<Rule> {
    const response = await call(
      "updateRule",
      { sourceId: this.#sourceId, ruleId: rule.id },
      // Only a switch to active can be a start.
      { ...body, ...(body.state === "active" ? this.#session() : {}) },
    );
    if (response === null) throw new Error("The service answered a rule change without the rule.");
    const updated = response.rule;
    this.#replace(updated);
    // A preview whose wording changed is computed again.
    if (
      updated.scope.kind === "block" &&
      body.wording !== undefined &&
      body.wording !== rule.wording
    ) {
      this.#results.get(updated.id)?.delete(updated.scope.blockId);
      this.#await(updated.id, updated.scope.blockId);
    }
    this.#notify();
    return updated;
  }

  async remove(ruleId: string): Promise<void> {
    await call("deleteRule", { sourceId: this.#sourceId, ruleId }, null);
    this.rules = this.rules?.filter((rule) => rule.id !== ruleId);
    for (const map of [this.#applying, this.#results, this.#awaited]) map.delete(ruleId);
    this.#notify();
  }

  async retry(ruleId: string): Promise<void> {
    await call("retryRule", { sourceId: this.#sourceId, ruleId }, null);
    for (const failure of this.failures(ruleId)) this.#retrying.add(`${ruleId} ${failure.blockId}`);
    this.#notify();
  }
}
