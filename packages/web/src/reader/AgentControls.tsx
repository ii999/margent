/**
 * The agent's controls in the reader: the actions of the selection bar, the operations of this
 * window that are running, the popover of an answer, and the report of an operation that did not
 * complete.
 */

import type { Anchor, BlockedReason } from "@margent/document";
import { SELECTION_ACTIONS, type Action, type SelectionKind } from "@margent/protocol";
import { ChevronDownIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ServiceError } from "../api.js";
import { Button } from "../components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.js";
import { GlassPill } from "../components/ui/glass.js";
import { useT, type Translator } from "../i18n/i18n.js";
import { fixedContainingBounds } from "../lib/compact.js";
import { shell } from "../shell.js";
import {
  readBlockedChip,
  renderChapter,
  type BlockedChip,
  type RenderContext,
} from "../surface/render.js";
import type { OperationTracker, PopoverState, Report } from "./operations.js";

/** The languages offered for the translation of code. */
export const CODE_LANGUAGES = [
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

export function actionLabel(t: Translator, action: Action | "conversation"): string {
  if (action === "conversation") return t("patch.popover");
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
          <Button
            variant={primary ? "prominent" : "inset"}
            size="sm"
            className="group h-8 rounded-full px-2.5 text-[12.5px]"
          >
            {actionLabel(t, action)}
            <ChevronDownIcon className="size-3.5 transition-transform duration-150 group-data-[state=open]:rotate-180" />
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
        variant={primary ? "prominent" : "inset"}
        size="sm"
        className="h-8 rounded-full px-2.5 text-[12.5px]"
        onClick={() => {
          onAction(action);
        }}
      >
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
    <GlassPill className="pointer-events-auto px-3.5 py-1.5">
      <div
        role="status"
        className="flex flex-wrap items-center gap-3 text-[13px] font-medium text-agent"
      >
        {mine.map((operation) => (
          <span key={operation.id} className="inline-flex items-center gap-2">
            <span className="size-2 animate-pulse rounded-full bg-agent" aria-hidden="true" />
            {t("agent.running", { action: actionLabel(t, operation.action) })}
            <Button
              variant="ghost"
              size="sm"
              className="h-7 rounded-full px-2.5 text-[12px] text-ink2"
              onClick={() => {
                void tracker.cancel(operation.id);
              }}
            >
              {t("agent.cancel")}
            </Button>
          </span>
        ))}
      </div>
    </GlassPill>
  );
}

/** What happened to an operation that did not complete, and what the reader can do. */
export function OperationReport({
  report,
  onDismiss,
  onRetry,
}: {
  report: Report;
  onDismiss: () => void;
  onRetry: (() => void) | undefined;
}) {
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
      className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-[16px] border border-warn/30 bg-warn-tint px-4 py-2.5 text-[13px] text-warn shadow-[var(--shadow)]"
    >
      <span className="min-w-0 flex-1">{text}</span>
      {onRetry && (
        <Button variant="outline" size="sm" className="h-7 rounded-full" onClick={onRetry}>
          {t("agent.retry")}
        </Button>
      )}
      {report.kind === "noCredential" && shell.canOpenCredentials && (
        <Button
          variant="outline"
          size="sm"
          className="h-7 rounded-full"
          onClick={() => {
            shell.openCredentials();
          }}
        >
          {t("agent.checkCredentials")}
        </Button>
      )}
      <Button variant="ghost" size="sm" className="h-7 rounded-full" onClick={onDismiss}>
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
  onFollow,
  onDismiss,
  onBlocked,
  onLink,
}: {
  popover: PopoverState;
  context: RenderContext;
  onPin: () => void;
  onFollow: () => void;
  onDismiss: () => void;
  onBlocked?: (blocked: BlockedChip, operationId: string) => void;
  onLink?: (link: HTMLAnchorElement) => void;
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
    setPosition(placeCard(element, popover.rect));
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
        <div
          ref={content}
          onClick={(event) => {
            if (!(event.target instanceof Element)) return;
            const blocked = readBlockedChip(event.target);
            if (blocked !== undefined) {
              event.preventDefault();
              onBlocked?.(blocked, popover.operationId);
              return;
            }
            const link = event.target.closest("a");
            if (link !== null) {
              event.preventDefault();
              onLink?.(link);
            }
          }}
        />
      )}
      <div className="flex gap-2">
        {popover.body !== undefined && (
          <Button size="sm" onClick={onFollow}>
            {t("chat.follow")}
          </Button>
        )}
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

/** A blocked outside link or image whose details card is open. */
export interface ActiveBlockedItem {
  readonly kind: "link" | "image";
  readonly itemId: string;
  readonly address: string;
  readonly reason: BlockedReason;
  readonly target:
    | { readonly kind: "conversation"; readonly conversationId: string; readonly messageId: string }
    | { readonly kind: "patch"; readonly patchId: string }
    | { readonly kind: "popover"; readonly operationId: string };
  readonly rect: { readonly left: number; readonly top: number; readonly bottom: number };
}

