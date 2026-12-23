import type { ChecklistView, LayoutView, QuizView, Panel, StudyReference } from "@margent/document";
import { useMemo, type ReactNode } from "react";
import { Equation } from "./Equation.js";
import { CheckIcon, ChevronDownIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { readMarkdown, render } from "../markdown.js";
import { ViewHeader } from "./Controls.js";
import { useControls, type ViewProps } from "./session.js";

function Text({
  text,
  references,
  links,
}: {
  text: string;
  references: readonly StudyReference[] | undefined;
  links: boolean;
}) {
  const tree = useMemo(() => readMarkdown(text), [text]);
  const targets = useMemo(() => new Map(references?.map((ref) => [ref.at, ref])), [references]);
  return (
    <div className="view-text">
      {render(tree, (node) => {
        const at = node.position?.start.offset;
        const ref = at === undefined ? undefined : targets.get(at);
        return links ? ref : { quote: ref?.quote };
      })}
    </div>
  );
}

export function Quiz(props: ViewProps<QuizView>) {
  const {
    view,
    session: { t },
  } = props;
  const [state, update] = useControls(props);
  const chosen = state.choice;
  return (
    <>
      <ViewHeader title={view.title} />
      <div className="view-choices">
        {view.choices.map((text, i) => (
          <button
            type="button"
            key={i}
            aria-pressed={chosen === i}
            data-result={
              chosen == null
                ? undefined
                : i === view.answer
                  ? "correct"
                  : i === chosen
                    ? "incorrect"
                    : undefined
            }
            onClick={() => {
              update({ choice: i });
            }}
          >
            <span className="view-index">
              {chosen != null && i === view.answer ? (
                <CheckIcon size={16} aria-hidden />
              ) : chosen === i ? (
                <XIcon size={16} aria-hidden />
              ) : (
                i + 1
              )}
            </span>
            <span>{text}</span>
            {chosen != null && i === view.answer && (
              <span className="view-correct">{t("view.correctChoice")}</span>
            )}
          </button>
        ))}
      </div>
      {chosen != null && (
        <div
          className="view-feedback"
          role="status"
          data-result={chosen === view.answer ? "correct" : "incorrect"}
        >
          <strong>{t(chosen === view.answer ? "view.correct" : "view.incorrect")}</strong>
          <Text text={view.explanation} references={view.references} links={props.links} />
          <button
            className="view-quiet"
            type="button"
            onClick={() => {
              update({ choice: null });
            }}
          >
            <RotateCcwIcon size={14} aria-hidden />
            {t("view.tryAgain")}
          </button>
        </div>
      )}
    </>
  );
}

export function Checklist(props: ViewProps<ChecklistView>) {
  const {
    view,
    session: { t },
  } = props;
  const [state, update] = useControls(props);
  const checked = state.checked ?? [];
  return (
    <>
      <ViewHeader title={view.title}>
        <span role="status">
          {t("view.completed", { done: checked.length, total: view.items.length })}
        </span>
        <button
          type="button"
          className="view-quiet"
          disabled={!checked.length}
          onClick={() => {
            update({ checked: [] });
          }}
        >
          <RotateCcwIcon size={14} aria-hidden />
          {t("view.reset")}
        </button>
      </ViewHeader>
      <div className="view-checklist">
        {view.items.map((text, i) => (
          <label key={i}>
            <input
              type="checkbox"
              checked={checked.includes(i)}
              onChange={(e) => {
                update({
                  checked: e.currentTarget.checked
                    ? [...checked, i]
                    : checked.filter((n) => n !== i),
                });
              }}
            />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </>
  );
}

export function Layout(
  props: ViewProps<LayoutView> & { child: (panel: Panel, index: number) => ReactNode },
) {
  const {
    view,
    session: { t },
    child,
  } = props;
  const [state, update] = useControls(props);
  const current = state.panel ?? 0;
  const expanded = state.expanded ?? [];
  const { type, panels } = view;
  const steps = type === "steps";
  return (
    <>
      <ViewHeader title={view.title} />
      {type === "tabs" && (
        <div className="view-toolbar">
          <div className="view-switch" role="group" aria-label={view.title}>
            {panels.map((panel, i) => (
              <button
                key={i}
                type="button"
                aria-pressed={i === current}
                onClick={() => {
                  update({ panel: i });
                }}
              >
                {panel.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {steps && (
        <div className="view-progress">
          <span>{t("view.step", { current: current + 1, total: panels.length })}</span>
          <progress max={panels.length} value={current + 1} aria-label={view.title} />
        </div>
      )}
      <div
        className={type === "columns" ? "view-columns" : "view-stack"}
        aria-live={steps ? "polite" : undefined}
      >
        {panels.map((panel, i) => {
          if ((steps || type === "tabs") && i !== current) return null;
          const open = expanded.includes(i);
          return (
            <div key={i} className="view-panel">
              {type === "disclosure" ? (
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => {
                    update({ expanded: open ? expanded.filter((n) => n !== i) : [...expanded, i] });
                  }}
                >
                  <span>{panel.label}</span>
                  <ChevronDownIcon size={16} aria-hidden />
                </button>
              ) : (
                type !== "tabs" && <strong>{panel.label}</strong>
              )}
              {(type !== "disclosure" || open) && (
                <>
                  {panel.text && (
                    <Text text={panel.text} references={panel.references} links={props.links} />
                  )}
                  {panel.formula && <Equation formula={panel.formula} />}
                  {child(panel, i)}
                </>
              )}
            </div>
          );
        })}
      </div>
      {steps && (
        <div className="view-toolbar">
          <button
            type="button"
            disabled={current === 0}
            onClick={() => {
              update({ panel: current - 1 });
            }}
          >
            {t("view.previous")}
          </button>
          {current === panels.length - 1 ? (
            <button
              type="button"
              onClick={() => {
                update({ panel: 0 });
              }}
            >
              {t("view.firstStep")}
            </button>
          ) : (
            <button
              type="button"
              className="view-primary"
              onClick={() => {
                update({ panel: current + 1 });
              }}
            >
              {t("view.next")}
            </button>
          )}
        </div>
      )}
    </>
  );
}
