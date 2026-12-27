import type { Anchor } from "@margent/document";
import { SELECTION_ACTIONS, type Action, type ConversationSeed } from "@margent/protocol";
import {
  ChevronDownIcon,
  CopyIcon,
  HighlighterIcon,
  GraduationCapIcon,
  MessageSquarePlusIcon,
  MicIcon,
  MoreHorizontalIcon,
  SlidersHorizontalIcon,
  StickyNoteIcon,
  XIcon,
  WaypointsIcon,
  ListTreeIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.js";
import { GlassPill, GlassSurface } from "../components/ui/glass.js";
import { useOffline } from "../ConnectionNotice.js";
import { useT } from "../i18n/i18n.js";
import { fixedContainingBounds, useCompactLayout } from "../lib/compact.js";
import { shell } from "../shell.js";
import {
  actionLabel,
  CODE_LANGUAGES,
  SelectionActions,
  type AgentSelection,
} from "./AgentControls.js";
import { DetailMenu, DetailOptions, type PassageControl } from "./DetailMenu.js";
import { Composer } from "./Conversations.js";

export interface QuestionDraft {
  readonly anchor: Anchor;
  readonly seed?: ConversationSeed;
}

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
  const bounds = fixedContainingBounds(element);
  const width = element.offsetWidth;
  const height = element.offsetHeight;
  const margin = 10;
  const topClearance = shell.usesWindowsChrome || shell.usesIOSChrome ? margin : 58;
  const maxLeft = Math.max(margin, bounds.width - width - margin);
  const maxTop = Math.max(topClearance, bounds.height - height - margin);
  if (anchor === undefined) {
    return {
      left: Math.max(margin, Math.min(Math.round((bounds.width - width) / 2), maxLeft)),
      top: Math.max(topClearance, bounds.height - height - 20),
    };
  }
  const coarsePointer =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;
  const belowGap = coarsePointer ? 26 : 10;
  const localLeft = anchor.left - bounds.originLeft;
  const localRight = anchor.right - bounds.originLeft;
  const localTop = anchor.top - bounds.originTop;
  const localBottom = anchor.bottom - bounds.originTop;
  const centerX = (localLeft + localRight) / 2;
  const left = Math.max(margin, Math.min(centerX - width / 2, maxLeft));
  const above = localTop - height - 10;
  const below = localBottom + belowGap;
  const preferred =
    above >= topClearance ? above : below + height + margin <= bounds.height ? below : above;
  const top = Math.max(topClearance, Math.min(preferred, maxTop));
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
  detail,
  onAnchorHere,
  onHighlight,
  onAddNote,
  onAgentAction,
  onOpenAsk,
  onStudy,
  onAnalyze,
  voiceActive,
  onVoice,
  onOpenRule,
  onSendAsk,
  onCloseAsk,
  onClearSelection,
}: {
  readonly readOnly: boolean;
  readonly reanchoring: boolean;
  readonly selection: AgentSelection | undefined;
  readonly anchorBox: AnchorBox | undefined;
  readonly draft: QuestionDraft | undefined;
  readonly hasRuleOption: boolean;
  readonly firstSelectionAction: ReactNode;
  readonly detail: PassageControl | undefined;
  readonly onAnchorHere: (anchor: Anchor) => void;
  readonly onHighlight: (anchor: Anchor) => void;
  readonly onAddNote: (anchor: Anchor) => void;
  readonly onAgentAction: (action: Action, language?: string) => void;
  readonly onOpenAsk: (anchor: Anchor) => void;
  readonly onStudy: (anchor: Anchor) => void;
  readonly onAnalyze: (kind: "trace" | "argument", anchor: Anchor) => void;
  readonly voiceActive: boolean;
  readonly onVoice: (anchor: Anchor) => void;
  readonly onOpenRule: (blockId: string) => void;
  readonly onSendAsk: (message: string) => Promise<void>;
  readonly onCloseAsk: () => void;
  readonly onClearSelection: () => void;
}) {
  const t = useT();
  const offline = useOffline();
  const compact = useCompactLayout();
  const [moreOpen, setMoreOpen] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const lastBoxRef = useRef<AnchorBox | undefined>(undefined);
  if (anchorBox !== undefined) lastBoxRef.current = anchorBox;
  const activeBox = anchorBox ?? lastBoxRef.current;

  const showAsk = draft !== undefined;
  const showReanchor = !showAsk && !offline && reanchoring && selection !== undefined;
  const copyOnly = readOnly && offline && shell.usesAndroidChrome && selection !== undefined;
  const showSelection =
    !showAsk &&
    !reanchoring &&
    (!readOnly || copyOnly) &&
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
        className="selection-actions chat-question margent-selection-pill fixed z-45 w-[min(448px,calc(100%-20px))]"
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
                disabled={offline}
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
        className="selection-actions margent-selection-pill fixed z-40"
        role="toolbar"
        aria-label={t("patch.selection")}
        style={style}
        onPointerDown={(event) => {
          event.preventDefault();
        }}
      >
        <GlassPill interactive className="p-1.5">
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

  const selectionActions = selection === undefined ? undefined : SELECTION_ACTIONS[selection.kind];
  const quickAction = selectionActions?.further.find(
    (action) => action === "explain" || action === "background",
  );
  const iconOnly = compact && !copyOnly;
  const copyButton = shell.usesAndroidChrome && selection && (
    <Button
      variant="inset"
      size={iconOnly ? "icon" : "sm"}
      className={
        iconOnly
          ? "size-8 shrink-0 rounded-full text-ink"
          : "h-8 rounded-full px-2.5 text-[12.5px] font-medium text-ink"
      }
      aria-label={t("action.copy")}
      title={t("action.copy")}
      onClick={() => {
        void shell.copyText(selection.text);
        window.getSelection()?.removeAllRanges();
        onClearSelection();
      }}
    >
      <CopyIcon className="size-3.5" aria-hidden="true" />
      {!iconOnly && t("action.copy")}
    </Button>
  );
  const analyses = [
    { kind: "trace", Icon: WaypointsIcon },
    { kind: "argument", Icon: ListTreeIcon },
  ] as const;
  const voiceLabel = t(voiceActive ? "voice.attach" : "voice.useSelection");

  return (
    <div
      ref={overlayRef}
      className="selection-actions margent-selection-pill fixed z-40 max-w-[calc(100%-20px)]"
      role="toolbar"
      aria-label={t("patch.selection")}
      style={style}
      onBlur={(event) => {
        if (moreOpen) return;
        if (
          !event.currentTarget.contains(event.relatedTarget) &&
          !event.relatedTarget?.closest(
            ".explanation-card, [data-radix-popper-content-wrapper], [role='menu']",
          ) &&
          window.getSelection()?.isCollapsed
        ) {
          onClearSelection();
        }
      }}
      onPointerDown={(event) => {
        event.preventDefault();
      }}
    >
      <GlassPill
        className={
          compact
            ? "max-w-full flex-nowrap gap-0.5 overflow-x-auto p-1.5 scrollbar-hidden"
            : "flex-wrap gap-1 p-1.5"
        }
      >
        {copyOnly ? copyButton : firstSelectionAction}
        {selection !== undefined && !copyOnly && (
          <>
            <Button
              variant="ghost"
              size="sm"
              className={
                compact
                  ? "h-8 shrink-0 gap-1 rounded-full px-2 text-[12px] font-medium text-ink hover:bg-reader-tint/70 hover:text-reader"
                  : "h-8 rounded-full px-2.5 text-[12.5px] font-medium text-ink hover:bg-reader-tint/70 hover:text-reader"
              }
              onClick={() => {
                onHighlight(selection.anchor);
              }}
            >
              <HighlighterIcon className="size-3.5 text-reader" aria-hidden="true" />
              <span className={compact && !shell.usesAndroidChrome ? "sr-only" : undefined}>
                {t("patch.highlight")}
              </span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className={
                compact
                  ? "h-8 shrink-0 gap-1 rounded-full px-2 text-[12px] font-medium text-ink hover:bg-reader-tint/70 hover:text-reader"
                  : "h-8 rounded-full px-2.5 text-[12.5px] font-medium text-ink hover:bg-reader-tint/70 hover:text-reader"
              }
              onClick={() => {
                onAddNote(selection.anchor);
              }}
            >
              <StickyNoteIcon className="size-3.5 text-reader" aria-hidden="true" />
              <span className={compact && !shell.usesAndroidChrome ? "sr-only" : undefined}>
                {t("patch.addNote")}
              </span>
            </Button>

            <span className="mx-0.5 h-4 w-px shrink-0 bg-line" aria-hidden="true" />

            {compact && selectionActions !== undefined ? (
              <>
                {selectionActions.default === "translation" ? (
                  <DropdownMenu onOpenChange={setMoreOpen}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="prominent"
                        size="sm"
                        className="group h-8 shrink-0 gap-1 rounded-full px-2.5 text-[12px]"
                      >
                        {actionLabel(t, selectionActions.default)}
                        <ChevronDownIcon className="size-3.5 transition-transform duration-150 group-data-[state=open]:rotate-180" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" aria-label={t("agent.translateInto")}>
                      {CODE_LANGUAGES.map((language) => (
                        <DropdownMenuItem
                          key={language}
                          onSelect={() => {
                            onAgentAction("translation", language);
                          }}
                        >
                          {language}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : (
                  <Button
                    variant="prominent"
                    size="sm"
                    className="h-8 shrink-0 rounded-full px-2.5 text-[12px]"
                    onClick={() => {
                      onAgentAction(selectionActions.default);
                    }}
                  >
                    {actionLabel(t, selectionActions.default)}
                  </Button>
                )}

                {quickAction && (
                  <Button
                    variant="inset"
                    size="sm"
                    className="h-8 shrink-0 rounded-full px-2 text-[12px]"
                    onClick={() => {
                      onAgentAction(quickAction);
                    }}
                  >
                    {actionLabel(t, quickAction)}
                  </Button>
                )}

                <Button
                  aria-label={t("chat.ask")}
                  title={t("chat.ask")}
                  variant="ghost"
                  size="icon"
                  className="size-8 shrink-0 rounded-full text-ink2"
                  onClick={() => {
                    onOpenAsk(selection.anchor);
                  }}
                >
                  <MessageSquarePlusIcon className="size-3.5" aria-hidden="true" />
                </Button>

                {copyButton}

                <DropdownMenu open={moreOpen} onOpenChange={setMoreOpen}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="inset"
                      size="icon"
                      className="size-8 shrink-0 rounded-full text-ink"
                      aria-label={t("patch.moreActions")}
                      title={t("patch.moreActions")}
                    >
                      <MoreHorizontalIcon className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-48">
                    <DropdownMenuItem
                      onSelect={() => {
                        onVoice(selection.anchor);
                      }}
                    >
                      <MicIcon />
                      {voiceLabel}
                    </DropdownMenuItem>
                    {selectionActions.further
                      .filter((action) => action !== quickAction)
                      .map((action) =>
                        action === "translation" ? (
                          <div key={action}>
                            <DropdownMenuSeparator />
                            <DropdownMenuLabel>{t("agent.translateInto")}</DropdownMenuLabel>
                            {CODE_LANGUAGES.map((language) => (
                              <DropdownMenuItem
                                key={language}
                                onSelect={() => {
                                  onAgentAction(action, language);
                                }}
                              >
                                {language}
                              </DropdownMenuItem>
                            ))}
                          </div>
                        ) : (
                          <DropdownMenuItem
                            key={action}
                            onSelect={() => {
                              onAgentAction(action);
                            }}
                          >
                            {actionLabel(t, action)}
                          </DropdownMenuItem>
                        ),
                      )}
                    {!offline &&
                      analyses.map(({ kind, Icon }) => (
                        <DropdownMenuItem
                          key={kind}
                          onSelect={() => {
                            onAnalyze(kind, selection.anchor);
                          }}
                        >
                          <Icon />
                          {t(`${kind}.action`)}
                        </DropdownMenuItem>
                      ))}
                    <DropdownMenuItem
                      onSelect={() => {
                        onStudy(selection.anchor);
                      }}
                    >
                      <GraduationCapIcon />
                      {t("study.use")}
                    </DropdownMenuItem>
                    {detail && (
                      <>
                        <DropdownMenuSeparator />
                        <DetailOptions control={detail} />
                      </>
                    )}
                    {hasRuleOption && (
                      <>
                        {selectionActions.further.length > 0 && <DropdownMenuSeparator />}
                        <DropdownMenuItem
                          onSelect={() => {
                            onOpenRule(selection.anchor.blockId);
                          }}
                        >
                          <SlidersHorizontalIcon className="text-agent" />
                          {t("rules.make")}
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            ) : (
              <>
                <SelectionActions selection={selection} onAction={onAgentAction} />
                {!offline &&
                  analyses.map(({ kind, Icon }) => (
                    <Button
                      key={kind}
                      size="icon"
                      variant="ghost"
                      title={t(`${kind}.action`)}
                      aria-label={t(`${kind}.action`)}
                      onClick={() => {
                        onAnalyze(kind, selection.anchor);
                      }}
                    >
                      <Icon aria-hidden="true" />
                    </Button>
                  ))}
                {detail && <DetailMenu control={detail} onOpenChange={setMoreOpen} />}
                <Button
                  size="icon"
                  variant="ghost"
                  title={t("study.use")}
                  aria-label={t("study.use")}
                  onClick={() => {
                    onStudy(selection.anchor);
                  }}
                >
                  <GraduationCapIcon aria-hidden="true" />
                </Button>

                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8 shrink-0 rounded-full text-ink2"
                  title={t("chat.ask")}
                  aria-label={t("chat.ask")}
                  onClick={() => {
                    onOpenAsk(selection.anchor);
                  }}
                >
                  <MessageSquarePlusIcon className="size-3.5" aria-hidden="true" />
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

                <Button
                  variant="inset"
                  size="icon"
                  className="size-8 shrink-0 rounded-full"
                  title={voiceLabel}
                  aria-label={voiceLabel}
                  onClick={() => {
                    onVoice(selection.anchor);
                  }}
                >
                  <MicIcon className="size-3.5 text-agent" />
                </Button>
                {copyButton}
              </>
            )}
          </>
        )}
      </GlassPill>
    </div>
  );
}
