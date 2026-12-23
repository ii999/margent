import type { ScriptView } from "@margent/document";
import { useEffect, useRef, useState } from "react";
import { CodeXmlIcon, PlayIcon, ShieldCheckIcon, SquareIcon, RotateCcwIcon } from "lucide-react";
import { ViewHeader } from "./Controls.js";
import { ExperimentOutput } from "./ExperimentOutput.js";
import { ParameterSliders } from "./Plot.js";
import type { ExecutionResult, Experiment } from "./reading-sandbox.js";
import { useControls, type ViewProps } from "./session.js";

/** Create one disposable worker per explicit run. The wall clock also covers VM startup. */
function execute(input: Experiment, finish: (result: ExecutionResult) => void): () => void {
  const worker = new Worker(new URL("./reading-sandbox.ts", import.meta.url), { type: "module" });
  const dispose = () => {
    worker.onmessage = null;
    worker.onerror = null;
    window.clearTimeout(timer);
    worker.terminate();
  };
  const done = (result: ExecutionResult) => {
    dispose();
    finish(result);
  };
  const timer = window.setTimeout(() => {
    done({ kind: "limit", text: "" });
  }, 5000);
  worker.onmessage = (event: MessageEvent<ExecutionResult>) => {
    done(event.data);
  };
  worker.onerror = () => {
    done({ kind: "unavailable", text: "" });
  };
  worker.postMessage(input);
  return dispose;
}

export function RunCode(props: ViewProps<ScriptView>) {
  const {
    view,
    links,
    session: { t },
  } = props;
  const [state, update] = useControls(props);
  const [running, setRunning] = useState(false);
  const stop = useRef<(() => void) | undefined>(undefined);
  useEffect(
    () => () => {
      if (stop.current) {
        stop.current();
        stop.current = undefined;
        update({ output: { kind: "stopped", text: "" } });
      }
    },
    [update],
  );
  const code = state.code ?? view.code;
  const values = state.values ?? view.parameters.map((p) => p.value);
  const output = state.output;
  const canFold = view.parameters.length > 0;
  const showEditor = !canFold || state.editorOpen;
  const previous = output?.inputs?.some((value, i) => value !== values[i]);

  function run() {
    if (stop.current) {
      stop.current();
      stop.current = undefined;
      setRunning(false);
      update({ output: { kind: "stopped", text: "" } });
      return;
    }
    if (new TextEncoder().encode(code).length > 1024 * 1024) {
      update({ output: { kind: "size", text: "" } });
      return;
    }
    const parameters: Record<string, number> = {};
    for (const [i, p] of view.parameters.entries()) parameters[p.name] = values[i] ?? p.value;
    setRunning(true);
    update({ output: null });
    try {
      stop.current = execute({ code, parameters }, (result) => {
        stop.current = undefined;
        setRunning(false);
        update({ output: result.kind === "success" ? { ...result, inputs: values } : result });
      });
    } catch {
      setRunning(false);
      update({ output: { kind: "unavailable", text: "" } });
    }
  }
  return (
    <>
      <ViewHeader title={view.title}>
        {links && view.blockId && (
          <a
            className="view-source"
            href={`#${view.blockId}`}
            data-target={view.blockId}
            data-location=""
          >
            {t("view.sourceCode")}
          </a>
        )}
        {canFold && (
          <button
            type="button"
            className="view-quiet"
            aria-expanded={Boolean(showEditor)}
            onClick={() => {
              update({ editorOpen: !showEditor });
            }}
          >
            <CodeXmlIcon size={16} aria-hidden />
            {t(showEditor ? "view.hideCode" : "view.showCode")}
          </button>
        )}
      </ViewHeader>
      {showEditor && (
        <textarea
          className="view-editor"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-label={t("view.example")}
          readOnly={running}
          rows={Math.max(3, code.split("\n", 16).length)}
          value={code}
          onChange={(event) => {
            update({ code: event.currentTarget.value, output: null });
          }}
        />
      )}
      <fieldset disabled={running}>
        <ParameterSliders
          parameters={view.parameters}
          values={values}
          t={t}
          onChange={(next) => {
            update({ values: next, output: output?.kind === "success" ? output : null });
          }}
        />
      </fieldset>
      <div className="view-toolbar view-run">
        <button
          type="button"
          className="view-primary"
          disabled={!running && !code.trim()}
          onClick={run}
        >
          {running ? <SquareIcon size={14} aria-hidden /> : <PlayIcon size={14} aria-hidden />}
          {t(running ? "view.stop" : "view.run")}
        </button>
        {code !== view.code && (
          <button
            type="button"
            className="view-quiet"
            disabled={running}
            onClick={() => {
              update({ code: view.code, output: null });
            }}
          >
            <RotateCcwIcon size={14} aria-hidden />
            {t("view.restore")}
          </button>
        )}
        <div className="view-note">
          <ShieldCheckIcon size={15} aria-hidden />
          {t("view.scope")}
        </div>
      </div>
      {(running || output) && (
        <div className="view-output" role="status" data-result={output?.kind}>
          {running
            ? t("view.running")
            : output && (
                <>
                  <strong>
                    {previous
                      ? t("view.previousRun")
                      : output.kind === "success"
                        ? t(output.text ? "view.output" : "view.noOutput")
                        : t(`view.execution.${output.kind}`)}
                  </strong>
                  {output.text &&
                    (output.kind === "success" ? (
                      <ExperimentOutput text={output.text} t={t} />
                    ) : (
                      <pre>{output.text}</pre>
                    ))}
                </>
              )}
        </div>
      )}
    </>
  );
}
