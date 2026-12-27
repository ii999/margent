import {
  blockText,
  leavesOf,
  matchQuote,
  type Chapter,
  type GuidePatch,
  type ReadingStep,
  type ReadingPoint,
  pointReferences,
} from "@margent/document";
import type { OutlineChapter } from "@margent/protocol";
import { useEffect, useRef, useState, useLayoutEffect, type ReactNode } from "react";
import { ChevronRightIcon, ArrowRightIcon } from "lucide-react";
import { Button } from "../components/ui/button.js";
import { useT } from "../i18n/i18n.js";
import { duration, routeTitle } from "./reading-time.js";

function excerpt(chapter: Chapter, step: ReadingStep, point: ReadingPoint) {
  const pieces: ReactNode[] = [];
  const references = new Map(pointReferences(point).map((r) => [r.blockId, r]));
  let active = false;
  for (const block of leavesOf(chapter.blocks)) {
    const start = block.id === step.from.blockId;
    if (!active && !start) continue;
    active = true;
    const text = blockText(block);
    let first = 0;
    if (start) {
      const match = matchQuote(text, step.from);
      if (match.kind !== "found") return;
      first = match.range.start;
    }
    const last = block.id === step.to.blockId;
    let end = text.length;
    if (last) {
      const match = matchQuote(text, step.to);
      if (match.kind !== "found" || match.range.end <= first) return;
      end = match.range.end;
    }
    const anchor = references.get(block.id);
    if (anchor) {
      const match = matchQuote(text, anchor);
      if (match.kind !== "found" || match.range.start < first || match.range.end > end) return;
      pieces.push(
        <>
          {text.slice(first, match.range.start)}
          <mark>{text.slice(match.range.start, match.range.end)}</mark>
          {text.slice(match.range.end, end)}
        </>,
      );
    } else pieces.push(text.slice(first, end));
    if (last) return pieces;
  }
  return;
}

function SourceExcerpt({
  step,
  point,
  chapterId,
  readChapter,
}: {
  step: ReadingStep;
  point: ReadingPoint;
  chapterId: string;
  readChapter: (id: string) => Promise<Chapter>;
}) {
  const t = useT();
  const [passage, setPassage] = useState<ReactNode[] | null>();
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const parent = viewport.current;
    const key = parent?.querySelector("mark");
    if (parent && key)
      parent.scrollTop += key.getBoundingClientRect().top - parent.getBoundingClientRect().top - 48;
  }, [passage]);
  const [attempt, setAttempt] = useState(0);
  // Opening an excerpt should never move the book or request another model answer.
  const reader = useRef(readChapter);
  reader.current = readChapter;
  useEffect(() => {
    let active = true;
    setPassage(undefined);
    void reader
      .current(chapterId)
      .then((chapter) => {
        if (active) setPassage(excerpt(chapter, step, point) ?? null);
      })
      .catch((error: unknown) => {
        if (active) {
          console.warn("Could not read the route excerpt", error);
          setPassage(null);
        }
      });
    return () => {
      active = false;
    };
  }, [step, point, chapterId, attempt]);
  if (passage === null)
    return (
      <p role="alert" className="m-0 text-warn">
        {t("path.error")}{" "}
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setAttempt(attempt + 1);
          }}
        >
          {t("reading.retry")}
        </Button>
      </p>
    );
  if (!passage) return <progress className="w-full" />;
  return (
    <div ref={viewport} className="route-passage" tabIndex={0} dir="auto">
      {passage.map((text, i) => (
        <p key={i}>{text}</p>
      ))}
    </div>
  );
}

