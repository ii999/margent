import type { Anchor } from "@margent/document";
import type { Action, ConversationSeed } from "@margent/protocol";
import {
  HighlighterIcon,
  MessageSquarePlusIcon,
  SlidersHorizontalIcon,
  StickyNoteIcon,
  XIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../components/ui/button.js";
import { GlassPill, GlassSurface } from "../components/ui/glass.js";
import { useT } from "../i18n/i18n.js";
import { shell } from "../shell.js";
import { SelectionActions, type AgentSelection } from "./AgentControls.js";
import { Composer } from "./Conversations.js";

export interface AnchorBox {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export function currentSelectionBox(): AnchorBox | undefined {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0) return undefined;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return undefined;
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
}

function clampPosition(
  element: HTMLElement,
  anchor: AnchorBox | undefined,
): { readonly left: number; readonly top: number } {
  const width = element.offsetWidth;
  const height = element.offsetHeight;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const margin = 12;
  const topClearance = shell.usesWindowsChrome ? margin : 64;
  if (anchor === undefined) {
    return {
      left: Math.max(margin, Math.round((viewportWidth - width) / 2)),
      top: Math.max(topClearance, viewportHeight - height - 24),
    };
  }
  const centerX = (anchor.left + anchor.right) / 2;
  const left = Math.max(margin, Math.min(centerX - width / 2, viewportWidth - width - margin));
  const above = anchor.top - height - 10;
  const below = anchor.bottom + 10;
  const preferred =
    above >= topClearance ? above : below + height + margin <= viewportHeight ? below : above;
  const top = Math.max(topClearance, Math.min(preferred, viewportHeight - height - margin));
  return { left: Math.round(left), top: Math.round(top) };
}

/**
 * Selection-anchored Liquid Glass capsule positioned above (or below) the selected passage.
 * Supports three modes:
 * 1. Re-anchor mode (`reanchoring`): offers only "Anchor here".
 * 2. Selection mode: Reader actions (Highlight, Add a note) | Agent actions (default, further,
 *    Ask, Make a rule).
 * 3. In-place Ask composer (`draft`): morphs smoothly at the same anchor coordinates.
 */
export function SelectionPill({
  readOnly,
  reanchoring,
  selection,
  anchorBox,
  draft,
  hasRuleOption,
  firstSelectionAction,
  onAnchorHere,
  onHighlight,
  onAddNote,
  onAgentAction,
  onOpenAsk,
  onOpenRule,
  onSendAsk,
  onCloseAsk,
  onClearSelection,
}: {
  readonly readOnly: boolean;
  readonly reanchoring: boolean;
  readonly selection: AgentSelection | undefined;
  readonly anchorBox: AnchorBox | undefined;
  readonly draft: { readonly anchor: Anchor; readonly seed?: ConversationSeed } | undefined;
  readonly hasRuleOption: boolean;
  readonly firstSelectionAction: ReactNode;
  readonly onAnchorHere: (anchor: Anchor) => void;
  readonly onHighlight: (anchor: Anchor) => void;
  readonly onAddNote: (anchor: Anchor) => void;
  readonly onAgentAction: (action: Action, language?: string) => void;
  readonly onOpenAsk: (anchor: Anchor) => void;
  readonly onOpenRule: (blockId: string) => void;
  readonly onSendAsk: (message: string) => Promise<void>;
  readonly onCloseAsk: () => void;
  readonly onClearSelection: () => void;
}) {
  const t = useT();
  const overlayRef = useRef<HTMLDivElement>(null);
  const lastBoxRef = useRef<AnchorBox | undefined>(undefined);
  if (anchorBox !== undefined) lastBoxRef.current = anchorBox;
  const activeBox = anchorBox ?? lastBoxRef.current;

  const showAsk = draft !== undefined;
  const showReanchor = !showAsk && reanchoring && selection !== undefined;
  const showSelection =
    !showAsk &&
    !reanchoring &&
    !readOnly &&
    (selection !== undefined || Boolean(firstSelectionAction));
  const visible = showAsk || showReanchor || showSelection;

  const [coords, setCoords] = useState<
    { readonly left: number; readonly top: number } | undefined
  >();

  useLayoutEffect(() => {
    if (!visible) {
      lastBoxRef.current = undefined;
      setCoords(undefined);
      return;
    }
    const element = overlayRef.current;
    if (element === null) return;
    const place = (): void => {
      const box = showAsk ? activeBox : (currentSelectionBox() ?? activeBox);
      setCoords(clampPosition(element, box));
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [visible, showAsk, activeBox, selection?.anchor.blockId, selection?.text, hasRuleOption]);

  if (!visible) return null;

  const style =
    coords === undefined
      ? { left: "50%", top: "auto", bottom: "24px", transform: "translateX(-50%)" }
      : { left: `${String(coords.left)}px`, top: `${String(coords.top)}px` };

  if (showAsk) {
    return (
      <div
        ref={overlayRef}
        key={JSON.stringify(draft)}
        className="selection-actions chat-question fixed z-45 w-[min(448px,calc(100vw-24px))]"
        style={style}
      >
        <GlassSurface radius={20} className="block w-full p-3">
          <div className="flex w-full items-start gap-2">
            <div className="min-w-0 flex-1">
              <Composer
                focus
                closesOnSend
                label={t(draft.seed ? "chat.follow" : "chat.ask")}
                placeholder={t(draft.seed ? "chat.followPlaceholder" : "chat.askPlaceholder")}
                send={onSendAsk}
              />
            </div>
            <Button
              size="icon"
              variant="ghost"
              className="mt-0.5 size-7 rounded-full text-ink2"
              aria-label={t("action.close")}
              title={t("action.close")}
              onClick={onCloseAsk}
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>
        </GlassSurface>
      </div>
    );
  }

  if (showReanchor) {
    return (
      <div
        ref={overlayRef}
        className="selection-actions fixed z-40"
        role="toolbar"
        aria-label={t("patch.selection")}
        style={style}
        onPointerDown={(event) => {
          event.preventDefault();
        }}
      >
        <GlassPill className="p-1.5">
          <Button
            variant="prominent"
            size="sm"
            className="h-8 rounded-full px-3.5"
            onClick={() => {
              onAnchorHere(selection.anchor);
            }}
          >
            {t("patch.anchorHere")}
          </Button>
        </GlassPill>
      </div>
    );
  }

  return (
    <div
      ref={overlayRef}
      className="selection-actions fixed z-40 max-w-[calc(100vw-24px)]"
      role="toolbar"
      aria-label={t("patch.selection")}
      style={style}
      onBlur={(event) => {
        if (
          !event.currentTarget.contains(event.relatedTarget) &&
          !event.relatedTarget?.closest(".explanation-card") &&
          window.getSelection()?.isCollapsed
        ) {
          onClearSelection();
        }
      }}
      onPointerDown={(event) => {
        event.preventDefault();
      }}
    >
      <GlassPill className="flex-wrap gap-1 p-1.5">
        {firstSelectionAction}
        {selection !== undefined && (
          <>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 rounded-full px-2.5 text-[12.5px] font-medium text-ink hover:bg-reader-tint/70 hover:text-reader"
              onClick={() => {
                onHighlight(selection.anchor);
              }}
            >
              <HighlighterIcon className="size-3.5 text-reader" aria-hidden="true" />
              {t("patch.highlight")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 rounded-full px-2.5 text-[12.5px] font-medium text-ink hover:bg-reader-tint/70 hover:text-reader"
              onClick={() => {
                onAddNote(selection.anchor);
              }}
            >
              <StickyNoteIcon className="size-3.5 text-reader" aria-hidden="true" />
              {t("patch.addNote")}
            </Button>

            <span className="mx-0.5 h-4 w-px shrink-0 bg-line" aria-hidden="true" />

            <SelectionActions selection={selection} onAction={onAgentAction} />

            <Button
              variant="inset"
              size="sm"
              className="h-8 rounded-full px-2.5 text-[12.5px] font-medium text-ink"
              onClick={() => {
                onOpenAsk(selection.anchor);
              }}
            >
              <MessageSquarePlusIcon className="size-3.5 text-agent" aria-hidden="true" />
              {t("chat.ask")}
            </Button>

            {hasRuleOption && (
              <Button
                variant="inset"
                size="sm"
                className="h-8 rounded-full px-2.5 text-[12.5px] font-medium text-ink"
                onClick={() => {
                  onOpenRule(selection.anchor.blockId);
                }}
              >
                <SlidersHorizontalIcon className="size-3.5 text-agent" aria-hidden="true" />
                {t("rules.make")}
              </Button>
            )}
          </>
        )}
      </GlassPill>
    </div>
  );
}
