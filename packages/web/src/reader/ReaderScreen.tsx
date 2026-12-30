/**
 * The reader: a full-bleed warm paper document surface with floating Liquid Glass controls,
 * zero fixed sidebars, anchored overlays, centered Folio workbench, non-modal floating chat,
 * and instant Cmd+K command palette.
 *
 * The view shows one chapter at a time. The passage at the top of the view is sent to the service
 * shortly after scrolling stops, when the reader leaves the document, and when the shell asks
 * before it quits or restarts the service, so that the document opens at the same passage again.
 *
 * This component connects the parts of the reader, each of which has a module of its own: loading
 * (`useReadingDocument`), composing (`useComposedDocument`), displaying (`useReaderSurface`),
 * moving (`useChapterNavigation`), and the rules, conversations and annotations on the text.
 */

import {
  assetPath,
  fetchedPath,
  selectionKind,
  type Action,
  type ConversationSeed,
  type ConversationSummary,
  type RuleParameters,
} from "@margent/protocol";
import { toggleReadingPatch, rateExercise, type Anchor } from "@margent/document";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { call } from "../api.js";
import { navigate, TEXT_SIZES, type AppContext, type VersionUpdate } from "../App.js";
import { Button } from "../components/ui/button.js";
import { useT, type Translator } from "../i18n/i18n.js";
import { checkForUpdate } from "../library/describe.js";
import { SettingsDialog } from "../library/SettingsDialog.js";
import type { MeasurementSession } from "../measurement.js";
import { readingLibrary } from "../reading-library.js";
import { shell, type ShellAction } from "../shell.js";
import { resolveTypography } from "../typography.js";
import { resolvePageTurnAnimation } from "../surface/page-transition.js";
import type { PatchView } from "../surface/patches.js";
import { ViewSession } from "./views/session.js";
import type { RenderContext } from "../surface/render.js";
import type { DocumentSurface, ViewForm } from "../surface/surface.js";
import {
  AnswerPopover,
  BlockedActionCard,
  selectionRect,
  type AgentSelection,
} from "./AgentControls.js";
import { AppearancePopover } from "./AppearancePopover.js";
import { listenForReaderGestures } from "./reader-gestures.js";
import { useReadingTools, useSpreadAvailable } from "./useReadingTools.js";
import { LiveVoice, type VoiceMode } from "./voice/LiveVoice.js";
import { ReadingHelp } from "./ReadingHelp.js";
import { DetailGutter } from "./DetailMenu.js";
import { FileNavigation } from "./FileNavigation.js";
import { StudyPanel } from "./Study.js";
import { NoteExport } from "./NoteExport.js";
import { PlanPanel } from "./ReadingPlan.js";
import { ReaderFind } from "./ReaderFind.js";
import { LocationPreview } from "./LocationPreview.js";
import { PageControls } from "./PageControls.js";
import { canWheelTurnAt, scrollsAlongAxis, usePageTurnInput } from "./page-turning.js";
import { CommandPalette } from "./CommandPalette.js";
import { Conversation, type ChatReader } from "./Conversations.js";
import { ExplanationCard } from "./ExplanationCard.js";
import { FloatingChat } from "./FloatingChat.js";
import { FolioDialog } from "./FolioDialog.js";
import { IndexPopover } from "./IndexPopover.js";
import { languageName } from "./languages.js";
import { PROVISIONAL_PREFIX, type OperationTracker } from "./operations.js";
import { NoteEditorDialog, PatchInspectDialog, PatchStatusToasts } from "./PatchControls.js";
import { usePauseReport } from "./pauses.js";
import { ReaderBanners } from "./ReaderBanners.js";
import { ReaderChrome } from "./ReaderChrome.js";
import { ReaderStatus } from "./ReaderStatus.js";
import { ReadingScrubber } from "./ReadingScrubber.js";
import { MakeRulePanel, WordingDialog } from "./RuleControls.js";
import { hasKind, kindOptions, projectGlosses } from "./rules.js";
import { SelectionPill } from "./SelectionPill.js";
import { useBlockedItem } from "./useBlockedItem.js";
import { useChapterNavigation } from "./useChapterNavigation.js";
import { useComposedDocument } from "./useComposedDocument.js";
import { useExplainedTerms } from "./useExplainedTerms.js";
import { useLayerSession } from "./useLayerSession.js";
import { usePassagePreview } from "./usePassagePreview.js";
import { usePositionSaving } from "./usePositionSaving.js";
import { useReaderAnnotations } from "./useReaderAnnotations.js";
import { useReaderChat } from "./useReaderChat.js";
import { useReaderPanels } from "./useReaderPanels.js";
import { useReaderRules } from "./useReaderRules.js";
import { useReaderSelection } from "./useReaderSelection.js";
import { usePublishedChrome, useShellActions, useWindowRequests } from "./useReaderShell.js";
import { useReaderShortcuts } from "./useReaderShortcuts.js";
import { useReaderSurface, type SurfaceHandlers } from "./useReaderSurface.js";
import { useReadingDocument } from "./useReadingDocument.js";
import { useReadingPlace } from "./useReadingPlace.js";
import { useReadingPlan } from "./useReadingPlan.js";
import { useRulePreviews } from "./useRulePreviews.js";
import { EarlierVersionBar, UpdateNotice } from "./VersionControls.js";
import { isBookKind, isSingleChapterScroll, resolveViewForm } from "./view-mode.js";

/** The shortest interval between two displays of streamed text. */
const STREAM_FRAME_MS = 100;

/** A new map would display the chapter again and drop an open preview, although nothing changed. */
const NO_INSERTIONS: PatchView["streaming"] = new Map();

