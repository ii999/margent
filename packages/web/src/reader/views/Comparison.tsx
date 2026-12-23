import type { ComparisonView, DiffView } from "@margent/document";
import { diffLines } from "diff";
import { useMemo } from "react";
import { ViewHeader, ViewSelect } from "./Controls.js";
import { useControls, type ViewProps } from "./session.js";

export function Comparison(props: ViewProps<ComparisonView>) {
  const {
    view,
    session: { t },
    links,
  } = props;
  const [state, update] = useControls(props);
  const mode = state.comparison ?? "together";
  return (
    <>
      <ViewHeader title={view.title}>
        <div className="view-switch">
          {(["together", "separate"] as const).map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={mode === item}
              onClick={() => {
                update({ comparison: item });
              }}
            >
              {t(`view.${item}`)}
            </button>
          ))}
        </div>
        {mode === "separate" && (
          <ViewSelect
            aria-label={t("view.separate")}
            value={state.panel ?? 0}
            onChange={(event) => {
              update({ panel: Number(event.currentTarget.value) });
            }}
          >
            {view.passages.map(({ label }, i) => (
              <option value={i} key={i}>
                {label}
              </option>
            ))}
          </ViewSelect>
        )}
      </ViewHeader>
      <div className={mode === "together" ? "view-columns" : "view-stack"}>
        {view.passages.map(({ label, blockId, text, offset, note }, i) => (
          <div
            className="view-passage"
            key={i}
            hidden={mode === "separate" && (state.panel ?? 0) !== i}
          >
            <strong>{label}</strong>
            <div className="view-quote" dir="auto">
              {text}
            </div>
            {links && (
              <a
                className="view-source"
                href={`#${blockId}`}
                data-target={blockId}
                data-location=""
                data-quote={text}
                data-offset={offset}
              >
                {t("view.source")}
              </a>
            )}
            {note && (
              <div className="view-note" dir="auto">
                {note}
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

export function Difference(props: ViewProps<DiffView>) {
  const {
    view,
    links,
    session: { t },
  } = props;
  const [state, update] = useControls(props);
  const mode = state.diff ?? "changes";
  const { original, revised, blockId, otherBlockId } = view;
  const changes = useMemo(
    () => diffLines(original, revised, { maxEditLength: 2000, timeout: 100 }),
    [original, revised],
  );
  const after = t(otherBlockId ? "view.second" : links ? "view.proposal" : "view.revised");
  return (
    <>
      <ViewHeader title={view.title}>
        <div className="view-switch">
          {(["changes", "original", "revised"] as const).map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={mode === item}
              onClick={() => {
                update({ diff: item });
              }}
            >
              {item === "revised" ? after : t(`view.${item}`)}
            </button>
          ))}
        </div>
      </ViewHeader>
      {mode !== "changes" ? (
        <pre className="view-code">
          <code>{view[mode]}</code>
        </pre>
      ) : original === revised ? (
        <div>{t("view.unchanged")}</div>
      ) : !changes ? (
        <div role="status">{t("view.largeDiff")}</div>
      ) : (
        <pre className="view-code" aria-label={t("view.changes")}>
          <code>
            {changes.map((change, i) => {
              const kind = change.added ? "added" : change.removed ? "removed" : "unchanged";
              const sign = change.added ? "+" : change.removed ? "−" : " ";
              return (
                <span key={i} className={`view-diff ${kind}`}>
                  {change.value
                    .replace(/\n$/u, "")
                    .split("\n")
                    .map((line, j) => (
                      <span key={j}>
                        <span className="view-sign">{sign}</span>
                        {line}
                        {"\n"}
                      </span>
                    ))}
                </span>
              );
            })}
          </code>
        </pre>
      )}
      {links && (
        <div className="view-toolbar">
          <a className="view-source" href={`#${blockId}`} data-target={blockId} data-location="">
            {t("view.sourceCode")}
          </a>
          {otherBlockId && (
            <a
              className="view-source"
              href={`#${otherBlockId}`}
              data-target={otherBlockId}
              data-location=""
            >
              {t("view.otherCode")}
            </a>
          )}
        </div>
      )}
    </>
  );
}
