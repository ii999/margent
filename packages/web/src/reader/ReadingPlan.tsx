import {
  activeLayout,
  guideIncludes,
  rangeChapters,
  toggleReadingPatch,
  type Chapter,
  type GuidePatch,
} from "@margent/document";
import { ChapterPicker } from "./ChapterPicker.js";
import { DetailControl } from "./DetailControl.js";
import { ReadingRoute } from "./ReadingRoute.js";
import { suggestedMinutes } from "./reading-time.js";
import { PlanOrder } from "./PlanOrder.js";
import { Lenses } from "./Lenses.js";
import type { OutlineChapter, Rule } from "@margent/protocol";
import { useRef, useState } from "react";
import { Button } from "../components/ui/button.js";
import { SegmentedControl } from "../components/ui/segmented.js";
import { useT } from "../i18n/i18n.js";
import "./reading-plan.css";
import { chapterTarget, type ReadingPlan, type PlanDraft } from "./useReadingPlan.js";

function scopeLabel(label: string, short: string) {
  if (label === short) return label;
  return (
    <>
      <span className="sr-only">{label}</span>
      <span aria-hidden="true" className="scope-label-long">
        {label}
      </span>
      <span aria-hidden="true" className="scope-label-short">
        {short}
      </span>
    </>
  );
}