export function describeAllowError(t: Translator, error: unknown): string {
  const code = error instanceof ServiceError ? error.code : undefined;
  switch (code) {
    case "notFound":
      return t("gate.error.notFound");
    case "versionMismatch":
      return t("gate.error.versionMismatch");
    case "rejected":
      return t("gate.error.rejected");
    case "fetchFailed": {
      const reason = error instanceof ServiceError ? error.reason : undefined;
      return reason !== undefined && reason !== ""
        ? t("gate.error.fetchFailed", { reason })
        : t("gate.error.fetchFailedWithoutReason");
    }
    default:
      return t("gate.error.unavailable");
  }
}

export function BlockedActionCard({
  item,
  readOnly = false,
  error,
  allowing,
  onAllow,
  onOpenSettings,
  onDismiss,
}: {
  item: ActiveBlockedItem;
  readOnly?: boolean;
  error: string | undefined;
  allowing: boolean;
  onAllow: () => void;
  onOpenSettings: () => void;
  onDismiss: () => void;
}) {
  const t = useT();
  const card = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | undefined>();
  useLayoutEffect(() => {
    const element = card.current;
    if (element === null) return;
    setPosition(placeCard(element, item.rect));
  }, [item, error]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [onDismiss]);

  const title = t(item.kind === "link" ? "gate.blockedLink" : "gate.blockedImage");
  return (
    <div
      ref={card}
      role="dialog"
      aria-label={title}
      className="patch-popover answer-popover"
      style={position ?? { visibility: "hidden" }}
    >
      <strong>{title}</strong>
      {item.reason.by === "policy" && (
        <p className="m-0 text-[13px] text-ink">
          {t("gate.reason.policy", {
            material: t(`gate.material.${item.reason.material}`),
            encoding: t(`gate.encoding.${item.reason.encoding}`),
          })}
        </p>
      )}
      {item.reason.by === "reviewer" && (
        <div className="grid gap-1.5">
          <p className="m-0 text-[13px] text-ink">{t("gate.reason.reviewer")}</p>
          <p className="m-0 rounded-md border border-line bg-chrome px-2.5 py-1.5 text-xs text-ink2">
            {item.reason.explanation}
          </p>
        </div>
      )}
      {item.reason.by === "reviewUnavailable" && (
        <p className="m-0 text-[13px] text-ink">{t("gate.reason.reviewUnavailable")}</p>
      )}
      <p className="m-0 break-all rounded-md border border-line bg-chrome px-2.5 py-1.5 font-mono text-xs text-ink">
        {item.address}
      </p>
      {error !== undefined && (
        <p role="alert" className="m-0 rounded-md bg-warn-tint px-2.5 py-1.5 text-xs text-warn">
          {error}
        </p>
      )}
      {!readOnly && (
        <a
          href="#settings-gate"
          className="text-xs underline"
          style={{ color: "var(--link)" }}
          onClick={(event) => {
            event.preventDefault();
            onOpenSettings();
          }}
        >
          {t(item.kind === "link" ? "gate.settingsLink.link" : "gate.settingsLink.image")}
        </a>
      )}
      <div className="flex flex-wrap gap-2">
        {!readOnly && (
          <Button size="sm" disabled={allowing} onClick={onAllow}>
            {t(item.kind === "link" ? "gate.allowLink" : "gate.allowImage")}
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={onDismiss}>
          {t("action.dismiss")}
        </Button>
      </div>
    </div>
  );
}

export function placeCard(
  element: HTMLElement,
  rect: PopoverState["rect"],
): { left: number; top: number } {
  const bounds = fixedContainingBounds(element);
  const width = element.offsetWidth;
  const height = element.offsetHeight;
  const margin = 12;
  const anchorLeft = rect === undefined ? bounds.width : rect.left - bounds.originLeft;
  const anchorTop = rect === undefined ? bounds.height : rect.top - bounds.originTop;
  const anchorBottom = rect === undefined ? 0 : rect.bottom - bounds.originTop;
  const maxLeft = Math.max(margin, bounds.width - width - margin);
  const left = Math.round(Math.max(margin, Math.min(anchorLeft, maxLeft)));
  const below = anchorBottom + 8;
  const above = anchorTop - height - 8;
  const preferred = below + height + margin <= bounds.height ? below : above;
  // The card stays within the usable container even when the selection has scrolled out of view.
  const maxTop = Math.max(margin, bounds.height - height - margin);
  const top = Math.round(Math.max(margin, Math.min(preferred, maxTop)));
  return { left, top };
}

/** Where the reader's selection is on screen, for placing the popover of its answer. */
export function selectionRect(): PopoverState["rect"] {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0) return undefined;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  return { left: rect.left, top: rect.top, bottom: rect.bottom };
}
