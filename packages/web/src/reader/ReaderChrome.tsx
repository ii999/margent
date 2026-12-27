import {
  AlertTriangleIcon,
  BookOpenIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  CommandIcon,
  FolderTreeIcon,
  HistoryIcon,
  LayersIcon,
  ListIcon,
  MaximizeIcon,
  MessageSquareIcon,
  MicIcon,
  MinimizeIcon,
  MoreHorizontalIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  Undo2Icon,
} from "lucide-react";
import type { RefObject } from "react";
import { Button } from "../components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.js";
import { GlassPill } from "../components/ui/glass.js";
import { useOffline } from "../ConnectionNotice.js";
import { useT } from "../i18n/i18n.js";
import { useCompactLayout } from "../lib/compact.js";
import { cn } from "../lib/utils.js";
import { shell, type FolioTab } from "../shell.js";

export interface ReaderChromeProps {
  readonly toolbarRef: RefObject<HTMLElement | null>;
  readonly title: string | undefined;
  readonly authors: readonly string[];
  readonly chapterTitle: string | undefined;
  readonly chapterPath?: string | undefined;
  readonly chapterIndex?: number;
  readonly chapterCount?: number;
  readonly isFileSet?: boolean;
  readonly readOnly: boolean;
  readonly canGoBack: boolean;
  readonly tocOpen: boolean;
  readonly appearanceOpen: boolean;
  readonly chatOpen: boolean;
  readonly fullscreen: boolean;
  readonly onFullscreen: () => void;
  readonly onVoice: () => void;
  readonly voiceActive: boolean;
  readonly patchCount: number;
  readonly detachedCount: number;
  readonly ruleCount: number;
  readonly onBackToLibrary: () => void;
  readonly onGoBack: () => void;
  readonly onToggleToc: (anchor?: "left" | "center") => void;
  readonly onToggleAppearance: () => void;
  readonly onOpenFolio: (tab: FolioTab) => void;
  readonly onToggleChat: () => void;
  readonly onOpenCommands: () => void;
  readonly onOpenFind?: () => void;
}

/**
 * Floating Liquid Glass top navigation chrome for the Reader.
 *
 * When running inside the macOS native shell (`shell.usesNativeChrome`), AppKit renders the
 * native `NSToolbar` and `NSPopover` controls; this component renders only the soft scroll-edge
 * fade so paper content glides cleanly beneath the transparent titlebar.
 */
