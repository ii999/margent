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
  type Rule,
  type RuleParameters,
  type SourcePosition,
} from "@margent/protocol";
import {
  compose,
  createAnchor,
  indexLeafBlocks,
  type Anchor,
  type Patch,
  type PatchOperation,
  type SourceVersion,
} from "@margent/document";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { call, isSourceRemoved, ServiceError } from "../api.js";
import {
  DEFAULT_TEXT_SIZE,
  navigate,
  TEXT_SIZES,
  type AppContext,
  type VersionUpdate,
} from "../App.js";
import { ConnectionNotice } from "../ConnectionNotice.js";
import { Button } from "../components/ui/button.js";
import { GlassPill } from "../components/ui/glass.js";
import { useT, type Translator } from "../i18n/i18n.js";
import { checkForUpdate } from "../library/describe.js";
import { SettingsDialog } from "../library/SettingsDialog.js";
import { measurements, type MeasurementSession } from "../measurement.js";
import { useReaderMemory } from "../reader-memory.js";
import { margent, isEditing, shell, type FolioTab } from "../shell.js";
import type { TermMarker } from "../surface/explained-terms.js";
import type { PreviewState, RulePreviews } from "../surface/patches.js";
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
import { CommandPalette } from "./CommandPalette.js";
import { Blocks, Conversation, useConversationList, type ChatReader } from "./Conversations.js";
import { ExplanationCard } from "./ExplanationCard.js";
import { FloatingChat } from "./FloatingChat.js";
import { FolioDialog } from "./FolioDialog.js";
import { GlossTracker } from "./glosses.js";
import { IndexPopover } from "./IndexPopover.js";
import { languageName } from "./languages.js";
import { historyFor, indexLocations, remember, takeBookmark } from "./locations.js";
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
import { MakeRulePanel, useModelAvailable, WordingDialog } from "./RuleControls.js";
import {
  describeRuleError,
  hasKind,
  kindOptions,
  ruleName,
  ruleOf,
  RuleSession,
  type KindOptions,
} from "./rules.js";
import { currentSelectionBox, SelectionPill, type AnchorBox } from "./SelectionPill.js";
import { EarlierVersionBar, UpdateNotice } from "./VersionControls.js";
import { isBookKind, resolveViewForm } from "./view-mode.js";

/** The outline of the source's latest version, or of an earlier version without a position. */
function readDocument(sourceId: string, versionId: string | undefined) {
  return versionId === undefined
    ? call("document", { sourceId }, null)
    : call("versionDocument", { sourceId, versionId }, null);
}

/** How long after the last scroll the position is stored. */
const POSITION_DELAY_MS = 400;
/** The shortest interval between two displays of streamed text. */
const STREAM_FRAME_MS = 100;

