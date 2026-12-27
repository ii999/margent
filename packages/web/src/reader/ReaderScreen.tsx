/**
 * The reader: a full-bleed warm paper document surface with floating Liquid Glass controls,
 * zero fixed sidebars, anchored overlays, centered Folio workbench, non-modal floating chat,
 * and instant Cmd+K command palette.
 *
 * The view shows one chapter at a time. The passage at the top of the view is sent to the service
 * shortly after scrolling stops, when the reader leaves the document, and when the shell asks
 * before it quits or restarts the service, so that the document opens at the same passage again.
 */

import {
  assetPath,
  fetchedPath,
  isRuleCandidate,
  selectionKind,
  termKey,
  type Action,
  type ConversationSeed,
  type ConversationSummary,
  type DocumentResponse,
  type ReadingSearchHit,
  type Rule,
  type RuleParameters,
  type SourcePosition,
} from "@margent/protocol";
import {
  blockText,
  compose,
  createAnchor,
  indexLeafBlocks,
  isLeafBlock,
  matchQuote,
  toggleReadingPatch,
  rateExercise,
  type Anchor,
  type Patch,
  type PatchOperation,
} from "@margent/document";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { call, isSourceRemoved, ServiceError } from "../api.js";
import { navigate, TEXT_SIZES, type AppContext, type VersionUpdate } from "../App.js";
import { ConnectionNotice } from "../ConnectionNotice.js";
import { Button } from "../components/ui/button.js";
import { GlassPill } from "../components/ui/glass.js";
import { useT, type Translator } from "../i18n/i18n.js";
import { cn } from "../lib/utils.js";
import { checkForUpdate } from "../library/describe.js";
import { SettingsDialog } from "../library/SettingsDialog.js";
import { measurements, type MeasurementSession } from "../measurement.js";
import { mobileCache, OfflineError, reportCacheIssue } from "../mobile-cache.js";
import { readingLibrary } from "../reading-library.js";
import { readingPositions } from "./reading-positions.js";
import { useReaderMemory } from "../reader-memory.js";
import {
  margent,
  isEditing,
  shell,
  type ComputerSettingsSection,
  type FolioTab,
} from "../shell.js";
import { resolveTypography } from "../typography.js";
import { resolvePageTurnAnimation } from "../surface/page-transition.js";
import type { TermMarker } from "../surface/explained-terms.js";
import type { PatchView, PreviewState, RulePreviews } from "../surface/patches.js";
import { ViewSession } from "./views/session.js";
import type { BlockedChip, RenderContext } from "../surface/render.js";
import {
  DocumentSurface,
  type PageReport,
  type ReadingView,
  type ViewForm,
  type ViewPosition,
} from "../surface/surface.js";
import {
  AnswerPopover,
  BlockedActionCard,
  describeAllowError,
  OperationReport,
  RunningOperations,
  selectionRect,
  type ActiveBlockedItem,
  type AgentSelection,
} from "./AgentControls.js";
import { AppearancePopover } from "./AppearancePopover.js";
import { listenForReaderGestures } from "./reader-gestures.js";
import { useReadingTools, useSpreadAvailable } from "./useReadingTools.js";
import { LiveVoice, type VoiceMode } from "./voice/LiveVoice.js";
import { ReadingHelp } from "./ReadingHelp.js";
import { DetailGutter } from "./DetailMenu.js";
import { StudyPanel } from "./Study.js";
import { NoteExport } from "./NoteExport.js";
import { PlanPanel } from "./ReadingPlan.js";
import { useReadingPlan } from "./useReadingPlan.js";
import { readingOutline } from "./reading-outline.js";
import { ChapterWindow, type WindowSource } from "./chapter-window.js";
import { ReaderFind } from "./ReaderFind.js";
import { PassageExcerpt } from "./PassageExcerpt.js";
import { CommandPalette } from "./CommandPalette.js";
import { Blocks, Conversation, useConversationList, type ChatReader } from "./Conversations.js";
import { ExplanationCard } from "./ExplanationCard.js";
import { FloatingChat } from "./FloatingChat.js";
import { FolioDialog } from "./FolioDialog.js";
import { GlossTracker } from "./glosses.js";
import { IndexPopover } from "./IndexPopover.js";
import { languageName } from "./languages.js";
import {
  bookmarkPosition,
  forgetBookmark,
  historyFor,
  indexLocations,
  remember,
} from "./locations.js";
import { PROVISIONAL_PREFIX, type OperationTracker } from "./operations.js";
import {
  NoteEditorDialog,
  paragraphs,
  PatchInspectDialog,
  PatchStatusToasts,
  type NoteEditorState,
} from "./PatchControls.js";
import { usePauseReport } from "./pauses.js";
import { ReaderChrome } from "./ReaderChrome.js";
import { ReadingScrubber } from "./ReadingScrubber.js";
import { MakeRulePanel, WordingDialog } from "./RuleControls.js";
import {
  describeRuleError,
  hasKind,
  kindOptions,
  ruleName,
  ruleOf,
  RuleSession,
  projectGlosses,
  type KindOptions,
} from "./rules.js";
import {
  currentSelectionBox,
  SelectionPill,
  type QuestionDraft,
  type AnchorBox,
} from "./SelectionPill.js";
import { EarlierVersionBar, UpdateNotice } from "./VersionControls.js";
import { isBookKind, isSingleChapterScroll, resolveViewForm } from "./view-mode.js";

/** How long after the last scroll the position is stored. */
const POSITION_DELAY_MS = 400;
/** The shortest interval between two displays of streamed text. */
const STREAM_FRAME_MS = 100;
/** Minimum movement (CSS px) before a native trackpad gesture locks its primary axis. */
const GESTURE_AXIS_LOCK_PX = 3;
/** Minimum accumulated delta (CSS px) to commit a discrete turn when animation is `"none"`. */
const NATIVE_TRACKPAD_THRESHOLD_PX = 30;

interface NativeWheelGestureState {
  axis: "x" | "y" | undefined;
  ignored: boolean;
  tracking: boolean;
  accumX: number;
  accumY: number;
  beganTimestamp: number;
  turned: boolean;
}

