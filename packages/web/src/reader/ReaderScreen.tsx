/**
 * The reader: a document in the scrolling view, with its table of contents.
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
  type DocumentResponse,
  type OutlineChapter,
  type Rule,
  type RuleParameters,
  type SourcePosition,
} from "@interleaf/protocol";
import {
  compose,
  createAnchor,
  indexLeafBlocks,
  type Patch,
  type SourceVersion,
} from "@interleaf/document";
import type { Action } from "@interleaf/protocol";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ListIcon,
  MinusIcon,
  PaletteIcon,
  PlusIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import type { Anchor } from "@interleaf/document";
import { indexLocations, historyFor, remember, takeBookmark } from "./locations.js";
import type { ConversationSeed } from "@interleaf/protocol";
import {
  Blocks,
  Composer,
  Conversation,
  useConversationList,
  type ChatReader,
} from "./Conversations.js";
import { call, isSourceRemoved, ServiceError } from "../api.js";
import {
  DEFAULT_TEXT_SIZE,
  MAX_TEXT_SIZE,
  MIN_TEXT_SIZE,
  navigate,
  TEXT_SIZES,
  type AppContext,
  type VersionUpdate,
} from "../App.js";
import { ConnectionNotice } from "../ConnectionNotice.js";
import { Button } from "../components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.js";
import { useT, type Translator } from "../i18n/i18n.js";
import { cn } from "../lib/utils.js";
import { SettingsDialog } from "../library/SettingsDialog.js";
import { shell, interleaf, isEditing, type Theme, type Preferences } from "../shell.js";
import type { BlockedChip, RenderContext } from "../surface/render.js";
import {
  DocumentSurface,
  type PageReport,
  type ReadingView,
  type ViewPosition,
} from "../surface/surface.js";
import type { PreviewState, RulePreviews } from "../surface/patches.js";
import { GlossTracker } from "./glosses.js";
import { MakeRulePanel, RuleList, useModelAvailable, WordingDialog } from "./RuleControls.js";
import {
  describeRuleError,
  hasKind,
  kindOptions,
  ruleName,
  ruleOf,
  RuleSession,
  type KindOptions,
} from "./rules.js";
import {
  AnswerPopover,
  BlockedActionCard,
  describeAllowError,
  OperationReport,
  RunningOperations,
  SelectionActions,
  selectionRect,
  type ActiveBlockedItem,
  type AgentSelection,
} from "./AgentControls.js";
import { languageName } from "./languages.js";
import { PROVISIONAL_PREFIX, type OperationTracker } from "./operations.js";
import { PatchControls } from "./PatchControls.js";
import { EarlierVersionBar, UpdateNotice, VersionMenu } from "./VersionControls.js";
import { useReaderMemory } from "../reader-memory.js";
import { measurements, type MeasurementSession } from "../measurement.js";
import { ExplanationCard } from "./ExplanationCard.js";
import { usePauseReport } from "./pauses.js";
import type { TermMarker } from "../surface/explained-terms.js";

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
}) {
  const t = useT();
  const readOnly = earlier !== undefined;
  const earlierVersion = earlier?.versionId;
  const [updateNotice, setUpdateNotice] = useState(update);
  const [checkNotice, setCheckNotice] = useState<string>();
  /** Counts the requests to open the list of detached patches from the update notice. */
  const [showDetached, setShowDetached] = useState(0);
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
    ?.filter((entry) => entry.scope === "passage" && !entry.passageUnavailable)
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
  const [inspected, setInspected] = useState<string | undefined>();
  const [activeBlocked, setActiveBlocked] = useState<ActiveBlockedItem | undefined>();
  const [allowError, setAllowError] = useState<string | undefined>();
  const [allowing, setAllowing] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [document_, setDocument] = useState<DocumentResponse | undefined>();
  const [state, setState] = useState<LoadState>("loading");
  const [chapterId, setChapterId] = useState<string | undefined>();
  const [tocOpen, setTocOpen] = useState(true);
  const containerRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<DocumentSurface | undefined>(undefined);
  const pending = useRef<{ position: SourcePosition; timer: number } | undefined>(undefined);
  const versionRef = useRef<string | undefined>(undefined);
  const chapterRef = useRef<string | undefined>(undefined);
  const textSize = app.preferences.textSize ?? DEFAULT_TEXT_SIZE;
  const viewForm = app.preferences.view ?? "scroll";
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
  const documentOptions = useMemo(
    () => kindOptions([...(leafIndex?.values() ?? [])].map((entry) => entry.block)),
    [leafIndex],
  );
  const rules = useMemo(() => new RuleSession(sourceId), [sourceId]);
  useEffect(() => {
    rules.onStarted = () => {
      measurement?.started("rule");
    };
    return () => {
      rules.onStarted = () => undefined;
    };
  }, [rules, measurement]);
  const [ruleRevision, setRuleRevision] = useState(0);
  const modelAvailable = useModelAvailable(app.connection);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [ruleDraft, setRuleDraft] = useState<{ blockId: string; options: KindOptions }>();
  const [wordingRule, setWordingRule] = useState<string>();
  const [ruleNotice, setRuleNotice] = useState<string>();
  /** The reading view when the rule list opened, for restricting a rule to a block in view. */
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
              measurement?.opened(patch, "follow");
              setDraft({ anchor: patch.anchor, seed: { kind: "patch", patchId: patch.id } });
            },
            t,
            inspect: (patch: Patch) => {
              measurement?.opened(patch, "inspect");
              setInspected(patch.id);
            },
            measure: (patch: Patch, how: "peek" | "compare" | "open") => {
              if (how === "open") measurement?.opened(patch, how);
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
            previews,
            glosses,
          },
    [
      source,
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
  }, [app.connection, rules]);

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
    await call("setPosition", { sourceId }, { versionId, position: waiting.position }).catch(
      () => undefined,
    );
  }, [sourceId, earlierVersion]);

  const reportPosition = useCallback(
    (position: ViewPosition) => {
      const current = chapterRef.current;
      if (current === undefined) {
        return;
      }
      setReadingBlock(position.blockId);
      if (pending.current !== undefined) {
        window.clearTimeout(pending.current.timer);
      }
      pending.current = {
        position: { chapterId: current, ...position },
        timer: window.setTimeout(() => void flushPosition(), POSITION_DELAY_MS),
      };
    },
    [flushPosition],
  );

  /** Loads a chapter into the surface and places the given position at the top. */
  const openChapter = useCallback(
    (id: string, position?: ViewPosition, flash = false) => {
      const surface = surfaceRef.current;
      if (surface === undefined) {
        return;
      }
      if (chapterRef.current === id && surface.contains(position?.blockId ?? "")) {
        if (position !== undefined) {
          surface.scrollTo(position, { flash });
        }
        return;
      }
      const view = currentView.current;
      const chapter = view?.composed.chapters.find((entry) => entry.id === id);
      if (chapter === undefined || view === undefined) {
        return;
      }
      versionRef.current = view.source.id;
      chapterRef.current = id;
      setReadingBlock(undefined);
      closeMarker();
      setChapterId(id);
      surface.show(
        chapter,
        renderContext(sourceId, view.source.id, document_?.source.language, t),
        surface.fontSize,
        view,
      );
      if (position !== undefined) {
        surface.scrollTo(position, { flash });
      } else {
        const top = surface.topPosition();
        if (top !== undefined) {
          reportPosition(top);
        }
      }
    },
    [sourceId, document_?.source.language, reportPosition, closeMarker],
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
  // The handler of a new version runs from a long-lived listener, so it reads these through refs.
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

  // The surface lives as long as the screen; its callbacks read the latest functions from refs.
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
    if (versionId === undefined) return;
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
          return;
        }
        const created = createAnchor(view.source, view.layer, selected);
        if (!created.ok || created.value.anchor.transformId?.startsWith(PROVISIONAL_PREFIX)) {
          setSelection(undefined);
          return;
        }
        const anchor = created.value.anchor;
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
  }, []);

  useEffect(() => {
    surfaceRef.current?.setFontSize(textSize);
  }, [textSize]);

  useEffect(() => {
    surfaceRef.current?.setView(viewForm);
    if (viewForm === "scroll") {
      pageRef.current = undefined;
      setPage(undefined);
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

  // In the paginated form, the arrow and page keys and the wheel turn the page.
  useEffect(() => {
    const container = containerRef.current;
    if (viewForm !== "pages" || container === null) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || isEditing()) return;
      if (
        event.target instanceof Element &&
        event.target.closest("[role='dialog'], [role='menu'], [popover], .chat-panel") !== null
      )
        return;
      const direction =
        event.key === "ArrowRight" || event.key === "PageDown"
          ? 1
          : event.key === "ArrowLeft" || event.key === "PageUp"
            ? -1
            : 0;
      if (direction === 0) return;
      event.preventDefault();
      turnPage(direction);
    };
    let wheel = 0;
    let quiet = 0;
    let locked = false;
    const onWheel = (event: WheelEvent): void => {
      if (event.ctrlKey) return;
      // A code listing, a table, a formula, or a long margin thread that scrolls along the
      // gesture keeps the gesture, also at its end, so that reading it never turns the page.
      if (
        event.target instanceof Element &&
        (event.target.closest("[role='dialog'], [role='menu'], [popover], .chat-panel") !== null ||
          scrollsAlong(event.target, container, event))
      )
        return;
      event.preventDefault();
      window.clearTimeout(quiet);
      // One gesture turns one page: the wheel unlocks once it has been still for a moment.
      quiet = window.setTimeout(() => {
        wheel = 0;
        locked = false;
      }, 220);
      if (locked) return;
      wheel += Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (Math.abs(wheel) < 40) return;
      locked = true;
      turnPage(wheel > 0 ? 1 : -1);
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
    window.addEventListener("keydown", onKey);
    container.addEventListener("wheel", onWheel, { passive: false });
    container.addEventListener("pointerdown", onDown);
    container.addEventListener("pointerup", onUp);
    return () => {
      window.clearTimeout(quiet);
      window.removeEventListener("keydown", onKey);
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("pointerdown", onDown);
      container.removeEventListener("pointerup", onUp);
    };
  }, [viewForm, turnPage]);

  useEffect(() => {
    if (memoryVersion) surfaceRef.current?.setExplainedTerms(terms ?? [], sourceId, memoryVersion);
  }, [terms, sourceId, memoryVersion]);

  // The source was removed, by this window, another one, or another computer: the window returns
  // to the library with a notice naming the document.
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

  // The initial reads are made again when they failed and a reconnection followed, since the
  // window may have missed a removal while it was disconnected.
  const [loadAttempt, setLoadAttempt] = useState(0);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const { connection } = app;

  /** Reads the document again, and returns to the library when its source was removed. */
  const refreshDocument = useCallback(() => {
    void readDocument(sourceId, earlierVersion).then(
      (response) => {
        if (response !== null) setDocument(response);
      },
      (error: unknown) => {
        // Any other failure leaves the open document as it is.
        if (isSourceRemoved(error)) setRemoved(true);
      },
    );
  }, [sourceId, earlierVersion]);

  // Load the document and open it at the stored position.
  useEffect(() => {
    const request = { cancelled: false };
    const cancelled = (): boolean => request.cancelled;
    // Reads that began before a reconnection may have missed the removal of the source while the
    // window was disconnected, so their outcome is checked again.
    const reconnections = connection.reconnections;
    const reconnected = (): boolean => connection.reconnections !== reconnections;
    // A removal answered for the source counts whenever it arrives: the window shows one source
    // for as long as it is mounted, so a newer load attempt changes nothing about it. Other
    // outcomes of a superseded attempt are dropped.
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
        // Each chapter's failure is handled as it arrives: a removal answered for any chapter
        // returns to the library, also after another chapter's failure was shown or a newer
        // attempt began, and the first other failure shows the load error. The batch only tells
        // whether every chapter loaded.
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
    return connection.onMessage((message) => {
      if (message.type === "sourceRemoved" && message.sourceId === sourceId) {
        setRemoved(true);
      } else if (
        message.type === "sourceUpdated" &&
        message.sourceId === sourceId &&
        earlierVersion === undefined
      ) {
        // The passage at the top is stored first, so that the new version opens at it.
        const top = positionRef.current();
        if (top !== undefined) reportPositionRef.current(top);
        void flushPositionRef.current().then(() => {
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
        // A window that was disconnected during the removal learns of it when it connects again.
        refreshDocument();
      }
    });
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
    const chapter = composed?.chapters.find((entry) => entry.id === chapterRef.current);
    if (chapter !== undefined && patchView !== undefined) {
      closeMarker();
      surfaceRef.current?.update(chapter, context, patchView);
    }
  }, [composed, context, patchView, closeMarker]);

  // Store the position when the reader leaves the document or the page is hidden, and let the
  // shell ask for it before it quits.
  useEffect(() => {
    const onHidden = (): void => {
      if (window.document.visibilityState === "hidden") {
        void flushPosition();
        void measurements.flush();
      }
    };
    window.document.addEventListener("visibilitychange", onHidden);
    interleaf.prepareToClose = async () => {
      await Promise.all([flushPosition(), measurement?.close()]);
    };
    interleaf.undo = async () => (isEditing() || readOnly ? false : session.undo());
    interleaf.redo = async () => (isEditing() || readOnly ? false : session.redo());
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z" || isEditing())
        return;
      event.preventDefault();
      void (event.shiftKey ? interleaf.redo() : interleaf.undo());
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("keydown", onKey);
      // The library sends what the window measured before the application quits.
      interleaf.prepareToClose = () => measurements.flush();
      interleaf.undo = () => Promise.resolve(false);
      interleaf.redo = () => Promise.resolve(false);
      void flushPosition();
    };
  }, [flushPosition, session, readOnly, measurement]);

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

  const clearSelection = (): void => {
    window.getSelection()?.removeAllRanges();
    setSelectedMarker(undefined);
    setSelection(undefined);
  };

  const startOperation = (action: Action, language?: string): void => {
    const versionId = session.versionId;
    if (selection === undefined || versionId === undefined) return;
    const top = surfaceRef.current?.topPosition();
    const chapter = chapterRef.current;
    const rect = selectionRect();
    void tracker
      .start({
        request: {
          versionId,
          action,
          selection: { kind: selection.kind, anchor: selection.anchor, text: selection.text },
          readerLanguage: t.language,
          ...(top === undefined || chapter === undefined
            ? {}
            : { position: { chapterId: chapter, ...top } }),
          ...(language === undefined ? {} : { language }),
        },
        ...(rect === undefined ? {} : { rect }),
        expect: (transactionId) => {
          session.expect(transactionId);
        },
      })
      .then((accepted) => {
        if (accepted) measurement?.started("operation", action);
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
        ...(passage?.seed && { seed: passage.seed }),
        ...(top && { position: top }),
      },
    );
    if (!response) throw new Error("Missing conversation");
    measurement?.started("conversation");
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
      <strong>{target.chapter.title}</strong>
      <Blocks
        blocks={target.siblings.slice(Math.max(0, target.index - 1), target.index + 2)}
        context={context}
        onLink={chatReader.onLink}
      />
      <Button
        size="sm"
        onClick={() => {
          jump(preview.blockId);
        }}
      >
        {t("chat.go")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          setPreview(undefined);
        }}
      >
        {t("action.close")}
      </Button>
    </aside>
  );
  const conversation = (id: string, thread: boolean) => (
    <Conversation
      key={id}
      id={id}
      reader={chatReader}
      thread={thread}
      replyDisabled={chats.entries?.find((entry) => entry.id === id)?.passagePending === true}
      onClose={closeConversation}
      preview={
        preview?.conversationId === id && preview.messageId
          ? { messageId: preview.messageId, card }
          : undefined
      }
    />
  );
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
  const chapters = document_?.chapters ?? [];
  const index = chapters.findIndex((chapter) => chapter.id === chapterId);
  const chapterTitle = (id: string): string => {
    const position = chapters.findIndex((chapter) => chapter.id === id);
    const title = chapters[position]?.title;
    return title !== undefined && title !== ""
      ? title
      : t("reader.untitledChapter", { number: Math.max(position, 0) + 1 });
  };
  const previous = index > 0 ? chapters[index - 1] : undefined;
  const next = index >= 0 ? chapters[index + 1] : undefined;

  const stepTextSize = (direction: 1 | -1): void => {
    const sizes: readonly number[] = TEXT_SIZES;
    const current = sizes.indexOf(textSize);
    const target =
      sizes[Math.min(sizes.length - 1, Math.max(0, (current === -1 ? 2 : current) + direction))];
    if (target !== undefined) {
      app.setPreferences({ textSize: target });
    }
  };

  return (
    <div
      style={{ gridTemplateColumns: chatOpen ? "auto minmax(0,1fr) min(34vw,380px)" : undefined }}
      className="grid h-full grid-cols-[auto_minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)]"
    >
      <header className="col-span-full flex h-12 min-w-0 items-center gap-1.5 border-b border-line bg-chrome px-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            navigate({ screen: "library" });
          }}
        >
          <ChevronLeftIcon />
          {t("library.title")}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("reader.contents")}
          title={t("reader.contents")}
          aria-pressed={tocOpen}
          onClick={() => {
            setTocOpen((open) => !open);
          }}
        >
          <ListIcon />
        </Button>
        <p className="m-0 min-w-0 flex-1 truncate text-center text-[13px]">
          {document_?.source.title}
          {document_ !== undefined && document_.source.authors.length > 0 && (
            <span className="ml-1.5 text-ink2">{document_.source.authors.join(", ")}</span>
          )}
        </p>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("reader.smallerText")}
          title={t("reader.smallerText")}
          disabled={textSize <= MIN_TEXT_SIZE}
          onClick={() => {
            stepTextSize(-1);
          }}
        >
          <MinusIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("reader.largerText")}
          title={t("reader.largerText")}
          disabled={textSize >= MAX_TEXT_SIZE}
          onClick={() => {
            stepTextSize(1);
          }}
        >
          <PlusIcon />
        </Button>
        {!readOnly && (
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={chatOpen}
            onClick={() => {
              setChatOpen(!chatOpen);
            }}
          >
            {t("chat.panel")}
          </Button>
        )}
        {history.length > 0 && (
          <Button
            size="sm"
            onClick={() => {
              const last = history.at(-1);
              if (!last || !source) return;
              const position = takeBookmark(last, source, session.layer);
              setPreview(undefined);
              openChapter(position.chapterId, position);
              if (last.screenOffset !== undefined)
                surfaceRef.current?.restoreOffset(position, last.screenOffset);
              setHistory(historyFor(sourceId));
            }}
          >
            {t("chat.back")}
          </Button>
        )}
        {document_ !== undefined && (
          <VersionMenu
            source={document_.source}
            shownVersion={earlierVersion ?? document_.versionId}
            onChecked={setCheckNotice}
          />
        )}
        <ThemeMenu
          preferences={app.preferences}
          setPreferences={app.setPreferences}
          theme={app.preferences.theme ?? "light"}
          onChange={(theme) => {
            app.setPreferences({ theme });
          }}
        />
        {!readOnly && (
          <Button
            variant="ghost"
            size="sm"
            aria-haspopup="dialog"
            onClick={() => {
              setListView(readingView.current);
              setRulesOpen(true);
            }}
          >
            {t("rules.button", { count: rules.rules?.length ?? 0 })}
          </Button>
        )}
        <PatchControls
          sourceId={sourceId}
          readOnly={readOnly}
          showDetached={showDetached}
          layer={session.layer}
          detached={detached}
          selected={draft || ruleDraft ? undefined : selection?.anchor}
          inspected={inspected}
          onInspect={(patchId) => {
            const patch =
              patchId === undefined
                ? undefined
                : session.layer.patches.find((candidate) => candidate.id === patchId);
            if (patch !== undefined) measurement?.opened(patch, "inspect");
            setInspected(patchId);
          }}
          onClearSelection={clearSelection}
          firstSelectionAction={
            selectedMarker &&
            !draft &&
            !ruleDraft && (
              <Button
                onClick={() => {
                  setOpenMarker(selectedMarker);
                }}
              >
                {t("memory.before")}
              </Button>
            )
          }
          selectionActions={
            selection === undefined ? undefined : (
              <>
                <SelectionActions selection={selection} onAction={startOperation} />
                <Button
                  onClick={() => {
                    setDraft({ anchor: selection.anchor });
                  }}
                >
                  {t("chat.ask")}
                </Button>
                {selectionRuleOptions !== undefined && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      setRuleDraft({
                        blockId: selection.anchor.blockId,
                        options: selectionRuleOptions,
                      });
                    }}
                  >
                    {t("rules.make")}
                  </Button>
                )}
              </>
            )
          }
          submit={(transaction) => session.change(transaction)}
          context={context}
          onLink={(link) => {
            surfaceRef.current?.followLink(link, false);
          }}
          onBlocked={(blocked) => {
            openBlocked(blocked);
          }}
        />
      </header>
      <div className="col-span-full">
        {earlierVersion !== undefined && (
          <EarlierVersionBar sourceId={sourceId} versionId={earlierVersion} />
        )}
        {updateNotice !== undefined && (
          <UpdateNotice
            update={updateNotice}
            detachedNow={composed !== undefined && session.ready ? detached.size : undefined}
            onShowDetached={() => {
              setShowDetached((count) => count + 1);
            }}
            onDismiss={() => {
              setUpdateNotice(undefined);
            }}
          />
        )}
        {checkNotice !== undefined && (
          <div
            role="status"
            className="flex flex-wrap items-center gap-3 border-b border-line bg-chrome px-4 py-2 text-[13px]"
          >
            <span className="min-w-0 flex-1">{checkNotice}</span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setCheckNotice(undefined);
              }}
            >
              {t("action.dismiss")}
            </Button>
          </div>
        )}
        {draft && (
          <div className="selection-actions chat-question" key={JSON.stringify(draft)}>
            <Composer
              focus
              closesOnSend
              label={t(draft.seed ? "chat.follow" : "chat.ask")}
              send={(message) => startChat(message, draft)}
            />
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setDraft(undefined);
              }}
            >
              {t("action.close")}
            </Button>
          </div>
        )}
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
        <RuleList
          open={rulesOpen}
          onOpenChange={setRulesOpen}
          session={rules}
          versionId={session.versionId ?? source?.id}
          layer={session.layer}
          composed={composed}
          chapterOf={chapterOf}
          chapterId={chapterId}
          chapterTitle={chapterTitle}
          documentOptions={documentOptions}
          blockInView={blockInView}
          modelAvailable={modelAvailable}
          onEditWording={(rule) => {
            setWordingRule(rule.id);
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
        <ConnectionNotice state={app.connectionState} />
        {/* Over the document rather than above it, so that it never moves the text. */}
        <div className="fixed bottom-4 left-1/2 z-30 grid w-max max-w-[min(640px,calc(100vw-32px))] -translate-x-1/2 gap-2">
          {!readOnly && <RunningOperations tracker={tracker} />}
          {ruleNotice !== undefined && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-warn-tint px-4 py-2 text-[13px] text-warn shadow-md"
            >
              <span className="min-w-0 flex-1">{ruleNotice}</span>
              <Button
                variant="ghost"
                size="sm"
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
                if (answer)
                  setDraft({
                    anchor: answer.anchor,
                    seed: { kind: "operation", operationId: answer.operationId },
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
            error={allowError}
            allowing={allowing}
            onAllow={() => {
              void allowBlocked();
            }}
            onOpenSettings={() => {
              setActiveBlocked(undefined);
              setSettingsOpen(true);
            }}
            onDismiss={() => {
              setActiveBlocked(undefined);
              setAllowError(undefined);
            }}
          />
        )}
        <SettingsDialog app={app} open={settingsOpen} onOpenChange={setSettingsOpen} />
        {session.error !== undefined && (
          <p role="alert" className="m-0 bg-warn-tint px-4 py-2 text-warn">
            {t(`patch.error.${session.error}`)}
          </p>
        )}
      </div>

      {tocOpen ? (
        <nav
          aria-label={t("reader.contents")}
          className="w-60 overflow-y-auto border-r border-line bg-chrome px-2.5 py-3.5 text-[13px]"
        >
          <h2 className="mx-2 mt-1 mb-2 text-[11px] font-semibold tracking-wide text-ink3">
            {t("reader.contents")}
          </h2>
          <TableOfContents
            chapters={chapters}
            current={chapterId}
            onSelect={(chapter, blockId) => {
              openChapter(
                chapter,
                blockId === undefined ? undefined : { blockId, offset: 0 },
                blockId !== undefined,
              );
            }}
          />
        </nav>
      ) : (
        <div />
      )}

      <div
        ref={containerRef}
        data-view={viewForm}
        className="reader-scroll relative min-h-0 overflow-y-auto"
      >
        {state === "notFound" && (
          <p className="mt-16 text-center text-ink2">{t("reader.notFound")}</p>
        )}
        {state === "failed" && (
          <p className="mt-16 text-center text-warn">{t("reader.loadFailed")}</p>
        )}
        <div className="reader-page px-11 pt-11">
          <div ref={hostRef} />
        </div>
        {state === "ready" && viewForm === "pages" && (
          <PageControls page={page} onTurn={turnPage} />
        )}
        {state === "ready" && viewForm === "scroll" && (
          <div className="mx-auto flex max-w-[680px] justify-between gap-4 px-11 pt-6 pb-40">
            {previous !== undefined ? (
              <Button
                variant="outline"
                onClick={() => {
                  openChapter(previous.id);
                }}
              >
                <ChevronLeftIcon />
                <span className="max-w-60 truncate">
                  {previous.title || t("reader.previousChapter")}
                </span>
              </Button>
            ) : (
              <span />
            )}
            {next !== undefined && (
              <Button
                variant="outline"
                onClick={() => {
                  openChapter(next.id);
                }}
              >
                <span className="max-w-60 truncate">{next.title || t("reader.nextChapter")}</span>
                <ChevronRightIcon />
              </Button>
            )}
          </div>
        )}
      </div>
      {chatOpen && (
        <aside className="chat-panel" aria-label={t("chat.panel")}>
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() => {
                setNewChat(true);
                setActiveChat(undefined);
              }}
            >
              {t("chat.new")}
            </Button>
            {(newChat || activeChat) && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setNewChat(false);
                  setActiveChat(undefined);
                }}
              >
                {t("chat.list")}
              </Button>
            )}
          </div>
          {newChat ? (
            <Composer
              focus
              closesOnSend
              label={t("chat.question")}
              send={(message) => startChat(message)}
            />
          ) : activeChat ? (
            conversation(activeChat, false)
          ) : (
            <>
              {chats.error && <p role="alert">{t("chat.error.unavailable")}</p>}
              {chats.entries?.map((entry) => {
                const patch = entry.passageUnavailable
                  ? undefined
                  : session.layer.patches.find(
                      (patch) =>
                        patch.id === entry.patchId &&
                        patch.operation === "conversation" &&
                        patch.conversationId === entry.id,
                    );
                const chapter = patch && locations.get(patch.anchor.blockId)?.chapter;
                const status = patch && composed?.patches.get(patch.id)?.status;
                const unavailable =
                  entry.scope === "passage" &&
                  (!chapter || status === "collapsed" || status === "detached");
                const openEntry = async () => {
                  if (!patch || unavailable) {
                    // A passage conversation whose passage is not shown opens in the panel.
                    if (patch) measurement?.opened(patch, "open");
                    setActiveChat(entry.id);
                    return;
                  }

                  if (
                    !patch.enabled &&
                    !(await session.change({
                      operations: [{ type: "setEnabled", patchId: patch.id, enabled: true }],
                    }))
                  )
                    return;
                  if (chapter)
                    openChapter(chapter.id, { blockId: patch.anchor.blockId, offset: 0 }, true);
                  setChatOpen(false);
                  setThreadToOpen(entry.id);
                  measurement?.opened(patch, "open");
                };
                return (
                  <button
                    className="chat-list-item"
                    key={entry.id}
                    onClick={() => {
                      void openEntry();
                    }}
                  >
                    {unavailable ? entry.title : (patch?.anchor.quote ?? entry.title)}
                    {unavailable ? (
                      <small>{t("chat.passageUnavailable")}</small>
                    ) : (
                      patch && <small>{entry.title}</small>
                    )}
                  </button>
                );
              })}
            </>
          )}
        </aside>
      )}
    </div>
  );
}

