/**
 * The reader's controls for standing rewrite rules: the form that makes a rule for the selected
 * block or for a chapter or the document, the rule list, and the editor of a rule's wording.
 */

import type { ComposedDocument, PatchLayer } from "@margent/document";
import {
  CODE_LANGUAGES,
  RULE_WORDING_LIMIT,
  type CodeLanguage,
  type GlossSubject,
  type Rule,
  type RuleParameters,
  type RuleScope,
} from "@margent/protocol";
import { useId, useState, type ReactNode } from "react";
import { useOffline } from "../ConnectionNotice.js";
import { Button } from "../components/ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/ui/dialog.js";
import { PreferenceSelect } from "../components/ui/preference-select.js";
import { shell } from "../shell.js";
import { BottomSheetGlass, GlassSurface } from "../components/ui/glass.js";
import { useT } from "../i18n/i18n.js";
import { useCompactLayout } from "../lib/compact.js";
import { cn } from "../lib/utils.js";
import {
  describeRuleError,
  GLOSS_SUBJECTS,
  languageDisplayName,
  modifiedBlocks,
  revertedBlocks,
  ruleName,
  ruleTitle,
  TRANSLATION_LANGUAGES,
  type KindOptions,
  type RuleSession,
} from "./rules.js";

type Kind = RuleParameters["kind"];
const KINDS: readonly Kind[] = ["codeTranslation", "substitution", "gloss", "alongside"];

function offered(options: KindOptions, kind: Kind): boolean {
  switch (kind) {
    case "codeTranslation":
      return options.codeTranslation.length > 0;
    case "substitution":
      return options.substitution;
    case "gloss":
      return options.gloss;
    case "alongside":
      return options.alongside;
  }
}

const fieldClass = "h-8 rounded-md border border-line bg-surface px-2 text-[13px] text-ink";

/**
 * A rule's kind with its parameters and the reader's optional wording. `scopeChoice` offers the
 * scopes a rule made in the rule list can take.
 */
