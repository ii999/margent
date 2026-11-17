/**
 * The agent's controls in the reader: the actions of the selection bar, the operations of this
 * window that are running, the popover of an answer, and the report of an operation that did not
 * complete.
 */

import type { Anchor } from "@interleaf/document";
import { SELECTION_ACTIONS, type Action, type SelectionKind } from "@interleaf/protocol";
import { ChevronDownIcon, SparklesIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.js";
import { useT, type Translator } from "../i18n/i18n.js";
import { shell } from "../shell.js";
import { renderChapter, type RenderContext } from "../surface/render.js";
import type { OperationTracker, PopoverState, Report } from "./operations.js";

/** The languages offered for the translation of code. */
const CODE_LANGUAGES = [
  "Python",
  "JavaScript",
  "TypeScript",
  "Rust",
  "Go",
  "Java",
  "C++",
  "Swift",
  "Kotlin",
  "C#",
];

export interface AgentSelection {
  readonly anchor: Anchor;
  readonly text: string;
  readonly kind: SelectionKind;
}

export function actionLabel(t: Translator, action: Action): string {
  return t(`agent.action.${action}`);
}

/** The default action and the further actions for the selected text. */
export function SelectionActions({
  selection,
  onAction,
}: {
  selection: AgentSelection;
  onAction: (action: Action, language?: string) => void;
}) {
  const t = useT();
  const actions = SELECTION_ACTIONS[selection.kind];
  const button = (action: Action, primary: boolean) =>
    action === "translation" ? (
      <DropdownMenu key={action}>
        <DropdownMenuTrigger asChild>
          <Button variant={primary ? "default" : "outline"}>
            {actionLabel(t, action)}
            <ChevronDownIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" aria-label={t("agent.translateInto")}>
          {CODE_LANGUAGES.map((language) => (
            <DropdownMenuItem
              key={language}
              onSelect={() => {
                onAction(action, language);
              }}
            >
              {language}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : (
      <Button
        key={action}
        variant={primary ? "default" : "outline"}
        onClick={() => {
          onAction(action);
        }}
      >
        {primary && <SparklesIcon />}
        {actionLabel(t, action)}
      </Button>
    );
  return (
    <>
      {button(actions.default, true)}
      {actions.further.map((action) => button(action, false))}
    </>
  );
}

/** The operations of this window that are running, each with its control to cancel it. */
export function RunningOperations({ tracker }: { tracker: OperationTracker }) {
  const t = useT();
  const mine = tracker.running.filter((operation) => operation.mine);
  if (mine.length === 0) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-agent-line bg-agent-tint px-4 py-1.5 text-[13px] text-agent shadow-md"
    >
      {mine.map((operation) => (
        <span key={operation.id} className="inline-flex items-center gap-2">
          {t("agent.running", { action: actionLabel(t, operation.action) })}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              void tracker.cancel(operation.id);
            }}
          >
            {t("agent.cancel")}
          </Button>
        </span>
      ))}
    </div>
  );
}

/** What happened to an operation that did not complete, and what the reader can do. */
export function OperationReport({ report, onDismiss }: { report: Report; onDismiss: () => void }) {
  const t = useT();
  const action = actionLabel(t, report.action);
  const text =
    report.kind === "provider"
      ? report.message === undefined
        ? t("agent.report.providerWithoutMessage", { action })
        : t("agent.report.provider", { action, message: report.message })
      : t(`agent.report.${report.kind}`, { action });
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-warn-tint px-4 py-2 text-[13px] text-warn shadow-md"
    >
      <span className="min-w-0 flex-1">{text}</span>
      {report.kind === "noCredential" && shell.canOpenCredentials && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            shell.openCredentials();
          }}
        >
          {t("agent.addCredential")}
        </Button>
      )}
      <Button variant="ghost" size="sm" onClick={onDismiss}>
        {t("action.dismiss")}
      </Button>
    </div>
  );
}

/**
 * The popover of an answer: the text as it streams, then the answer with the controls to keep it
 * or dismiss it. A dismissed popover leaves nothing.
 */
export function AnswerPopover({
  popover,
  context,
  onPin,
  onDismiss,
}: {
  popover: PopoverState;
  context: RenderContext;
  onPin: () => void;
  onDismiss: () => void;
}) {
  const t = useT();
  const content = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | undefined>();
  useLayoutEffect(() => {
    const element = content.current;
    if (element === null || popover.body === undefined) return;
    const rendered = renderChapter(
      { id: "", title: "", blocks: [...popover.body] },
      context,
    ).element;
    rendered.className = "patch-content";
    for (const node of rendered.querySelectorAll("[data-leaf], [data-block]")) {
      node.removeAttribute("data-leaf");
      node.removeAttribute("data-block");
    }
    element.replaceChildren(rendered);
  }, [popover.body, context]);
  useLayoutEffect(() => {
    const element = card.current;
    if (element === null) return;
    const rect = popover.rect;
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const left = Math.max(
      12,
      Math.min(rect?.left ?? window.innerWidth, window.innerWidth - width - 12),
    );
    const below = (rect?.bottom ?? 0) + 8;
    const above = (rect?.top ?? window.innerHeight) - height - 8;
    const preferred = below + height + 12 <= window.innerHeight ? below : above;
    // The card stays within the window, even when the selection has scrolled out of view.
    const top = Math.max(12, Math.min(preferred, window.innerHeight - height - 12));
    setPosition({ left, top });
  }, [popover.rect, popover.text, popover.body]);
  return (
    <div
      ref={card}
      role="dialog"
      aria-label={actionLabel(t, popover.action)}
      className="patch-popover answer-popover"
      data-author="agent"
      style={position ?? { visibility: "hidden" }}
    >
      <strong>
        {t("patch.author.agent")} · {actionLabel(t, popover.action)}
      </strong>
      {popover.body === undefined ? (
        <p className="streaming-text" aria-live="polite">
          {popover.text === "" ? t("agent.waiting") : popover.text}
        </p>
      ) : (
        <div ref={content} />
      )}
      <div className="flex gap-2">
        <Button size="sm" disabled={popover.body === undefined} onClick={onPin}>
          {t("patch.pin")}
        </Button>
        <Button size="sm" variant="outline" onClick={onDismiss}>
          {popover.body === undefined ? t("agent.cancel") : t("action.dismiss")}
        </Button>
      </div>
    </div>
  );
}

/** Where the reader's selection is on screen, for placing the popover of its answer. */
export function selectionRect(): PopoverState["rect"] {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0) return undefined;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  return { left: rect.left, top: rect.top, bottom: rect.bottom };
}
