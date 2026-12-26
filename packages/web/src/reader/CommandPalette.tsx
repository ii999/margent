import type { OutlineChapter } from "@margent/protocol";
import {
  BookOpenIcon,
  ChevronLeftIcon,
  FileTextIcon,
  HistoryIcon,
  LayersIcon,
  ListIcon,
  MessageSquareIcon,
  MicIcon,
  PaletteIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  TypeIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { GlassInset, GlassSurface } from "../components/ui/glass.js";
import { useOffline } from "../ConnectionNotice.js";
import { useT } from "../i18n/i18n.js";
import { cn } from "../lib/utils.js";
import {
  ACCENT_CHOICES,
  AGENT_COLOR_CHOICES,
  THEMES,
  resolveAccent,
  resolveAgentColor,
  resolveTheme,
} from "../palette.js";
import { shell, type FolioTab, type Preferences } from "../shell.js";
import { PAGE_TURN_ANIMATIONS, resolvePageTurnAnimation } from "../surface/page-transition.js";
import type { ViewForm } from "../surface/surface.js";
import { FONT_FAMILIES, resolveFontFamily } from "../typography.js";

interface PaletteItem {
  readonly id: string;
  readonly section: "tools" | "appearance" | "chapters";
  readonly label: string;
  readonly detail?: string;
  readonly icon: ReactNode;
  readonly run: () => void;
}

/**
 * Instant zero-animation `Cmd+K` command palette for keyboard-first navigation across chapters,
 * themes, reading view modes, Folio tabs, and conversations.
 */
export function CommandPalette({
  open,
  chapters,
  readOnly,
  view,
  preferences,
  onClose,
  onSelectChapter,
  onSetView,
  onSetPreferences,
  onOpenFolio,
  onOpenFind,
  onToggleChat,
  onVoice,
  voiceActive,
  canSpread,
  onToggleContents,
  onBackToLibrary,
}: {
  readonly open: boolean;
  readonly chapters: readonly OutlineChapter[];
  readonly readOnly: boolean;
  readonly view: ViewForm;
  readonly preferences: Preferences;
  readonly onClose: () => void;
  readonly onSelectChapter: (chapterId: string, blockId?: string) => void;
  readonly onSetView: (view: ViewForm) => void;
  readonly onSetPreferences: (changed: Preferences) => void;
  readonly onOpenFolio: (tab: FolioTab) => void;
  readonly onOpenFind: () => void;
  readonly onToggleChat: () => void;
  readonly onVoice: () => void;
  readonly voiceActive: boolean;
  readonly canSpread: boolean;
  readonly onToggleContents: () => void;
  readonly onBackToLibrary: () => void;
}) {
  const t = useT();
  const offline = useOffline();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveIndex(0);
      return;
    }
    inputRef.current?.focus({ preventScroll: true });
  }, [open]);

  const items = useMemo((): readonly PaletteItem[] => {
    const tools: PaletteItem[] = [
      {
        id: "tool-find",
        section: "tools",
        label: t("find.book"),
        icon: <SearchIcon className="size-4 text-ink2" />,
        run: onOpenFind,
      },
      ...(!shell.usesNativeChrome
        ? [
            {
              id: "tool-contents",
              section: "tools" as const,
              label: t("reader.contents"),
              icon: <ListIcon className="size-4 text-ink2" />,
              run: onToggleContents,
            },
          ]
        : []),
      {
        id: "tool-patches",
        section: "tools",
        label: t("patch.layer"),
        icon: <LayersIcon className="size-4 text-ink2" />,
        run: () => {
          onOpenFolio("patches");
        },
      },
      ...(!readOnly
        ? [
            {
              id: "tool-plan",
              section: "tools" as const,
              label: t("reading.title"),
              icon: <BookOpenIcon className="size-4 text-ink2" />,
              run: () => {
                onOpenFolio("plan");
              },
            },
            {
              id: "tool-study",
              section: "tools" as const,
              label: t("study.title"),
              icon: <FileTextIcon className="size-4 text-ink2" />,
              run: () => {
                onOpenFolio("study");
              },
            },
            {
              id: "tool-rules",
              section: "tools" as const,
              label: t("rules.title"),
              icon: <SlidersHorizontalIcon className="size-4 text-ink2" />,
              run: () => {
                onOpenFolio("rules");
              },
            },
            {
              id: "tool-chat",
              section: "tools" as const,
              label: t("chat.panel"),
              icon: <MessageSquareIcon className="size-4 text-ink2" />,
              run: onToggleChat,
            },
          ]
        : []),
      ...(!offline
        ? [
            {
              id: "tool-versions",
              section: "tools" as const,
              label: t("versions.menu"),
              icon: <HistoryIcon className="size-4 text-ink2" />,
              run: () => {
                onOpenFolio("versions");
              },
            },
          ]
        : []),
      {
        id: "tool-voice",
        section: "tools",
        label: t(voiceActive ? "reader.endVoice" : "reader.voice"),
        icon: <MicIcon className="size-4 text-ink2" />,
        run: onVoice,
      },
      {
        id: "tool-library",
        section: "tools",
        label: t("library.title"),
        icon: <ChevronLeftIcon className="size-4 text-ink2" />,
        run: onBackToLibrary,
      },
    ];

    const currentTheme = resolveTheme(preferences.theme);
    const currentAccent = resolveAccent(preferences.accent);
    const currentAgentColor = resolveAgentColor(preferences.agentColor);
    const currentFont = resolveFontFamily(preferences.fontFamily);
    const currentPageTurnAnimation = resolvePageTurnAnimation(preferences.pageTurnAnimation);
    const appearance: PaletteItem[] = [
      ...(canSpread
        ? [
            {
              id: "two-page",
              section: "appearance" as const,
              label: t("reader.twoPage"),
              ...(view === "pages" && preferences.twoPage ? { detail: "●" } : {}),
              icon: <BookOpenIcon className="size-4 text-ink2" />,
              run: () => {
                if (view !== "pages") onSetView("pages");
                onSetPreferences({ twoPage: view !== "pages" || !preferences.twoPage });
              },
            },
          ]
        : []),
      ...FONT_FAMILIES.map((fontFamily) => ({
        id: `font-${fontFamily}`,
        section: "appearance" as const,
        label: `${t("appearance.font")}: ${t(`appearance.font.${fontFamily}`)}`,
        ...(currentFont === fontFamily ? { detail: "●" } : {}),
        icon: <TypeIcon className="size-4 text-ink2" />,
        run: () => {
          onSetPreferences({ fontFamily });
        },
      })),
      ...THEMES.map((theme) => ({
        id: `theme-${theme}`,
        section: "appearance" as const,
        label: `${t("reader.theme")}: ${t(`theme.${theme}`)}`,
        ...(currentTheme === theme ? { detail: "●" } : {}),
        icon: <PaletteIcon className="size-4 text-ink2" />,
        run: () => {
          onSetPreferences({ theme });
        },
      })),
      ...ACCENT_CHOICES.map((accent) => ({
        id: `accent-${accent}`,
        section: "appearance" as const,
        label: `${t("appearance.accent")}: ${t(`appearance.color.${accent}`)}`,
        ...(currentAccent === accent ? { detail: "●" } : {}),
        icon: <PaletteIcon className="size-4 text-ink2" />,
        run: () => {
          onSetPreferences({ accent });
        },
      })),
      ...AGENT_COLOR_CHOICES.map((agentColor) => ({
        id: `agent-color-${agentColor}`,
        section: "appearance" as const,
        label: `${t("appearance.agentColor")}: ${t(`appearance.color.${agentColor}`)}`,
        ...(currentAgentColor === agentColor ? { detail: "●" } : {}),
        icon: <PaletteIcon className="size-4 text-ink2" />,
        run: () => {
          onSetPreferences({ agentColor });
        },
      })),
      ...(["scroll", "pages"] as const).map((option) => ({
        id: `view-${option}`,
        section: "appearance" as const,
        label: `${t("reader.view")}: ${t(`reader.view.${option}`)}`,
        ...(view === option ? { detail: "●" } : {}),
        icon: <BookOpenIcon className="size-4 text-ink2" />,
        run: () => {
          onSetView(option);
        },
      })),
      ...(view === "pages"
        ? PAGE_TURN_ANIMATIONS.map((option) => ({
            id: `page-turn-${option}`,
            section: "appearance" as const,
            label: `${t("reader.pageTurnAnimation")}: ${t(`reader.pageTurnAnimation.${option}`)}`,
            ...(currentPageTurnAnimation === option ? { detail: "●" } : {}),
            icon: <BookOpenIcon className="size-4 text-ink2" />,
            run: () => {
              onSetPreferences({ pageTurnAnimation: option });
            },
          }))
        : []),
    ];

    const chapterItems: PaletteItem[] = [];
    for (const [index, chapter] of chapters.entries()) {
      const chapterLabel = chapter.title || t("reader.untitledChapter", { number: index + 1 });
      chapterItems.push({
        id: `chapter-${chapter.id}`,
        section: "chapters",
        label: chapterLabel,
        ...(chapter.path === undefined ? {} : { detail: chapter.path }),
        icon:
          chapter.path !== undefined ? (
            <FileTextIcon className="size-4 text-ink3" />
          ) : (
            <BookOpenIcon className="size-4 text-ink3" />
          ),
        run: () => {
          onSelectChapter(chapter.id);
        },
      });
      for (const heading of chapter.headings) {
        if (heading.level > 3) continue;
        if (heading.text.trim() === chapterLabel.trim()) continue;
        chapterItems.push({
          id: `heading-${chapter.id}-${heading.blockId}`,
          section: "chapters",
          label: heading.text,
          ...(chapters.length > 1 ? { detail: chapter.path ?? chapterLabel } : {}),
          icon: <ListIcon className="size-3.5 text-ink3" />,
          run: () => {
            onSelectChapter(chapter.id, heading.blockId);
          },
        });
      }
    }

    return [...tools, ...appearance, ...chapterItems];
  }, [
    t,
    readOnly,
    offline,
    preferences.theme,
    preferences.accent,
    preferences.agentColor,
    preferences.fontFamily,
    preferences.pageTurnAnimation,
    preferences.twoPage,
    onVoice,
    voiceActive,
    canSpread,
    view,
    chapters,
    onToggleContents,
    onOpenFolio,
    onOpenFind,
    onToggleChat,
    onBackToLibrary,
    onSetView,
    onSetPreferences,
    onSelectChapter,
  ]);

  const trimmed = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      trimmed === ""
        ? items
        : items.filter(
            (item) =>
              item.label.toLowerCase().includes(trimmed) ||
              (item.detail?.toLowerCase().includes(trimmed) ?? false),
          ),
    [items, trimmed],
  );

  const clampedIndex = Math.min(activeIndex, Math.max(0, filtered.length - 1));

  if (!open) return null;

  const execute = (item: PaletteItem | undefined): void => {
    if (item === undefined) return;
    onClose();
    item.run();
  };

  const sections: readonly ("tools" | "appearance" | "chapters")[] = [
    "tools",
    "appearance",
    "chapters",
  ];

  return (
    <div
      className="margent-command-scrim fixed inset-0 z-50 flex items-start justify-center bg-[var(--scrim)] px-3 pt-3 sm:px-4 sm:pt-[min(14dvh,6.5rem)]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("reader.commands")}
        className="w-[min(560px,100%)]"
      >
        <GlassSurface radius={20} className="block w-full p-2.5">
          <div className="flex w-full flex-col gap-2">
            <GlassInset className="flex items-center gap-2 rounded-[14px] px-3 py-2.5">
              <SearchIcon className="size-4 shrink-0 text-ink3" aria-hidden="true" />
              <input
                ref={inputRef}
                type="search"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    onClose();
                  } else if (event.key === "ArrowDown") {
                    event.preventDefault();
                    setActiveIndex((index) =>
                      filtered.length === 0 ? 0 : (index + 1) % filtered.length,
                    );
                  } else if (event.key === "ArrowUp") {
                    event.preventDefault();
                    setActiveIndex((index) =>
                      filtered.length === 0 ? 0 : (index - 1 + filtered.length) % filtered.length,
                    );
                  } else if (event.key === "Enter") {
                    event.preventDefault();
                    execute(filtered[clampedIndex]);
                  }
                }}
                placeholder={t("reader.commandsPlaceholder")}
                aria-label={t("reader.commandsPlaceholder")}
                className="w-full min-w-0 border-0 bg-transparent text-[14px] text-ink outline-none placeholder:text-ink3"
              />
              <kbd className="rounded-md border border-line bg-surface px-1.5 py-0.5 font-sans text-[11px] text-ink3 max-sm:hidden">
                ESC
              </kbd>
              <button
                type="button"
                aria-label={t("action.close")}
                onClick={onClose}
                className="relative -mr-1 inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-ink2 after:absolute after:-inset-1 after:content-[''] hover:bg-ink/8 hover:text-ink sm:hidden"
              >
                <XIcon className="size-4" />
              </button>
            </GlassInset>

            <div className="max-h-[min(52dvh,calc(100dvh-var(--safe-area-top)-var(--safe-area-bottom)-7.5rem),380px)] overflow-y-auto overscroll-contain glass-well rounded-[13px] border border-line bg-paper p-1.5">
              {filtered.length === 0 ? (
                <p className="m-0 py-8 text-center text-[13px] text-ink3">
                  {t("reader.commandsEmpty")}
                </p>
              ) : (
                sections.map((section) => {
                  const group = filtered.filter((item) => item.section === section);
                  if (group.length === 0) return null;
                  return (
                    <div key={section} className="mb-1.5 last:mb-0">
                      <p className="m-0 px-2.5 py-1 text-[10.5px] font-semibold tracking-wider text-ink3 uppercase">
                        {t(`reader.commandsSection.${section}`)}
                      </p>
                      {group.map((item) => {
                        const globalIndex = filtered.indexOf(item);
                        const selected = globalIndex === clampedIndex;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className={cn(
                              "flex w-full cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left text-[13.5px] text-ink",
                              selected
                                ? "bg-accent-tint/80 font-medium text-ink"
                                : "hover:bg-ink/5",
                            )}
                            onMouseEnter={() => {
                              setActiveIndex(globalIndex);
                            }}
                            onClick={() => {
                              execute(item);
                            }}
                          >
                            {item.icon}
                            <span className="min-w-0 flex-1 truncate">{item.label}</span>
                            {item.detail !== undefined && (
                              <span className="text-[11px] text-accent">{item.detail}</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </GlassSurface>
      </div>
    </div>
  );
}