export function PlanPanel({
  plan,
  requestedRoute,
  chapter,
  sources,
  chapters,
  readChapter,
  onNavigate,
  rules,
}: {
  rules: readonly Rule[];
  plan: ReadingPlan;
  requestedRoute: string | undefined;
  chapter: Chapter;
  sources: readonly Chapter[];
  chapters: readonly OutlineChapter[];
  readChapter: (id: string) => Promise<Chapter>;
  onNavigate: (id: string, blockId?: string) => void;
}) {
  const t = useT();
  const { session } = plan;
  const input = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState<PlanDraft>(
    () => plan.drafts.plans.get(chapter.id) ?? { goal: "" },
  );
  const { goal, time, picked, lensId, scope: requestedScope } = draft;
  const minutes = time === undefined ? suggestedMinutes(goal) : Number(time);
  const original = (id: string) => plan.originalChapterOf.get(id);
  const active = session.layer.patches.findLast(
    (patch): patch is GuidePatch =>
      patch.operation === "guide" &&
      patch.enabled &&
      !patch.previousVersion &&
      guideIncludes(patch, chapter.id, original),
  );
  const inactive = active && plan.inactive(active.id);
  const target = chapterTarget(chapter);
  const hasTransfers = activeLayout(session.layer)?.moves.some(
    (move) =>
      plan.originalChapterOf.get(move.section.blockId) === chapter.id ||
      plan.originalChapterOf.get(move.destination.blockId) === chapter.id,
  );
  const recent = session.layer.patches.findLast(
    (p) =>
      p.enabled &&
      !plan.inactive(p.id) &&
      (p.operation === "overview" || (p.operation === "argument" && p.scope === "chapters")) &&
      p.range &&
      rangeChapters(p.range, original).has(chapter.id),
  );
  const saved =
    active?.scope === "chapters"
      ? active.range
      : recent && "range" in recent
        ? recent.range
        : undefined;
  const readable = chapters.filter((c) => c.characters > 0);
  const previousScope = saved
    ? saved.chapters.length === readable.length
      ? "document"
      : "chapters"
    : undefined;
  const scope =
    requestedScope ?? active?.scope ?? previousScope ?? (target ? "chapter" : "document");
  const selected =
    picked ?? (saved ? rangeChapters(saved, original) : new Set(target ? [chapter.id] : []));
  const chapterIds = readable
    .filter((c) => scope === "document" || selected.has(c.id))
    .map((c) => c.id);
  const hasText = scope === "chapter" ? !!target : chapterIds.length > 0;
  const busy = !!plan.pending;
  const edit = (changes: Partial<PlanDraft>) => {
    const next = { ...draft, scope, picked: selected, ...changes };
    plan.drafts.plans.set(chapter.id, next);
    setDraft(next);
  };
  return (
    <div className="reading-plan grid min-w-0 grid-cols-1 content-start gap-5 text-[13px]">
      <form
        className="grid min-w-0 gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (hasText && !busy && goal.trim())
            void plan.run({
              kind: "guide",
              ...(scope === "chapters" ? { scope, chapterIds } : { scope, chapterId: chapter.id }),
              goal: goal.trim(),
              ...(minutes && { minutes }),
              ...(lensId && { lensId }),
            });
        }}
      >
        <div className="plan-scope flex min-w-0 flex-wrap items-center justify-between gap-2">
          <label className="font-semibold text-[14px]" htmlFor="reading-goal">
            {t("reading.goal")}
          </label>
          {chapters.length > 1 && (
            <SegmentedControl
              ariaLabel={t("reading.scope")}
              value={scope}
              options={[
                { value: "chapter", label: t("reading.chapter"), disabled: !target },
                {
                  value: "chapters",
                  label: scopeLabel(t("range.custom"), t("range.customShort")),
                  disabled: !readable.length,
                },
                {
                  value: "document",
                  label: scopeLabel(t("reading.document"), t("range.documentShort")),
                },
              ]}
              onValueChange={(scope) => {
                edit({ scope });
              }}
            />
          )}
        </div>
        {scope === "chapters" && (
          <ChapterPicker
            chapters={readable}
            selected={selected}
            change={(picked) => {
              edit({ picked });
            }}
            initiallyOpen={!saved || requestedScope === "chapters"}
          />
        )}
        {hasTransfers && scope === "chapter" && (
          <p className="m-0 text-xs text-ink2 leading-relaxed">{t("plan.sourceScope")}</p>
        )}
        {scope !== "chapter" && (
          <div className="range-actions flex flex-wrap items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || !hasText}
              onClick={() => void plan.run({ kind: "overview", chapterIds })}
            >
              {t("overview.action")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || !hasText}
              onClick={() => void plan.run({ kind: "argument", scope: "chapters", chapterIds })}
            >
              {t("argument.action")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || !hasText}
              onClick={() => void plan.run({ kind: "practice", chapterId: chapter.id, chapterIds })}
            >
              {t("range.practice")}
            </Button>
          </div>
        )}
        <textarea
          ref={input}
          id="reading-goal"
          value={goal}
          rows={2}
          maxLength={4000}
          onChange={(event) => {
            edit({ goal: event.target.value });
          }}
          placeholder={t("reading.goalHint")}
          className="w-full min-w-0 resize-y rounded-xl border border-line-strong bg-paper px-3 py-2 text-[15px] text-ink placeholder:text-ink3 focus-visible:outline-2 focus-visible:outline-accent"
        />
        <label className="flex flex-wrap items-center gap-2 text-xs text-ink2">
          {t("path.time")}
          <input
            type="number"
            inputMode="numeric"
            min="1"
            step="1"
            max={Number.MAX_SAFE_INTEGER}
            className="h-8 w-20 rounded-lg border border-line-strong bg-paper px-2 text-center text-[15px] text-ink"
            aria-label={t("path.time")}
            placeholder={t("path.noLimit")}
            value={time ?? minutes ?? ""}
            onChange={(event) => {
              edit({ time: event.target.value });
            }}
          />
          {t("path.minutes")}
        </label>
        <Lenses
          apply={
            <Button
              type="submit"
              variant="prominent"
              className="ml-auto"
              disabled={!hasText || !goal.trim() || busy}
            >
              {t(lensId ? "lens.apply" : "reading.organize")}
            </Button>
          }
          goal={goal}
          selectedId={lensId}
          rules={rules.filter((rule) => rule.scope.kind !== "block" && rule.state === "active")}
          choose={(next) => {
            edit({ lensId: next?.id, ...(next && { goal: next.goal }) });
          }}
        />
      </form>
      {active?.operation === "guide" && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <strong
            className="line-clamp-3 min-w-0 flex-[1_1_16rem] [overflow-wrap:anywhere]"
            title={active.goal}
          >
            {active.goal}
          </strong>
          {inactive && <p className="m-0 w-full text-xs text-ink2">{t("range.changed")}</p>}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={inactive}
              size="sm"
              variant="outline"
              onClick={() => {
                plan.show(active.id, active.anchor.blockId);
              }}
            >
              {t("reading.viewGuide")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || (!!goal.trim() && goal !== active.goal)}
              onClick={() => {
                // An open draft may already contain this wording and a newer time or scope.
                if (!goal.trim())
                  edit({
                    scope: active.scope,
                    picked: active.range ? rangeChapters(active.range, original) : undefined,
                    goal: active.goal,
                    lensId: active.lensId,
                    time:
                      active.path?.minutes === suggestedMinutes(active.goal)
                        ? undefined
                        : String(active.path?.minutes ?? ""),
                  });
                input.current?.focus();
              }}
            >
              {t("reading.editGoal")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void session.change(toggleReadingPatch(session.layer, active))}
            >
              {t("reading.endGuide")}
            </Button>
          </div>
        </div>
      )}
      {active?.operation === "guide" && !inactive && active.path && (
        <ReadingRoute
          key={active.id}
          guide={active}
          originalChapterOf={plan.originalChapterOf}
          chapterOf={plan.chapterOf}
          lastStop={plan.lastStop}
          chapters={chapters}
          readChapter={readChapter}
          requested={requestedRoute === active.id}
          onVisit={(i) => {
            plan.visit(active, i);
          }}
        />
      )}
      {target && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          <strong
            className="min-w-24 flex-1 text-[14px] [overflow-wrap:anywhere]"
            title={chapter.title}
          >
            {chapter.title || t("reading.chapter")}
          </strong>
          <DetailControl plan={plan} target={target} />
        </div>
      )}
      <PlanOrder
        plan={plan}
        chapter={chapter}
        sources={sources}
        chapters={chapters}
        readChapter={readChapter}
        onNavigate={onNavigate}
      />
    </div>
  );
}