/**
 * Whether an element between `target` and `container` can scroll along the main direction of a
 * wheel gesture: it lets its content overflow in that direction, and its content is larger than
 * it. Its position within the content does not matter.
 */
function scrollsAlong(target: Element, container: Element, event: WheelEvent): boolean {
  const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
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

function TableOfContents({
  chapters,
  current,
  onSelect,
}: {
  chapters: readonly OutlineChapter[];
  current: string | undefined;
  onSelect: (chapterId: string, blockId?: string) => void;
}) {
  const t = useT();
  return (
    <ol className="m-0 list-none p-0">
      {chapters.map((chapter, index) => {
        const headings = chapter.headings.filter((heading) => heading.level <= 3);
        // A chapter whose first heading repeats its title shows the title once.
        const shown = headings[0]?.text === chapter.title ? headings.slice(1) : headings;
        return (
          <li key={chapter.id}>
            <button
              type="button"
              className={cn(
                "block w-full cursor-pointer rounded-md px-2 py-1.5 text-left leading-snug text-ink2 hover:bg-ink/6",
                chapter.id === current && "bg-ink/8 font-semibold text-ink",
              )}
              onClick={() => {
                onSelect(chapter.id);
              }}
            >
              {chapter.title || t("reader.untitledChapter", { number: index + 1 })}
            </button>
            {chapter.id === current && shown.length > 0 && (
              <ol className="m-0 mb-1 list-none p-0">
                {shown.map((heading) => (
                  <li key={heading.blockId}>
                    <button
                      type="button"
                      className="block w-full cursor-pointer truncate rounded-md py-1 pr-2 text-left text-xs text-ink2 hover:bg-ink/6"
                      style={{ paddingLeft: `${String(8 + (heading.level - 1) * 10)}px` }}
                      title={heading.text}
                      onClick={() => {
                        onSelect(chapter.id, heading.blockId);
                      }}
                    >
                      {heading.text}
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function ThemeMenu({
  theme,
  onChange,
  preferences,
  setPreferences,
}: {
  theme: Theme;
  onChange: (theme: Theme) => void;
  preferences: Preferences;
  setPreferences: (preferences: Preferences) => void;
}) {
  const t = useT();
  const themes: readonly Theme[] = ["light", "sepia", "dark"];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("reader.theme")}
          title={t("reader.theme")}
        >
          <PaletteIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {themes.map((option) => (
          <DropdownMenuItem
            key={option}
            onSelect={() => {
              onChange(option);
            }}
            className={cn(option === theme && "font-semibold")}
          >
            {t(`theme.${option}`)}
          </DropdownMenuItem>
        ))}
        <p className="px-2 py-1 text-xs text-ink2">{t("reader.view")}</p>
        {(["scroll", "pages"] as const).map((form) => (
          <DropdownMenuItem
            key={form}
            className={cn((preferences.view ?? "scroll") === form && "font-semibold")}
            onSelect={() => {
              setPreferences({ view: form });
            }}
          >
            {t(`reader.view.${form}`)}
          </DropdownMenuItem>
        ))}
        <p className="px-2 py-1 text-xs text-ink2">{t("patch.insertedStyle")}</p>
        {(["rule", "sheet", "indented"] as const).map((style) => (
          <DropdownMenuItem
            key={style}
            className={cn((preferences.insertedBlockStyle ?? "rule") === style && "font-semibold")}
            onSelect={() => {
              setPreferences({ insertedBlockStyle: style });
            }}
          >
            {t(`patch.style.${style}`)}
          </DropdownMenuItem>
        ))}
        <p className="px-2 py-1 text-xs text-ink2">{t("patch.noteStyle")}</p>
        {(["rule", "card", "plain"] as const).map((style) => (
          <DropdownMenuItem
            key={style}
            className={cn((preferences.marginNoteStyle ?? "rule") === style && "font-semibold")}
            onSelect={() => {
              setPreferences({ marginNoteStyle: style });
            }}
          >
            {t(`patch.style.${style}`)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The controls of the paginated form: the strips at the left and right edges of the view, which
 * turn the page without changing the selection, and the foot with the page number.
 */
function PageControls({
  page,
  onTurn,
}: {
  page: PageReport | undefined;
  onTurn: (direction: 1 | -1) => void;
}) {
  const t = useT();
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
        tabIndex={-1}
        onPointerDown={keep}
        onClick={() => {
          onTurn(1);
        }}
      />
      <div className="page-foot">
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("reader.previousPage")}
          title={t("reader.previousPage")}
          onPointerDown={keep}
          onClick={() => {
            onTurn(-1);
          }}
        >
          <ChevronLeftIcon />
        </Button>
        <p className="m-0 min-w-36 text-center text-xs text-ink2 tabular-nums" aria-live="polite">
          {page === undefined ? "" : t("reader.pageOf", { number: page.number, count: page.count })}
        </p>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("reader.nextPage")}
          title={t("reader.nextPage")}
          data-last={String(page?.last ?? false)}
          onPointerDown={keep}
          onClick={() => {
            onTurn(1);
          }}
        >
          <ChevronRightIcon />
        </Button>
      </div>
    </>
  );
}
