import {
  arrangementId,
  chapterAnchor,
  chooseDetail,
  detailsFor,
  isGuideFold,
  type Anchor,
  type DetailPatch,
  type GuidePatch,
  type Chapter,
  type ComposedDocument,
  type DetailTarget,
  type SourceVersion,
} from "@margent/document";
import type { DetailChoice, ReadingIntent, SourcePosition } from "@margent/protocol";
import { ArrowLeftIcon, ArrowRightIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ServiceError } from "../api.js";
import { Button } from "../components/ui/button.js";
import { GlassPill } from "../components/ui/glass.js";
import { useT } from "../i18n/i18n.js";
import type { Connection } from "../connection.js";
import type { LayerSession } from "../layer-session.js";
import { runReadingTask } from "./reading-task.js";
import { routeProgress } from "./route-progress.js";
import type { ViewPosition } from "../surface/surface.js";

export interface PlanDraft {
  readonly goal: string;
  readonly time?: string | undefined;
  readonly scope?: GuidePatch["scope"] | undefined;
  readonly picked?: ReadonlySet<string> | undefined;
  readonly lensId?: string | undefined;
}

interface StudyDraft {
  readonly chapterId: string;
  readonly selection: Anchor;
  readonly text: string;
}

interface ReadingSubmission {
  readonly intent: ReadingIntent;
  readonly chapterId: string | undefined;
  readonly draft: PlanDraft | undefined;
  readonly study: StudyDraft | undefined;
}

/** Forms outlive a Folio tab, never the open edition. */
class ReadingDrafts {
  plans = new Map<string, PlanDraft>();
  study: StudyDraft | undefined;
}