type LoadState = "loading" | "ready" | "notFound" | "failed";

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
  const readOnly = earlier !== undefined;
  const earlierVersion = earlier?.versionId;
  const [checkNotice, setCheckNotice] = useState<string>();
  const [folioTab, setFolioTab] = useState<FolioTab | undefined>();
  const [tocOpen, setTocOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [chromeQuiet, setChromeQuiet] = useState(false);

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

  const [draft, setDraft] = useState<{ anchor: Anchor; seed?: ConversationSeed }>();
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
    conversationId?: string;
    messageId?: string;
  }>();
  const [history, setHistory] = useState(() => historyFor(sourceId));
  const [revision, setRevision] = useState(0);
  const [operationRevision, setOperationRevision] = useState(0);
  const [source, setSource] = useState<SourceVersion | undefined>();
  const memoryVersion = source?.id;
  const readTerms = useCallback(
    async () =>
      memoryVersion
        ? (await call("explainedTerms", { sourceId, versionId: memoryVersion }, null))?.terms
        : undefined,
    [sourceId, memoryVersion],
  );
  const { value: terms } = useReaderMemory(app.connection, "history", readTerms);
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [document_, setDocument] = useState<DocumentResponse | undefined>();
  const [state, setState] = useState<LoadState>("loading");
  const [chapterId, setChapterId] = useState<string | undefined>();
  const containerRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<DocumentSurface | undefined>(undefined);
  const pending = useRef<{ position: SourcePosition; timer: number } | undefined>(undefined);
  const versionRef = useRef<string | undefined>(undefined);
  const chapterRef = useRef<string | undefined>(undefined);
  const textSize = app.preferences.textSize ?? DEFAULT_TEXT_SIZE;
  const sourceKind = document_?.source.kind;
  const bookSource = sourceKind !== undefined && isBookKind(sourceKind);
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

  // The layer of the view: the session's layer with a provisional patch for each operation that
  // is streaming into the document. An earlier version shows its stored layer alone.
  const viewLayer = useMemo(
    () => (readOnly ? session.layer : tracker.provisional(session.layer, session.versionId)),
    [tracker, session, readOnly, revision, operationRevision],
  );
  const composed = useMemo(
    () => (source === undefined ? undefined : compose(source, viewLayer)),
    [source, viewLayer],
  );
  const detached = useMemo(
    () =>
      new Set(
        [...(composed?.patches ?? [])]
          .filter(([, status]) => status.status === "detached")
          .map(([id]) => id),
      ),
    [composed],
  );
  const leafIndex = useMemo(
    () => (source === undefined ? undefined : indexLeafBlocks(source)),
    [source],
  );
  const chapterOf = useMemo(
    () => new Map([...(leafIndex ?? [])].map(([id, entry]) => [id, entry.chapterId])),
    [leafIndex],
  );
  const documentBlockIds = useMemo(
    () => (leafIndex === undefined ? [] : [...leafIndex.keys()]),
    [leafIndex],
  );
  const documentOptions = useMemo(
    () => kindOptions([...(leafIndex?.values() ?? [])].map((entry) => entry.block)),
    [leafIndex],
  );
  const rules = useMemo(() => new RuleSession(sourceId), [sourceId]);
  useEffect(() => {
    rules.readingSession = measurement?.id;
  }, [rules, measurement]);
  const [ruleRevision, setRuleRevision] = useState(0);
  const modelAvailable = useModelAvailable(app.connection);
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
      const chapter = chapterOf.get(rule.scope.blockId);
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
  const streaming = useMemo(
    () =>
      new Map(
        tracker
          .runningOn(readOnly ? undefined : session.versionId)
          .filter((operation) => operation.form === "insertBlocks")
          .map((operation) => [`${PROVISIONAL_PREFIX}${operation.id}`, operation.targetWords]),
      ),
    [tracker, session, readOnly, operationRevision],
  );
  const context = useMemo(
    () => renderContext(sourceId, source?.id ?? "", document_?.source.language, t),
    [sourceId, source?.id, document_?.source.language, t],
  );
  const patchView = useMemo(
    () =>
      source === undefined || composed === undefined
        ? undefined
        : {
            source,
            readOnly,
            layer: viewLayer,
            composed,
            ...(document_?.flagged === undefined ? {} : { flagged: document_.flagged }),
            streaming,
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
            inspect: (patch: Patch) => {
              measurement?.opened(patch.id, "inspect");
              setInspected(patch.id);
            },
            measure: (patch: Patch, how: "peek" | "compare" | "open") => {
              if (how === "open") measurement?.opened(patch.id, how);
              else measurement?.inspected(patch, how);
            },
            toggle: (patch: Patch) => {
              void session.change({
                operations: [{ type: "setEnabled", patchId: patch.id, enabled: !patch.enabled }],
              });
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
      document_?.flagged,
      streaming,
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
      void call("versionLayer", { sourceId, versionId: earlierVersion }, null).then(
        (response) => {
          if (response !== null)
            session.receive({
              type: "layerSnapshot",
              snapshot: {
                sourceId,
                versionId: earlierVersion,
                epoch: "earlier",
                sequence: 0,
                layer: response.layer,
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

  // Dim center paper title gently while scrolled into a chapter.
  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const onScroll = (): void => {
      setChromeQuiet(container.scrollTop > 56);
    };
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      container.removeEventListener("scroll", onScroll);
    };
  }, []);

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
    await call("setPosition", { sourceId }, { versionId, position: waiting.position }).catch(
      () => undefined,
    );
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
      }
      setReadingBlock(position.blockId);
      if (pending.current !== undefined) {
        window.clearTimeout(pending.current.timer);
      }
      pending.current = {
        position: { chapterId: current, blockId: position.blockId, offset: position.offset },
        timer: window.setTimeout(() => void flushPosition(), POSITION_DELAY_MS),
      };
    },
    [flushPosition],
  );

  const renderedViewRef = useRef<typeof patchView>(undefined);

  /** Opens a chapter or scrolls to it in continuous scrolling mode. */
  const openChapter = useCallback(
    (id: string, position?: ViewPosition, flash = false) => {
      const surface = surfaceRef.current;
      if (surface === undefined) {
        return;
      }
      const view = currentView.current;
      if (view === undefined) {
        return;
      }
      if (surface.form === "scroll" && surface.hasDocument) {
        chapterRef.current = id;
        setChapterId(id);
        closeMarker();
        if (position !== undefined) {
          surface.scrollTo(position, { flash });
        } else {
          surface.scrollToChapter(id);
        }
        return;
      }
      if (chapterRef.current === id && surface.contains(position?.blockId ?? "")) {
        if (position !== undefined) {
          surface.scrollTo(position, { flash });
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
      surface.show(
        view.composed.chapters,
        id,
        renderContext(sourceId, view.source.id, document_?.source.language, t),
        surface.fontSize,
        view,
      );
      if (position !== undefined) {
        surface.scrollTo(position, { flash });
      } else if (surface.form === "scroll" && id !== view.composed.chapters[0]?.id) {
        surface.scrollToChapter(id);
      } else {
        const top = surface.topPosition();
        if (top !== undefined) {
          reportPosition(top);
        }
      }
    },
    [sourceId, document_?.source.language, reportPosition, closeMarker, t],
  );

  const followLink = useCallback(
    async (blockId: string) => {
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

  const jump = (blockId: string) => {
    const chapter = locations.get(blockId)?.chapter;
    if (!chapter || !source) return;
    const current = position();
    if (current) {
      const location = locations.get(current.blockId);
      setHistory(
        remember(
          sourceId,
          current,
          surfaceRef.current?.screenOffset(current),
          source,
          session.layer,
          location?.siblings[location.index],
        ),
      );
    }
    setPreview(undefined);
    openChapter(chapter.id, { blockId, offset: 0 }, true);
  };
  const previewLink = (blockId: string, link: HTMLAnchorElement) => {
    if (link.closest(".location-preview")) {
      setPreview((current) => current && { ...current, blockId });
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
    setPreview({ blockId, origin: host });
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

  useEffect(() => {
    const container = containerRef.current;
    const host = hostRef.current;
    if (container === null || host === null) {
      return;
    }
    const surface = new DocumentSurface({
      container,
      host,
      onPosition: (position) => {
        callbacks.current.reportPosition(position);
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
    surfaceRef.current?.setFontSize(textSize);
  }, [textSize]);

  useEffect(() => {
    surfaceRef.current?.setView(viewForm);
    if (viewForm === "scroll") {
      pageRef.current = undefined;
      setPage(undefined);
    } else {
      setChromeQuiet(false);
    }
  }, [viewForm]);

  useEffect(() => {
    if (composed !== undefined) surfaceRef.current?.setChapters(composed.chapters);
  }, [composed]);

  /** Turns the page, and past the end or the start of a chapter opens the next or previous one. */
  const turnPage = useCallback(
    (direction: 1 | -1) => {
      const surface = surfaceRef.current;
      if (surface === undefined) return;
      const number = pageRef.current?.number;
      const result = surface.turn(direction);
      if (result === "moved") return;
      const chapters = currentView.current?.composed.chapters ?? [];
      const index = chapters.findIndex((chapter) => chapter.id === chapterRef.current);
      const target = chapters[index + direction];
      if (index === -1 || target === undefined) return;
      openChapter(target.id);
      if (result === "chapterStart") surface.goToEnd();
      // The count goes on from the page turned from, rather than from a new estimate.
      if (number !== undefined) surface.setPageNumber(number + direction);
    },
    [openChapter],
  );

  // In the paginated form, the arrow, page, and space keys and the wheel turn whole pages.
  useEffect(() => {
    const container = containerRef.current;
    if (viewForm !== "pages" || container === null) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey || isEditing()) return;
      if (
        event.target instanceof Element &&
        event.target.closest("[role='dialog'], [role='menu'], [popover], .chat-panel") !== null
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
    let swipe: { x: number; y: number; id: number } | undefined;
    const onDown = (event: PointerEvent): void => {
      if (event.pointerType === "touch")
        swipe = { x: event.clientX, y: event.clientY, id: event.pointerId };
    };
    const onUp = (event: PointerEvent): void => {
      if (swipe?.id !== event.pointerId) return;
      const dx = event.clientX - swipe.x;
      const dy = event.clientY - swipe.y;
      swipe = undefined;
      if (Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy) * 1.5) turnPage(dx < 0 ? 1 : -1);
    };
    const usesNativeWheel = shell.usesNativeWheel;
    window.addEventListener("keydown", onKey);
    if (!usesNativeWheel) {
      window.addEventListener("wheel", onWheel, { passive: false });
    }
    container.addEventListener("pointerdown", onDown);
    container.addEventListener("pointerup", onUp);
    return () => {
      window.clearTimeout(quiet);
      window.removeEventListener("keydown", onKey);
      if (!usesNativeWheel) {
        window.removeEventListener("wheel", onWheel);
      }
      container.removeEventListener("pointerdown", onDown);
      container.removeEventListener("pointerup", onUp);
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
    void readDocument(sourceId, earlierVersion).then(
      (response) => {
        if (response !== null) setDocument(response);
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
    readDocument(sourceId, earlierVersion).then(
      async (response) => {
        if (cancelled() || response === null) {
          return;
        }
        titleRef.current = response.source.title;
        let failed = false;
        const requests = response.chapters.map((chapter) =>
          earlierVersion === undefined
            ? call("chapter", { sourceId, chapterId: chapter.id }, null)
            : call(
                "versionChapter",
                { sourceId, versionId: earlierVersion, chapterId: chapter.id },
                null,
              ),
        );
        for (const pending of requests) {
          void pending.catch((error: unknown) => {
            if (isSourceRemoved(error)) {
              fail(error, "failed");
            } else if (!failed) {
              failed = true;
              fail(error, "failed");
            }
          });
        }
        const answers = await Promise.allSettled(requests);
        if (cancelled() || answers.some((answer) => answer.status === "rejected")) return;
        const chapters = answers.flatMap((answer) =>
          answer.status === "fulfilled" && answer.value !== null ? [answer.value] : [],
        );
        const versionId = chapters[0]?.versionId;
        if (
          versionId === undefined ||
          chapters.length !== answers.length ||
          chapters.some((chapter) => chapter.versionId !== versionId)
        ) {
          fail(undefined, "failed");
          return;
        }
        session.chapters.clear();
        for (const chapter of chapters) session.chapters.set(chapter.chapter.id, chapter.chapter);
        setSource({ id: versionId, chapters: [...session.chapters.values()] });
        setDocument(response);
        setState("ready");
        window.document.title = response.source.title;
        if (reconnected()) refreshDocument();
      },
      (error: unknown) => {
        fail(error, error instanceof ServiceError && error.status === 404 ? "notFound" : "failed");
      },
    );
    return () => {
      request.cancelled = true;
    };
  }, [sourceId, session, loadAttempt, connection, refreshDocument, earlierVersion]);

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

  const opened = useRef(false);
  useEffect(() => {
    if (document_ === undefined || patchView === undefined || opened.current) {
      return;
    }
    opened.current = true;
    surfaceRef.current?.setFontSize(textSize);
    const position = document_.position;
    const first = document_.chapters[0];
    const target =
      earlier?.blockId === undefined || source === undefined
        ? undefined
        : indexLeafBlocks(source).get(earlier.blockId);
    if (target !== undefined && earlier?.blockId !== undefined) {
      openChapter(target.chapterId, { blockId: earlier.blockId, offset: 0 }, true);
    } else if (position !== undefined) {
      openChapter(position.chapterId, { blockId: position.blockId, offset: position.offset });
    } else if (first !== undefined) {
      openChapter(first.id);
    }
  }, [document_, openChapter, textSize, patchView, earlier?.blockId, source]);

  useEffect(() => {
    if (
      composed !== undefined &&
      patchView !== undefined &&
      chapterRef.current !== undefined &&
      renderedViewRef.current !== patchView
    ) {
      renderedViewRef.current = patchView;
      closeMarker();
      surfaceRef.current?.update(composed.chapters, context, patchView);
    }
  }, [composed, context, patchView, closeMarker]);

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

  const openFolio = useCallback((tab: FolioTab) => {
    setTocOpen(false);
    setAppearanceOpen(false);
    if (tab === "rules") setListView(readingView.current);
    setFolioTab(tab);
  }, []);

  const goBackHistory = useCallback(() => {
    const last = history.at(-1);
    if (!last || !source) return;
    const targetPos = takeBookmark(last, source, session.layer);
    setPreview(undefined);
    openChapter(targetPos.chapterId, targetPos);
    if (last.screenOffset !== undefined)
      surfaceRef.current?.restoreOffset(targetPos, last.screenOffset);
    setHistory(historyFor(sourceId));
  }, [history, source, session.layer, openChapter, sourceId]);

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
      await Promise.all([flushPosition(), measurement?.close()]);
    };
    margent.undo = async () => (isEditing() || readOnly ? false : session.undo());
    margent.redo = async () => (isEditing() || readOnly ? false : session.redo());
    const onKey = (event: KeyboardEvent): void => {
      const mod = event.metaKey || event.ctrlKey;
      if (!mod) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !isEditing()) {
        event.preventDefault();
        void (event.shiftKey ? margent.redo() : margent.undo());
      } else if (key === "k" && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        setTocOpen(false);
        setAppearanceOpen(false);
        setCommandsOpen((open) => !open);
      } else if (key === "o" && event.shiftKey && !isEditing() && !shell.usesNativeChrome) {
        event.preventDefault();
        setAppearanceOpen(false);
        setTocOpen((open) => !open);
      } else if (key === "j" && !event.shiftKey && !isEditing() && !readOnly) {
        event.preventDefault();
        setChatOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("keydown", onKey);
      margent.prepareToClose = () => measurements.flush();
      margent.undo = () => Promise.resolve(false);
      margent.redo = () => Promise.resolve(false);
      void flushPosition();
    };
  }, [flushPosition, session, readOnly, measurement]);

  // Push toolbar state to native macOS shell when running with native chrome.
  const chapters = document_?.chapters ?? [];
  const ruleCount = rules.rules?.length ?? 0;
  useEffect(() => {
    shell.updateChromeState({
      screen: "reader",
      title: document_?.source.title ?? "",
      authors: document_?.source.authors ?? [],
      chapters: chapters.map((chapter, index) => ({
        id: chapter.id,
        title: chapter.title || t("reader.untitledChapter", { number: index + 1 }),
        headings: chapter.headings.filter((heading) => heading.level <= 3),
      })),
      chapterId,
      readOnly,
      canGoBack: history.length > 0,
      detachedCount: detached.size,
      ruleCount,
      patchCount: session.layer.patches.length,
      chatOpen,
      view: viewForm,
      isBook: bookSource,
    });
  }, [
    document_?.source.title,
    document_?.source.authors,
    chapters,
    chapterId,
    readOnly,
    history.length,
    detached.size,
    ruleCount,
    session.layer.patches.length,
    chatOpen,
    viewForm,
    bookSource,
    t,
  ]);

  // Handle commands dispatched by native macOS toolbar items, popovers, or menu items.
  useEffect(() => {
    return shell.onAction((action) => {
      switch (action.type) {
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
          openFolio(action.tab);
          break;
        case "toggleChat":
          if (!readOnly) setChatOpen((open) => !open);
          break;
        case "openCommandPalette":
          setCommandsOpen((open) => !open);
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
        case "checkForUpdates":
          if (document_?.source !== undefined) {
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
    readOnly,
    stepTextSize,
    changeViewForm,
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

  const startOperation = (action: Action, language?: string): void => {
    const versionId = session.versionId;
    if (selection === undefined || versionId === undefined) return;
    const top = surfaceRef.current?.topPosition();
    const chapter = chapterRef.current;
    const rect = selectionRect();
    void tracker.start({
      request: {
        versionId,
        action,
        selection: { kind: selection.kind, anchor: selection.anchor, text: selection.text },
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
    hasLocation: (blockId) => locations.has(blockId),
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

  const target = preview && locations.get(preview.blockId);
  const card = preview && target && (
    <aside className="location-preview" aria-label={t("chat.preview")} data-len="0">
      <strong className="mb-1 block text-[12.5px] font-semibold text-ink">
        {target.chapter.title}
      </strong>
      <Blocks
        blocks={target.siblings.slice(Math.max(0, target.index - 1), target.index + 2)}
        context={context}
        onLink={chatReader.onLink}
      />
      <div className="mt-2.5 flex gap-2">
        <Button
          size="sm"
          variant="prominent"
          className="h-7 rounded-full px-3 text-[12px]"
          onClick={() => {
            jump(preview.blockId);
          }}
        >
          {t("chat.go")}
        </Button>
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
  );

  const conversation = (id: string, thread: boolean) => (
    <Conversation
      key={id}
      id={id}
      reader={chatReader}
      thread={thread}
      readOnly={readOnly}
      replyDisabled={chats.entries?.find((entry) => entry.id === id)?.passagePending === true}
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
    const chapter = patch && locations.get(patch.anchor.blockId)?.chapter;
    const status = patch && composed?.patches.get(patch.id)?.status;
    const unavailable =
      entry.scope === "passage" && (!chapter || status === "collapsed" || status === "detached");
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
    if (chapter) openChapter(chapter.id, { blockId: patch.anchor.blockId, offset: 0 }, true);
    setChatOpen(false);
    setThreadToOpen(entry.id);
    measurement?.opened(patch.id, "open");
  };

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

  const scrubberChapters = useMemo(
    () =>
      chapters.map((chapter, idx) => ({
        id: chapter.id,
        title: chapter.title || t("reader.untitledChapter", { number: idx + 1 }),
      })),
    [chapters, t],
  );

  const inspectedPatch =
    noteEditor === undefined
      ? session.layer.patches.find((entry) => entry.id === inspected)
      : undefined;

  const hasTopBanner =
    earlierVersion !== undefined ||
    update !== undefined ||
    checkNotice !== undefined ||
    app.connectionState !== "connected" ||
    session.error !== undefined;

  return (
    <div className="paper-canvas relative flex h-full w-full flex-col overflow-hidden bg-paper">
      <ReaderChrome
        title={document_?.source.title}
        authors={document_?.source.authors ?? []}
        chapterTitle={currentChapterTitle}
        readOnly={readOnly}
        canGoBack={history.length > 0}
        tocOpen={tocOpen}
        appearanceOpen={appearanceOpen}
        chatOpen={chatOpen}
        quiet={chromeQuiet && !tocOpen && !appearanceOpen}
        patchCount={session.layer.patches.length}
        detachedCount={detached.size}
        ruleCount={ruleCount}
        onBackToLibrary={() => {
          navigate({ screen: "library" });
        }}
        onGoBack={goBackHistory}
        onToggleToc={() => {
          setAppearanceOpen(false);
          setTocOpen((open) => !open);
        }}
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
      />

      {!shell.usesNativeChrome && (
        <>
          <IndexPopover
            open={tocOpen}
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
        <div className="relative z-20 grid shrink-0 gap-2 px-4 pt-[60px] pb-1.5">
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
          <ConnectionNotice state={app.connectionState} />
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
          <p className="mt-28 text-center text-warn">{t("reader.loadFailed")}</p>
        )}
        <div
          className={
            viewForm === "pages"
              ? hasTopBanner
                ? "reader-page px-11 pt-5"
                : "reader-page px-11 pt-[88px]"
              : hasTopBanner
                ? "reader-page px-11 pt-5 pb-40"
                : "reader-page px-11 pt-[88px] pb-40"
          }
        >
          <div ref={hostRef} />
        </div>
        {state === "ready" && viewForm === "pages" && (
          <PageControls
            page={page}
            hasPrevious={previous !== undefined}
            hasNext={next !== undefined}
            onTurn={turnPage}
          />
        )}
      </div>

      <ReadingScrubber
        containerRef={containerRef}
        blockIds={documentBlockIds}
        chapters={scrubberChapters}
        patches={session.layer.patches}
        visible={state === "ready" && viewForm === "scroll"}
      />

      <SelectionPill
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
        onTabChange={(nextTab) => {
          if (nextTab === "rules") setListView(readingView.current);
          setFolioTab(nextTab);
        }}
        onClose={() => {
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
        saving={noteSaving}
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
        reanchoring={reanchoring}
        deleted={
          session.layer.patches.some((entry) => entry.id === deletedPatch?.id)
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
        open={chatOpen && !readOnly}
        newChat={newChat}
        activeChat={activeChat}
        entries={chats.entries}
        error={chats.error}
        layer={session.layer}
        composed={composed}
        locations={locations}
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
        chapters={chapters}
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
          setTocOpen((open) => !open);
        }}
        onBackToLibrary={() => {
          navigate({ screen: "library" });
        }}
      />

      {preview?.origin && createPortal(card, preview.origin)}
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
      <div className="fixed bottom-4 left-1/2 z-30 grid w-max max-w-[min(640px,calc(100vw-32px))] -translate-x-1/2 gap-2">
        {!readOnly && <RunningOperations tracker={tracker} />}
        {ruleNotice !== undefined && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-3 rounded-[16px] border border-warn/30 bg-warn-tint px-4 py-2 text-[13px] text-warn shadow-[var(--shadow)]"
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
              setSettingsOpen(true);
            }
          }}
          onDismiss={() => {
            setActiveBlocked(undefined);
            setAllowError(undefined);
          }}
        />
      )}

      <SettingsDialog app={app} open={settingsOpen} onOpenChange={setSettingsOpen} />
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
  if (target.closest("[role='dialog'], [role='menu'], [popover], .chat-panel") !== null) {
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
    assetUrl: (name) => assetPath(sourceId, versionId, name),
    fetchedUrl: (asset) => fetchedPath(sourceId, asset),
    languageLabel: languageName,
    blockedLinkLabel: t("gate.blockedLink"),
    blockedImageLabel: t("gate.blockedImage"),
    ...(language === undefined ? {} : { language }),
  };
}

/**
 * The controls of the paginated form: the strips at the left and right edges of the view, which
 * turn the page without changing the selection, and the foot with the page number.
 */
function PageControls({
  page,
  hasPrevious,
  hasNext,
  onTurn,
}: {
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
          onTurn(1);
        }}
      />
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
              {page === undefined
                ? ""
                : t("reader.pageOf", { number: page.number, count: page.count })}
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
    </>
  );
}