export function ReaderChrome({
  toolbarRef,
  title,
  authors,
  chapterTitle,
  chapterPath,
  chapterIndex = -1,
  chapterCount = 0,
  isFileSet = false,
  readOnly,
  canGoBack,
  tocOpen,
  appearanceOpen,
  chatOpen,
  fullscreen,
  onFullscreen,
  onVoice,
  voiceActive,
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
  onOpenFind,
}: ReaderChromeProps) {
  const t = useT();
  const offline = useOffline();
  const compact = useCompactLayout();

  if (shell.usesWindowsChrome || shell.usesIOSChrome) return null;
  if (shell.usesNativeChrome) {
    return <div className="top-edge-fade" aria-hidden="true" />;
  }

  const voiceLabel = t(voiceActive ? "reader.endVoice" : "reader.voice");
  const FullscreenIcon = fullscreen ? MinimizeIcon : MaximizeIcon;
  const fullscreenLabel = t(fullscreen ? "reader.exitFullscreen" : "reader.fullscreen");
  const showFilePicker = isFileSet && chapterCount > 1;
  const filePrimaryTitle = chapterTitle !== undefined && chapterTitle !== "" ? chapterTitle : title;
  const fileSecondaryParts = [
    title,
    chapterPath ??
      (chapterIndex >= 0 ? `${String(chapterIndex + 1)} / ${String(chapterCount)}` : undefined),
  ].filter((part): part is string => part !== undefined && part !== "");
  const fileSecondaryTitle = fileSecondaryParts.join(" · ");

  const subtitle =
    chapterTitle !== undefined && chapterTitle !== "" && chapterTitle !== title
      ? chapterTitle
      : authors.length > 0
        ? authors.join(", ")
        : undefined;

  if (compact) {
    const primaryFolioTab: FolioTab = detachedCount > 0 ? "detached" : "patches";
    return (
      <>
        <div className="top-edge-fade" aria-hidden="true" />
        <header
          ref={toolbarRef}
          className="pointer-events-none fixed inset-x-0 top-0 z-30 flex items-center justify-between gap-1.5 px-2.5 py-2 select-none"
        >
          <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
            <GlassPill interactive className="p-1">
              <Button
                variant="ghost"
                size="icon"
                className="size-8 rounded-full text-ink"
                aria-label={t("library.title")}
                title={t("library.title")}
                onClick={onBackToLibrary}
              >
                <ChevronLeftIcon className="size-4" />
              </Button>
            </GlassPill>

            {canGoBack && (
              <GlassPill interactive className="p-1">
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8 rounded-full text-ink"
                  aria-label={t("chat.back")}
                  title={t("chat.back")}
                  onClick={onGoBack}
                >
                  <Undo2Icon className="size-3.5" />
                </Button>
              </GlassPill>
            )}

            <GlassPill interactive className="gap-0.5 p-1">
              <Button
                variant="ghost"
                size="icon"
                data-toc-trigger=""
                className={cn(
                  "size-8 rounded-full text-ink",
                  tocOpen && "bg-[var(--glass-inset)] text-ink",
                )}
                aria-label={t("reader.contents")}
                title={isFileSet ? t("reader.files") : t("reader.contents")}
                aria-expanded={tocOpen}
                aria-haspopup="dialog"
                onClick={() => {
                  onToggleToc("left");
                }}
              >
                {isFileSet ? (
                  <FolderTreeIcon className="size-4" />
                ) : (
                  <ListIcon className="size-4" />
                )}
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

          {showFilePicker && (
            <div className="pointer-events-auto flex min-w-0 flex-1 justify-center">
              <button
                type="button"
                data-toc-trigger=""
                aria-label={t("reader.switchFile")}
                aria-expanded={tocOpen}
                aria-haspopup="dialog"
                title={chapterPath ?? filePrimaryTitle}
                className={cn(
                  "group flex max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-full px-2.5 py-1.5 text-center text-[12px] leading-tight font-medium text-ink transition-colors active:bg-ink/8",
                  tocOpen && "bg-ink/8",
                  "opacity-95",
                )}
                onClick={() => {
                  onToggleToc("center");
                }}
              >
                <span className="truncate">{filePrimaryTitle}</span>
                <ChevronDownIcon
                  className={cn(
                    "size-3.5 shrink-0 text-ink3 transition-transform",
                    tocOpen && "rotate-180 text-ink",
                  )}
                  aria-hidden="true"
                />
              </button>
            </div>
          )}

          <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
            <GlassPill interactive className="gap-0.5 p-1">
              <Button
                variant="ghost"
                size="icon"
                className={cn(
                  "relative size-8 rounded-full text-ink",
                  detachedCount > 0 && "text-reader",
                )}
                aria-label={
                  detachedCount > 0
                    ? t("patch.detached", { count: detachedCount })
                    : t("reader.folio")
                }
                title={t("reader.folio")}
                aria-haspopup="dialog"
                onClick={() => {
                  onOpenFolio(primaryFolioTab);
                }}
              >
                {detachedCount > 0 ? (
                  <AlertTriangleIcon className="size-4 text-reader" />
                ) : (
                  <LayersIcon className="size-4" />
                )}
                {detachedCount > 0 ? (
                  <span
                    aria-hidden="true"
                    className="absolute top-0.5 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-reader-line px-1 text-[9px] leading-none font-semibold text-paper tabular-nums"
                  >
                    {detachedCount}
                  </span>
                ) : ruleCount > 0 ? (
                  <span
                    aria-hidden="true"
                    className="absolute top-0.5 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-accent px-1 text-[9px] leading-none font-semibold text-accent-fg tabular-nums"
                  >
                    {ruleCount}
                  </span>
                ) : patchCount > 0 ? (
                  <span
                    aria-hidden="true"
                    className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-reader-line"
                  />
                ) : null}
              </Button>

              {!readOnly && (
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "size-8 rounded-full text-ink",
                    chatOpen && "bg-accent-tint text-accent hover:bg-accent-tint hover:text-accent",
                  )}
                  disabled={offline}
                  aria-label={t("chat.panel")}
                  title={t("chat.panel")}
                  aria-pressed={chatOpen}
                  onClick={onToggleChat}
                >
                  <MessageSquareIcon className="size-4" />
                </Button>
              )}

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-8 rounded-full text-ink"
                    aria-label={t("reader.moreTools")}
                    title={t("reader.moreTools")}
                  >
                    <MoreHorizontalIcon className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-52">
                  {!readOnly && (
                    <DropdownMenuItem
                      onSelect={() => {
                        onOpenFolio("plan");
                      }}
                    >
                      <BookOpenIcon />
                      {t("reading.title")}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onSelect={onVoice}>
                    <MicIcon />
                    {voiceLabel}
                  </DropdownMenuItem>
                  {document.fullscreenEnabled && (
                    <DropdownMenuItem onSelect={onFullscreen}>
                      <FullscreenIcon />
                      {fullscreenLabel}
                    </DropdownMenuItem>
                  )}
                  {onOpenFind !== undefined && (
                    <>
                      <DropdownMenuItem onSelect={onOpenFind}>
                        <SearchIcon />
                        {t("find.book")}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                    </>
                  )}
                  {detachedCount > 0 && (
                    <DropdownMenuItem
                      className="text-reader [&_svg]:text-reader"
                      onSelect={() => {
                        onOpenFolio("detached");
                      }}
                    >
                      <AlertTriangleIcon />
                      {t("patch.detached", { count: detachedCount })}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    onSelect={() => {
                      onOpenFolio("patches");
                    }}
                  >
                    <LayersIcon />
                    <span className="flex-1">{t("patch.layer")}</span>
                    {patchCount > 0 && (
                      <span className="text-xs text-ink3 tabular-nums">{patchCount}</span>
                    )}
                  </DropdownMenuItem>
                  {!readOnly && (
                    <DropdownMenuItem
                      disabled={offline}
                      onSelect={() => {
                        onOpenFolio("rules");
                      }}
                    >
                      <SlidersHorizontalIcon />
                      {t("rules.button", { count: ruleCount })}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    disabled={offline}
                    onSelect={() => {
                      onOpenFolio("versions");
                    }}
                  >
                    <HistoryIcon />
                    {t("versions.menu")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={onOpenCommands}>
                    <CommandIcon />
                    {t("reader.commands")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </GlassPill>
          </div>
        </header>
      </>
    );
  }

  return (
    <>
      <div className="top-edge-fade" aria-hidden="true" />
      <header
        ref={toolbarRef}
        className="pointer-events-none fixed inset-x-0 top-0 z-30 flex items-center justify-between gap-2 px-3.5 py-2.5 select-none"
      >
        <div className="pointer-events-auto flex items-center gap-2">
          <GlassPill interactive className="p-1">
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
            <GlassPill interactive className="p-1">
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

          <GlassPill interactive className="gap-0.5 p-1">
            <Button
              variant="ghost"
              size="icon"
              data-toc-trigger=""
              className={cn(
                "size-8 rounded-full text-ink",
                tocOpen && "bg-[var(--glass-inset)] text-ink",
              )}
              aria-label={t("reader.contents")}
              title={`${isFileSet ? t("reader.files") : t("reader.contents")} (⌘⇧O)`}
              aria-expanded={tocOpen}
              aria-haspopup="dialog"
              onClick={() => {
                onToggleToc("left");
              }}
            >
              {isFileSet ? <FolderTreeIcon className="size-4" /> : <ListIcon className="size-4" />}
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

        {showFilePicker ? (
          <div className="pointer-events-auto flex min-w-0 flex-1 justify-center">
            <button
              type="button"
              data-toc-trigger=""
              aria-label={t("reader.switchFile")}
              aria-expanded={tocOpen}
              aria-haspopup="dialog"
              title={chapterPath ?? filePrimaryTitle}
              className={cn(
                "group flex max-w-[min(42vw,420px)] cursor-pointer flex-col items-center rounded-[14px] px-3 py-1 text-center transition-colors hover:bg-ink/6",
                tocOpen && "bg-ink/8",
                "opacity-95",
              )}
              onClick={() => {
                onToggleToc("center");
              }}
            >
              <span className="flex max-w-full items-center gap-1 text-[12.5px] leading-tight font-medium text-ink">
                <span className="truncate">{filePrimaryTitle}</span>
                <ChevronDownIcon
                  className={cn(
                    "size-3.5 shrink-0 text-ink3 transition-transform",
                    tocOpen && "rotate-180 text-ink",
                  )}
                  aria-hidden="true"
                />
              </span>
              {fileSecondaryTitle !== "" && (
                <span className="max-w-full truncate text-[11px] leading-tight text-ink3">
                  {fileSecondaryTitle}
                </span>
              )}
            </button>
          </div>
        ) : (
          <div className="pointer-events-none hidden min-w-0 flex-1 flex-col items-center text-center sm:flex opacity-90">
            <p className="m-0 max-w-[36vw] truncate text-[12.5px] leading-tight font-medium text-ink">
              {title}
            </p>
            {subtitle !== undefined && (
              <p className="m-0 max-w-[32vw] truncate text-[11px] leading-tight text-ink3">
                {subtitle}
              </p>
            )}
          </div>
        )}

        <div className="pointer-events-auto flex items-center gap-2">
          {detachedCount > 0 && (
            <GlassPill interactive className="p-1">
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

          <GlassPill interactive className="gap-0.5 p-1">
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
                className="size-8 text-ink"
                aria-label={t("reading.title")}
                title={t("reading.title")}
                aria-haspopup="dialog"
                onClick={() => {
                  onOpenFolio("plan");
                }}
              >
                <BookOpenIcon aria-hidden="true" />
              </Button>
            )}
            {!readOnly && (
              <Button
                variant="ghost"
                size="icon"
                className="relative size-8 rounded-full text-ink"
                disabled={offline}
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
              disabled={offline}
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
                disabled={offline}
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
              aria-label={voiceLabel}
              title={voiceLabel}
              onClick={onVoice}
            >
              <MicIcon className="size-4" />
            </Button>
            {document.fullscreenEnabled && (
              <Button
                variant="ghost"
                size="icon"
                className="size-8 rounded-full text-ink"
                aria-label={fullscreenLabel}
                title={fullscreenLabel}
                onClick={onFullscreen}
              >
                <FullscreenIcon className="size-4" />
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