export function useReadingPlan({
  session,
  connection,
  sourceId,
  source,
  readingSession,
  position,
  openChapter,
  chapterOf,
  originalChapterOf,
  composed,
  resetReveal,
  chapterId,
  reopen,
  close,
  readOnly,
}: {
  session: LayerSession;
  connection: Connection;
  sourceId: string;
  source: SourceVersion | undefined;
  readingSession: string | undefined;
  position: () => SourcePosition | undefined;
  openChapter: (chapter: string, position?: ViewPosition, flash?: boolean) => void;
  chapterOf: ReadonlyMap<string, string>;
  originalChapterOf: ReadonlyMap<string, string>;
  composed: ComposedDocument | undefined;
  resetReveal: () => void;
  chapterId: string | undefined;
  reopen: (selection?: Anchor) => void;
  close: () => void;
  readOnly: boolean;
}) {
  const t = useT();
  const route = useMemo(() => routeProgress(sourceId, source?.id), [sourceId, source?.id]);
  const drafts = useMemo(() => new ReadingDrafts(), [session, source?.id, readOnly]);
  const headings = useMemo(
    () =>
      new Set(
        source?.chapters.flatMap(({ blocks }) =>
          blocks.flatMap((block) => (block.type === "heading" ? [block.id] : [])),
        ),
      ),
    [source],
  );
  const activeDetails = useMemo(() => {
    const byTarget = new Map<string, DetailPatch>();
    for (const patch of session.layer.patches) {
      if (patch.operation === "detail" && composed?.patches.get(patch.id)?.status === "arranged")
        byTarget.set(patch.scope + ":" + patch.anchor.blockId, patch);
    }
    return byTarget;
  }, [composed, session.layer]);
  const [progress, setProgress] = useState<{ completed: number; total: number }>();
  const [pending, setPending] = useState<ReadingIntent>();
  const current = useRef<AbortController | undefined>(undefined);
  const [error, setError] = useState<{
    message: string;
    retry?: ReadingSubmission;
  }>();
  const [pathPosition, setPathPosition] = useState<{ guideId: string; step: number }>();
  const [destination, setDestination] = useState<{ id: string; blockId: string }>();
  const cancel = () => {
    current.current?.abort();
    current.current = undefined;
    setPending(undefined);
  };
  useEffect(() => {
    setDestination(undefined);
    setPathPosition(undefined);
    setError(undefined);
    setPending(undefined);
    return () => {
      current.current?.abort();
      current.current = undefined;
    };
  }, [source?.id, session]);
  // A running task continues on the service while the window is offline.
  useEffect(() => {
    if (!readOnly) return;
    setDestination(undefined);
    setPathPosition(undefined);
    setError(undefined);
  }, [readOnly]);
  useEffect(() => {
    if (!destination) return;
    const location = composed?.patches.get(destination.id);
    const id = chapterOf.get(
      location?.status === "arranged" ? location.blockId : destination.blockId,
    );
    const patch = session.layer.patches.find((entry) => entry.id === destination.id);
    if (!id || !patch) return;
    setDestination(undefined);
    const blockId =
      patch.operation === "insertBlocks"
        ? (patch.blocks[0]?.id ?? destination.blockId)
        : patch.operation === "exercise"
          ? "exercise:" + patch.id
          : arrangementId(destination.id);
    // Keep the surrounding text still when the result is already visible.
    const element = document.querySelector<HTMLElement>(
      `.doc [data-block="${CSS.escape(blockId)}"]`,
    );
    const bounds = element?.getBoundingClientRect();
    if (
      !bounds?.height ||
      bounds.top < 0 ||
      bounds.top >= window.innerHeight - 50 ||
      element?.closest("[hidden]")
    ) {
      if (
        patch.operation === "trace" ||
        patch.operation === "argument" ||
        patch.operation === "overview"
      )
        openChapter(
          id,
          {
            blockId: patch.anchor.blockId,
            offset: 0,
            arrangement: { patchId: patch.id, point: 0, offset: 0 },
          },
          true,
        );
      else openChapter(id, { blockId, offset: 0 });
    }
  }, [destination, session, session.layer, chapterOf, openChapter, source, composed]);
  const submit = async (submission: ReadingSubmission): Promise<boolean> => {
    if (readOnly || !source || !session.ready || current.current) return false;
    const { intent, chapterId: origin, draft, study } = submission;
    const controller = new AbortController();
    const transactionId = crypto.randomUUID();
    current.current = controller;
    setProgress(undefined);
    setError(undefined);
    setPending(intent);
    close();
    resetReveal();
    const here = position();
    session.expect(transactionId);
    try {
      const result = await runReadingTask(
        connection,
        sourceId,
        {
          versionId: source.id,
          transactionId,
          intent,
          readerLanguage: t.language,
          ...(here && { position: here }),
          ...(readingSession && { readingSession }),
        },
        controller.signal,
        setProgress,
      );
      if (result.kind === "suggestion") throw new Error("Expected a reading change.");
      if (result.kind === "failed") {
        session.forget(transactionId);
        const { reason } = result;
        if (reason !== "cancelled")
          setError({
            message:
              reason === "noEvidence" &&
              (intent.kind === "trace" || intent.kind === "argument" || intent.kind === "overview")
                ? t(`${intent.kind}.noEvidence`)
                : t(`reading.error.${reason === "internal" ? "failed" : reason}`),
            retry: submission,
          });
        return false;
      }
      // Retrying a failed request must not discard newer edits made in the meantime.
      if (
        origin &&
        draft &&
        drafts.plans.get(origin) === draft &&
        (intent.kind === "guide" ||
          ("chapterIds" in intent &&
            intent.kind !== "practice" &&
            !draft.goal &&
            !draft.time &&
            !draft.lensId))
      )
        drafts.plans.delete(origin);
      if (intent.kind === "restate" && drafts.study === study) drafts.study = undefined;
      setDestination({ id: result.patchId, blockId: result.anchor.blockId });
      return true;
    } catch (cause) {
      // Without the service's refusal, the change may still arrive and must stay undoable.
      if (cause instanceof ServiceError) session.forget(transactionId);
      if (!controller.signal.aborted)
        setError({
          message:
            cause instanceof ServiceError && cause.code === "noCredential"
              ? t("agent.report.noCredential", {
                  action: t(
                    intent.kind === "trace" ||
                      intent.kind === "argument" ||
                      intent.kind === "overview"
                      ? `${intent.kind}.action`
                      : intent.kind === "detail"
                        ? "patch.detail"
                        : intent.kind === "guide"
                          ? "patch.guide"
                          : "study.title",
                  ),
                })
              : t("reading.error.failed"),
          retry: submission,
        });
      return false;
    } finally {
      if (current.current === controller) {
        current.current = undefined;
        setPending(undefined);
      }
    }
  };
  const run = (intent: ReadingIntent) =>
    submit({
      intent,
      chapterId,
      draft: chapterId ? drafts.plans.get(chapterId) : undefined,
      study: drafts.study,
    });
  const choose = (target: DetailTarget, level: DetailChoice) => {
    if (readOnly || current.current) return;
    const cached = detailsFor(session.layer, target).findLast(
      (patch) =>
        patch.level === level &&
        !patch.previousVersion &&
        patch.trigger.kind !== "goal" &&
        !composed?.inactiveRanges?.has(patch.id) &&
        composed?.patches.get(patch.id)?.status !== "detached",
    );
    if (level !== "original" && !cached) {
      void run({ kind: "detail", ...target, level });
      return;
    }
    resetReveal();
    close();
    const transaction = chooseDetail(
      session.layer,
      target,
      cached,
      source && {
        source,
        original: (id) => originalChapterOf.get(id),
        transfers: composed?.transfers,
      },
    );
    if (transaction.operations.length)
      void session.change(transaction).then((ok) => {
        if (ok && cached) setDestination({ id: cached.id, blockId: target.blockId });
      });
  };
  const currentGuide =
    pathPosition &&
    session.layer.patches.find(
      (p): p is GuidePatch =>
        p.operation === "guide" &&
        p.id === pathPosition.guideId &&
        p.enabled &&
        !p.previousVersion &&
        composed?.patches.get(p.id)?.status === "arranged",
    );
  const visit = (guide: GuidePatch, i: number) => {
    const step = guide.path?.steps[i];
    const citation = step && guide.points[step.point]?.reference;
    const owner = citation && chapterOf.get(citation.blockId);
    if (!owner) {
      setError({ message: t("path.error") });
      return;
    }
    close();
    route.visit(guide, i);
    setPathPosition({ guideId: guide.id, step: i });
    openChapter(owner, { blockId: citation.blockId, offset: 0, citation }, true);
  };
  const step = pathPosition?.step ?? 0;
  const total = currentGuide?.path?.steps.length ?? 0;
  const routeControls = currentGuide && total > 0 && (
    <GlassPill
      interactive
      className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 px-1.5 py-1"
    >
      <Button
        size="icon"
        variant="ghost"
        disabled={step === 0}
        aria-label={t("path.previous")}
        onClick={() => {
          visit(currentGuide, step - 1);
        }}
      >
        <ArrowLeftIcon />
      </Button>
      <span className="text-xs tabular-nums" role="status">
        {t("path.step", { current: step + 1, total })}
      </span>
      <Button
        size="icon"
        variant="ghost"
        disabled={step === total - 1}
        aria-label={t("path.next")}
        onClick={() => {
          visit(currentGuide, step + 1);
        }}
      >
        <ArrowRightIcon />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          setPathPosition(undefined);
          setDestination({ id: currentGuide.id, blockId: currentGuide.anchor.blockId });
        }}
      >
        {t("path.back")}
      </Button>
      <Button
        size="icon"
        variant="ghost"
        aria-label={t("path.close")}
        onClick={() => {
          setPathPosition(undefined);
        }}
      >
        <XIcon />
      </Button>
    </GlassPill>
  );
  const retry = error?.retry;
  const revise =
    retry &&
    (retry.intent.kind === "guide" ||
      "chapterIds" in retry.intent ||
      retry.intent.kind === "restate")
      ? () => {
          setError(undefined);
          if (retry.chapterId && retry.chapterId !== chapterId) openChapter(retry.chapterId);
          reopen(retry.intent.kind === "restate" ? retry.intent.selection : undefined);
        }
      : undefined;
  const report = (pending ?? error) && (
    <GlassPill
      interactive
      className="reading-request pointer-events-auto max-w-[min(520px,92vw)] flex-wrap justify-center gap-1.5 px-3 py-1.5 text-[13px]"
    >
      {pending ? (
        <>
          <span role="status" className="min-w-0 whitespace-normal">
            {progress
              ? progress.completed === progress.total
                ? t(pending.kind === "guide" ? "reading.writingGuide" : "reading.combining")
                : pending.kind === "guide" && progress.total === 1
                  ? t("reading.findingEvidence")
                  : t("reading.parts", { part: progress.completed + 1, total: progress.total })
              : t(
                  pending.kind === "trace" ||
                    pending.kind === "argument" ||
                    pending.kind === "overview"
                    ? `${pending.kind}.pending`
                    : pending.kind === "guide"
                      ? "reading.pendingGuide"
                      : pending.kind === "detail"
                        ? "reading.pendingDetail"
                        : pending.kind === "practice"
                          ? "study.creating"
                          : "study.checking",
                )}
          </span>
          <Button size="sm" variant="ghost" onClick={cancel}>
            {t("reading.cancel")}
          </Button>
        </>
      ) : (
        error && (
          <>
            <span
              role="alert"
              className="min-w-0 flex-auto whitespace-normal [overflow-wrap:anywhere]"
            >
              {error.message}
            </span>
            <div className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1">
              {revise && (
                <Button size="sm" variant="ghost" onClick={revise}>
                  {t("reading.revise")}
                </Button>
              )}
              {retry && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    void submit(retry);
                  }}
                >
                  {t("reading.retry")}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setError(undefined);
                }}
              >
                {t("action.close")}
              </Button>
            </div>
          </>
        )
      )}
    </GlassPill>
  );
  return {
    headings,
    drafts,
    currentLevel: (target: DetailTarget): DetailChoice | undefined => {
      const detail = activeDetails.get(target.scope + ":" + target.blockId);
      if (!detail) return "original";
      return isGuideFold(detail) ? undefined : detail.level;
    },
    run,
    choose,
    pending,
    visit,
    routeControls,
    report,
    session,
    chapterOf,
    lastStop: route.last,
    originalChapterOf,
    inactive: (id: string) => composed?.inactiveRanges?.has(id) ?? false,
    detached: (id: string) => composed?.patches.get(id)?.status === "detached",
    show: (id: string, blockId: string) => {
      close();
      setDestination({ id, blockId });
    },
    failed: () => {
      setError({ message: t("reading.error.failed") });
    },
  };
}

export type ReadingPlan = ReturnType<typeof useReadingPlan>;
export function chapterTarget(chapter: Chapter): DetailTarget | undefined {
  const anchor = chapterAnchor(chapter);
  return anchor && { scope: "chapter", blockId: anchor.blockId };
}