export function ReaderScreen({
  app,
  sourceId,
  tracker,
  measurement,
  earlier,
  update,
  onUpdated,
  onDismissUpdate,
}: {
  app: AppContext;
  sourceId: string;
  /** The operations on the source, which the window follows while it shows the source. */
  tracker: OperationTracker;
  /** The reading session of the source, which counts what the window shows and the reader opens. */
  measurement?: MeasurementSession;
  /** An earlier version of the source, shown read-only, and the block to open it at. */
  earlier?: { readonly versionId: string; readonly blockId?: string };
  /** The new version this window moved to, whose notice it shows. */
  update?: VersionUpdate;
  /** Called when the source gained a version, after the passage at the top was stored. */
  onUpdated: (update: VersionUpdate) => void;
  /** Called when the reader dismisses the update notice. */
  onDismissUpdate: () => void;
}) {
  const t = useT();
  const { offline, connection } = app;
  const readOnly = earlier !== undefined || offline;
  const earlierVersion = earlier?.versionId;
  useEffect(() => {
    readingLibrary.setActive(sourceId);
    return () => {
      readingLibrary.setActive(undefined);
    };
  }, [sourceId]);

  const canvasRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<DocumentSurface | undefined>(undefined);
  const { canSpread, fitsSpread, hingeGap } = useSpreadAvailable(canvasRef);

  const [checkNotice, setCheckNotice] = useState<string>();
  const [inspected, setInspected] = useState<string | undefined>();
  const [voice, setVoice] = useState<VoiceMode>("closed");
  const voiceActive = voice === "active" || voice === "opening";
  const [voiceAnchor, setVoiceAnchor] = useState<Anchor>();
  const openVoice = useCallback(() => {
    setVoiceAnchor(undefined);
    setVoice((current) => (current === "active" || current === "opening" ? "closed" : "opening"));
  }, []);
  const stopVoice = () => {
    setVoice("closed");
    setVoiceAnchor(undefined);
  };

  // The document: its layer, its text, and the place of the window in it.
  const { session, revision } = useLayerSession(sourceId, connection, earlierVersion);
  const chat = useReaderChat({ sourceId, connection, readOnly });
  const place = useReadingPlace();
  const { chapterId, chapterRef, versionRef } = place;
  const { schedule: schedulePosition, flush: flushPosition } = usePositionSaving(
    sourceId,
    versionRef,
    earlierVersion !== undefined,
  );
  const {
    document: document_,
    source,
    state,
    chapterFailures,
    windowRef,
    markRemoved,
  } = useReadingDocument({
    sourceId,
    earlier,
    connection,
    session,
    offline,
    place,
    surfaceRef,
    onUpdated: (next, active) => {
      const top = surfaceRef.current?.topPosition();
      if (top !== undefined) navigation.reportPosition(top);
      void flushPosition().then(() => {
        if (active()) onUpdated(next);
      });
    },
    onRemoved: (title) => {
      app.setNotice(
        title === undefined ? t("library.removedUntitled") : t("library.removed", { title }),
      );
      navigate({ screen: "library" });
    },
  });
  const fiction = document_?.source.fiction ?? false;

  const { preview, setPreview, closeWithin, previewLink } = usePassagePreview();
  const closePreview = useCallback(() => {
    setPreview(undefined);
  }, [setPreview]);
  const closePagePreview = useCallback(() => {
    setPreview((current) => (current?.pageSide ? undefined : current));
  }, [setPreview]);
  const closeCardPreview = useCallback(() => {
    closeWithin(".explanation-card");
  }, [closeWithin]);
  const terms = useExplainedTerms({
    connection,
    sourceId,
    versionId: source?.id,
    offline,
    onClose: closeCardPreview,
  });
  const [readingBlock, setReadingBlock] = useState<string>();
  usePauseReport(connection, sourceId, source?.id, readingBlock);

  const selected = useReaderSelection();
  const { selection, clear: clearSelection } = selected;
  const annotations = useReaderAnnotations(session, clearSelection);
  const blocked = useBlockedItem({ sourceId, versionId: source?.id, session, tracker, t });
  const { forget: forgetChat } = chat;
  const { forgetConversation: forgetBlocked } = blocked;
  const closeConversation = useCallback(
    (id: string) => {
      setPreview((current) => (current?.conversationId === id ? undefined : current));
      forgetBlocked(id);
      forgetChat(id);
    },
    [setPreview, forgetBlocked, forgetChat],
  );

  // The appearance and the form of the view.
  const typography = useMemo(
    () => resolveTypography(app.preferences, shell),
    [
      app.preferences.fontFamily,
      app.preferences.textSize,
      app.preferences.lineHeight,
      app.preferences.paragraphSpacing,
      app.preferences.letterSpacing,
      app.preferences.contentWidth,
      app.preferences.textAlign,
    ],
  );
  const textSize = typography.textSize;
  const pageTurnAnimation = resolvePageTurnAnimation(app.preferences.pageTurnAnimation);
  const sourceKind = document_?.source.kind;
  const bookSource = sourceKind !== undefined && isBookKind(sourceKind);
  const fileSetSource = sourceKind === "markdownSet";
  const singleChapterScroll = sourceKind !== undefined && isSingleChapterScroll(sourceKind);
  // Session-local override when the reader switches a non-book document out of scrolling mode.
  const [documentViewOverride, setDocumentViewOverride] = useState<ViewForm | undefined>();
  const viewForm: ViewForm =
    sourceKind === undefined
      ? "scroll"
      : resolveViewForm(sourceKind, app.preferences.view, documentViewOverride);
  const changeViewForm = (next: ViewForm) => {
    if (bookSource) app.setPreferences({ view: next });
    else setDocumentViewOverride(next);
  };
  const stepTextSize = (direction: 1 | -1): void => {
    const sizes: readonly number[] = TEXT_SIZES;
    const current = sizes.indexOf(textSize);
    const target =
      sizes[Math.min(sizes.length - 1, Math.max(0, (current === -1 ? 2 : current) + direction))];
    if (target !== undefined) app.setPreferences({ textSize: target });
  };

  const rules = useReaderRules({
    sourceId,
    connection,
    readOnly,
    readingSession: measurement?.id,
    shownVersion: source?.id,
    versionRef,
    surfaceRef,
    containerRef,
    t,
  });
  const { readingView } = rules;
  const modelAvailable = app.agent.status && app.agent.status.model !== null;
  const panels = useReaderPanels(rules.holdView);

  // Streamed text is displayed at most once per frame interval.
  const [operationRevision, setOperationRevision] = useState(0);
  useEffect(() => {
    let timer = 0;
    let shown = 0;
    const show = (): void => {
      timer = 0;
      shown = performance.now();
      setOperationRevision((value) => value + 1);
    };
    const unsubscribe = tracker.onChange(() => {
      if (timer !== 0) return;
      timer = window.setTimeout(show, Math.max(0, STREAM_FRAME_MS - (performance.now() - shown)));
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [tracker]);
  // The layer of the view: the session's layer with a provisional patch for each operation that
  // is streaming into the document. An earlier version shows its stored layer alone.
  const viewLayer = useMemo(
    () =>
      readOnly
        ? session.layer
        : projectGlosses(
            tracker.provisional(session.layer, session.versionId),
            rules.session.glosses,
          ),
    [tracker, session, readOnly, revision, operationRevision, rules.session.glosses],
  );
  // Operation changes are shown at a limited rate, so a commit can reach the layer first. Reading
  // both in one render keeps the operation's end from displaying the chapter a second time.
  const streaming = useMemo(() => {
    const insertions = tracker
      .runningOn(readOnly ? undefined : session.versionId)
      .flatMap((operation) =>
        operation.insertion
          ? [[`${PROVISIONAL_PREFIX}${operation.id}`, operation.insertion] as const]
          : [],
      );
    return insertions.length > 0 ? new Map(insertions) : NO_INSERTIONS;
  }, [tracker, session, readOnly, revision, operationRevision]);

  const reading = useComposedDocument({ document: document_, source, layer: viewLayer, readOnly });
  const { composed, chapters, leafIndex, chapterOf, originalChapterOf, detached } = reading;
  const { localDetails, setLocalDetails } = reading;
  useLayoutEffect(() => {
    if (!composed) return;
    surfaceRef.current?.setOutline(chapters);
    windowRef.current?.arrange(composed.chapterOrder, composed.dependencies);
  }, [composed, chapters, windowRef]);

  const previews = useRulePreviews({
    rules: rules.session,
    patches: session.layer.patches,
    chapterOf: originalChapterOf,
    onEditWording: rules.editWording,
    onError: rules.reportError,
  });
  const context = useMemo(
    () => renderContext(sourceId, source?.id ?? "", document_?.source.language, t),
    [sourceId, source?.id, document_?.source.language, t],
  );
  const { show: showChat, setDraft, setThreadHosts, threadHost, visibleThreads } = chat;
  const { clearBox } = selected;
  const { openRoute } = panels;
  const traceHistory = useMemo(() => {
    if (readOnly || !viewLayer.patches.some((p) => p.operation === "trace" && p.enabled)) return;
    return { entries: chat.entries ?? [], visits: terms.visits ?? [], open: showChat };
  }, [viewLayer, readOnly, chat.entries, terms.visits, showChat]);
  /** The moves that a patch in the view asks for, which the navigation below supplies. */
  const moves =
    useRef<Pick<ReturnType<typeof useChapterNavigation>, "jump" | "showStep">>(undefined);
  const patchView = useMemo(
    (): PatchView | undefined =>
      source === undefined || composed === undefined
        ? undefined
        : {
            source,
            readOnly,
            layer: viewLayer,
            composed,
            ...(document_ && { outline: document_.chapters }),
            ...(document_?.flagged === undefined ? {} : { flagged: document_.flagged }),
            streaming,
            ...(traceHistory && { traceHistory }),
            visibleThreads,
            threadHost,
            threads: setThreadHosts,
            follow: (patch) => {
              measurement?.opened(patch.id, "follow");
              clearBox();
              setDraft({ anchor: patch.anchor, seed: { kind: "patch", patchId: patch.id } });
            },
            t,
            startReading: (reference) => moves.current?.jump(reference.blockId, 0, reference),
            showStep: (patch, point) => moves.current?.showStep(patch, point),
            inspectRoute: openRoute,
            inspect: (patch) => {
              measurement?.opened(patch.id, "inspect");
              setInspected(patch.id);
            },
            measure: (patch, how) => {
              if (how === "open") measurement?.opened(patch.id, how);
              else measurement?.inspected(patch, how);
            },
            rate: (patch, remembered) => {
              if (patch.operation === "exercise")
                void session.change(rateExercise(patch, remembered, Date.now()));
            },
            toggle: (patch) => {
              if (readOnly) {
                if (patch.operation === "detail")
                  setLocalDetails((previous) => new Map(previous).set(patch.id, false));
                return;
              }
              void session.change(toggleReadingPatch(session.layer, patch));
            },
            pin: (patch) => {
              void session.change({
                operations: [{ type: "setPinned", patchId: patch.id, pinned: !patch.pinned }],
              });
            },
            dismiss: (patch) => {
              void session.change({
                operations: [{ type: "remove", patchId: patch.id, expected: patch }],
              });
            },
            ...(readOnly ? {} : { previews }),
            glosses: rules.glosses,
          },
    [
      source,
      readOnly,
      composed,
      viewLayer,
      document_?.chapters,
      document_?.flagged,
      streaming,
      traceHistory,
      visibleThreads,
      threadHost,
      setThreadHosts,
      setDraft,
      clearBox,
      openRoute,
      setLocalDetails,
      session,
      t,
      previews,
      rules.glosses,
      measurement,
    ],
  );

  // The surface and the moves on it.
  const surfaceHandlers = useRef<SurfaceHandlers>(undefined);
  const { page, pageRef, trackpadRef } = useReaderSurface({
    surfaceRef,
    containerRef,
    hostRef,
    toolbarRef,
    handlers: surfaceHandlers,
    chapters: composed?.chapters,
    typography,
    pageTurnAnimation,
    viewForm,
    spread: canSpread && fitsSpread && app.preferences.twoPage === true,
    hingeGap,
  });
  const navigation = useChapterNavigation({
    sourceId,
    source,
    session,
    tracker,
    readOnly,
    reading,
    view: patchView,
    context,
    typography,
    place,
    surfaceRef,
    windowRef,
    pageRef,
    trackpadRef,
    schedulePosition,
    onReadingBlock: setReadingBlock,
    closePreview,
    closePagePreview,
    closeTerm: terms.close,
  });
  const { openChapter, position, captureReturn, jump, turnPage } = navigation;
  moves.current = navigation;
  usePageTurnInput(containerRef, viewForm === "pages", turnPage);
  useEffect(() => {
    if (source?.id) surfaceRef.current?.setExplainedTerms(terms.terms ?? [], sourceId, source.id);
  }, [terms.terms, sourceId, source?.id]);
  useEffect(() => {
    if (chapterId) windowRef.current?.prefetch(chapterId);
  }, [chapterId, source?.id, windowRef]);

  const navigateTo = useRef({ jump, revealChat: chat.reveal });
  navigateTo.current = { jump, revealChat: chat.reveal };
  useEffect(
    () =>
      connection.onMessage((message) => {
        if (message.type !== "navigate" || message.sourceId !== sourceId) return;
        const { blockId } = message.target;
        if (message.kind === "jump") {
          navigateTo.current.jump(blockId);
          return;
        }
        const { conversationId, messageId } = message;
        navigateTo.current.revealChat(conversationId);
        setPreview({ blockId, conversationId, messageId });
      }),
    [connection, sourceId, setPreview],
  );

  // What covers the document, and the tools around it.
  const windowsChrome = shell.usesWindowsChrome;
  const iosChrome = shell.usesIOSChrome;
  const [mobileToolsVisible, setMobileToolsVisible] = useState(false);
  const selectionOverlayOpen =
    (!readOnly && (selection !== undefined || selected.marker !== undefined)) ||
    (offline && shell.usesAndroidChrome && selection !== undefined);
  const popover =
    !readOnly && tracker.popover?.versionId === session.versionId ? tracker.popover : undefined;
  const blockingOverlayOpen =
    app.findOpen ||
    voice === "prompt" ||
    panels.settingsOpen ||
    panels.folioTab !== undefined ||
    panels.commandsOpen ||
    (windowsChrome &&
      (selectionOverlayOpen ||
        chat.draft !== undefined ||
        terms.marker !== undefined ||
        popover !== undefined)) ||
    (iosChrome &&
      ((chat.open && !earlier) ||
        chat.draft !== undefined ||
        annotations.reanchoring !== undefined ||
        terms.marker !== undefined ||
        popover !== undefined)) ||
    inspected !== undefined ||
    annotations.editor !== undefined ||
    rules.editing ||
    rules.draft !== undefined ||
    blocked.item !== undefined;
  const hostOverlayOpen = blockingOverlayOpen || (iosChrome && selectionOverlayOpen);
  const overlayOpen =
    hostOverlayOpen ||
    panels.appearanceOpen ||
    panels.tocOpen ||
    chat.open ||
    selectionOverlayOpen ||
    preview?.pageSide !== undefined;
  const tools = useReadingTools(overlayOpen, () => {
    setCheckNotice(t("reader.fullscreenFailed"));
  });
  const toolsVisible =
    tools.visible ||
    panels.tocOpen ||
    panels.appearanceOpen ||
    state === "failed" ||
    state === "notFound";
  useLayoutEffect(() => {
    if (toolsVisible && document.activeElement?.classList.contains("reader-tools-toggle")) {
      toolbarRef.current?.querySelector("button")?.focus({ preventScroll: true });
    }
  }, [toolsVisible]);
  const turnPageRef = useRef(turnPage);
  turnPageRef.current = turnPage;
  useEffect(() => {
    const container = containerRef.current;
    if (container === null || overlayOpen) return;
    return listenForReaderGestures(container, {
      toggleTools: tools.toggle,
      hideTools: tools.hide,
      edgeHover: tools.edgeHover,
      pages: viewForm === "pages",
      animation: pageTurnAnimation,
      surface: () => surfaceRef.current,
      turn: (direction) => {
        turnPageRef.current(direction, { animate: !shell.usesAndroidChrome });
      },
      canSwipe: (target) => !scrollsAlongAxis(target, container, true),
    });
  }, [viewForm, pageTurnAnimation, overlayOpen, tools.toggle, tools.hide, tools.edgeHover]);

  surfaceHandlers.current = {
    onPosition: navigation.reportPosition,
    onChapterNeeded: (id) => {
      if (!place.moveRef.current) void windowRef.current?.focus(id);
    },
    onPreview: (blockId, link) => {
      previewLink(blockId, link, tools.hide);
    },
    onNavigate: (blockId) => void navigation.followLink(blockId),
    onBlocked: blocked.openInDocument,
    onMarker: (marker) => {
      if (marker) terms.open(marker);
      else terms.close();
    },
    onReadingView: rules.reportView,
    onPatchesShown: (patchIds) => {
      const shown = navigation.viewRef.current?.layer.patches;
      if (measurement === undefined || shown === undefined || patchIds.length === 0) return;
      const inView = new Set(patchIds);
      measurement.displayed(
        shown.filter((patch) => inView.has(patch.id) && !patch.id.startsWith(PROVISIONAL_PREFIX)),
      );
    },
    onSelection: (range, marker) => {
      selected.select(range, marker, navigation.viewRef.current, fiction);
    },
  };

  const goBackToLibrary = () => {
    navigate({ screen: "library" });
  };
  const toggleChat = () => {
    chat.setOpen((open) => !open);
  };
  const ruleCount = rules.session.rules?.length ?? 0;
  const patchCount = session.layer.patches.length;
  usePublishedChrome({
    source: document_?.source,
    chapters,
    chapterId,
    page,
    ready: state === "ready",
    overlayOpen: hostOverlayOpen,
    voiceActive,
    preferences: app.preferences,
    readOnly: earlierVersion !== undefined,
    canGoBack: navigation.canGoBack,
    detachedCount: detached.size,
    ruleCount,
    patchCount,
    chatOpen: chat.open,
    view: viewForm,
    toolsVisible,
    canSpread,
    twoPage: app.preferences.twoPage === true,
    isBook: bookSource,
    isFileSet: fileSetSource,
  });
  useWindowRequests({
    session,
    readOnly,
    flushPosition,
    closeMeasurement: () => measurement?.close(),
    stopVoice,
  });
  useReaderShortcuts({
    goBack: navigation.canGoBack ? navigation.goBack : goBackToLibrary,
    stepTextSize,
    openPatches: () => {
      panels.openFolio("patches");
    },
    toggleCommands: () => {
      panels.closeToolbarPanels();
      panels.toggleCommands();
    },
    toggleContents: () => {
      if (windowsChrome) shell.toggleWindowsContents();
      else panels.toggleContents();
    },
    toggleChat: readOnly ? undefined : toggleChat,
  });
  const openPassage = (chapter: string, blockId: string | undefined) => {
    openChapter(
      chapter,
      blockId === undefined ? undefined : { blockId, offset: 0 },
      blockId !== undefined,
    );
  };
  useShellActions((action: ShellAction) => {
    switch (action.type) {
      case "readerToolsVisibility":
        setMobileToolsVisible(action.visible);
        break;
      case "toggleReaderTools":
        tools.toggle();
        break;
      case "toggleSpread":
        if (canSpread && viewForm === "pages")
          app.setPreferences({ twoPage: !app.preferences.twoPage });
        break;
      case "toggleVoice":
        openVoice();
        break;
      case "stopVoice":
        stopVoice();
        break;
      case "navigateLibrary":
        goBackToLibrary();
        break;
      case "openChapter":
        openPassage(action.chapterId, action.blockId);
        break;
      case "goBack":
        navigation.goBack();
        break;
      case "openFolio":
        if (!offline || (action.tab !== "versions" && action.tab !== "rules"))
          panels.openFolio(action.tab);
        break;
      case "toggleChat":
        if (!readOnly) toggleChat();
        break;
      case "openCommandPalette":
        panels.toggleCommands();
        break;
      case "openLibrarySettings":
        panels.openSettings(action.section);
        break;
      case "stepTextSize":
        stepTextSize(action.direction);
        break;
      case "setView":
        changeViewForm(action.view);
        break;
      case "turnPage": {
        const container = containerRef.current;
        if (viewForm !== "pages" || container === null) break;
        if (action.x !== undefined && action.y !== undefined) {
          const hit = document.elementFromPoint(action.x, action.y);
          if (!canWheelTurnAt(hit, container, action.axis === "x")) break;
        }
        turnPage(action.direction);
        break;
      }
      case "pageTurnGesture": {
        const container = containerRef.current;
        const surface = surfaceRef.current;
        if (viewForm !== "pages" || container === null || surface === undefined) {
          trackpadRef.current.reset();
          break;
        }
        trackpadRef.current.handle(action, {
          container,
          surface,
          animated: pageTurnAnimation !== "none",
          turn: (direction, options) => {
            turnPageRef.current(direction, options);
          },
        });
        break;
      }
      case "checkForUpdates":
        if (!offline && document_?.source !== undefined) {
          void checkForUpdate(t, document_.source).then(setCheckNotice);
        }
        break;
      case "setLibraryFilter":
      case "setLibrarySearch":
      case "import":
        break;
    }
  });

  const startOperation = (
    action: Action,
    language?: string,
    target: AgentSelection | undefined = selection,
  ): void => {
    const versionId = session.versionId;
    if (target === undefined || versionId === undefined) return;
    const top = surfaceRef.current?.topPosition();
    const chapter = chapterRef.current;
    const rect = selectionRect();
    void tracker.start({
      request: {
        versionId,
        action,
        selection: { kind: target.kind, anchor: target.anchor, text: target.text },
        readerLanguage: t.language,
        ...(measurement && { readingSession: measurement.id }),
        ...(top === undefined || chapter === undefined
          ? {}
          : { position: { chapterId: chapter, ...top } }),
        ...(language === undefined ? {} : { language }),
      },
      ...(rect === undefined ? {} : { rect }),
      expect: (transactionId) => {
        session.expect(transactionId);
      },
    });
    clearSelection();
  };

  const startChat = async (
    message: string,
    passage?: { anchor: Anchor; seed?: ConversationSeed },
  ) => {
    if (!source) throw new Error("The source is unavailable");
    const top = position();
    const response = await call(
      "startConversation",
      { sourceId },
      {
        versionId: source.id,
        scope: passage ? { kind: "passage", anchor: passage.anchor } : { kind: "global" },
        message,
        readerLanguage: t.language,
        ...(passage?.seed && { seed: passage.seed }),
        ...(top && { position: top }),
        ...(measurement && { readingSession: measurement.id }),
      },
    );
    if (!response) throw new Error("Missing conversation");
    if (passage) {
      if (passage.seed?.kind === "operation") tracker.dismissPopover();
      setDraft(undefined);
      clearSelection();
      chat.openThread(response.conversationId);
    } else {
      chat.select(response.conversationId);
    }
  };

  const followLink = (link: HTMLAnchorElement) => surfaceRef.current?.followLink(link);
  const chatReader: ChatReader = {
    sourceId,
    versionId: source?.id ?? "",
    connection,
    context,
    position,
    readingSession: measurement?.id,
    hasLocation: (blockId) => chapterOf.has(blockId),
    onLink: followLink,
    onBlocked: blocked.openInConversation,
  };

  const card = preview && (
    <LocationPreview
      passage={preview}
      locations={reading.locations}
      chapters={windowRef}
      chapterOf={originalChapterOf}
      single={fiction}
      context={context}
      onLink={followLink}
      onJump={jump}
      onClose={closePreview}
      onSourceRemoved={markRemoved}
    />
  );

  const conversation = (id: string, thread: boolean) => (
    <Conversation
      key={id}
      id={id}
      reader={chatReader}
      thread={thread}
      readOnly={earlierVersion !== undefined}
      replyDisabled={
        offline || chat.entries?.find((entry) => entry.id === id)?.passagePending === true
      }
      onClose={closeConversation}
      preview={
        preview?.conversationId === id && preview.messageId
          ? { messageId: preview.messageId, card }
          : undefined
      }
    />
  );

  const openChatEntry = async (entry: ConversationSummary): Promise<void> => {
    const patch = entry.passageUnavailable
      ? undefined
      : session.layer.patches.find(
          (candidate) =>
            candidate.id === entry.patchId &&
            candidate.operation === "conversation" &&
            candidate.conversationId === entry.id,
        );
    const chapter = patch && chapterOf.get(patch.anchor.blockId);
    const status = patch && composed?.patches.get(patch.id)?.status;
    const unavailable =
      entry.scope === "passage" && (!chapter || status === "collapsed" || detached.has(patch.id));
    if (!patch || unavailable) {
      if (entry.patchId !== undefined) measurement?.opened(entry.patchId, "open");
      chat.setActive(entry.id);
      return;
    }
    if (
      !patch.enabled &&
      !(await session.change({
        operations: [{ type: "setEnabled", patchId: patch.id, enabled: true }],
      }))
    ) {
      return;
    }
    if (chapter) openChapter(chapter, { blockId: patch.anchor.blockId, offset: 0 }, true);
    chat.setOpen(false);
    chat.openThread(entry.id);
    measurement?.opened(patch.id, "open");
  };

  const plan = useReadingPlan({
    session,
    connection,
    sourceId,
    source,
    readingSession: measurement?.id,
    position: () => {
      const last = readingView.current?.last;
      const owner = last && chapterOf.get(last);
      return last && owner ? { chapterId: owner, blockId: last, offset: 0 } : position();
    },
    openChapter,
    chapterOf,
    originalChapterOf,
    chapterId,
    reopen: (anchor) => {
      panels.setStudySelection(anchor);
      panels.openFolio(anchor ? "study" : "plan");
    },
    composed,
    resetReveal: () => {
      reading.setRevealed(undefined);
    },
    close: () => {
      tools.hide();
      panels.closeFolio();
      clearSelection();
    },
    readOnly,
  });
  const activeChapter = source?.chapters.find((entry) => entry.id === chapterId);
  const selectedBlock =
    selection === undefined ? undefined : leafIndex?.get(selection.anchor.blockId)?.block;
  const selectedOptions = selectedBlock === undefined ? undefined : kindOptions([selectedBlock]);
  const selectionRuleOptions =
    selectedOptions !== undefined && hasKind(selectedOptions) ? selectedOptions : undefined;
  const createPreview = async (parameters: RuleParameters, wording: string): Promise<void> => {
    const versionId = session.versionId ?? source?.id;
    if (rules.draft === undefined || versionId === undefined) return;
    await rules.session.create({
      versionId,
      parameters,
      wording,
      scope: { kind: "block", blockId: rules.draft.blockId },
    });
    rules.setDraft(undefined);
    clearSelection();
  };

  const index = chapters.findIndex((chapter) => chapter.id === chapterId);
  const currentChapter = index >= 0 ? chapters[index] : undefined;
  const previous = index > 0 ? chapters[index - 1] : undefined;
  const next = index >= 0 ? chapters[index + 1] : undefined;
  const chapterTitle = (id: string): string => {
    const pos = chapters.findIndex((chapter) => chapter.id === id);
    const title = chapters[pos]?.title;
    return title !== undefined && title !== ""
      ? title
      : t("reader.untitledChapter", { number: Math.max(pos, 0) + 1 });
  };
  const retryChapter = (id: string) => {
    const shown = chapterRef.current;
    const indexOf = (key: string) => chapters.findIndex((chapter) => chapter.id === key);
    if (place.moveRef.current?.id === id || !shown) void windowRef.current?.focus(id);
    else if (Math.abs(indexOf(shown) - indexOf(id)) <= 1) windowRef.current?.prefetch(shown);
    else openChapter(id);
  };

  const scrubberBlockIds = useMemo(
    () => (singleChapterScroll ? (currentChapter?.blockIds ?? []) : reading.blockIds),
    [singleChapterScroll, currentChapter, reading.blockIds],
  );
  const scrubberChapters = useMemo(
    () =>
      singleChapterScroll
        ? []
        : chapters.map((chapter, idx) => ({
            id: chapter.id,
            title: chapter.title || t("reader.untitledChapter", { number: idx + 1 }),
          })),
    [singleChapterScroll, chapters, t],
  );

  const inspectedPatch =
    annotations.editor === undefined
      ? session.layer.patches.find((entry) => entry.id === inspected)
      : undefined;

  return (
    <div
      ref={canvasRef}
      className="paper-canvas relative flex h-full w-full flex-col overflow-hidden bg-paper"
      data-tools={toolsVisible ? "visible" : "hidden"}
      data-native-titlebar={shell.usesNativeChrome || undefined}
      data-native-pagination={
        (viewForm === "pages" &&
          !hostOverlayOpen &&
          (iosChrome ? mobileToolsVisible : windowsChrome && toolsVisible)) ||
        undefined
      }
      data-book-fold={hingeGap > 0 || undefined}
      style={{ "--hinge-gap": `${String(hingeGap)}px` } as CSSProperties}
    >
      {!iosChrome && (
        <button
          type="button"
          className="reader-tools-toggle"
          aria-expanded={toolsVisible}
          onClick={tools.toggle}
        >
          {t(toolsVisible ? "reader.hideTools" : "reader.showTools")}
        </button>
      )}
      <ReaderFind
        app={app}
        sourceId={sourceId}
        versionId={earlierVersion}
        shownVersion={source?.id}
        ready={state === "ready" && (readOnly || session.ready) && chapterId !== undefined}
        onVisit={(hit) => {
          const patchExists = () =>
            hit.patchId === undefined ||
            session.layer.patches.some((patch) => patch.id === hit.patchId);
          if (!patchExists()) {
            setCheckNotice(t("reader.matchUnavailable"));
            return;
          }
          setPreview(undefined);
          if (hit.chapterId === null) {
            if (hit.patchId) setInspected(hit.patchId);
            return;
          }
          const capture = captureReturn();
          openChapter(
            hit.chapterId,
            { blockId: hit.blockId, offset: hit.kind === "source" ? hit.offset : 0 },
            true,
            () => {
              if (!patchExists()) {
                setCheckNotice(t("reader.matchUnavailable"));
                return;
              }
              capture?.();
              if (hit.patchId) setInspected(hit.patchId);
              else if (!surfaceRef.current?.markMatch(hit.blockId, hit.offset, hit.match))
                setPreview({ blockId: hit.blockId, match: hit });
            },
          );
        }}
      />
      <ReaderChrome
        toolbarRef={toolbarRef}
        title={document_?.source.title}
        authors={document_?.source.authors ?? []}
        chapterTitle={chapterId === undefined ? undefined : chapterTitle(chapterId)}
        chapterPath={currentChapter?.path}
        chapterIndex={index}
        chapterCount={chapters.length}
        isFileSet={fileSetSource}
        readOnly={earlierVersion !== undefined}
        canGoBack={navigation.canGoBack}
        tocOpen={panels.tocOpen}
        appearanceOpen={panels.appearanceOpen}
        chatOpen={chat.open}
        fullscreen={tools.fullscreen}
        onFullscreen={tools.toggleFullscreen}
        onVoice={openVoice}
        voiceActive={voiceActive}
        patchCount={patchCount}
        detachedCount={detached.size}
        ruleCount={ruleCount}
        onBackToLibrary={goBackToLibrary}
        onGoBack={navigation.goBack}
        onToggleToc={panels.toggleToc}
        onToggleAppearance={panels.toggleAppearance}
        onOpenFolio={panels.openFolio}
        onToggleChat={toggleChat}
        onOpenCommands={() => {
          panels.closeToolbarPanels();
          panels.setCommandsOpen(true);
        }}
        onOpenFind={() => {
          panels.closeToolbarPanels();
          app.openFind();
        }}
      />

      {!shell.usesNativeChrome && !windowsChrome && (
        <>
          <IndexPopover
            open={panels.tocOpen}
            anchor={panels.tocAnchor}
            isFileSet={fileSetSource}
            chapters={chapters}
            current={chapterId}
            onSelect={openPassage}
            onClose={() => {
              panels.setTocOpen(false);
            }}
          />
          <AppearancePopover
            open={panels.appearanceOpen}
            canSpread={canSpread}
            textSize={textSize}
            view={viewForm}
            preferences={app.preferences}
            onStepTextSize={stepTextSize}
            onSetView={changeViewForm}
            onSetPreferences={app.setPreferences}
            onClose={() => {
              panels.setAppearanceOpen(false);
            }}
          />
        </>
      )}

      <ReaderBanners
        version={
          (earlierVersion !== undefined || update !== undefined) && (
            <>
              {earlierVersion !== undefined && (
                <EarlierVersionBar sourceId={sourceId} versionId={earlierVersion} />
              )}
              {update !== undefined && (
                <UpdateNotice
                  update={update}
                  detachedNow={composed !== undefined && session.ready ? detached.size : undefined}
                  onShowDetached={() => {
                    panels.openFolio("detached");
                  }}
                  onDismiss={onDismissUpdate}
                />
              )}
            </>
          )
        }
        notice={checkNotice}
        onDismissNotice={() => {
          setCheckNotice(undefined);
        }}
        failedChapters={chapterFailures}
        titleOf={chapterTitle}
        onRetryChapter={retryChapter}
        connection={connection.mobileHost ? undefined : app.connectionState}
        layerError={session.error}
      />

      <div ref={containerRef} className="reader-scroll relative min-h-0 flex-1">
        {state === "notFound" && (
          <p className="mt-28 text-center text-ink2">{t("reader.notFound")}</p>
        )}
        {state === "failed" && (
          <p className="mx-6 mt-28 text-center text-ink2">
            {t(offline ? "reader.bookOffline" : "reader.loadFailed")}
          </p>
        )}
        <div
          className="reader-page"
          style={{ "--doc-width": `${String(typography.contentWidthPx)}px` } as CSSProperties}
        >
          <div ref={hostRef} />
          {state === "ready" &&
            viewForm === "scroll" &&
            singleChapterScroll &&
            (previous !== undefined || next !== undefined) && (
              <FileNavigation
                previous={previous}
                next={next}
                width={typography.contentWidthPx}
                titleOf={chapterTitle}
                onOpen={openChapter}
              />
            )}
        </div>
        {state === "ready" && viewForm === "pages" && (
          <PageControls
            page={page}
            hasPrevious={previous !== undefined}
            hasNext={next !== undefined}
            onEdge={tools.hide}
            onTurn={turnPage}
          />
        )}
      </div>

      {!readOnly && plan.routeControls && (
        <div className="reading-path-controls flex shrink-0 justify-center px-2 pb-2">
          {plan.routeControls}
        </div>
      )}
      <LiveVoice
        mode={voice}
        app={app}
        onSettings={() => {
          if (!shell.openSettings("models")) panels.openSettings("models");
        }}
        reader={{
          sourceId,
          versionId: state === "ready" ? session.versionId : undefined,
          connection,
          readerLanguage: t.language,
          ...(measurement && { readingSession: measurement.id }),
          context: () => {
            const top = position();
            return {
              pages: viewForm === "pages",
              ...(top && { position: top }),
              ...(voiceAnchor && { anchor: voiceAnchor }),
            };
          },
          turn: (direction, signal) =>
            new Promise<boolean>((resolve) => {
              if (signal.aborted || viewForm !== "pages" || place.moveRef.current) {
                resolve(false);
                return;
              }
              const cancel = () => {
                resolve(false);
              };
              signal.addEventListener("abort", cancel, { once: true });
              turnPage(direction, {
                moved: (success) => {
                  signal.removeEventListener("abort", cancel);
                  resolve(success);
                },
              });
            }),
        }}
        readOnly={readOnly}
        selection={voiceAnchor?.quote}
        onClear={() => {
          setVoiceAnchor(undefined);
        }}
        onMode={(next) => {
          if (next === "active") tools.hide();
          if (next === "closed") setVoiceAnchor(undefined);
          setVoice(next);
        }}
      />
      <ReadingScrubber
        containerRef={containerRef}
        blockIds={scrubberBlockIds}
        chapters={scrubberChapters}
        patches={session.layer.patches}
        visible={
          (iosChrome ? mobileToolsVisible && !hostOverlayOpen : toolsVisible) &&
          state === "ready" &&
          viewForm === "scroll"
        }
        onJumpToBlock={jump}
      />

      {!readOnly && modelAvailable && source && leafIndex && session.ready && (
        <ReadingHelp
          key={source.id}
          sourceId={sourceId}
          versionId={source.id}
          index={leafIndex}
          session={session}
          connection={connection}
          host={hostRef}
          first={readingBlock ?? readingView.current?.first}
          selection={selection?.anchor}
          last={() => readingView.current?.last}
          paused={
            blockingOverlayOpen ||
            voiceActive ||
            !!plan.pending ||
            panels.appearanceOpen ||
            panels.tocOpen ||
            chat.open ||
            popover !== undefined ||
            tracker.runningOn(session.versionId).length > 0
          }
          explain={({ anchor }) => {
            startOperation("explain", undefined, {
              anchor,
              kind: selectionKind(source, session.layer, anchor, fiction),
              text: anchor.quote,
            });
          }}
        />
      )}
      {!readOnly && leafIndex && !overlayOpen && !selection && (
        <DetailGutter host={containerRef} index={leafIndex} plan={plan} />
      )}
      <SelectionPill
        onAnalyze={(kind, selection) => {
          void plan.run(
            kind === "trace" ? { kind, selection } : { kind, scope: "selection", selection },
          );
        }}
        onStudy={(anchor) => {
          panels.setStudySelection(anchor);
          clearSelection();
          panels.openFolio("study");
        }}
        detail={
          selectedBlock &&
          (selectedBlock.type === "paragraph" ||
            (selectedBlock.type === "heading" && plan.headings.has(selectedBlock.id)))
            ? {
                plan,
                target: {
                  scope: selectedBlock.type === "heading" ? "section" : "paragraph",
                  blockId: selectedBlock.id,
                },
              }
            : undefined
        }
        readOnly={readOnly}
        reanchoring={annotations.reanchoring !== undefined}
        selection={rules.draft !== undefined ? undefined : selection}
        anchorBox={selected.box}
        draft={chat.draft}
        hasRuleOption={selectionRuleOptions !== undefined}
        firstSelectionAction={
          selected.marker &&
          !chat.draft &&
          !rules.draft && (
            <Button
              variant="inset"
              size="sm"
              className="h-8 rounded-full px-2.5 text-[12.5px] font-medium text-agent"
              onClick={() => {
                terms.open(selected.marker);
              }}
            >
              {t("memory.before")}
            </Button>
          )
        }
        onAnchorHere={(anchor) => {
          void annotations.reanchorTo(anchor);
        }}
        onHighlight={(anchor) => {
          void annotations.highlight(anchor);
        }}
        onAddNote={(anchor) => {
          annotations.setEditor({ anchor, text: "" });
        }}
        voiceActive={voiceActive}
        onVoice={(anchor) => {
          setVoiceAnchor(anchor);
          clearSelection();
          if (!voiceActive) setVoice("opening");
        }}
        onAgentAction={startOperation}
        onOpenAsk={(anchor) => {
          setDraft({ anchor });
        }}
        onOpenRule={(blockId) => {
          if (selectionRuleOptions !== undefined) {
            rules.setDraft({ blockId, options: selectionRuleOptions });
          }
        }}
        onSendAsk={(message) => startChat(message, chat.draft)}
        onCloseAsk={() => {
          setDraft(undefined);
        }}
        onClearSelection={clearSelection}
      />

      {rules.draft && (
        <MakeRulePanel
          key={rules.draft.blockId}
          options={rules.draft.options}
          onSubmit={createPreview}
          onClose={() => {
            rules.setDraft(undefined);
          }}
        />
      )}

      <FolioDialog
        tab={panels.folioTab}
        study={
          chapterId && (
            <StudyPanel
              plan={plan}
              chapterId={
                (panels.studySelection && chapterOf.get(panels.studySelection.blockId)) ?? chapterId
              }
              selection={panels.studySelection}
              clear={() => {
                panels.setStudySelection(undefined);
              }}
              detached={detached}
              jump={(id) => {
                panels.closeFolio();
                jump(id);
              }}
            />
          )
        }
        notes={document_ && <NoteExport book={document_} layer={session.layer} />}
        plan={
          activeChapter && (
            <PlanPanel
              key={activeChapter.id}
              requestedRoute={panels.requestedRoute}
              plan={plan}
              chapter={activeChapter}
              sources={source?.chapters ?? []}
              chapters={chapters}
              rules={rules.session.rules ?? []}
              readChapter={async (id) => {
                const reader = windowRef.current;
                if (!reader) throw new Error("The active reading window has closed.");
                return reader.read(id);
              }}
              onNavigate={(id, blockId) => {
                tools.hide();
                panels.setFolioTab(undefined);
                openChapter(
                  id,
                  blockId ? { blockId, offset: 0 } : undefined,
                  !!blockId,
                  captureReturn(),
                );
              }}
            />
          )
        }
        onTabChange={panels.showTab}
        onClose={panels.closeFolio}
        sourceId={sourceId}
        source={document_?.source}
        shownVersion={earlierVersion ?? document_?.versionId}
        readOnly={readOnly}
        layer={session.layer}
        detached={detached}
        composed={composed}
        context={context}
        ruleProps={{
          session: rules.session,
          versionId: session.versionId ?? source?.id,
          layer: session.layer,
          composed,
          chapterOf,
          chapterId,
          chapterTitle,
          documentOptions: reading.ruleOptions,
          blockInView: (rule) => rules.blockInView(rule, leafIndex),
          modelAvailable,
          onEditWording: (rule) => {
            rules.editWording(rule.id);
          },
        }}
        onInspectPatch={(id) => {
          measurement?.opened(id, "inspect");
          setInspected(id);
        }}
        onStartReanchor={(patch) => {
          annotations.setReanchoring(patch);
          clearSelection();
        }}
        onDeleteDetached={annotations.setDeleted}
        submit={(transaction) => session.change(transaction)}
        onLink={(link) => {
          surfaceRef.current?.followLink(link, false);
        }}
        onBlocked={blocked.openInDocument}
        onVersionChecked={setCheckNotice}
      />

      <PatchInspectDialog
        layer={session.layer}
        patch={inspectedPatch}
        readOnly={readOnly}
        context={context}
        onClose={() => {
          setInspected(undefined);
        }}
        onEditNote={annotations.setEditor}
        submit={(transaction) => session.change(transaction)}
        onLink={(link) => {
          surfaceRef.current?.followLink(link, false);
        }}
        onBlocked={blocked.openInDocument}
      />

      <NoteEditorDialog
        editor={annotations.editor}
        saving={annotations.saving || offline}
        onChange={(text) => {
          annotations.setEditor((current) => current && { ...current, text });
        }}
        onSave={() => {
          void annotations.saveNote();
        }}
        onClose={() => {
          annotations.setEditor(undefined);
        }}
      />

      <PatchStatusToasts
        abovePageFoot={viewForm === "pages"}
        reanchoring={annotations.reanchoring}
        deleted={
          offline || session.layer.patches.some((entry) => entry.id === annotations.deleted?.id)
            ? undefined
            : annotations.deleted
        }
        onCancelReanchor={() => {
          annotations.setReanchoring(undefined);
        }}
        onUndoDelete={annotations.undoDelete}
        onDismissDeleted={() => {
          annotations.setDeleted(undefined);
        }}
      />

      <WordingDialog
        rule={rules.edited}
        onClose={() => {
          rules.editWording(undefined);
        }}
        onSave={async (rule, wording) => {
          await rules.session.update(rule, { wording });
          rules.editWording(undefined);
        }}
      />

      <FloatingChat
        open={chat.open && earlier === undefined}
        abovePageFoot={viewForm === "pages" && !iosChrome}
        newChat={chat.composing}
        activeChat={chat.active}
        entries={chat.entries}
        error={chat.error}
        layer={session.layer}
        composed={composed}
        chapterOf={chapterOf}
        detached={detached}
        renderConversation={(id) => conversation(id, false)}
        onNewChat={chat.compose}
        onShowList={chat.showList}
        onClose={() => {
          chat.setOpen(false);
        }}
        onStartGlobalChat={(message) => startChat(message)}
        onOpenEntry={openChatEntry}
      />

      <CommandPalette
        open={panels.commandsOpen}
        onVoice={openVoice}
        voiceActive={voiceActive}
        canSpread={canSpread}
        chapters={chapters}
        onOpenFind={() => {
          app.openFind();
        }}
        readOnly={readOnly}
        view={viewForm}
        preferences={app.preferences}
        onClose={() => {
          panels.setCommandsOpen(false);
        }}
        onSelectChapter={openPassage}
        onSetView={changeViewForm}
        onSetPreferences={app.setPreferences}
        onOpenFolio={panels.openFolio}
        onToggleChat={() => {
          if (!readOnly) toggleChat();
        }}
        onToggleContents={() => {
          panels.toggleToc("left");
        }}
        onBackToLibrary={goBackToLibrary}
      />

      {preview?.origin && createPortal(card, preview.origin)}
      {preview?.pageSide && (
        <div className="page-link-preview" data-side={preview.pageSide}>
          {card}
        </div>
      )}
      {preview?.match && (
        <div className="fixed bottom-5 right-5 z-40 max-h-[50vh] max-w-[min(34rem,90vw)] overflow-auto">
          {card}
        </div>
      )}
      {terms.marker && terms.entry && source && (
        <ExplanationCard
          entry={terms.entry}
          range={terms.marker.range}
          sourceId={sourceId}
          versionId={source.id}
          context={context}
          onLink={followLink}
          close={terms.close}
        />
      )}
      {[...chat.threadHosts].map(([id, host]) => createPortal(conversation(id, true), host, id))}

      <ReaderStatus
        abovePageFoot={viewForm === "pages"}
        loadingChapter={
          place.loadingChapter && !chapterFailures.has(place.loadingChapter)
            ? chapterTitle(place.loadingChapter)
            : undefined
        }
        onRestoreDetails={
          readOnly && localDetails?.size
            ? () => {
                setLocalDetails(undefined);
              }
            : undefined
        }
        planReport={plan.report}
        tracker={tracker}
        versionId={session.versionId}
        readOnly={readOnly}
        ruleNotice={rules.notice}
        onDismissRuleNotice={() => {
          rules.setNotice(undefined);
        }}
      />

      {/* A popover belongs to the version it explains; an earlier version shows none. */}
      {popover && (
        <AnswerPopover
          popover={popover}
          context={context}
          onFollow={() => {
            selected.clearBox();
            setDraft({
              anchor: popover.anchor,
              seed: { kind: "operation", operationId: popover.operationId },
            });
          }}
          onPin={() => {
            void tracker.pin((transactionId) => {
              session.expect(transactionId);
            });
          }}
          onDismiss={() => {
            tracker.dismissPopover();
          }}
          onBlocked={blocked.openInDocument}
          onLink={followLink}
        />
      )}

      {blocked.item !== undefined && (
        <BlockedActionCard
          item={blocked.item}
          readOnly={readOnly}
          error={blocked.error}
          allowing={blocked.allowing}
          onAllow={() => {
            void blocked.allow();
          }}
          onOpenSettings={() => {
            blocked.close();
            if (!shell.openSettings("safety")) panels.openSettings(undefined);
          }}
          onDismiss={blocked.close}
        />
      )}

      <SettingsDialog
        app={app}
        open={panels.settingsOpen}
        section={panels.settingsSection}
        onOpenChange={panels.setSettingsOpen}
      />
    </div>
  );
}

function renderContext(
  sourceId: string,
  versionId: string,
  language: string | undefined,
  t: Translator,
): RenderContext {
  return {
    views: new ViewSession(t),
    assetUrl: (name) => assetPath(sourceId, versionId, name),
    fetchedUrl: (asset) => fetchedPath(sourceId, asset),
    languageLabel: languageName,
    blockedLinkLabel: t("gate.blockedLink"),
    blockedImageLabel: t("gate.blockedImage"),
    ...(language === undefined ? {} : { language }),
  };
}
