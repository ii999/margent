import {
  AlertTriangleIcon,
  ChevronLeftIcon,
  CommandIcon,
  HistoryIcon,
  LayersIcon,
  ListIcon,
  MessageSquareIcon,
  SlidersHorizontalIcon,
  Undo2Icon,
} from "lucide-react";
import { Button } from "../components/ui/button.js";
import { GlassPill } from "../components/ui/glass.js";
import { useT } from "../i18n/i18n.js";
import { cn } from "../lib/utils.js";
import { shell, type FolioTab } from "../shell.js";

export interface ReaderChromeProps {
  readonly title: string | undefined;
  readonly authors: readonly string[];
  readonly chapterTitle: string | undefined;
  readonly readOnly: boolean;
  readonly canGoBack: boolean;
  readonly tocOpen: boolean;
  readonly appearanceOpen: boolean;
  readonly chatOpen: boolean;
  readonly quiet: boolean;
  readonly patchCount: number;
  readonly detachedCount: number;
  readonly ruleCount: number;
  readonly onBackToLibrary: () => void;
  readonly onGoBack: () => void;
  readonly onToggleToc: () => void;
  readonly onToggleAppearance: () => void;
  readonly onOpenFolio: (tab: FolioTab) => void;
  readonly onToggleChat: () => void;
  readonly onOpenCommands: () => void;
}

/**
 * Floating Liquid Glass top navigation chrome for the Reader.
 *
 * When running inside the macOS native shell (`shell.usesNativeChrome`), AppKit renders the
 * native `NSToolbar` and `NSPopover` controls; this component renders only the soft scroll-edge
 * fade so paper content glides cleanly beneath the transparent titlebar.
 */
