import type { ComposedDocument, PatchLayer } from "@margent/document";
import type { ConversationSummary } from "@margent/protocol";
import { ArrowLeftIcon, MessageSquarePlusIcon, XIcon } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { Button } from "../components/ui/button.js";
import { GlassSurface } from "../components/ui/glass.js";
import { useOffline } from "../ConnectionNotice.js";
import { useT } from "../i18n/i18n.js";
import { useCompactLayout } from "../lib/compact.js";
import { cn } from "../lib/utils.js";
import { shell } from "../shell.js";
import { Composer } from "./Conversations.js";

/**
 * Non-modal floating Liquid Glass conversation sheet anchored at the bottom-right corner.
 * Replaces the fixed 380px right sidebar so opening chat never shifts the reading canvas and
 * the underlying document remains scrollable and selectable.
 */
export function FloatingChat({
  open,
  abovePageFoot = false,
  newChat,
  activeChat,
  entries,
  error,
  layer,
  composed,
  chapterOf,
  detached,
  renderConversation,
  onNewChat,
  onShowList,
  onClose,
  onStartGlobalChat,
  onOpenEntry,
}: {
  readonly open: boolean;
  readonly abovePageFoot?: boolean;
  readonly newChat: boolean;
  readonly activeChat: string | undefined;
  readonly entries: readonly ConversationSummary[] | undefined;
  readonly error: boolean;
  readonly layer: PatchLayer;
  readonly composed: ComposedDocument | undefined;
  readonly chapterOf: ReadonlyMap<string, string>;
  readonly detached: ReadonlySet<string>;
  readonly renderConversation: (id: string) => ReactNode;
  readonly onNewChat: () => void;
  readonly onShowList: () => void;
  readonly onClose: () => void;
  readonly onStartGlobalChat: (message: string) => Promise<void>;
  readonly onOpenEntry: (entry: ConversationSummary) => Promise<void>;
}) {
  const t = useT();
  const offline = useOffline();
  const compact = useCompactLayout();
  const mobileChrome = shell.usesIOSChrome;

  useEffect(() => {
    if (!open || !shell.isMobileClient) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        if (document.querySelector('[aria-modal="true"], dialog[open], [popover]:popover-open')) {
          return;
        }
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <aside
      aria-label={t("chat.panel")}
      className={cn(
        "chat-panel margent-chat-sheet fixed z-35",
        compact ? "inset-x-3.5" : "right-4 w-[min(404px,calc(100%-32px))]",
        abovePageFoot ? "bottom-15" : compact ? "bottom-3.5" : "bottom-4",
      )}
    >
      <GlassSurface
        radius={compact ? 24 : 20}
        className={cn("block w-full", compact ? "p-3.5" : "p-2.5")}
      >
        <div
          className={cn(
            "flex w-full flex-col",
            mobileChrome
              ? "max-h-[min(600px,calc(100dvh-var(--safe-area-top)-var(--safe-area-bottom)-48px))]"
              : abovePageFoot
                ? "max-h-[min(560px,calc(100dvh-var(--safe-area-top)-var(--safe-area-bottom)-144px))]"
                : "max-h-[min(600px,calc(100dvh-var(--safe-area-top)-var(--safe-area-bottom)-104px))]",
          )}
        >
          <div className="flex w-full shrink-0 items-center justify-between gap-2 px-1 pb-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {(newChat || activeChat !== undefined) && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 rounded-full px-2 text-[12px] text-ink"
                  onClick={onShowList}
                >
                  <ArrowLeftIcon className="size-3.5" />
                  {t("chat.list")}
                </Button>
              )}
              {newChat ? (
                <h2 className="m-0 text-sm font-semibold text-ink">{t("chat.new")}</h2>
              ) : (
                <Button
                  size="sm"
                  variant="prominent"
                  className="h-7 rounded-full px-2.5 text-[12px]"
                  disabled={offline}
                  onClick={onNewChat}
                >
                  <MessageSquarePlusIcon className="size-3.5" />
                  {t("chat.new")}
                </Button>
              )}
            </div>
            <Button
              size="icon"
              variant="ghost"
              className="size-7 rounded-full text-ink2"
              aria-label={t("action.close")}
              title={t("action.close")}
              onClick={onClose}
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>

          <div
            className={cn(
              "min-h-0 w-full flex-1 overflow-y-auto overscroll-contain",
              newChat ? "p-1" : "glass-well rounded-[13px] bg-paper p-3",
            )}
          >
            {newChat ? (
              <Composer
                focus
                closesOnSend
                label={t("chat.question")}
                placeholder={t("chat.questionPlaceholder")}
                disabled={offline}
                send={onStartGlobalChat}
              />
            ) : activeChat !== undefined ? (
              renderConversation(activeChat)
            ) : (
              <div className="grid gap-1.5">
                {error && (
                  <p
                    role="alert"
                    className="m-0 rounded-[10px] bg-warn-tint px-3 py-2 text-xs text-warn"
                  >
                    {t("chat.error.unavailable")}
                  </p>
                )}
                {entries === undefined && !error && (
                  <p role="status" className="m-0 py-6 text-center text-ink2">
                    {t("chat.loading")}
                  </p>
                )}
                {entries?.length === 0 && !error && (
                  <p className="m-0 px-2 py-8 text-center text-[13px] leading-relaxed text-ink2">
                    {t("chat.empty")}
                  </p>
                )}
                {entries?.map((entry) => {
                  const patch = entry.passageUnavailable
                    ? undefined
                    : layer.patches.find(
                        (candidate) =>
                          candidate.id === entry.patchId &&
                          candidate.operation === "conversation" &&
                          candidate.conversationId === entry.id,
                      );
                  const chapter = patch && chapterOf.get(patch.anchor.blockId);
                  const status = patch && composed?.patches.get(patch.id)?.status;
                  const unavailable =
                    entry.scope === "passage" &&
                    (!chapter || status === "collapsed" || detached.has(patch.id));
                  return (
                    <button
                      type="button"
                      className="chat-list-item rounded-[10px] border border-transparent px-3 py-2.5 text-left transition-colors hover:border-line hover:bg-surface"
                      disabled={offline}
                      key={entry.id}
                      onClick={() => {
                        void onOpenEntry(entry);
                      }}
                    >
                      <span className="block line-clamp-2 text-[13px] leading-snug font-medium text-ink">
                        {unavailable ? entry.title : (patch?.anchor.quote ?? entry.title)}
                      </span>
                      {unavailable ? (
                        <small className="mt-1 block text-[11.5px] text-warn">
                          {t("chat.passageUnavailable")}
                        </small>
                      ) : (
                        patch && (
                          <small className="mt-1 block truncate text-[11.5px] text-ink2">
                            {entry.title}
                          </small>
                        )
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </GlassSurface>
    </aside>
  );
}