export function ReadingRoute({
  guide,
  chapters,
  originalChapterOf,
  chapterOf,
  lastStop,
  readChapter,
  onVisit,
  requested,
}: {
  guide: GuidePatch;
  chapters: readonly OutlineChapter[];
  originalChapterOf: ReadonlyMap<string, string>;
  chapterOf: ReadonlyMap<string, string>;
  lastStop: (guide: GuidePatch) => number | undefined;
  readChapter: (id: string) => Promise<Chapter>;
  onVisit: (index: number) => void;
  requested: boolean;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(requested);
  const [resume] = useState(() => lastStop(guide));
  const [show, setShow] = useState<number>();
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    if (requested) {
      setExpanded(true);
      const frame = requestAnimationFrame(() => root.current?.scrollIntoView({ block: "start" }));
      return () => {
        cancelAnimationFrame(frame);
      };
    }
    return;
  }, [requested]);
  const path = guide.path;
  if (!path || guide.previousVersion) return null;
  const byId = new Map(chapters.map((c) => [c.id, c]));
  const remaining =
    resume === undefined
      ? 0
      : path.steps.slice(resume).reduce((total, step) => total + step.seconds, 0);
  return (
    <section className="plan-path grid min-w-0 grid-cols-1 gap-2" ref={root}>
      <button
        type="button"
        className="flex min-h-8 cursor-pointer items-center gap-1.5 text-left font-semibold text-accent"
        aria-expanded={expanded}
        onClick={() => {
          setExpanded(!expanded);
        }}
      >
        <ChevronRightIcon className={expanded ? "size-4 rotate-90" : "size-4"} />
        {routeTitle(t, path)}
      </button>
      {resume !== undefined && remaining > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              onVisit(resume);
            }}
          >
            {t("path.resume", { number: resume + 1 })}
            <ArrowRightIcon aria-hidden="true" />
          </Button>
          <span className="text-xs text-ink2">
            {t("path.remaining", { duration: duration(t, remaining) })}
          </span>
        </div>
      )}
      {expanded && (
        <>
          <p className="m-0 text-xs leading-relaxed text-ink2">
            {path.steps.length ? t("path.method") : t("path.tooShort")}
          </p>
          <ol className="m-0 grid min-w-0 list-none divide-y divide-line p-0">
            {path.steps.map((step, i) => {
              const blockId = step.from.blockId;
              const original = byId.get(originalChapterOf.get(blockId) ?? "");
              const chapter = byId.get(chapterOf.get(blockId) ?? "");
              const claim = guide.points[step.point];
              if (!original || !chapter || !claim) return null;
              return (
                <li
                  className="grid min-w-0 grid-cols-1 gap-2 py-3 [overflow-wrap:anywhere]"
                  key={i}
                  aria-current={i === resume ? "step" : undefined}
                >
                  <div className="flex items-baseline gap-2">
                    <span className="text-xs font-semibold text-accent tabular-nums">{i + 1}</span>
                    <strong className="min-w-0 flex-1">
                      {chapter.title || t("reading.chapter")}
                    </strong>
                    <span className="shrink-0 text-xs text-ink2 tabular-nums">
                      {step.seconds > 60 && step.seconds % 60
                        ? t("path.stepTime", {
                            minutes: Math.floor(step.seconds / 60),
                            seconds: step.seconds % 60,
                          })
                        : duration(t, step.seconds)}
                    </span>
                  </div>
                  {chapter.id !== original.id && (
                    <p className="m-0 text-xs text-ink2">
                      {t("plan.origin", { title: original.title || t("reading.chapter") })}
                    </p>
                  )}
                  <p className="m-0 leading-relaxed">{step.why ?? claim.text}</p>
                  {step.prerequisite && (
                    <p className="m-0 text-xs leading-relaxed text-ink2">
                      <strong>{t("path.before")} · </strong>
                      {step.prerequisite}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      aria-expanded={show === i}
                      onClick={() => {
                        setShow(show === i ? undefined : i);
                      }}
                    >
                      {t(show === i ? "path.hide" : "path.show")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        onVisit(i);
                      }}
                    >
                      {t("path.read")}
                      <ArrowRightIcon aria-hidden="true" />
                    </Button>
                  </div>
                  {show === i && (
                    <SourceExcerpt
                      point={claim}
                      step={step}
                      chapterId={original.id}
                      readChapter={readChapter}
                    />
                  )}
                </li>
              );
            })}
          </ol>
          {!!path.steps.length && path.omitted > 0 && (
            <p className="m-0 text-xs text-ink2">{t("path.limited", { count: path.omitted })}</p>
          )}
        </>
      )}
    </section>
  );
}