export function ReaderChrome({
  title,
  authors,
  chapterTitle,
  readOnly,
  canGoBack,
  tocOpen,
  appearanceOpen,
  chatOpen,
  quiet,
  patchCount,
  detachedCount,
  ruleCount,
  onBackToLibrary,
  onGoBack,
  onToggleToc,
  onToggleAppearance,
  onOpenFolio,
  onToggleChat,
  onOpenCommands,
}: ReaderChromeProps) {
  const t = useT();

  if (shell.usesNativeChrome) {
    return <div className="top-edge-fade" aria-hidden="true" />;
  }

  const subtitle =
    chapterTitle !== undefined && chapterTitle !== "" && chapterTitle !== title
      ? chapterTitle
      : authors.length > 0
        ? authors.join(", ")
        : undefined;

  return (
    <>
      <div className="top-edge-fade" aria-hidden="true" />
      <header className="pointer-events-none fixed inset-x-0 top-0 z-30 flex items-center justify-between gap-2 px-3.5 py-2.5 select-none">
        <div className="pointer-events-auto flex items-center gap-2">
          <GlassPill className="p-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-8 rounded-full px-2.5 text-[13px] font-medium text-ink"
              onClick={onBackToLibrary}
            >
              <ChevronLeftIcon className="size-4" />
              {t("library.title")}
            </Button>
          </GlassPill>

          {canGoBack && (
            <GlassPill className="p-1">
              <Button
                variant="ghost"
                size="sm"
                className="h-8 rounded-full px-2.5 text-[13px] font-medium text-ink"
                onClick={onGoBack}
              >
                <Undo2Icon className="size-3.5" />
                {t("chat.back")}
              </Button>
            </GlassPill>
          )}

          <GlassPill className="gap-0.5 p-1">
            <Button
              variant="ghost"
              size="icon"
              className={cn(
                "size-8 rounded-full text-ink",
                tocOpen && "bg-[var(--glass-inset)] text-ink",
              )}
              aria-label={t("reader.contents")}
              title={`${t("reader.contents")} (⌘⇧O)`}
              aria-expanded={tocOpen}
              aria-haspopup="dialog"
              onClick={onToggleToc}
            >
              <ListIcon className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className={cn(
                "size-8 rounded-full text-ink",
                appearanceOpen && "bg-[var(--glass-inset)] text-ink",
              )}
              aria-label={t("reader.theme")}
              title={t("reader.theme")}
              aria-expanded={appearanceOpen}
              aria-haspopup="dialog"
              onClick={onToggleAppearance}
            >
              <span className="font-serif text-[14px] leading-none font-semibold tracking-tight">
                Aa
              </span>
            </Button>
          </GlassPill>
        </div>

        <div
          className={cn(
            "pointer-events-none hidden min-w-0 flex-1 flex-col items-center text-center sm:flex",
            quiet ? "opacity-35" : "opacity-90",
          )}
        >
          <p className="m-0 max-w-[36vw] truncate text-[12.5px] leading-tight font-medium text-ink">
            {title}
          </p>
          {subtitle !== undefined && (
            <p className="m-0 max-w-[32vw] truncate text-[11px] leading-tight text-ink3">
              {subtitle}
            </p>
          )}
        </div>

        <div className="pointer-events-auto flex items-center gap-2">
          {detachedCount > 0 && (
            <GlassPill className="p-1">
              <Button
                variant="ghost"
                size="sm"
                className="h-8 rounded-full px-2.5 text-[12.5px] font-medium text-reader hover:bg-reader-tint/70 hover:text-reader"
                onClick={() => {
                  onOpenFolio("detached");
                }}
              >
                <AlertTriangleIcon className="size-3.5" />
                {t("patch.detached", { count: detachedCount })}
              </Button>
            </GlassPill>
          )}

          <GlassPill className="gap-0.5 p-1">
            <Button
              variant="ghost"
              size="icon"
              className="relative size-8 rounded-full text-ink"
              aria-label={t("patch.layer")}
              title={t("patch.layer")}
              aria-haspopup="dialog"
              onClick={() => {
                onOpenFolio("patches");
              }}
            >
              <LayersIcon className="size-4" />
              {patchCount > 0 && (
                <span
                  aria-hidden="true"
                  className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-reader-line"
                />
              )}
            </Button>

            {!readOnly && (
              <Button
                variant="ghost"
                size="icon"
                className="relative size-8 rounded-full text-ink"
                aria-label={t("rules.button", { count: ruleCount })}
                title={t("rules.button", { count: ruleCount })}
                aria-haspopup="dialog"
                onClick={() => {
                  onOpenFolio("rules");
                }}
              >
                <SlidersHorizontalIcon className="size-4" />
                {ruleCount > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute top-0.5 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-accent px-1 text-[9px] leading-none font-semibold text-accent-fg tabular-nums"
                  >
                    {ruleCount}
                  </span>
                )}
              </Button>
            )}

            <Button
              variant="ghost"
              size="icon"
              className="size-8 rounded-full text-ink"
              aria-label={t("versions.menu")}
              title={t("versions.menu")}
              aria-haspopup="dialog"
              onClick={() => {
                onOpenFolio("versions");
              }}
            >
              <HistoryIcon className="size-4" />
            </Button>

            {!readOnly && (
              <Button
                variant="ghost"
                size="icon"
                className={cn(
                  "size-8 rounded-full text-ink",
                  chatOpen && "bg-accent-tint text-accent hover:bg-accent-tint hover:text-accent",
                )}
                aria-label={t("chat.panel")}
                title={`${t("chat.panel")} (⌘J)`}
                aria-pressed={chatOpen}
                onClick={onToggleChat}
              >
                <MessageSquareIcon className="size-4" />
              </Button>
            )}

            <Button
              variant="ghost"
              size="icon"
              className="size-8 rounded-full text-ink"
              aria-label={t("reader.commands")}
              title={`${t("reader.commands")} (⌘K)`}
              aria-haspopup="dialog"
              onClick={onOpenCommands}
            >
              <CommandIcon className="size-3.5" />
            </Button>
          </GlassPill>
        </div>
      </header>
    </>
  );
}