type LoadState = "loading" | "ready" | "notFound" | "failed";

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
  const { offline } = app;
  const readOnly = earlier !== undefined || offline;
  useEffect(() => {
    readingLibrary.setActive(sourceId);
    return () => {
      readingLibrary.setActive(undefined);
    };
  }, [sourceId]);
  const earlierVersion = earlier?.versionId;
  const [checkNotice, setCheckNotice] = useState<string>();
  const [studySelection, setStudySelection] = useState<Anchor>();
  const [folioTab, setFolioTab] = useState<FolioTab | undefined>();
  const [requestedRoute, setRequestedRoute] = useState<string>();
  const [tocOpen, setTocOpen] = useState(false);
  const [tocAnchor, setTocAnchor] = useState<"left" | "center">("left");
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [voice, setVoice] = useState<VoiceMode>("closed");
  const voiceActive = voice === "active" || voice === "opening";
  const [voiceAnchor, setVoiceAnchor] = useState<Anchor>();
  const openVoice = useCallback(() => {
    setVoiceAnchor(undefined);
    setVoice((current) => (current === "active" || current === "opening" ? "closed" : "opening"));
  }, []);

  const session = useMemo(() => app.connection.createLayer(sourceId), [app.connection, sourceId]);
  const [threadHosts, setThreadHosts] = useState(new Map<string, HTMLElement>());
  const hostsRef = useRef(threadHosts);
  const [threadToOpen, setThreadToOpen] = useState<string>();
  useEffect(() => {
    const details = threadToOpen && threadHosts.get(threadToOpen)?.closest("details");
    if (details) {
      details.open = true;
      details.scrollIntoView({ block: "nearest" });
      setThreadToOpen(undefined);
    }
  }, [threadToOpen, threadHosts]);

  const [draft, setDraft] = useState<QuestionDraft>();
  const [chatOpen, setChatOpen] = useState(false);
  const [activeChat, setActiveChat] = useState<string>();
  const [newChat, setNewChat] = useState(false);
  const chats = useConversationList(sourceId, app.connection);
  const removeChat = chats.remove;
  const closeConversation = useCallback(
    (id: string) => {
      setActiveChat((current) => (current === id ? undefined : current));
      setThreadToOpen((current) => (current === id ? undefined : current));
      setPreview((current) => (current?.conversationId === id ? undefined : current));
      setActiveBlocked((current) =>
        current?.target.kind === "conversation" && current.target.conversationId === id
          ? undefined
          : current,
      );
      removeChat(id);
    },
    [removeChat],
  );
  const threadIds = chats.entries
    ?.filter((entry) => entry.scope === "passage" && (readOnly || !entry.passageUnavailable))
    .map(({ id }) => id)
    .sort()
    .join(",");
  const visibleThreads = useMemo(() => new Set(threadIds?.split(",")), [threadIds]);
  const [preview, setPreview] = useState<{
    blockId: string;
    origin?: HTMLElement;
    pageSide?: "left" | "right" | "center";
    conversationId?: string;
    messageId?: string;
    match?: ReadingSearchHit;
    quote?: string;
    quoteOffset?: number;
    selector?: Anchor;
    unitTitle?: string;
  }>();
  const [history, setHistory] = useState(() => historyFor(sourceId));
  const [revision, setRevision] = useState(0);
  const [operationRevision, setOperationRevision] = useState(0);
  const [source, setSource] = useState<WindowSource | undefined>();
  const memoryVersion = source?.id;
  const readTerms = useCallback(
    async () =>
      memoryVersion
        ? await call("explainedTerms", { sourceId, versionId: memoryVersion }, null)
        : undefined,
    [sourceId, memoryVersion],
  );
  const { value: historyMarkers } = useReaderMemory(app.connection, "history", readTerms, !offline);
  const terms = historyMarkers?.terms;
  const [selectedMarker, setSelectedMarker] = useState<TermMarker>();
  const [openMarker, setOpenMarker] = useState<TermMarker>();
  const closeMarker = useCallback(() => {
    setOpenMarker(undefined);
    setPreview((current) => (current?.origin?.closest(".explanation-card") ? undefined : current));
  }, []);
  const openTerm = openMarker && terms?.find((entry) => termKey(entry.term) === openMarker.term);
  useEffect(() => {
    if (
      openMarker &&
      (!openTerm ||
        openTerm.explanations.some(
          (item) =>
            item.sourceId === sourceId &&
            item.versionId === memoryVersion &&
            item.blockId === openMarker.blockId,
        ))
    )
      closeMarker();
  }, [openMarker, openTerm, sourceId, memoryVersion, closeMarker]);

  const [readingBlock, setReadingBlock] = useState<string>();
  usePauseReport(app.connection, sourceId, memoryVersion, readingBlock);
  const locations = useMemo(() => indexLocations(source), [source]);
  const [selection, setSelection] = useState<AgentSelection | undefined>();
  const [selectionBox, setSelectionBox] = useState<AnchorBox | undefined>();
  const [inspected, setInspected] = useState<string | undefined>();
  const [noteEditor, setNoteEditor] = useState<NoteEditorState | undefined>();
  const [noteSaving, setNoteSaving] = useState(false);
  const [reanchoring, setReanchoring] = useState<Patch | undefined>();
  const [deletedPatch, setDeletedPatch] = useState<Patch | undefined>();
  const [activeBlocked, setActiveBlocked] = useState<ActiveBlockedItem | undefined>();
  const [allowError, setAllowError] = useState<string | undefined>();
  const [allowing, setAllowing] = useState(false);
  const [settingsSection, setSettingsSection] = useState<ComputerSettingsSection>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [document_, setDocument] = useState<DocumentResponse | undefined>();
  const [state, setState] = useState<LoadState>("loading");
  const windowRef = useRef<ChapterWindow | undefined>(undefined);
  const [loadingChapter, setLoadingChapter] = useState<string>();
  const [chapterFailures, setChapterFailures] = useState<ReadonlySet<string>>(new Set());
  const navigation = useRef<
    | {
        id: string;
        position?: ViewPosition;
        flash: boolean;
        restorePassage?: boolean;
        startOfBook?: boolean;
        after?: () => void;
        turnDirection?: 1 | -1;
      }
    | undefined
  >(undefined);
  const [chapterId, setChapterId] = useState<string | undefined>();
  const canvasRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const { canSpread, fitsSpread, hingeGap } = useSpreadAvailable(canvasRef);
  const surfaceRef = useRef<DocumentSurface | undefined>(undefined);
  const pending = useRef<{ position: SourcePosition; timer: number } | undefined>(undefined);
  const versionRef = useRef<string | undefined>(undefined);
  const chapterRef = useRef<string | undefined>(undefined);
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
  const pageTurnAnimationRef = useRef(pageTurnAnimation);
  const wheelGestureRef = useRef<NativeWheelGestureState | undefined>(undefined);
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
  const changeViewForm = useCallback(
    (next: ViewForm) => {
      if (bookSource) {
        app.setPreferences({ view: next });
      } else {
        setDocumentViewOverride(next);
      }
    },
    [bookSource, app],
  );
  const [page, setPage] = useState<PageReport | undefined>();
  const pageRef = useRef<PageReport | undefined>(undefined);

  const rules = useMemo(() => new RuleSession(sourceId), [sourceId]);
  // The layer of the view: the session's layer with a provisional patch for each operation that
  // is streaming into the document. An earlier version shows its stored layer alone.
  const viewLayer = useMemo(
    () =>
      readOnly
        ? session.layer
        : projectGlosses(tracker.provisional(session.layer, session.versionId), rules.glosses),
    [tracker, session, readOnly, revision, operationRevision, rules.glosses],
  );
  const [revealed, setRevealed] = useState<string>();
  const [localDetails, setLocalDetails] = useState<ReadonlyMap<string, boolean>>();
  useEffect(() => {
    setLocalDetails(undefined);
    setRevealed(undefined);
  }, [readOnly, source?.id]);
  const composed = useMemo(() => {
    if (!source) return;
    const view = compose(source, viewLayer, {
      ...(document_ && { outline: document_.chapters }),
      ...(revealed && { reveal: revealed }),
      ...(readOnly && localDetails && { enabled: localDetails }),
    });
    if (!source.visibleIds && !view.dependencies?.size) return view;
    const loaded = new Set(source.chapters.map((c) => c.id));
    return {
      ...view,
      chapters: view.chapters.filter(
        ({ id }) =>
          (!source.visibleIds || source.visibleIds.has(id)) &&
          (view.dependencies?.get(id) ?? []).every((key) => loaded.has(key)),
      ),
    };
  }, [source, viewLayer, document_?.chapters, revealed, readOnly, localDetails]);
  const chapters = useMemo(
    () => readingOutline(document_?.chapters ?? [], composed),
    [document_?.chapters, composed],
  );
  useLayoutEffect(() => {
    if (!composed) return;
    surfaceRef.current?.setOutline(chapters);
    windowRef.current?.arrange(composed.chapterOrder, composed.dependencies);
  }, [composed, chapters]);
  const leafIndex = useMemo(
    () => (source === undefined ? undefined : indexLeafBlocks(source)),
    [source],
  );
  const chapterOf = useMemo(
    () =>
      new Map(
        chapters.flatMap((chapter) => chapter.blockIds.map((id) => [id, chapter.id] as const)),
      ),
    [chapters],
  );
  const originalChapterOf = useMemo(
    () =>
      new Map(
        document_?.chapters.flatMap((chapter) =>
          chapter.blockIds.map((id) => [id, chapter.id] as const),
        ) ?? [],
      ),
    [document_?.chapters],
  );
  const displayOwners = useRef(chapterOf);
  displayOwners.current = chapterOf;
  const detached = useMemo(() => {
    const loaded = new Set(source?.chapters.map((chapter) => chapter.id));
    return new Set(
      viewLayer.patches
        .filter((patch) => {
          if (composed?.patches.get(patch.id)?.status !== "detached") return false;
          const owner = originalChapterOf.get(patch.anchor.blockId);
          return owner === undefined || loaded.has(owner);
        })
        .map((patch) => patch.id),
    );
  }, [composed, viewLayer, source, originalChapterOf]);
  const documentBlockIds = useMemo(() => [...chapterOf.keys()], [chapterOf]);
  const documentOptions = useMemo((): KindOptions => {
    const chapters = document_?.chapters ?? [];
    const gloss = chapters.some((chapter) => chapter.gloss);
    return {
      substitution: chapters.some((chapter) => chapter.substitution),
      gloss,
      alongside: gloss,
      codeTranslation: [...new Set(chapters.flatMap((chapter) => chapter.codeTranslation))],
    };
  }, [document_?.chapters]);
  useEffect(() => {
    rules.readingSession = measurement?.id;
  }, [rules, measurement]);
  const [ruleRevision, setRuleRevision] = useState(0);
  const modelAvailable = app.agent.status && app.agent.status.model !== null;
  const [ruleDraft, setRuleDraft] = useState<{ blockId: string; options: KindOptions }>();
  const [wordingRule, setWordingRule] = useState<string>();
  const [ruleNotice, setRuleNotice] = useState<string>();
  /** The reading view when the Folio opened, for restricting a rule to a block in view. */
  const [listView, setListView] = useState<ReadingView>();
  const readingView = useRef<ReadingView | undefined>(undefined);
  const glossRef = useRef<GlossTracker | undefined>(undefined);
  const ruleById = (id: string): Rule | undefined => rules.rules?.find((rule) => rule.id === id);
  const reportRuleError = (error: unknown): void => {
    setRuleNotice(describeRuleError(t, error));
  };
  const ruleActions = useRef<Omit<RulePreviews, "byBlock">>({
    promote: () => undefined,
    editWording: () => undefined,
    discard: () => undefined,
    retry: () => undefined,
  });
  ruleActions.current = {
    promote: (id, scope) => {
      const rule = ruleById(id);
      if (rule?.scope.kind !== "block") return;
      const chapter = originalChapterOf.get(rule.scope.blockId);
      if (scope === "chapter" && chapter === undefined) return;
      rules
        .update(rule, {
          scope:
            scope === "chapter" && chapter !== undefined
              ? { kind: "chapter", chapterId: chapter }
              : { kind: "document" },
        })
        .catch(reportRuleError);
    },
    editWording: (id) => {
      setWordingRule(id);
    },
    discard: (id) => {
      rules.remove(id).catch(reportRuleError);
    },
    retry: (id) => {
      rules.retry(id).catch(reportRuleError);
    },
  };

  // What each previewed block shows. The surface displays the chapter again only when this
  // changes, not with every message about the rules.
  const previewList: [string, PreviewState][] = [];
  for (const rule of rules.rules ?? []) {
    if (rule.scope.kind !== "block") continue;
    const blockId = rule.scope.blockId;
    const result = rules.result(rule.id, blockId);
    const modified = session.layer.patches.some((patch) => ruleOf(patch) === rule.id);
    const status: PreviewState["status"] = rules.isApplying(rule.id, blockId)
      ? "applying"
      : result?.outcome === "failed"
        ? "failed"
        : !modified && result?.outcome === "unchanged"
          ? "unchanged"
          : "ready";
    previewList.push([
      blockId,
      {
        ruleId: rule.id,
        name: ruleName(t, rule.parameters),
        status,
        ...(status === "failed" && result?.message !== undefined
          ? { message: result.message }
          : {}),
      },
    ]);
  }
  const previewKey = JSON.stringify(previewList);
  const previews = useMemo((): RulePreviews => {
    const byBlock = new Map<string, PreviewState[]>();
    for (const [blockId, state] of JSON.parse(previewKey) as [string, PreviewState][])
      byBlock.set(blockId, [...(byBlock.get(blockId) ?? []), state]);
    return {
      byBlock,
      promote: (id, scope) => {
        ruleActions.current.promote(id, scope);
      },
      editWording: (id) => {
        ruleActions.current.editWording(id);
      },
      discard: (id) => {
        ruleActions.current.discard(id);
      },
      retry: (id) => {
        ruleActions.current.retry(id);
      },
    };
  }, [previewKey]);
  const glosses = useMemo(
    () => ({
      observe: (patchId: string, block: Element) =>
        glossRef.current?.observe(patchId, block) ?? (() => undefined),
      opened: (patchId: string) => {
        glossRef.current?.opened(patchId);
      },
    }),
    [],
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
  const context = useMemo(
    () => renderContext(sourceId, source?.id ?? "", document_?.source.language, t),
    [sourceId, source?.id, document_?.source.language, t],
  );
  const showStep = useRef<((patch: Patch, point: number) => void) | undefined>(undefined);
  const startReading = useRef<((reference: Anchor) => void) | undefined>(undefined);
  const traceHistory = useMemo(() => {
    if (readOnly || !viewLayer.patches.some((p) => p.operation === "trace" && p.enabled)) return;
    return {
      entries: chats.entries ?? [],
      visits: historyMarkers?.visits ?? [],
      open: (id: string) => {
        setNewChat(false);
        setActiveChat(id);
        setChatOpen(true);
      },
    };
  }, [viewLayer, readOnly, chats.entries, historyMarkers]);
  const patchView = useMemo(
    () =>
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
            threadHost: (id: string) => hostsRef.current.get(id),
            threads: (hosts: Map<string, HTMLElement>) => {
              hostsRef.current = hosts;
              setThreadHosts(hosts);
            },
            follow: (patch: Patch) => {
              measurement?.opened(patch.id, "follow");
              setSelectionBox(undefined);
              setDraft({ anchor: patch.anchor, seed: { kind: "patch", patchId: patch.id } });
            },
            t,
            startReading: (reference: Anchor) => startReading.current?.(reference),
            showStep: (patch: Patch, point: number) => showStep.current?.(patch, point),
            inspectRoute: (id: string) => {
              setRequestedRoute(id);
              setFolioTab("plan");
            },
            inspect: (patch: Patch) => {
              measurement?.opened(patch.id, "inspect");
              setInspected(patch.id);
            },
            measure: (patch: Patch, how: "peek" | "compare" | "open") => {
              if (how === "open") measurement?.opened(patch.id, how);
              else measurement?.inspected(patch, how);
            },
            rate: (patch: Patch, remembered: boolean) => {
              if (patch.operation === "exercise")
                void session.change(rateExercise(patch, remembered, Date.now()));
            },
            toggle: (patch: Patch) => {
              if (readOnly) {
                if (patch.operation === "detail")
                  setLocalDetails((previous) => new Map(previous).set(patch.id, false));
                return;
              }
              void session.change(toggleReadingPatch(session.layer, patch));
            },
            pin: (patch: Patch) => {
              void session.change({
                operations: [{ type: "setPinned", patchId: patch.id, pinned: !patch.pinned }],
              });
            },
            dismiss: (patch: Patch) => {
              void session.change({
                operations: [{ type: "remove", patchId: patch.id, expected: patch }],
              });
            },
            ...(readOnly ? {} : { previews }),
            glosses,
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
      session,
      t,
      previews,
      glosses,
      measurement,
    ],
  );
  const currentView = useRef(patchView);
  currentView.current = patchView;

  useEffect(() => {
    const unsubscribe = session.onChange(() => {
      setRevision((value) => value + 1);
    });
    if (earlierVersion !== undefined) {
      // An earlier version's layer is read once; no client changes it.
      void readingLibrary.earlierLayer(sourceId, earlierVersion).then(
        (layer) => {
          if (layer)
            session.receive({
              type: "layerSnapshot",
              snapshot: {
                sourceId,
                versionId: earlierVersion,
                epoch: "earlier",
                sequence: 0,
                layer,
              },
            });
        },
        () => undefined,
      );
      return unsubscribe;
    }
    app.connection.subscribeLayer(sourceId, session);
    return () => {
      unsubscribe();
      app.connection.closeLayer(sourceId);
    };
  }, [app.connection, session, sourceId, earlierVersion]);

  useEffect(() => {
    if (readOnly) return;
    const unsubscribe = rules.onChange(() => {
      setRuleRevision((value) => value + 1);
    });
    const unlisten = app.connection.onMessage((message) => {
      rules.receive(message);
      // The service's reading session of a new connection starts without a reading view.
      const view = readingView.current;
      if (message.type === "hello" && view !== undefined) callbacks.current.reportView(view);
    });
    void rules.load();
    if (app.connection.mobileHost && readingView.current)
      callbacks.current.reportView(readingView.current);
    return () => {
      unsubscribe();
      unlisten();
    };
  }, [app.connection, rules, readOnly]);

  useEffect(() => {
    surfaceRef.current?.setApplying(rules.applyingBlocks);
  }, [rules, ruleRevision]);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const tracker = new GlossTracker(sourceId, container);
    glossRef.current = tracker;
    const unfollow = tracker.follow(app.connection);
    return () => {
      unfollow();
      tracker.destroy();
      glossRef.current = undefined;
    };
  }, [app.connection, sourceId]);

  useEffect(() => {
    glossRef.current?.setVersion(source?.id);
  }, [app.connection, sourceId, source?.id]);

  // Streamed text is displayed at most once per frame interval.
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
    const unlisten = app.connection.onMessage((message) => {
      if (message.type === "navigate" && message.sourceId === sourceId) {
        if (message.kind === "jump") callbacks.current.jump(message.target.blockId);
        else {
          callbacks.current.revealChat(message.conversationId);
          setPreview({
            blockId: message.target.blockId,
            conversationId: message.conversationId,
            messageId: message.messageId,
          });
        }
      }
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
      unlisten();
    };
  }, [app.connection, sourceId, tracker]);

  const flushPosition = useCallback(async () => {
    const waiting = pending.current;
    const versionId = versionRef.current;
    if (waiting === undefined || versionId === undefined || earlierVersion !== undefined) {
      return;
    }
    window.clearTimeout(waiting.timer);
    pending.current = undefined;
    await readingPositions
      .save(sourceId, { versionId, position: waiting.position })
      .catch((error: unknown) => {
        console.warn("Could not save the reading position", error);
      });
  }, [sourceId, earlierVersion]);

  const reportPosition = useCallback(
    (position: ViewPosition) => {
      const current = position.chapterId ?? chapterRef.current;
      if (current === undefined) {
        return;
      }
      if (chapterRef.current !== current) {
        chapterRef.current = current;
        setChapterId(current);
        if (!navigation.current) void windowRef.current?.focus(current);
      }
      setReadingBlock(position.blockId);
      if (pending.current !== undefined) {
        window.clearTimeout(pending.current.timer);
      }
      pending.current = {
        position: {
          chapterId: originalChapterOf.get(position.blockId) ?? current,
          blockId: position.blockId,
          offset: position.offset,
          ...(position.arrangement && { arrangement: position.arrangement }),
        },
        timer: window.setTimeout(() => void flushPosition(), POSITION_DELAY_MS),
      };
    },
    [flushPosition, originalChapterOf],
  );

  const renderedViewRef = useRef<typeof patchView>(undefined);
  const revealedOperationsRef = useRef(new Set<string>());

  /** Opens a chapter or scrolls to it in continuous scrolling mode. */
  const showChapter = useCallback(
    (id: string, position?: ViewPosition, flash = false, restorePassage = false) => {
      const surface = surfaceRef.current;
      if (surface === undefined) {
        return;
      }
      const view = currentView.current;
      if (view === undefined) {
        return;
      }
      if (
        surface.form === "scroll" &&
        surface.hasDocument &&
        renderedViewRef.current === view &&
        (!surface.singleChapterScroll || chapterRef.current === id)
      ) {
        chapterRef.current = id;
        setChapterId(id);
        closeMarker();
        if (position !== undefined) {
          surface.scrollTo(position, { flash, restorePassage });
        } else {
          surface.scrollToChapter(id);
        }
        return;
      }
      if (
        renderedViewRef.current === view &&
        chapterRef.current === id &&
        surface.contains(position?.blockId ?? "")
      ) {
        if (position !== undefined) {
          surface.scrollTo(position, { flash, restorePassage });
        }
        return;
      }
      const chapter = view.composed.chapters.find((entry) => entry.id === id);
      if (chapter === undefined) {
        return;
      }
      versionRef.current = view.source.id;
      chapterRef.current = id;
      setReadingBlock(undefined);
      closeMarker();
      setChapterId(id);
      renderedViewRef.current = view;
      surface.show(view.composed.chapters, id, context, surface.typography, view);
      if (position !== undefined) {
        surface.scrollTo(position, { flash, restorePassage });
      } else if (
        surface.form === "scroll" &&
        !surface.singleChapterScroll &&
        id !== view.composed.chapterOrder[0]
      ) {
        surface.scrollToChapter(id);
      } else {
        const top = surface.topPosition();
        if (top !== undefined) {
          reportPosition(top);
        }
      }
    },
    [context, reportPosition, closeMarker],
  );

  const openChapter = useCallback(
    (
      id: string,
      position?: ViewPosition,
      flash = false,
      after?: () => void,
      turnDirection?: 1 | -1,
    ) => {
      const view = currentView.current;
      setLoadingChapter(undefined);
      if (position) {
        id = displayOwners.current.get(position.blockId) ?? id;
        if (position.chapterId && position.chapterId !== id)
          position = { ...position, chapterId: id };
      }
      const reveal = flash ? position?.blockId : undefined;
      const updateProjection =
        reveal !== revealed &&
        view?.layer.patches.some(
          (patch) => patch.operation === "detail" && patch.level === "summary" && patch.enabled,
        );
      if (updateProjection) setRevealed(reveal);
      if (!updateProjection && view?.composed.chapters.some((chapter) => chapter.id === id)) {
        navigation.current = undefined;
        const apply = (): void => {
          showChapter(id, position, flash);
          after?.();
        };
        if (turnDirection !== undefined && surfaceRef.current !== undefined) {
          surfaceRef.current.animateTurn(turnDirection, apply);
        } else {
          apply();
        }
      } else {
        setLoadingChapter(id);
        navigation.current = {
          id,
          ...(position && { position }),
          flash,
          ...(after && { after }),
          ...(turnDirection !== undefined && { turnDirection }),
        };
      }
      void windowRef.current?.focus(id);
    },
    [showChapter, revealed],
  );

  const followLink = useCallback(
    async (blockId: string) => {
      const chapterId = windowRef.current?.outline.chapters.find((entry) =>
        entry.blockIds.includes(blockId),
      )?.id;
      if (chapterId) {
        openChapter(chapterId, { blockId, offset: 0 }, true);
        return;
      }
      const located = await call("locate", { sourceId, blockId }, null).catch(() => null);
      if (located !== null) {
        openChapter(located.chapterId, { blockId, offset: 0 }, true);
      }
    },
    [sourceId, openChapter],
  );

  const position = () => {
    const top = surfaceRef.current?.topPosition();
    return top && chapterRef.current ? { chapterId: chapterRef.current, ...top } : undefined;
  };
  const positionRef = useRef(() => surfaceRef.current?.topPosition());
  positionRef.current = () => surfaceRef.current?.topPosition();
  const reportPositionRef = useRef(reportPosition);
  reportPositionRef.current = reportPosition;
  const flushPositionRef = useRef(flushPosition);
  flushPositionRef.current = flushPosition;
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;

  showStep.current = (patch, point) => {
    const blockId = patch.anchor.blockId;
    const chapter = chapterOf.get(blockId);
    if (chapter)
      openChapter(
        chapter,
        { blockId, offset: 0, arrangement: { patchId: patch.id, point, offset: 0 } },
        true,
        captureReturn(),
      );
  };
  startReading.current = (reference) => {
    jump(reference.blockId, 0, reference);
  };
  const jump = (blockId: string, offset = 0, citation?: Anchor) => {
    const chapter = chapterOf.get(blockId);
    if (!chapter || !source) return;
    const capture = captureReturn();
    setPreview(undefined);
    openChapter(chapter, { blockId, offset, ...(citation && { citation }) }, true, capture);
  };
  const captureReturn = () => {
    const current = position();
    if (current && source) {
      const location = locations.get(current.blockId);
      const screenOffset = surfaceRef.current?.screenOffset(current);
      const layer = session.layer;
      return () => {
        setHistory(
          remember(
            sourceId,
            current,
            screenOffset,
            source,
            layer,
            location?.siblings[location.index],
          ),
        );
      };
    }
    return undefined;
  };
  const previewLink = (blockId: string, link: HTMLAnchorElement) => {
    const quote = link.dataset["quote"] ?? /^“([\s\S]+)”$/u.exec(link.textContent)?.[1];
    const offset = Number(link.dataset["offset"]);
    const { prefix, suffix, unit } = link.dataset;
    const reference = quote
      ? {
          quote,
          ...(unit && { unitTitle: link.title }),
          ...((prefix ?? suffix) && {
            selector: { blockId, quote, ...(prefix && { prefix }), ...(suffix && { suffix }) },
          }),
          ...(Number.isSafeInteger(offset) && { quoteOffset: offset }),
        }
      : {};
    if (link.closest(".location-preview")) {
      setPreview(
        (current) =>
          current && {
            blockId,
            ...(current.origin && { origin: current.origin }),
            ...(current.pageSide && { pageSide: current.pageSide }),
            ...reference,
            ...(current.conversationId && { conversationId: current.conversationId }),
            ...(current.messageId && { messageId: current.messageId }),
          },
      );
      return;
    }
    // Inserting a preview after a paginated block would push it past the page clip.
    const page = link.closest('.doc[data-view="pages"]');
    if (page && !link.closest(".patch-popover, .margin-note")) {
      const bounds = page.getBoundingClientRect();
      const pageSide = !page.hasAttribute("data-spread")
        ? "center"
        : link.getBoundingClientRect().left > bounds.left + bounds.width / 2
          ? "right"
          : "left";
      tools.hide();
      setPreview({ blockId, pageSide, ...reference });
      return;
    }
    const host = document.createElement("div");
    host.dataset["len"] = "0";
    const owner =
      link.closest(".chat-message, .answer-popover, .patch-popover, .margin-note") ??
      link.closest("[data-leaf], [data-block]");
    if (!owner) return;
    if (owner.matches(".answer-popover,.patch-popover")) owner.append(host);
    else
      (owner.closest(".patch-row") && !owner.closest(".patch-margin")
        ? owner.closest(".patch-row")
        : owner
      )?.after(host);
    setPreview({ blockId, origin: host, ...reference });
  };
  const origin = preview?.origin;
  useEffect(
    () => () => {
      origin?.remove();
    },
    [origin],
  );
  useEffect(() => {
    if (!preview) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPreview(undefined);
    };
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("keydown", close);
    };
  }, [preview]);

  const openBlocked = useCallback((chip: BlockedChip, operationId?: string) => {
    const patchId = chip.patchId;
    if (operationId === undefined && patchId === undefined) return;
    const rect = chip.element.getBoundingClientRect();
    // A popover in the top layer would cover the card, which is an ordinary fixed element.
    chip.element.closest<HTMLElement>("[popover]")?.hidePopover();
    setAllowError(undefined);
    setActiveBlocked({
      kind: chip.kind,
      itemId: chip.itemId,
      address: chip.address,
      reason: chip.reason,
      target:
        operationId !== undefined
          ? { kind: "popover", operationId }
          : { kind: "patch", patchId: patchId ?? "" },
      rect: { left: rect.left, top: rect.top, bottom: rect.bottom },
    });
  }, []);

  const fiction = document_?.source.fiction ?? false;
  const revealChat = (id: string) => {
    const thread = hostsRef.current.get(id)?.closest("details");
    if (thread) {
      thread.open = true;
    } else {
      setChatOpen(true);
      setActiveChat(id);
      setNewChat(false);
    }
  };
  const reportShown = (patchIds: readonly string[]): void => {
    const shown = currentView.current?.layer.patches;
    if (measurement === undefined || shown === undefined || patchIds.length === 0) return;
    const inView = new Set(patchIds);
    measurement.displayed(
      shown.filter((patch) => inView.has(patch.id) && !patch.id.startsWith(PROVISIONAL_PREFIX)),
    );
  };
  const reportView = (view: ReadingView): void => {
    readingView.current = view;
    const versionId = versionRef.current;
    if (versionId === undefined || readOnly) return;
    rules.viewing(versionId);
    app.connection.send({
      type: "readingWindow",
      sourceId,
      versionId,
      view: { first: view.first, last: view.last },
      ahead: view.ahead,
    });
  };
  const callbacks = useRef({
    reportPosition,
    followLink,
    openBlocked,
    fiction,
    previewLink,
    jump,
    revealChat,
    reportView,
    reportShown,
  });
  callbacks.current = {
    reportPosition,
    followLink,
    openBlocked,
    fiction,
    previewLink,
    jump,
    revealChat,
    reportView,
    reportShown,
  };

  useLayoutEffect(() => {
    const container = containerRef.current;
    const host = hostRef.current;
    if (container === null || host === null) {
      return;
    }
    const surface = new DocumentSurface({
      toolbar: () =>
        toolbarRef.current?.closest('[data-tools="visible"]') ? toolbarRef.current : null,
      container,
      host,
      onPosition: (position) => {
        callbacks.current.reportPosition(position);
      },
      onChapterNeeded: (id) => {
        if (!navigation.current) void windowRef.current?.focus(id);
      },
      onPreview: (id, link) => {
        callbacks.current.previewLink(id, link);
      },
      onNavigate: (blockId) => void callbacks.current.followLink(blockId),
      openExternal: (url) => {
        shell.openExternal(url);
      },
      onBlocked: (blocked) => {
        callbacks.current.openBlocked(blocked);
      },
      onMarker: (marker) => {
        if (marker) setOpenMarker(marker);
        else closeMarker();
      },
      onReadingView: (view) => {
        callbacks.current.reportView(view);
      },
      onPatchesShown: (patchIds) => {
        callbacks.current.reportShown(patchIds);
      },
      onPage: (report) => {
        pageRef.current = report;
        setPage(report);
      },
      onSelection: (selected, marker) => {
        // WebKit can collapse the document selection as keyboard focus enters its actions.
        if (
          !selected &&
          !marker &&
          document.activeElement?.closest('[role="toolbar"].selection-actions, .explanation-card')
        )
          return;
        setSelectedMarker(marker);
        const view = currentView.current;
        if (view === undefined || selected === undefined) {
          setSelection(undefined);
          setSelectionBox(undefined);
          return;
        }
        const created = createAnchor(view.source, view.layer, selected);
        if (!created.ok || created.value.anchor.transformId?.startsWith(PROVISIONAL_PREFIX)) {
          setSelection(undefined);
          setSelectionBox(undefined);
          return;
        }
        const anchor = created.value.anchor;
        setSelectionBox(currentSelectionBox());
        setSelection({
          anchor,
          text: anchor.quote,
          kind: selectionKind(view.source, view.layer, anchor, callbacks.current.fiction),
        });
      },
    });
    surfaceRef.current = surface;
    return () => {
      surface.destroy();
      surfaceRef.current = undefined;
    };
  }, [closeMarker]);

  useEffect(() => {
    surfaceRef.current?.setTypography(typography);
  }, [typography]);

  // A trackpad gesture can start as soon as the new appearance is painted.
  useLayoutEffect(() => {
    pageTurnAnimationRef.current = pageTurnAnimation;
    wheelGestureRef.current = undefined;
    surfaceRef.current?.setPageTurnAnimation(pageTurnAnimation);
  }, [pageTurnAnimation]);

  // Switch the document layout before the new navigation controls become visible.
  useLayoutEffect(() => {
    wheelGestureRef.current = undefined;
    surfaceRef.current?.setSpread(canSpread && fitsSpread && app.preferences.twoPage === true);
    surfaceRef.current?.setView(viewForm);
    if (viewForm === "scroll") {
      pageRef.current = undefined;
      setPage(undefined);
    }
  }, [viewForm, canSpread, fitsSpread, app.preferences.twoPage]);

  useEffect(() => {
    if (composed !== undefined) surfaceRef.current?.setChapters(composed.chapters);
  }, [composed]);

  /** Turns the page, and past the end or the start of a chapter opens the next or previous one. */
  const turnPage = useCallback(
    (
      direction: 1 | -1,
      options?: { readonly animate?: boolean; readonly moved?: (success: boolean) => void },
    ) => {
      const surface = surfaceRef.current;
      if (surface === undefined) return options?.moved?.(false);
      setPreview((current) => (current?.pageSide ? undefined : current));
      const animate = options?.animate !== false;
      if (animate) wheelGestureRef.current = undefined;
      const result = surface.turn(direction, options);
      if (result === "moved") return options?.moved?.(true);
      const from = pageRef.current;
      const order = currentView.current?.composed.chapterOrder ?? [];
      const index = order.findIndex((id) => id === chapterRef.current);
      const target = order[index + direction];
      if (index === -1 || target === undefined) return options?.moved?.(false);
      openChapter(
        target,
        undefined,
        false,
        () => {
          if (result === "chapterStart") surface.goToEnd();
          if (from !== undefined)
            surface.setPageNumber(
              from.number + (direction === 1 ? from.span : -(pageRef.current?.span ?? 1)),
            );
          options?.moved?.(chapterRef.current === target);
        },
        animate ? direction : undefined,
      );
    },
    [openChapter],
  );
  const turnPageRef = useRef(turnPage);
  turnPageRef.current = turnPage;

  // In the paginated form, the arrow, page, and space keys and the wheel turn whole pages.
  useEffect(() => {
    const container = containerRef.current;
    if (viewForm !== "pages" || container === null) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isEditing())
        return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          "[role='dialog'], [role='menu'], [role='listbox'], [popover], .chat-panel, .reading-view",
        ) !== null
      )
        return;
      let direction: 1 | -1 | 0 = 0;
      if (!event.shiftKey && (event.key === "ArrowRight" || event.key === "PageDown")) {
        direction = 1;
      } else if (!event.shiftKey && (event.key === "ArrowLeft" || event.key === "PageUp")) {
        direction = -1;
      } else if (event.key === " ") {
        const interactive =
          event.target instanceof Element &&
          event.target.closest(
            'a, button, summary, input, textarea, select, [role="button"], .patch-mark',
          ) !== null;
        if (!interactive) direction = event.shiftKey ? -1 : 1;
      }
      if (direction === 0) return;
      event.preventDefault();
      turnPage(direction);
    };
    let wheel = 0;
    let quiet = 0;
    let locked = false;
    let lastDirection: 1 | -1 = 1;
    let minAfterTurn = Infinity;
    const onWheel = (event: WheelEvent): void => {
      if (event.ctrlKey) return;
      const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      const hit =
        document.elementFromPoint(event.clientX, event.clientY) ??
        (event.target instanceof Element ? event.target : null);
      if (!canWheelTurnAt(hit, container, horizontal)) return;
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      const delta = (horizontal ? event.deltaX : event.deltaY) * scale;
      const magnitude = Math.abs(delta);
      if (locked) {
        const reversed = delta !== 0 && Math.sign(delta) !== lastDirection && magnitude >= 12;
        const freshGesture = minAfterTurn <= 4 && magnitude >= 14;
        if (reversed || freshGesture) {
          wheel = 0;
          locked = false;
        } else {
          minAfterTurn = Math.min(minAfterTurn, magnitude);
        }
      }
      window.clearTimeout(quiet);
      quiet = window.setTimeout(() => {
        wheel = 0;
        locked = false;
        minAfterTurn = Infinity;
      }, 160);
      if (locked) return;
      wheel += delta;
      if (Math.abs(wheel) < 40) return;
      locked = true;
      lastDirection = wheel > 0 ? 1 : -1;
      minAfterTurn = magnitude;
      turnPage(lastDirection);
    };
    const usesNativeWheel = shell.usesNativeWheel;
    window.addEventListener("keydown", onKey);
    if (!usesNativeWheel) {
      window.addEventListener("wheel", onWheel, { passive: false });
    }
    return () => {
      window.clearTimeout(quiet);
      window.removeEventListener("keydown", onKey);
      if (!usesNativeWheel) {
        window.removeEventListener("wheel", onWheel);
      }
    };
  }, [viewForm, turnPage]);

  useEffect(() => {
    if (memoryVersion) surfaceRef.current?.setExplainedTerms(terms ?? [], sourceId, memoryVersion);
  }, [terms, sourceId, memoryVersion]);

  const [removed, setRemoved] = useState(false);
  const titleRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    titleRef.current = document_?.source.title;
  }, [document_]);
  const { setNotice } = app;
  useEffect(() => {
    if (!removed) return;
    const title = titleRef.current;
    setNotice(title === undefined ? t("library.removedUntitled") : t("library.removed", { title }));
    navigate({ screen: "library" });
  }, [removed, setNotice, t]);

  const [loadAttempt, setLoadAttempt] = useState(0);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const { connection } = app;

  const refreshDocument = useCallback(() => {
    void readingLibrary.document(sourceId, earlierVersion).then(
      (response) => {
        if (!response) return;
        if (windowRef.current && windowRef.current.outline.versionId !== response.versionId) {
          setLoadAttempt((attempt) => attempt + 1);
          return;
        }
        setDocument(response);
      },
      (error: unknown) => {
        if (isSourceRemoved(error)) setRemoved(true);
      },
    );
  }, [sourceId, earlierVersion]);

  // Load the document and open it at the stored position.
  useEffect(() => {
    const request = { cancelled: false };
    const cancelled = (): boolean => request.cancelled;
    const reconnections = connection.reconnections;
    const reconnected = (): boolean => connection.reconnections !== reconnections;
    const fail = (error: unknown, failure: LoadState): void => {
      if (isSourceRemoved(error)) {
        setRemoved(true);
        return;
      }
      if (cancelled()) return;
      if (reconnected()) setLoadAttempt((attempt) => attempt + 1);
      else setState(failure);
    };
    readingLibrary.document(sourceId, earlierVersion).then(
      (response) => {
        if (cancelled()) return;
        if (response === null) {
          fail(undefined, "notFound");
          return;
        }
        titleRef.current = response.source.title;
        if (mobileCache && !earlierVersion && !session.snapshot) {
          void readingLibrary.layer(sourceId, response.versionId).then((layer) => {
            if (!cancelled() && layer) session.restore(response.versionId, layer);
          });
        }
        const first = response.position?.chapterId ?? response.chapters[0]?.id;
        const target =
          earlier?.blockId === undefined
            ? first
            : (response.chapters.find((chapter) => chapter.blockIds.includes(earlier.blockId ?? ""))
                ?.id ?? first);
        if (!target) {
          fail(undefined, "failed");
          return;
        }
        surfaceRef.current?.setSingleChapterScroll(isSingleChapterScroll(response.source.kind));
        surfaceRef.current?.setOutline(response.chapters);
        setDocument(response);
        setChapterFailures(new Set());
        const reader = new ChapterWindow(
          response,
          earlierVersion !== undefined,
          (version) => {
            if (cancelled()) return;
            setSource(version);
            setState("ready");
          },
          (id, error) => {
            if (isSourceRemoved(error)) {
              setRemoved(true);
              return;
            }
            if (cancelled()) return;
            if (error instanceof OfflineError && chapterRef.current) {
              navigation.current = undefined;
              setLoadingChapter(undefined);
              reportCacheIssue("chapter");
              return;
            }
            if (id === target && !chapterRef.current) {
              if (reconnected()) {
                setLoadAttempt((attempt) => attempt + 1);
                return;
              }
              setState("failed");
            }
            console.warn("Could not load a reading chapter", id, error);
            setChapterFailures((previous) => new Set([...previous, id]));
          },
          (id) => {
            setChapterFailures((previous) => {
              if (!previous.has(id)) return previous;
              const next = new Set(previous);
              next.delete(id);
              return next;
            });
          },
        );
        windowRef.current = reader;
        const position =
          earlier?.blockId !== undefined
            ? { blockId: earlier.blockId, offset: 0 }
            : response.position;
        navigation.current = {
          id: target,
          ...(position && { position }),
          flash: earlier?.blockId !== undefined,
          restorePassage: earlier?.blockId === undefined && response.position !== undefined,
          startOfBook: !earlier && !position,
        };
        setLoadingChapter(target);
        void reader.focus(target);
        reader.prefetch(target);
        window.document.title = response.source.title;
        if (reconnected()) refreshDocument();
      },
      (error: unknown) => {
        fail(error, error instanceof ServiceError && error.status === 404 ? "notFound" : "failed");
      },
    );
    return () => {
      request.cancelled = true;
      windowRef.current?.close();
      windowRef.current = undefined;
    };
  }, [
    sourceId,
    loadAttempt,
    connection,
    refreshDocument,
    earlierVersion,
    earlier?.blockId,
    session,
  ]);

  useEffect(() => {
    if (offline || !chapterRef.current) return;
    windowRef.current?.prefetch(chapterRef.current);
  }, [offline]);

  useEffect(() => {
    let active = true;
    const unlisten = connection.onMessage((message) => {
      if (message.type === "sourceRemoved" && message.sourceId === sourceId) {
        setRemoved(true);
      } else if (
        message.type === "sourceUpdated" &&
        message.sourceId === sourceId &&
        earlierVersion === undefined
      ) {
        const top = positionRef.current();
        if (top !== undefined) reportPositionRef.current(top);
        void flushPositionRef.current().then(() => {
          if (!active) return;
          onUpdatedRef.current({
            sourceId,
            reanchored: message.reanchored,
            detached: message.detached,
            rulesLeft: message.rulesLeft,
          });
        });
      } else if (
        message.type === "hello" &&
        (stateRef.current === "failed" || stateRef.current === "notFound")
      ) {
        setLoadAttempt((attempt) => attempt + 1);
      } else if (
        message.type === "libraryChanged" ||
        (message.type === "hello" && titleRef.current !== undefined)
      ) {
        refreshDocument();
      }
    });
    return () => {
      active = false;
      unlisten();
    };
  }, [connection, sourceId, refreshDocument, earlierVersion]);

  useLayoutEffect(() => {
    if (!patchView || !composed) return;
    const move = navigation.current;
    if (move?.position) {
      const destination = chapterOf.get(move.position.blockId);
      if (destination && destination !== move.id) {
        move.id = destination;
        move.position = { ...move.position, chapterId: destination };
        setLoadingChapter(destination);
        void windowRef.current?.focus(destination);
      }
    }
    const start = composed.chapterOrder[0];
    if (move?.startOfBook && start && start !== move.id && !readOnly) {
      move.id = start;
      move.startOfBook = false;
      setLoadingChapter(start);
      void windowRef.current?.focus(start);
      if (!composed.chapters.some((chapter) => chapter.id === start)) return;
    }
    if (move && composed.chapters.some((chapter) => chapter.id === move.id)) {
      navigation.current = undefined;
      setLoadingChapter(undefined);
      const apply = (): void => {
        surfaceRef.current?.setTypography(typography);
        showChapter(move.id, move.position, move.flash, move.restorePassage);
        move.after?.();
      };
      if (move.turnDirection !== undefined && surfaceRef.current !== undefined) {
        surfaceRef.current.animateTurn(move.turnDirection, apply);
      } else {
        apply();
      }
    } else if (chapterRef.current !== undefined && renderedViewRef.current !== patchView) {
      if (renderedViewRef.current?.layer !== patchView.layer) {
        closeMarker();
        // A transfer, undo or restored order can move the passage under the reader.
        const here = surfaceRef.current?.topPosition();
        const destination = here && chapterOf.get(here.blockId);
        if (
          !move &&
          here &&
          destination &&
          destination !== chapterRef.current &&
          (!here.chapterId || here.chapterId === chapterRef.current)
        ) {
          openChapter(destination, { ...here, chapterId: destination });
          return;
        }
      }
      // Wait for the bodies of incoming sections only while this window still owns
      // the chapter. A scroll to an unloaded placeholder replaces the whole window.
      const current = chapterRef.current;
      if (
        composed.dependencies?.has(current) &&
        (patchView.source.visibleIds?.has(current) ??
          patchView.source.chapters.some(({ id }) => id === current)) &&
        !composed.chapters.some(({ id }) => id === current)
      )
        return;
      renderedViewRef.current = patchView;
      surfaceRef.current?.update(composed.chapters, context, patchView);
    }
    if (!readOnly) {
      for (const operation of tracker.runningOn(session.versionId)) {
        if (
          operation.mine &&
          operation.form === "insertBlocks" &&
          !revealedOperationsRef.current.has(operation.id)
        ) {
          revealedOperationsRef.current.add(operation.id);
          surfaceRef.current?.revealBlock(
            `${PROVISIONAL_PREFIX}${operation.id}`,
            operation.anchor.blockId,
          );
        }
      }
    }
  }, [
    source,
    patchView,
    composed,
    chapterOf,
    openChapter,
    context,
    closeMarker,
    showChapter,
    typography,
    readOnly,
    tracker,
    session.versionId,
  ]);

  useEffect(() => {
    if (chapterId) windowRef.current?.prefetch(chapterId);
  }, [chapterId, source?.id]);

  const stepTextSize = useCallback(
    (direction: 1 | -1): void => {
      const sizes: readonly number[] = TEXT_SIZES;
      const current = sizes.indexOf(textSize);
      const target =
        sizes[Math.min(sizes.length - 1, Math.max(0, (current === -1 ? 2 : current) + direction))];
      if (target !== undefined) {
        app.setPreferences({ textSize: target });
      }
    },
    [textSize, app],
  );

  const toggleToc = useCallback(
    (anchor: "left" | "center" = "left") => {
      setAppearanceOpen(false);
      if (tocOpen && tocAnchor !== anchor) {
        setTocAnchor(anchor);
      } else {
        setTocAnchor(anchor);
        setTocOpen((open) => !open);
      }
    },
    [tocOpen, tocAnchor],
  );

  const openFolio = useCallback((tab: FolioTab) => {
    setRequestedRoute(undefined);
    setTocOpen(false);
    setAppearanceOpen(false);
    if (tab === "rules") setListView(readingView.current);
    setFolioTab(tab);
  }, []);

  const goBackHistory = useCallback(() => {
    surfaceRef.current?.clearMatch();
    const last = history.at(-1);
    if (!last || !source) return;
    const targetPos = bookmarkPosition(last, source, session.layer);
    setPreview(undefined);
    openChapter(targetPos.chapterId, targetPos, false, () => {
      if (last.screenOffset !== undefined)
        surfaceRef.current?.restoreOffset(targetPos, last.screenOffset);
      setHistory(forgetBookmark(last));
    });
  }, [history, source, session.layer, openChapter]);

  // Global keyboard shortcuts (undo/redo, Cmd+K palette, Cmd+Shift+O contents, Cmd+J chat).
  useEffect(() => {
    const onHidden = (): void => {
      if (window.document.visibilityState === "hidden") {
        void flushPosition();
        void measurements.flush();
      }
    };
    window.document.addEventListener("visibilitychange", onHidden);
    margent.prepareToClose = async () => {
      setVoice("closed");
      setVoiceAnchor(undefined);
      await Promise.all([flushPosition(), measurement?.close()]);
    };
    margent.undo = async () => (isEditing() || readOnly ? false : session.undo());
    margent.redo = async () => (isEditing() || readOnly ? false : session.redo());
    return () => {
      window.document.removeEventListener("visibilitychange", onHidden);
      margent.prepareToClose = () => measurements.flush();
      margent.undo = () => Promise.resolve(false);
      margent.redo = () => Promise.resolve(false);
      void flushPosition();
    };
  }, [flushPosition, session, readOnly, measurement]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing) return;
      if (
        shell.usesWindowsChrome &&
        !isEditing() &&
        !document.querySelector('[aria-modal="true"], dialog:modal')
      ) {
        const key = event.key.toLowerCase();
        if (event.altKey && !event.ctrlKey && !event.shiftKey && key === "arrowleft") {
          event.preventDefault();
          if (!event.repeat) {
            if (history.length > 0) goBackHistory();
            else navigate({ screen: "library" });
          }
          return;
        }
        if (event.ctrlKey && !event.altKey) {
          if (key === "+" || key === "=" || key === "-") {
            event.preventDefault();
            stepTextSize(key === "-" ? -1 : 1);
            return;
          }
          if (!event.shiftKey && (key === "/" || key === "y")) {
            event.preventDefault();
            if (key === "y") void margent.redo();
            else if (!event.repeat) openFolio("patches");
            return;
          }
        }
      }
      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !isEditing()) {
        event.preventDefault();
        void (event.shiftKey ? margent.redo() : margent.undo());
      } else if (key === "k" && !event.shiftKey) {
        event.preventDefault();
        if (event.repeat) return;
        setTocOpen(false);
        setAppearanceOpen(false);
        setCommandsOpen((open) => !open);
      } else if (key === "o" && event.shiftKey && !isEditing() && !shell.usesNativeChrome) {
        event.preventDefault();
        if (event.repeat) return;
        if (shell.usesWindowsChrome) {
          shell.toggleWindowsContents();
          return;
        }
        setAppearanceOpen(false);
        setTocAnchor("left");
        setTocOpen((open) => !open);
      } else if (key === "j" && !event.shiftKey && !isEditing() && !readOnly) {
        event.preventDefault();
        if (event.repeat) return;
        setChatOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [readOnly, history.length, goBackHistory, stepTextSize, openFolio]);

  const windowsChrome = shell.usesWindowsChrome;
  const iosChrome = shell.usesIOSChrome;
  const [mobileToolsVisible, setMobileToolsVisible] = useState(false);

  useEffect(() => shell.onBarsReservedChange(() => surfaceRef.current?.surroundingsChanged()), []);
  useLayoutEffect(() => {
    surfaceRef.current?.surroundingsChanged();
  }, [hingeGap]);

  // Publish document navigation state to the desktop or native mobile shell.
  const ruleCount = rules.rules?.length ?? 0;
  const hostReaderState = windowsChrome || iosChrome ? state : undefined;
  const hostPage = windowsChrome || iosChrome ? page : undefined;
  const iosPreferences = iosChrome ? app.preferences : undefined;
  const selectionOverlayOpen =
    (!readOnly && (selection !== undefined || selectedMarker !== undefined)) ||
    (offline && shell.usesAndroidChrome && selection !== undefined);
  const answerPopoverOpen =
    !readOnly && tracker.popover !== undefined && tracker.popover.versionId === session.versionId;
  const blockingOverlayOpen =
    app.findOpen ||
    voice === "prompt" ||
    settingsOpen ||
    folioTab !== undefined ||
    commandsOpen ||
    (windowsChrome &&
      (selectionOverlayOpen ||
        draft !== undefined ||
        openMarker !== undefined ||
        answerPopoverOpen)) ||
    (iosChrome &&
      ((chatOpen && !earlier) ||
        draft !== undefined ||
        reanchoring !== undefined ||
        openMarker !== undefined ||
        answerPopoverOpen)) ||
    inspected !== undefined ||
    noteEditor !== undefined ||
    wordingRule !== undefined ||
    ruleDraft !== undefined ||
    activeBlocked !== undefined;
  const hostOverlayOpen = blockingOverlayOpen || (iosChrome && selectionOverlayOpen);
  const overlayOpen =
    hostOverlayOpen ||
    appearanceOpen ||
    tocOpen ||
    chatOpen ||
    selectionOverlayOpen ||
    preview?.pageSide !== undefined;
  const tools = useReadingTools(overlayOpen, () => {
    setCheckNotice(t("reader.fullscreenFailed"));
  });
  const toolsVisible =
    tools.visible || tocOpen || appearanceOpen || state === "failed" || state === "notFound";
  useLayoutEffect(() => {
    if (toolsVisible && document.activeElement?.classList.contains("reader-tools-toggle")) {
      toolbarRef.current?.querySelector("button")?.focus({ preventScroll: true });
    }
  }, [toolsVisible]);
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
  useEffect(() => {
    const chrome = {
      screen: "reader" as const,
      title: document_?.source.title ?? "",
      authors: document_?.source.authors ?? [],
      chapters: chapters.map((chapter, index) => ({
        id: chapter.id,
        title: chapter.title || t("reader.untitledChapter", { number: index + 1 }),
        ...(chapter.path === undefined ? {} : { path: chapter.path }),
        headings: chapter.headings.filter((heading) => heading.level <= 3),
      })),
      chapterId,
      readOnly: earlierVersion !== undefined,
      canGoBack: history.length > 0,
      detachedCount: detached.size,
      ruleCount,
      patchCount: session.layer.patches.length,
      chatOpen,
      view: viewForm,
      toolsVisible,
      canSpread,
      twoPage: app.preferences.twoPage === true,
      isBook: bookSource,
      isFileSet: fileSetSource,
    };
    if (windowsChrome) {
      const current = chapters.findIndex((chapter) => chapter.id === chapterId);
      shell.updateWindowsChrome({
        ...chrome,
        voiceActive,
        ready: hostReaderState === "ready",
        overlayOpen: hostOverlayOpen,
        ...(viewForm !== "pages" || hostPage === undefined || current < 0
          ? {}
          : {
              page: {
                label: pageLabel(t, hostPage),
                canTurnBack: !hostPage.first || current > 0,
                canTurnForward: !hostPage.last || current < chapters.length - 1,
              },
            }),
      });
    } else if (iosChrome) {
      const current = chapters.findIndex((chapter) => chapter.id === chapterId);
      shell.updateIOSChrome({
        ...chrome,
        ready: hostReaderState === "ready",
        overlayOpen: hostOverlayOpen,
        preferences: iosPreferences ?? {},
        ...(viewForm !== "pages" || hostPage === undefined || current < 0
          ? {}
          : {
              page: {
                number: hostPage.number,
                count: hostPage.count,
                label: pageLabel(t, hostPage),
                canTurnBack: !hostPage.first || current > 0,
                canTurnForward: !hostPage.last || current < chapters.length - 1,
              },
            }),
      });
    } else {
      shell.updateChromeState(chrome);
    }
  }, [
    document_?.source.title,
    document_?.source.authors,
    chapters,
    chapterId,
    earlierVersion,
    history.length,
    detached.size,
    ruleCount,
    session.layer.patches.length,
    chatOpen,
    viewForm,
    bookSource,
    canSpread,
    app.preferences.twoPage,
    toolsVisible,
    voiceActive,
    fileSetSource,
    windowsChrome,
    iosChrome,
    hostReaderState,
    hostOverlayOpen,
    hostPage,
    iosPreferences,
    t,
  ]);

  // Handle commands dispatched by native macOS toolbar items, popovers, or menu items.
  useEffect(() => {
    return shell.onAction((action) => {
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
          setVoice("closed");
          setVoiceAnchor(undefined);
          break;
        case "navigateLibrary":
          navigate({ screen: "library" });
          break;
        case "openChapter":
          openChapter(
            action.chapterId,
            action.blockId === undefined ? undefined : { blockId: action.blockId, offset: 0 },
            action.blockId !== undefined,
          );
          break;
        case "goBack":
          goBackHistory();
          break;
        case "openFolio":
          if (!offline || (action.tab !== "versions" && action.tab !== "rules"))
            openFolio(action.tab);
          break;
        case "toggleChat":
          if (!readOnly) setChatOpen((open) => !open);
          break;
        case "openCommandPalette":
          setCommandsOpen((open) => !open);
          break;
        case "openLibrarySettings":
          setSettingsSection(action.section);
          setSettingsOpen(true);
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
            wheelGestureRef.current = undefined;
            break;
          }

          if (action.phase === "began") {
            const hit = document.elementFromPoint(action.x, action.y);
            const blocked =
              hit === null ||
              !container.contains(hit) ||
              hit.closest(
                "[role='dialog'], [role='menu'], [role='listbox'], [popover], .chat-panel, .reading-view",
              ) !== null;
            const gesture: NativeWheelGestureState = {
              axis: undefined,
              ignored: blocked,
              tracking: false,
              accumX: 0,
              accumY: 0,
              beganTimestamp: action.timestamp,
              turned: false,
            };
            wheelGestureRef.current = gesture;
            if (blocked) break;

            // Touching down while a release spring is settling catches the moving page immediately.
            if (
              pageTurnAnimationRef.current !== "none" &&
              surface.isPageDragging &&
              canWheelTurnAt(hit, container, true)
            ) {
              gesture.tracking = surface.beginPageDrag((dir) => {
                turnPageRef.current(dir, { animate: false });
              }, action.timestamp);
            }
            if (action.dx === 0 && action.dy === 0) break;
          }

          if (action.phase === "ended" || action.phase === "cancelled") {
            const gesture = wheelGestureRef.current;
            wheelGestureRef.current = undefined;
            if (gesture === undefined || gesture.ignored) break;
            if (action.phase === "ended" && (action.dx !== 0 || action.dy !== 0)) {
              gesture.accumX += action.dx;
              gesture.accumY += action.dy;
              if (gesture.tracking && gesture.axis !== undefined) {
                const delta = gesture.axis === "x" ? action.dx : action.dy;
                if (delta !== 0) surface.updatePageDrag(delta, action.timestamp);
              } else if (pageTurnAnimationRef.current === "none" && !gesture.turned) {
                const horizontal =
                  gesture.axis !== undefined
                    ? gesture.axis === "x"
                    : Math.abs(gesture.accumX) >= Math.abs(gesture.accumY);
                const total = horizontal ? gesture.accumX : gesture.accumY;
                if (
                  Math.abs(total) >= NATIVE_TRACKPAD_THRESHOLD_PX &&
                  canWheelTurnAt(
                    document.elementFromPoint(action.x, action.y),
                    container,
                    horizontal,
                  )
                ) {
                  gesture.turned = true;
                  turnPageRef.current(total > 0 ? 1 : -1);
                }
              }
            }
            if (gesture.tracking) {
              surface.endPageDrag(action.phase === "cancelled", action.timestamp);
            }
            break;
          }

          let gesture = wheelGestureRef.current;
          if (gesture === undefined) {
            const hit = document.elementFromPoint(action.x, action.y);
            const blocked =
              hit === null ||
              !container.contains(hit) ||
              hit.closest(
                "[role='dialog'], [role='menu'], [role='listbox'], [popover], .chat-panel, .reading-view",
              ) !== null;
            gesture = {
              axis: undefined,
              ignored: blocked,
              tracking: false,
              accumX: 0,
              accumY: 0,
              beganTimestamp: action.timestamp,
              turned: false,
            };
            wheelGestureRef.current = gesture;
          }
          if (gesture.ignored) break;

          gesture.accumX += action.dx;
          gesture.accumY += action.dy;

          if (gesture.axis === undefined) {
            if (
              Math.max(Math.abs(gesture.accumX), Math.abs(gesture.accumY)) < GESTURE_AXIS_LOCK_PX
            ) {
              break;
            }
            const horizontal = Math.abs(gesture.accumX) >= Math.abs(gesture.accumY);
            const hit = document.elementFromPoint(action.x, action.y);
            if (!canWheelTurnAt(hit, container, horizontal)) {
              gesture.ignored = true;
              if (gesture.tracking) {
                gesture.tracking = false;
                surface.endPageDrag(true, action.timestamp);
              }
              break;
            }
            gesture.axis = horizontal ? "x" : "y";
            const initialDelta = horizontal ? gesture.accumX : gesture.accumY;
            if (pageTurnAnimationRef.current === "none") {
              if (!gesture.turned && Math.abs(initialDelta) >= NATIVE_TRACKPAD_THRESHOLD_PX) {
                gesture.turned = true;
                turnPageRef.current(initialDelta > 0 ? 1 : -1);
              }
              break;
            }
            if (!gesture.tracking) {
              const seedTimestamp =
                action.timestamp - gesture.beganTimestamp <= 80
                  ? gesture.beganTimestamp
                  : undefined;
              gesture.tracking = surface.beginPageDrag((dir) => {
                turnPageRef.current(dir, { animate: false });
              }, seedTimestamp);
            }
            if (gesture.tracking) {
              surface.updatePageDrag(initialDelta, action.timestamp);
            }
            break;
          }

          if (pageTurnAnimationRef.current === "none" || !gesture.tracking) {
            const total = gesture.axis === "x" ? gesture.accumX : gesture.accumY;
            if (!gesture.turned && Math.abs(total) >= NATIVE_TRACKPAD_THRESHOLD_PX) {
              gesture.turned = true;
              turnPageRef.current(total > 0 ? 1 : -1);
            }
            break;
          }

          const delta = gesture.axis === "x" ? action.dx : action.dy;
          surface.updatePageDrag(delta, action.timestamp);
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
  }, [
    openChapter,
    goBackHistory,
    openFolio,
    offline,
    readOnly,
    stepTextSize,
    changeViewForm,
    canSpread,
    app.preferences.twoPage,
    tools.toggle,
    openVoice,
    viewForm,
    turnPage,
    document_?.source,
    t,
  ]);

  const allowBlocked = async (): Promise<void> => {
    if (activeBlocked === undefined) return;
    setAllowing(true);
    setAllowError(undefined);
    try {
      if (activeBlocked.target.kind === "patch") {
        const versionId = session.versionId ?? source?.id;
        if (versionId === undefined) return;
        const transactionId = crypto.randomUUID();
        session.expect(transactionId);
        await call(
          "allowPatchItem",
          { sourceId, patchId: activeBlocked.target.patchId },
          { versionId, transactionId, itemId: activeBlocked.itemId },
        );
      } else if (activeBlocked.target.kind === "conversation") {
        const { conversationId, messageId } = activeBlocked.target;
        await call(
          "allowConversationItem",
          { sourceId, conversationId, messageId },
          { itemId: activeBlocked.itemId },
        );
      } else {
        const response = await call(
          "allowPopoverItem",
          { operationId: activeBlocked.target.operationId },
          { itemId: activeBlocked.itemId },
        );
        if (response !== null) {
          tracker.setPopoverBody(activeBlocked.target.operationId, response.body);
        }
      }
      setActiveBlocked(undefined);
    } catch (error) {
      setAllowError(describeAllowError(t, error));
    } finally {
      setAllowing(false);
    }
  };

  const clearSelection = useCallback((): void => {
    window.getSelection()?.removeAllRanges();
    setSelectedMarker(undefined);
    setSelection(undefined);
    setSelectionBox(undefined);
  }, []);

  const addReaderPatch = async (anchor: Anchor, note?: string): Promise<boolean> => {
    const header = {
      id: crypto.randomUUID(),
      anchor,
      author: "reader" as const,
      trigger: { kind: "readerAction" as const },
      enabled: true,
      pinned: false,
      createdAt: Date.now(),
      kind: "annotation" as const,
    };
    return session.change({
      operations: [
        {
          type: "add",
          patch:
            note === undefined
              ? { ...header, operation: "highlight" }
              : { ...header, operation: "marginNote", note: paragraphs(note) },
        },
      ],
    });
  };

  const saveNote = async (): Promise<void> => {
    if (noteEditor === undefined || noteEditor.text.trim() === "") return;
    setNoteSaving(true);
    const expected = noteEditor.expected;
    const success =
      expected?.operation === "marginNote"
        ? await session.change({
            operations: [
              {
                type: "replace",
                expected,
                patch: { ...expected, note: paragraphs(noteEditor.text) },
              },
            ],
          })
        : await addReaderPatch(noteEditor.anchor, noteEditor.text);
    setNoteSaving(false);
    if (success) {
      setNoteEditor(undefined);
      clearSelection();
    }
  };

  const reanchorPatch = async (patch: Patch, anchor: Anchor): Promise<void> => {
    const current = session.layer.patches.find((entry) => entry.id === patch.id) ?? patch;
    const operations: PatchOperation[] = [
      { type: "replace", expected: current, patch: { ...current, anchor } },
    ];
    // Moving a detached transform to another block also moves the patches that depend on it,
    // keeping their transform chain and quotations intact in the same undoable transaction.
    if (current.kind === "transform" && current.anchor.blockId !== anchor.blockId) {
      const moved = new Set<string>([current.id]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const entry of session.layer.patches) {
          if (moved.has(entry.id)) continue;
          if (entry.anchor.transformId !== undefined && moved.has(entry.anchor.transformId)) {
            moved.add(entry.id);
            grew = true;
            operations.push({
              type: "replace",
              expected: entry,
              patch: { ...entry, anchor: { ...entry.anchor, blockId: anchor.blockId } },
            });
          }
        }
      }
    }
    const success = await session.change({ operations });
    if (success) {
      setReanchoring(undefined);
      clearSelection();
    }
  };

  const startOperation = (action: Action, language?: string, target = selection): void => {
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
      setThreadToOpen(response.conversationId);
    } else {
      setActiveChat(response.conversationId);
      setNewChat(false);
    }
  };

  const chatReader: ChatReader = {
    sourceId,
    versionId: source?.id ?? "",
    connection: app.connection,
    context,
    position,
    readingSession: measurement?.id,
    hasLocation: (blockId) => chapterOf.has(blockId),
    onLink: (link) => surfaceRef.current?.followLink(link),
    onBlocked: (chip, conversationId, messageId) => {
      const { left, top, bottom } = chip.element.getBoundingClientRect();
      setAllowError(undefined);
      setActiveBlocked({
        ...chip,
        target: { kind: "conversation", conversationId, messageId },
        rect: { left, top, bottom },
      });
    },
  };

  const localTarget = preview && locations.get(preview.blockId);
  const [previewResult, setPreviewResult] = useState<{
    blockId: string;
    location?: NonNullable<typeof localTarget>;
  }>();
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const previewId = preview?.blockId;
  useEffect(() => {
    const reader = windowRef.current;
    if (!previewId || localTarget || !reader) return;
    const id = originalChapterOf.get(previewId);
    if (!id) {
      setPreviewResult({ blockId: previewId });
      return;
    }
    let current = true;
    void reader.read(id).then(
      (chapter) => {
        const location = indexLocations({ id: reader.outline.versionId, chapters: [chapter] }).get(
          previewId,
        );
        if (current) setPreviewResult({ blockId: previewId, ...(location && { location }) });
      },
      (error: unknown) => {
        if (!current) return;
        if (isSourceRemoved(error)) setRemoved(true);
        else {
          console.warn("Could not read a passage preview", id, error);
          setPreviewResult({ blockId: previewId });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [previewId, localTarget, originalChapterOf, previewAttempt]);
  const target =
    localTarget ?? (previewResult?.blockId === previewId ? previewResult?.location : undefined);
  // Blocks replaces its DOM when the slice changes. Replacing it during a scroll can clamp
  // WebKit's scroll offset to the shorter document without the preview.
  const previewBlocks = useMemo(() => {
    if (!target) return [];
    const { siblings, index } = target;
    return fiction
      ? siblings.slice(index, index + 1)
      : siblings.slice(Math.max(0, index - 1), index + 2);
  }, [target, fiction]);
  const originalBlock = target?.siblings[target.index];
  const leaf = originalBlock && isLeafBlock(originalBlock) ? originalBlock : undefined;
  const originalText = leaf ? blockText(leaf) : undefined;
  const quoted = preview?.match?.match ?? preview?.quote;
  const selected =
    preview?.selector && originalText !== undefined
      ? matchQuote(originalText, preview.selector)
      : undefined;
  const quoteOffset =
    preview?.match?.offset ??
    preview?.quoteOffset ??
    (selected
      ? selected.kind === "found"
        ? selected.range.start
        : undefined
      : quoted
        ? originalText?.indexOf(quoted)
        : undefined);
  const excerpt =
    leaf &&
    originalText !== undefined &&
    quoted &&
    quoteOffset !== undefined &&
    quoteOffset >= 0 &&
    originalText.startsWith(quoted, quoteOffset)
      ? {
          block: leaf,
          text: originalText,
          selection: { start: quoteOffset, end: quoteOffset + quoted.length },
        }
      : undefined;
  const card =
    preview &&
    (target ? (
      <aside className="location-preview" aria-label={t("chat.preview")} data-len="0">
        <strong className="mb-1 block text-[12.5px] font-semibold text-ink">
          {preview.unitTitle ?? target.chapter.title}
        </strong>
        {excerpt ? (
          <PassageExcerpt {...excerpt} />
        ) : (
          <Blocks blocks={previewBlocks} context={context} onLink={chatReader.onLink} />
        )}
        <div className="mt-2.5 flex gap-2">
          {!preview.match && (
            <Button
              size="sm"
              variant="prominent"
              className="h-7 rounded-full px-3 text-[12px]"
              onClick={() => {
                jump(preview.blockId, excerpt?.selection.start ?? 0);
              }}
            >
              {t("chat.go")}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 rounded-full px-2.5 text-[12px]"
            onClick={() => {
              setPreview(undefined);
            }}
          >
            {t("action.close")}
          </Button>
        </div>
      </aside>
    ) : (
      <aside className="location-preview" role="status" aria-label={t("chat.preview")}>
        {previewResult?.blockId === preview.blockId ? (
          <>
            <span>{t("reader.previewFailed")}</span>
            <Button
              size="sm"
              onClick={() => {
                setPreviewResult(undefined);
                setPreviewAttempt((value) => value + 1);
              }}
            >
              {t("reader.retryChapter")}
            </Button>
          </>
        ) : (
          t("reader.loadingPassage")
        )}
        <Button
          size="sm"
          onClick={() => {
            setPreview(undefined);
          }}
        >
          {t("action.close")}
        </Button>
      </aside>
    ));

  const conversation = (id: string, thread: boolean) => (
    <Conversation
      key={id}
      id={id}
      reader={chatReader}
      thread={thread}
      readOnly={earlierVersion !== undefined}
      replyDisabled={
        offline || chats.entries?.find((entry) => entry.id === id)?.passagePending === true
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
      setActiveChat(entry.id);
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
    setChatOpen(false);
    setThreadToOpen(entry.id);
    measurement?.opened(patch.id, "open");
  };

  const plan = useReadingPlan({
    session,
    connection: app.connection,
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
    reopen: (selection) => {
      setStudySelection(selection);
      openFolio(selection ? "study" : "plan");
    },
    composed,
    resetReveal: () => {
      setRevealed(undefined);
    },
    close: () => {
      tools.hide();
      setStudySelection(undefined);
      setFolioTab(undefined);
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
  const blockInView = (rule: Rule): string | undefined => {
    if (listView === undefined || leafIndex === undefined) return undefined;
    let inside = false;
    for (const [id, entry] of leafIndex) {
      if (id === listView.first) inside = true;
      if (inside && isRuleCandidate(entry.block, rule.parameters)) return id;
      if (id === listView.last) break;
    }
    return undefined;
  };
  const createPreview = async (parameters: RuleParameters, wording: string): Promise<void> => {
    const versionId = session.versionId ?? source?.id;
    if (ruleDraft === undefined || versionId === undefined) return;
    await rules.create({
      versionId,
      parameters,
      wording,
      scope: { kind: "block", blockId: ruleDraft.blockId },
    });
    setRuleDraft(undefined);
    clearSelection();
  };

  const index = chapters.findIndex((chapter) => chapter.id === chapterId);
  const currentOutlineChapter = index >= 0 ? chapters[index] : undefined;
  const chapterTitle = (id: string): string => {
    const pos = chapters.findIndex((chapter) => chapter.id === id);
    const title = chapters[pos]?.title;
    return title !== undefined && title !== ""
      ? title
      : t("reader.untitledChapter", { number: Math.max(pos, 0) + 1 });
  };
  const currentChapterTitle = chapterId === undefined ? undefined : chapterTitle(chapterId);
  const previous = index > 0 ? chapters[index - 1] : undefined;
  const next = index >= 0 ? chapters[index + 1] : undefined;

  const scrubberBlockIds = useMemo(
    () => (singleChapterScroll ? (currentOutlineChapter?.blockIds ?? []) : documentBlockIds),
    [singleChapterScroll, currentOutlineChapter, documentBlockIds],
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
    noteEditor === undefined
      ? session.layer.patches.find((entry) => entry.id === inspected)
      : undefined;

  const hasTopBanner =
    earlierVersion !== undefined ||
    update !== undefined ||
    checkNotice !== undefined ||
    (!app.connection.mobileHost && app.connectionState !== "connected") ||
    session.error !== undefined ||
    chapterFailures.size > 0;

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
        chapterTitle={currentChapterTitle}
        chapterPath={currentOutlineChapter?.path}
        chapterIndex={index}
        chapterCount={chapters.length}
        isFileSet={fileSetSource}
        readOnly={earlierVersion !== undefined}
        canGoBack={history.length > 0}
        tocOpen={tocOpen}
        appearanceOpen={appearanceOpen}
        chatOpen={chatOpen}
        fullscreen={tools.fullscreen}
        onFullscreen={tools.toggleFullscreen}
        onVoice={openVoice}
        voiceActive={voiceActive}
        patchCount={session.layer.patches.length}
        detachedCount={detached.size}
        ruleCount={ruleCount}
        onBackToLibrary={() => {
          navigate({ screen: "library" });
        }}
        onGoBack={goBackHistory}
        onToggleToc={toggleToc}
        onToggleAppearance={() => {
          setTocOpen(false);
          setAppearanceOpen((open) => !open);
        }}
        onOpenFolio={openFolio}
        onToggleChat={() => {
          setChatOpen((open) => !open);
        }}
        onOpenCommands={() => {
          setTocOpen(false);
          setAppearanceOpen(false);
          setCommandsOpen(true);
        }}
        onOpenFind={() => {
          setTocOpen(false);
          setAppearanceOpen(false);
          app.openFind();
        }}
      />

      {!shell.usesNativeChrome && !windowsChrome && (
        <>
          <IndexPopover
            open={tocOpen}
            anchor={tocAnchor}
            isFileSet={fileSetSource}
            chapters={chapters}
            current={chapterId}
            onSelect={(chapter, blockId) => {
              openChapter(
                chapter,
                blockId === undefined ? undefined : { blockId, offset: 0 },
                blockId !== undefined,
              );
            }}
            onClose={() => {
              setTocOpen(false);
            }}
          />
          <AppearancePopover
            open={appearanceOpen}
            canSpread={canSpread}
            textSize={textSize}
            view={viewForm}
            preferences={app.preferences}
            onStepTextSize={stepTextSize}
            onSetView={changeViewForm}
            onSetPreferences={app.setPreferences}
            onClose={() => {
              setAppearanceOpen(false);
            }}
          />
        </>
      )}

      {hasTopBanner && (
        <div
          className={cn(
            "relative z-20 grid shrink-0 gap-2 px-4 pb-1.5",
            windowsChrome ? "pt-3" : "pt-[60px]",
          )}
        >
          {earlierVersion !== undefined && (
            <EarlierVersionBar sourceId={sourceId} versionId={earlierVersion} />
          )}
          {update !== undefined && (
            <UpdateNotice
              update={update}
              detachedNow={composed !== undefined && session.ready ? detached.size : undefined}
              onShowDetached={() => {
                openFolio("detached");
              }}
              onDismiss={onDismissUpdate}
            />
          )}
          {checkNotice !== undefined && (
            <GlassPill className="mx-auto max-w-[min(740px,100%)] px-3.5 py-1.5">
              <div role="status" className="flex w-full flex-wrap items-center gap-3 text-[13px]">
                <span className="min-w-0 flex-1 text-ink">{checkNotice}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 rounded-full px-2.5 text-[12px]"
                  onClick={() => {
                    setCheckNotice(undefined);
                  }}
                >
                  {t("action.dismiss")}
                </Button>
              </div>
            </GlassPill>
          )}
          {[...chapterFailures].map((id) => {
            const index = chapters.findIndex((chapter) => chapter.id === id);
            const title = chapterTitle(id);
            return (
              <div key={id} className="mx-auto flex items-center gap-3 text-sm" role="alert">
                <span>{t("reader.chapterFailed", { chapter: title })}</span>
                <Button
                  size="sm"
                  onClick={() => {
                    if (navigation.current?.id === id || !chapterRef.current)
                      void windowRef.current?.focus(id);
                    else if (
                      Math.abs(
                        chapters.findIndex((chapter) => chapter.id === chapterRef.current) - index,
                      ) <= 1
                    )
                      windowRef.current?.prefetch(chapterRef.current);
                    else openChapter(id);
                  }}
                >
                  {t("reader.retryChapter")}
                </Button>
              </div>
            );
          })}
          {!app.connection.mobileHost && <ConnectionNotice state={app.connectionState} />}
          {session.error !== undefined && (
            <p
              role="alert"
              className="mx-auto m-0 w-full max-w-[740px] rounded-[12px] border border-warn/25 bg-warn-tint px-4 py-2 text-[13px] text-warn"
            >
              {t(`patch.error.${session.error}`)}
            </p>
          )}
        </div>
      )}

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
              <nav
                aria-label={t("reader.fileNavigation")}
                className="mx-auto mt-14 grid w-full grid-cols-1 gap-3 border-t border-line pt-6 sm:grid-cols-2"
                style={{ maxWidth: `${String(typography.contentWidthPx)}px` }}
              >
                {previous !== undefined ? (
                  <button
                    type="button"
                    className="group flex min-w-0 cursor-pointer items-center gap-2.5 rounded-[12px] px-3 py-2.5 text-left transition-colors hover:bg-ink/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    onClick={() => {
                      openChapter(previous.id);
                    }}
                  >
                    <ChevronLeftIcon
                      className="size-4 shrink-0 text-ink3 transition-transform group-hover:-translate-x-0.5 group-hover:text-ink"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[11px] font-medium text-ink3">
                        {t("reader.previousFile")}
                      </span>
                      <span className="block truncate text-[13.5px] font-medium text-ink">
                        {chapterTitle(previous.id)}
                      </span>
                      {previous.path !== undefined && (
                        <span className="block truncate text-[11.5px] text-ink3">
                          {previous.path}
                        </span>
                      )}
                    </span>
                  </button>
                ) : (
                  <div className="hidden sm:block" aria-hidden="true" />
                )}
                {next !== undefined && (
                  <button
                    type="button"
                    className="group flex min-w-0 cursor-pointer items-center justify-end gap-2.5 rounded-[12px] px-3 py-2.5 text-right transition-colors hover:bg-ink/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    onClick={() => {
                      openChapter(next.id);
                    }}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-[11px] font-medium text-ink3">
                        {t("reader.nextFile")}
                      </span>
                      <span className="block truncate text-[13.5px] font-medium text-ink">
                        {chapterTitle(next.id)}
                      </span>
                      {next.path !== undefined && (
                        <span className="block truncate text-[11.5px] text-ink3">{next.path}</span>
                      )}
                    </span>
                    <ChevronRightIcon
                      className="size-4 shrink-0 text-ink3 transition-transform group-hover:translate-x-0.5 group-hover:text-ink"
                      aria-hidden="true"
                    />
                  </button>
                )}
              </nav>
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
          if (!shell.openSettings("models")) {
            setSettingsSection("models");
            setSettingsOpen(true);
          }
        }}
        reader={{
          sourceId,
          versionId: state === "ready" ? session.versionId : undefined,
          connection: app.connection,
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
              if (signal.aborted || viewForm !== "pages" || navigation.current) {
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
          connection={app.connection}
          host={hostRef}
          first={readingBlock ?? readingView.current?.first}
          selection={selection?.anchor}
          last={() => readingView.current?.last}
          paused={
            blockingOverlayOpen ||
            voiceActive ||
            !!plan.pending ||
            appearanceOpen ||
            tocOpen ||
            chatOpen ||
            answerPopoverOpen ||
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
          setStudySelection(anchor);
          clearSelection();
          openFolio("study");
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
        reanchoring={reanchoring !== undefined}
        selection={ruleDraft !== undefined ? undefined : selection}
        anchorBox={selectionBox}
        draft={draft}
        hasRuleOption={selectionRuleOptions !== undefined}
        firstSelectionAction={
          selectedMarker &&
          !draft &&
          !ruleDraft && (
            <Button
              variant="inset"
              size="sm"
              className="h-8 rounded-full px-2.5 text-[12.5px] font-medium text-agent"
              onClick={() => {
                setOpenMarker(selectedMarker);
              }}
            >
              {t("memory.before")}
            </Button>
          )
        }
        onAnchorHere={(anchor) => {
          if (reanchoring !== undefined) void reanchorPatch(reanchoring, anchor);
        }}
        onHighlight={(anchor) => {
          void addReaderPatch(anchor).then((success) => {
            if (success) clearSelection();
          });
        }}
        onAddNote={(anchor) => {
          setNoteEditor({ anchor, text: "" });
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
            setRuleDraft({ blockId, options: selectionRuleOptions });
          }
        }}
        onSendAsk={(message) => startChat(message, draft)}
        onCloseAsk={() => {
          setDraft(undefined);
        }}
        onClearSelection={clearSelection}
      />

      {ruleDraft && (
        <MakeRulePanel
          key={ruleDraft.blockId}
          options={ruleDraft.options}
          onSubmit={createPreview}
          onClose={() => {
            setRuleDraft(undefined);
          }}
        />
      )}

      <FolioDialog
        tab={folioTab}
        study={
          chapterId && (
            <StudyPanel
              plan={plan}
              chapterId={
                studySelection ? (chapterOf.get(studySelection.blockId) ?? chapterId) : chapterId
              }
              selection={studySelection}
              clear={() => {
                setStudySelection(undefined);
              }}
              detached={detached}
              jump={(id) => {
                setFolioTab(undefined);
                setStudySelection(undefined);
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
              requestedRoute={requestedRoute}
              plan={plan}
              chapter={activeChapter}
              sources={source?.chapters ?? []}
              chapters={chapters}
              rules={rules.rules ?? []}
              readChapter={async (id) => {
                const reader = windowRef.current;
                if (!reader) throw new Error("The active reading window has closed.");
                return reader.read(id);
              }}
              onNavigate={(id, blockId) => {
                tools.hide();
                setFolioTab(undefined);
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
        onTabChange={(nextTab) => {
          if (nextTab === "rules") setListView(readingView.current);
          setFolioTab(nextTab);
        }}
        onClose={() => {
          setStudySelection(undefined);
          setFolioTab(undefined);
        }}
        sourceId={sourceId}
        source={document_?.source}
        shownVersion={earlierVersion ?? document_?.versionId}
        readOnly={readOnly}
        layer={session.layer}
        detached={detached}
        composed={composed}
        context={context}
        ruleProps={{
          session: rules,
          versionId: session.versionId ?? source?.id,
          layer: session.layer,
          composed,
          chapterOf,
          chapterId,
          chapterTitle,
          documentOptions,
          blockInView,
          modelAvailable,
          onEditWording: (rule) => {
            setWordingRule(rule.id);
          },
        }}
        onInspectPatch={(id) => {
          measurement?.opened(id, "inspect");
          setInspected(id);
        }}
        onStartReanchor={(patch) => {
          setReanchoring(patch);
          clearSelection();
        }}
        onDeleteDetached={(patch) => {
          setDeletedPatch(patch);
        }}
        submit={(transaction) => session.change(transaction)}
        onLink={(link) => {
          surfaceRef.current?.followLink(link, false);
        }}
        onBlocked={(blocked) => {
          openBlocked(blocked);
        }}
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
        onEditNote={setNoteEditor}
        submit={(transaction) => session.change(transaction)}
        onLink={(link) => {
          surfaceRef.current?.followLink(link, false);
        }}
        onBlocked={(blocked) => {
          openBlocked(blocked);
        }}
      />

      <NoteEditorDialog
        editor={noteEditor}
        saving={noteSaving || offline}
        onChange={(text) => {
          setNoteEditor((current) => (current === undefined ? undefined : { ...current, text }));
        }}
        onSave={() => {
          void saveNote();
        }}
        onClose={() => {
          setNoteEditor(undefined);
        }}
      />

      <PatchStatusToasts
        abovePageFoot={viewForm === "pages"}
        reanchoring={reanchoring}
        deleted={
          offline || session.layer.patches.some((entry) => entry.id === deletedPatch?.id)
            ? undefined
            : deletedPatch
        }
        onCancelReanchor={() => {
          setReanchoring(undefined);
        }}
        onUndoDelete={() => {
          if (deletedPatch === undefined) return;
          const patch = deletedPatch;
          setDeletedPatch(undefined);
          void session.change({ operations: [{ type: "add", patch }] });
        }}
        onDismissDeleted={() => {
          setDeletedPatch(undefined);
        }}
      />

      <WordingDialog
        rule={wordingRule === undefined ? undefined : ruleById(wordingRule)}
        onClose={() => {
          setWordingRule(undefined);
        }}
        onSave={async (rule, wording) => {
          await rules.update(rule, { wording });
          setWordingRule(undefined);
        }}
      />

      <FloatingChat
        open={chatOpen && earlier === undefined}
        abovePageFoot={viewForm === "pages" && !iosChrome}
        newChat={newChat}
        activeChat={activeChat}
        entries={chats.entries}
        error={chats.error}
        layer={session.layer}
        composed={composed}
        chapterOf={chapterOf}
        detached={detached}
        renderConversation={(id) => conversation(id, false)}
        onNewChat={() => {
          setNewChat(true);
          setActiveChat(undefined);
        }}
        onShowList={() => {
          setNewChat(false);
          setActiveChat(undefined);
        }}
        onClose={() => {
          setChatOpen(false);
        }}
        onStartGlobalChat={(message) => startChat(message)}
        onOpenEntry={openChatEntry}
      />

      <CommandPalette
        open={commandsOpen}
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
          setCommandsOpen(false);
        }}
        onSelectChapter={(chapter, blockId) => {
          openChapter(
            chapter,
            blockId === undefined ? undefined : { blockId, offset: 0 },
            blockId !== undefined,
          );
        }}
        onSetView={changeViewForm}
        onSetPreferences={app.setPreferences}
        onOpenFolio={openFolio}
        onToggleChat={() => {
          if (!readOnly) setChatOpen((open) => !open);
        }}
        onToggleContents={() => {
          toggleToc("left");
        }}
        onBackToLibrary={() => {
          navigate({ screen: "library" });
        }}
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
      {openMarker && openTerm && memoryVersion && (
        <ExplanationCard
          entry={openTerm}
          range={openMarker.range}
          sourceId={sourceId}
          versionId={memoryVersion}
          context={context}
          onLink={chatReader.onLink}
          close={closeMarker}
        />
      )}
      {[...threadHosts].map(([id, host]) => createPortal(conversation(id, true), host, id))}

      {/* Over the document rather than above it, so that it never moves the text. */}
      <div
        data-reader-status-stack=""
        className={cn(
          "pointer-events-none fixed left-1/2 z-30 grid w-max max-w-[min(640px,calc(100vw-32px))] -translate-x-1/2 justify-items-center gap-2",
          viewForm === "pages" ? "bottom-16" : "bottom-4",
        )}
      >
        {loadingChapter && !chapterFailures.has(loadingChapter) && (
          <div
            role="status"
            className="w-max max-w-full rounded-lg border border-line bg-paper px-3 py-1.5 text-sm text-ink2"
          >
            {t("reader.loadingChapter", { chapter: chapterTitle(loadingChapter) })}
          </div>
        )}
        {readOnly && !!localDetails?.size && (
          <GlassPill interactive className="pointer-events-auto px-2 py-1">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setLocalDetails(undefined);
              }}
            >
              {t("reading.restoreDetails")}
            </Button>
          </GlassPill>
        )}
        {!readOnly && plan.report}
        {!readOnly && <RunningOperations tracker={tracker} />}
        {ruleNotice !== undefined && (
          <div
            role="alert"
            className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-[16px] border border-warn/30 bg-warn-tint px-4 py-2 text-[13px] text-warn shadow-[var(--shadow)]"
          >
            <span className="min-w-0 flex-1">{ruleNotice}</span>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 rounded-full"
              onClick={() => {
                setRuleNotice(undefined);
              }}
            >
              {t("action.dismiss")}
            </Button>
          </div>
        )}
        {tracker.report !== undefined && (
          <OperationReport
            report={tracker.report}
            onRetry={
              !readOnly &&
              tracker.report.kind === "noCredential" &&
              tracker.report.options.request.versionId === session.versionId
                ? () => {
                    const report = tracker.report;
                    if (report?.kind === "noCredential") void tracker.start(report.options);
                  }
                : undefined
            }
            onDismiss={() => {
              tracker.dismissReport();
            }}
          />
        )}
      </div>

      {/* A popover belongs to the version it explains; an earlier version shows none. */}
      {tracker.popover !== undefined &&
        !readOnly &&
        tracker.popover.versionId === session.versionId && (
          <AnswerPopover
            popover={tracker.popover}
            context={context}
            onFollow={() => {
              const answer = tracker.popover;
              if (answer) {
                setSelectionBox(undefined);
                setDraft({
                  anchor: answer.anchor,
                  seed: { kind: "operation", operationId: answer.operationId },
                });
              }
            }}
            onPin={() => {
              void tracker.pin((transactionId) => {
                session.expect(transactionId);
              });
            }}
            onDismiss={() => {
              tracker.dismissPopover();
            }}
            onBlocked={(blocked, operationId) => {
              openBlocked(blocked, operationId);
            }}
            onLink={(link) => {
              surfaceRef.current?.followLink(link);
            }}
          />
        )}

      {activeBlocked !== undefined && (
        <BlockedActionCard
          item={activeBlocked}
          readOnly={readOnly}
          error={allowError}
          allowing={allowing}
          onAllow={() => {
            void allowBlocked();
          }}
          onOpenSettings={() => {
            setActiveBlocked(undefined);
            if (!shell.openSettings("safety")) {
              setSettingsSection(undefined);
              setSettingsOpen(true);
            }
          }}
          onDismiss={() => {
            setActiveBlocked(undefined);
            setAllowError(undefined);
          }}
        />
      )}

      <SettingsDialog
        app={app}
        open={settingsOpen}
        section={settingsSection}
        onOpenChange={setSettingsOpen}
      />
    </div>
  );
}

/**
 * Whether a wheel or trackpad gesture targeting `target` should turn the page rather than scroll
 * an overlay or an independently scrollable element inside the page (such as a wide code listing).
 */
function canWheelTurnAt(
  target: Element | null,
  container: HTMLElement,
  horizontal: boolean,
): boolean {
  if (target === null || !container.contains(target)) return false;
  if (
    target.closest(
      "[role='dialog'], [role='menu'], [role='listbox'], [popover], .chat-panel, .reading-view",
    ) !== null
  ) {
    return false;
  }
  return !scrollsAlongAxis(target, container, horizontal);
}

/**
 * Whether an element between `target` and `container` can scroll along the given axis: it lets
 * its content overflow in that direction, and its content is larger than it.
 */
function scrollsAlongAxis(target: Element, container: Element, horizontal: boolean): boolean {
  for (
    let element: Element | null = target;
    element !== null && element !== container;
    element = element.parentElement
  ) {
    const style = getComputedStyle(element);
    const overflow = horizontal ? style.overflowX : style.overflowY;
    if (overflow !== "auto" && overflow !== "scroll") continue;
    const extent = horizontal
      ? element.scrollWidth - element.clientWidth
      : element.scrollHeight - element.clientHeight;
    if (extent > 1) return true;
  }
  return false;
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

function pageLabel(t: Translator, page: PageReport): string {
  return page.span === 2
    ? t("reader.spreadOf", { number: page.number, end: page.number + 1, count: page.count })
    : t("reader.pageOf", { number: page.number, count: page.count });
}

/** The page edges preserve text selections across turns. */
function PageControls({
  page,
  hasPrevious,
  hasNext,
  onTurn,
  onEdge,
}: {
  onEdge: () => void;
  page: PageReport | undefined;
  hasPrevious: boolean;
  hasNext: boolean;
  onTurn: (direction: 1 | -1) => void;
}) {
  const t = useT();
  const atDocumentStart = page?.first === true && !hasPrevious;
  const atDocumentEnd = page?.last === true && !hasNext;
  // Pressing an edge keeps the selection, so that it can be extended on the next page.
  const keep = (event: ReactPointerEvent): void => {
    event.preventDefault();
  };
  return (
    <>
      <button
        type="button"
        className="page-edge left-0"
        aria-label={t("reader.previousPage")}
        disabled={atDocumentStart}
        tabIndex={-1}
        onPointerDown={keep}
        onClick={() => {
          onEdge();
          onTurn(-1);
        }}
      />
      <button
        type="button"
        className="page-edge right-0"
        aria-label={t("reader.nextPage")}
        disabled={atDocumentEnd}
        tabIndex={-1}
        onPointerDown={keep}
        onClick={() => {
          onEdge();
          onTurn(1);
        }}
      />
      {!shell.usesWindowsChrome && !shell.usesIOSChrome && (
        <div className="page-foot">
          <div className="page-foot-pill" data-page-foot-pill="">
            <GlassPill className="gap-1 px-1.5 py-1">
              <Button
                variant="ghost"
                size="icon"
                className="size-7 rounded-full text-ink"
                aria-label={t("reader.previousPage")}
                title={t("reader.previousPage")}
                disabled={atDocumentStart}
                onPointerDown={keep}
                onClick={() => {
                  onTurn(-1);
                }}
              >
                <ChevronLeftIcon className="size-3.5" />
              </Button>
              <p
                className="m-0 min-w-36 px-1 text-center text-xs text-ink2 tabular-nums"
                aria-live="polite"
              >
                {page === undefined ? "" : pageLabel(t, page)}
              </p>
              <Button
                variant="ghost"
                size="icon"
                className="size-7 rounded-full text-ink"
                aria-label={t("reader.nextPage")}
                title={t("reader.nextPage")}
                disabled={atDocumentEnd}
                data-last={String(page?.last ?? false)}
                onPointerDown={keep}
                onClick={() => {
                  onTurn(1);
                }}
              >
                <ChevronRightIcon className="size-3.5" />
              </Button>
            </GlassPill>
          </div>
        </div>
      )}
    </>
  );
}