function RuleForm({
  options,
  submitLabel,
  onSubmit,
  onCancel,
  scopeChoice,
}: {
  options: KindOptions;
  submitLabel: string;
  onSubmit: (
    parameters: RuleParameters,
    wording: string,
    scope: "chapter" | "document",
  ) => Promise<void>;
  onCancel: () => void;
  scopeChoice?: boolean;
}) {
  const t = useT();
  const id = useId();
  const windows = shell.usesWindowsChrome;
  const compact = useCompactLayout();
  const useSelectControls = windows || compact;
  const kinds = KINDS.filter((kind) => offered(options, kind));
  const [kind, setKind] = useState<Kind | undefined>(kinds[0]);
  const [language, setLanguage] = useState<CodeLanguage | undefined>(options.codeTranslation[0]);
  const [adaptive, setAdaptive] = useState(false);
  const [fading, setFading] = useState(true);
  const [subjects, setSubjects] = useState<readonly GlossSubject[]>(["terms"]);
  const [mode, setMode] = useState<"paraphrase" | "translation">("translation");
  const [target, setTarget] = useState<string>(t.language);
  const [wording, setWording] = useState("");
  const [scope, setScope] = useState<"chapter" | "document">("chapter");
  const [busy, setBusy] = useState(false);
  const offline = useOffline();
  const [error, setError] = useState<string>();
  const parameters = ((): RuleParameters | undefined => {
    switch (kind) {
      case "codeTranslation":
        return language === undefined ? undefined : { kind, language };
      case "substitution":
        return { kind };
      case "gloss":
        return subjects.length === 0
          ? undefined
          : {
              kind,
              subjects: [...subjects],
              language: t.language,
              ...(!fading && { fading: false }),
            };
      case "alongside":
        return mode === "paraphrase"
          ? { kind, mode, ...(adaptive && { adaptive }) }
          : { kind, mode, language: target, ...(adaptive && { adaptive }) };
      case undefined:
        return undefined;
    }
  })();
  const translationTargets = TRANSLATION_LANGUAGES.includes(t.language)
    ? TRANSLATION_LANGUAGES
    : [t.language, ...TRANSLATION_LANGUAGES];
  return (
    <form
      className="rule-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (offline || parameters === undefined) return;
        setBusy(true);
        setError(undefined);
        onSubmit(parameters, wording.trim(), scope).then(
          () => {
            setBusy(false);
          },
          (failure: unknown) => {
            setBusy(false);
            setError(describeRuleError(t, failure));
          },
        );
      }}
    >
      <fieldset className="grid gap-1.5">
        <legend className="mb-1 text-xs font-semibold text-ink2">{t("rules.kind")}</legend>
        {useSelectControls && (
          <PreferenceSelect
            ariaLabel={t("rules.kind")}
            fullWidth={compact}
            value={kind}
            disabled={busy}
            options={kinds.map((value) => ({ value, label: t(`rules.kind.${value}`) }))}
            onValueChange={setKind}
          />
        )}
        {kinds
          .filter((option) => !useSelectControls || option === kind)
          .map((option) => (
            <div key={option} className="grid gap-1.5">
              {!useSelectControls && (
                <label className="rule-option">
                  <input
                    type="radio"
                    name={`${id}-kind`}
                    checked={kind === option}
                    disabled={busy}
                    onChange={() => {
                      setKind(option);
                    }}
                  />
                  {t(`rules.kind.${option}`)}
                </label>
              )}
              {kind === option && option === "codeTranslation" && (
                <div className="rule-parameter">
                  <label htmlFor={`${id}-language`}>{t("rules.parameter.codeLanguage")}</label>
                  {useSelectControls ? (
                    <PreferenceSelect
                      id={`${id}-language`}
                      ariaLabel={t("rules.parameter.codeLanguage")}
                      fullWidth
                      value={language}
                      disabled={busy}
                      options={options.codeTranslation.map((key) => ({
                        value: key,
                        label: CODE_LANGUAGES[key].name,
                      }))}
                      onValueChange={setLanguage}
                    />
                  ) : (
                    <select
                      id={`${id}-language`}
                      className={fieldClass}
                      value={language}
                      disabled={busy}
                      onChange={(event) => {
                        setLanguage(event.target.value as CodeLanguage);
                      }}
                    >
                      {options.codeTranslation.map((key) => (
                        <option key={key} value={key}>
                          {CODE_LANGUAGES[key].name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}
              {kind === option && option === "gloss" && (
                <fieldset className="rule-parameter">
                  <legend className="sr-only">{t("rules.parameter.subjects")}</legend>
                  {GLOSS_SUBJECTS.map((subject) => (
                    <label key={subject} className="rule-option">
                      <input
                        type="checkbox"
                        checked={subjects.includes(subject)}
                        disabled={busy}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setSubjects((current) =>
                            checked
                              ? GLOSS_SUBJECTS.filter(
                                  (entry) => entry === subject || current.includes(entry),
                                )
                              : current.filter((entry) => entry !== subject),
                          );
                        }}
                      />
                      {t(`rules.subjectOption.${subject}`)}
                    </label>
                  ))}
                  <label className="rule-option">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={fading}
                      onChange={(event) => {
                        setFading(event.target.checked);
                      }}
                    />
                    {t("rules.fade")}
                  </label>
                </fieldset>
              )}
              {kind === option && option === "alongside" && (
                <fieldset className="rule-parameter">
                  <legend className={useSelectControls ? "mb-1" : "sr-only"}>
                    {t("rules.parameter.alongside")}
                  </legend>
                  {useSelectControls ? (
                    <PreferenceSelect
                      ariaLabel={t("rules.parameter.alongside")}
                      fullWidth={compact}
                      value={mode}
                      disabled={busy}
                      options={(["translation", "paraphrase"] as const).map((value) => ({
                        value,
                        label: t(`rules.mode.${value}`),
                      }))}
                      onValueChange={setMode}
                    />
                  ) : (
                    (["translation", "paraphrase"] as const).map((value) => (
                      <label key={value} className="rule-option">
                        <input
                          type="radio"
                          name={`${id}-mode`}
                          checked={mode === value}
                          disabled={busy}
                          onChange={() => {
                            setMode(value);
                          }}
                        />
                        {t(`rules.mode.${value}`)}
                      </label>
                    ))
                  )}
                  {mode === "translation" && (
                    <div className="grid gap-1">
                      <label htmlFor={`${id}-target`}>
                        {t("rules.parameter.translationLanguage")}
                      </label>
                      {useSelectControls ? (
                        <PreferenceSelect
                          id={`${id}-target`}
                          ariaLabel={t("rules.parameter.translationLanguage")}
                          fullWidth
                          value={target}
                          disabled={busy}
                          options={translationTargets.map((tag) => ({
                            value: tag,
                            label: languageDisplayName(tag, t.language),
                          }))}
                          onValueChange={setTarget}
                        />
                      ) : (
                        <select
                          id={`${id}-target`}
                          className={fieldClass}
                          value={target}
                          disabled={busy}
                          onChange={(event) => {
                            setTarget(event.target.value);
                          }}
                        >
                          {translationTargets.map((tag) => (
                            <option key={tag} value={tag}>
                              {languageDisplayName(tag, t.language)}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  )}
                  <label className="rule-option">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={adaptive}
                      onChange={(event) => {
                        setAdaptive(event.target.checked);
                      }}
                    />
                    {t("rules.adapt")}
                  </label>
                </fieldset>
              )}
            </div>
          ))}
      </fieldset>
      {scopeChoice === true && (
        <fieldset className="grid gap-1.5">
          <legend className="mb-1 text-xs font-semibold text-ink2">{t("rules.scope")}</legend>
          {useSelectControls ? (
            <PreferenceSelect
              ariaLabel={t("rules.scope")}
              fullWidth={compact}
              value={scope}
              disabled={busy}
              options={(["chapter", "document"] as const).map((value) => ({
                value,
                label: t(`rules.scope.${value}`),
              }))}
              onValueChange={setScope}
            />
          ) : (
            (["chapter", "document"] as const).map((value) => (
              <label key={value} className="rule-option">
                <input
                  type="radio"
                  name={`${id}-scope`}
                  checked={scope === value}
                  disabled={busy}
                  onChange={() => {
                    setScope(value);
                  }}
                />
                {t(`rules.scope.${value}`)}
              </label>
            ))
          )}
        </fieldset>
      )}
      <WordingField value={wording} onChange={setWording} disabled={busy} />
      {error !== undefined && (
        <p role="alert" className="m-0 rounded-md bg-warn-tint px-2.5 py-1.5 text-xs text-warn">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy || offline || parameters === undefined}>
          {submitLabel}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t("rules.cancel")}
        </Button>
      </div>
    </form>
  );
}

function WordingField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const t = useT();
  const id = useId();
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="text-xs font-semibold text-ink2">
        {t("rules.wording")}
      </label>
      {/*
        Wording often names identifiers, which autocorrection would change; in the macOS web view
        a pending writing suggestion also takes the first click after typing.
      */}
      <textarea
        id={id}
        className="rule-wording"
        maxLength={RULE_WORDING_LIMIT}
        disabled={disabled}
        autoCorrect="off"
        autoCapitalize="off"
        {...{ writingsuggestions: "false" }}
        value={value}
        aria-describedby={`${id}-hint`}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      <p id={`${id}-hint`} className="m-0 text-xs text-ink3">
        {t("rules.wordingHint")}
      </p>
    </div>
  );
}

/** The panel of Make a rule for the block of the selection. */
export function MakeRulePanel({
  options,
  onSubmit,
  onClose,
}: {
  options: KindOptions;
  onSubmit: (parameters: RuleParameters, wording: string) => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const compact = useCompactLayout();
  const body = (
    <div className="grid w-full gap-2.5">
      <strong className="px-0.5 text-[13.5px] font-semibold text-ink">{t("rules.make")}</strong>
      <div className="max-h-[min(64dvh,calc(100dvh-var(--safe-area-top)-var(--safe-area-bottom)-152px),500px)] overflow-y-auto overscroll-contain rounded-[13px] border border-line bg-paper p-3">
        <RuleForm
          options={options}
          submitLabel={t("rules.preview")}
          onSubmit={(parameters, wording) => onSubmit(parameters, wording)}
          onCancel={onClose}
        />
      </div>
    </div>
  );
  return (
    <div
      className={cn(
        "selection-actions rule-draft fixed z-45",
        compact
          ? "inset-x-2.5 bottom-2.5"
          : "margent-selection-pill bottom-6 left-1/2 -translate-x-1/2",
      )}
      role="dialog"
      aria-label={t("rules.make")}
    >
      {compact ? (
        <BottomSheetGlass radius={22} onDismiss={onClose} className="p-3.5 pt-2.5">
          {body}
        </BottomSheetGlass>
      ) : (
        <GlassSurface radius={20} className="block w-[min(456px,calc(100vw-28px))] p-3.5">
          {body}
        </GlassSurface>
      )}
    </div>
  );
}

/** Edits the wording of a rule. */
export function WordingDialog({
  rule,
  onClose,
  onSave,
}: {
  rule: Rule | undefined;
  onClose: () => void;
  onSave: (rule: Rule, wording: string) => Promise<void>;
}) {
  const t = useT();
  return (
    <Dialog
      open={rule !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent closeLabel={t("action.close")}>
        <DialogTitle>{t("rules.editWording")}</DialogTitle>
        {rule !== undefined && <WordingEditor key={rule.id} rule={rule} onSave={onSave} />}
      </DialogContent>
    </Dialog>
  );
}

function WordingEditor({
  rule,
  onSave,
}: {
  rule: Rule;
  onSave: (rule: Rule, wording: string) => Promise<void>;
}) {
  const t = useT();
  const [wording, setWording] = useState(rule.wording);
  const [busy, setBusy] = useState(false);
  const offline = useOffline();
  const [error, setError] = useState<string>();
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (offline) return;
        setBusy(true);
        setError(undefined);
        onSave(rule, wording.trim()).then(
          () => {
            setBusy(false);
          },
          (failure: unknown) => {
            setBusy(false);
            setError(describeRuleError(t, failure));
          },
        );
      }}
    >
      <DialogDescription>{ruleName(t, rule.parameters)}</DialogDescription>
      <WordingField value={wording} onChange={setWording} disabled={busy} />
      {error !== undefined && (
        <p role="alert" className="m-0 rounded-md bg-warn-tint px-2.5 py-1.5 text-xs text-warn">
          {error}
        </p>
      )}
      <Button type="submit" className="justify-self-start" disabled={busy || offline}>
        {t("rules.saveWording")}
      </Button>
    </form>
  );
}

export interface RuleListContentProps {
  readonly session: RuleSession;
  readonly versionId: string | undefined;
  readonly layer: PatchLayer;
  readonly composed: ComposedDocument | undefined;
  readonly chapterOf: ReadonlyMap<string, string>;
  readonly chapterId: string | undefined;
  readonly chapterTitle: (chapterId: string) => string;
  /** The kinds of rule that can modify a block of the document. */
  readonly documentOptions: KindOptions;
  /** The first block in view that the rule can modify, for restricting it to that block. */
  readonly blockInView: (rule: Rule) => string | undefined;
  readonly modelAvailable: boolean | undefined;
  readonly onEditWording: (rule: Rule) => void;
  readonly onRequestDelete: (rule: Rule) => void;
}

export interface RuleListProps extends Omit<RuleListContentProps, "onRequestDelete"> {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** Body content of the Rules tab, rendered inside the centered Folio workbench. */
export function RuleListBody(props: RuleListContentProps) {
  const t = useT();
  const { session, onRequestDelete } = props;
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string>();
  const rules = session.rules;
  const run = (action: Promise<unknown>): void => {
    setError(undefined);
    action.catch((failure: unknown) => {
      setError(describeRuleError(t, failure));
    });
  };
  const readiness = session.readiness;
  return (
    <div className="grid gap-3">
      {session.loadFailed && (
        <p role="alert" className="m-0 text-[13px] text-warn">
          {t("rules.loadFailed")}{" "}
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void session.load();
            }}
          >
            {t("rules.reload")}
          </Button>
        </p>
      )}
      {error !== undefined && (
        <p role="alert" className="m-0 rounded-[10px] bg-warn-tint px-3 py-2 text-xs text-warn">
          {error}
        </p>
      )}
      {rules?.length === 0 && !creating && (
        <p className="m-0 rounded-[12px] border border-line bg-paper px-4 py-6 text-center text-[13px] text-ink2">
          {t("rules.empty")}
        </p>
      )}
      {rules?.map((rule) => (
        <RuleEntry
          key={rule.id}
          rule={rule}
          list={props}
          run={run}
          onDelete={() => {
            onRequestDelete(rule);
          }}
        />
      ))}
      {creating ? (
        <section className="rule-entry" aria-label={t("rules.new")} data-author="agent">
          <h3>{t("rules.new")}</h3>
          <RuleForm
            options={props.documentOptions}
            scopeChoice
            submitLabel={t("rules.create")}
            onCancel={() => {
              setCreating(false);
            }}
            onSubmit={async (parameters, wording, scope) => {
              const versionId = props.versionId;
              const chapterId = props.chapterId;
              if (versionId === undefined || chapterId === undefined) return;
              const target: RuleScope =
                scope === "chapter" ? { kind: "chapter", chapterId } : { kind: "document" };
              await session.create({ versionId, parameters, wording, scope: target });
              setCreating(false);
            }}
          />
        </section>
      ) : (
        <Button
          variant="outline"
          className="justify-self-start rounded-full"
          disabled={props.versionId === undefined}
          onClick={() => {
            setCreating(true);
          }}
        >
          {t("rules.new")}
        </Button>
      )}
      {(readiness !== undefined || props.modelAvailable === false) && (
        <footer className="grid gap-1 border-t border-line pt-3 text-xs text-ink2">
          {readiness !== undefined && (
            <p className="m-0 tabular-nums" role="status">
              {t.plural("rules.readiness", readiness.total, { ready: readiness.ready })}
            </p>
          )}
          {props.modelAvailable === false && <p className="m-0 text-warn">{t("rules.noModel")}</p>}
        </footer>
      )}
    </div>
  );
}

/** The list of the document's rules, opened from the toolbar of the document view. */
export function RuleList(props: RuleListProps) {
  const t = useT();
  const { session, open, onOpenChange } = props;
  const [deleting, setDeleting] = useState<Rule>();
  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent closeLabel={t("action.close")} size="lg">
          <DialogTitle>{t("rules.title")}</DialogTitle>
          <DialogDescription>{t("rules.description")}</DialogDescription>
          <RuleListBody {...props} onRequestDelete={setDeleting} />
        </DialogContent>
      </Dialog>
      <DeleteRuleDialog
        rule={deleting}
        layer={props.layer}
        onClose={() => {
          setDeleting(undefined);
        }}
        onDelete={async (rule) => {
          await session.remove(rule.id);
          setDeleting(undefined);
        }}
      />
    </>
  );
}

function RuleEntry({
  rule,
  list,
  run,
  onDelete,
}: {
  rule: Rule;
  list: RuleListContentProps;
  run: (action: Promise<unknown>) => void;
  onDelete: () => void;
}) {
  const t = useT();
  const compact = useCompactLayout();
  const { session } = list;
  const title = ruleTitle(t, rule);
  const count =
    list.composed === undefined
      ? 0
      : modifiedBlocks(rule.id, list.layer, list.composed, list.chapterOf, list.chapterId).size;
  const failures = session.failures(rule.id);
  const inView = list.blockInView(rule);
  const scopeText = ((): string => {
    switch (rule.scope.kind) {
      case "block":
        return t("rules.scopeOf.block");
      case "passages":
        return t("rules.scopeOf.passages", { count: rule.scope.blockIds.length });
      case "chapter":
        return t("rules.scopeOf.chapter", { chapter: list.chapterTitle(rule.scope.chapterId) });
      case "document":
        return t("rules.scopeOf.document");
    }
  })();
  const scopes: {
    key: Exclude<RuleScope["kind"], "passages">;
    scope: RuleScope | undefined;
    current: boolean;
  }[] = [
    {
      key: "block",
      scope: inView === undefined ? undefined : { kind: "block", blockId: inView },
      current: rule.scope.kind === "block",
    },
    {
      key: "chapter",
      scope:
        list.chapterId === undefined ? undefined : { kind: "chapter", chapterId: list.chapterId },
      current: rule.scope.kind === "chapter" && rule.scope.chapterId === list.chapterId,
    },
    { key: "document", scope: { kind: "document" }, current: rule.scope.kind === "document" },
  ];
  return (
    <section className="rule-entry" aria-label={title} data-author="agent">
      <h3>{title}</h3>
      <p className="m-0 text-xs text-ink2">
        {scopeText}
        {rule.state === "paused" && <span className="rule-paused">{t("rules.paused")}</span>}
      </p>
      <p className="m-0 text-[13px] text-ink">{t.plural("rules.modified", count)}</p>
      {failures.length > 0 && (
        <div
          className="rule-failures"
          role="group"
          aria-label={t.plural("rules.failures", failures.length)}
        >
          <p className="m-0">{t.plural("rules.failures", failures.length)}</p>
          <ul>
            {failures.map((failure) => (
              <li key={failure.blockId}>
                {failure.retrying
                  ? t("rules.retrying")
                  : (failure.message ?? t("rules.failureWithoutMessage"))}
              </li>
            ))}
          </ul>
          <Button
            size="sm"
            variant="outline"
            className="justify-self-start"
            disabled={failures.every((failure) => failure.retrying)}
            onClick={() => {
              run(session.retry(rule.id));
            }}
          >
            {t("rules.retry")}
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            run(session.update(rule, { state: rule.state === "active" ? "paused" : "active" }));
          }}
        >
          {t(rule.state === "active" ? "rules.pause" : "rules.resume")}
        </Button>
        {shell.usesWindowsChrome || compact ? (
          <PreferenceSelect
            ariaLabel={t("rules.scope")}
            value={scopes.find((entry) => entry.current)?.key}
            placeholder={scopeText}
            options={scopes.map(({ key, scope }) => ({
              value: key,
              label: t(`rules.scope.${key}`),
              disabled: scope === undefined,
            }))}
            onValueChange={(key) => {
              const scope = scopes.find((entry) => entry.key === key)?.scope;
              if (scope !== undefined) run(session.update(rule, { scope }));
            }}
          />
        ) : (
          <div role="group" aria-label={t("rules.scope")} className="flex flex-wrap gap-1">
            {scopes.map(({ key, scope, current }) => (
              <Button
                key={key}
                size="sm"
                variant={current ? "default" : "outline"}
                aria-pressed={current}
                disabled={scope === undefined}
                onClick={() => {
                  if (!current && scope !== undefined) run(session.update(rule, { scope }));
                }}
              >
                {t(`rules.scope.${key}`)}
              </Button>
            ))}
          </div>
        )}
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            list.onEditWording(rule);
          }}
        >
          {t("rules.editWording")}
        </Button>
        <Button size="sm" variant="outline" onClick={onDelete}>
          {t("rules.delete")}
        </Button>
      </div>
    </section>
  );
}

export function DeleteRuleDialog({
  rule,
  layer,
  onClose,
  onDelete,
}: {
  rule: Rule | undefined;
  layer: PatchLayer;
  onClose: () => void;
  onDelete: (rule: Rule) => Promise<void>;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const offline = useOffline();
  const [error, setError] = useState<string>();
  const count = rule === undefined ? 0 : revertedBlocks(rule.id, layer).size;
  let body: ReactNode = null;
  if (rule !== undefined)
    body = (
      <>
        <DialogDescription>{t.plural("rules.confirmDeleteBody", count)}</DialogDescription>
        {error !== undefined && (
          <p role="alert" className="m-0 rounded-md bg-warn-tint px-2.5 py-1.5 text-xs text-warn">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button
            variant="destructive"
            disabled={busy || offline}
            onClick={() => {
              setBusy(true);
              setError(undefined);
              onDelete(rule).then(
                () => {
                  setBusy(false);
                },
                (failure: unknown) => {
                  setBusy(false);
                  setError(describeRuleError(t, failure));
                },
              );
            }}
          >
            {t("rules.delete")}
          </Button>
          <Button variant="outline" onClick={onClose}>
            {t("rules.cancel")}
          </Button>
        </div>
      </>
    );
  return (
    <Dialog
      open={rule !== undefined}
      onOpenChange={(open) => {
        if (!open) {
          setError(undefined);
          onClose();
        }
      }}
    >
      <DialogContent closeLabel={t("action.close")}>
        <DialogTitle>
          {rule === undefined
            ? ""
            : t("rules.confirmDelete", { name: ruleName(t, rule.parameters) })}
        </DialogTitle>
        {body}
      </DialogContent>
    </Dialog>
  );
}
