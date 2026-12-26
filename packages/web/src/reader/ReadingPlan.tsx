import {
  arrangementTime,
  blockAnchor,
  blockText,
  chapterOrderAnchor,
  chapterTitleLength,
  sectionsOf,
  switchPatches,
  toggleReadingPatch,
  type Chapter,
  type DetailTarget,
  type ReorderPatch,
  type Section,
} from "@margent/document";
import { Lenses } from "./Lenses.js";
import type { DetailChoice, OutlineChapter, ReadingLens, Rule } from "@margent/protocol";
import { ArrowDownIcon, ArrowUpIcon, ChevronRightIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Button } from "../components/ui/button.js";
import { SegmentedControl } from "../components/ui/segmented.js";
import { useT } from "../i18n/i18n.js";
import "./reading-plan.css";
import { chapterTarget, type ReadingPlan } from "./useReadingPlan.js";

export function DetailControl({ plan, target }: { plan: ReadingPlan; target: DetailTarget }) {
  const t = useT();
  const value = plan.currentLevel(target);
  return (
    <SegmentedControl<DetailChoice>
      ariaLabel={t("reading.target", { scope: t(`reading.${target.scope}`) })}
      disabled={!!plan.pending}
      value={value}
      options={levels.map((level) => ({ value: level, label: t(`reading.${level}`) }))}
      onValueChange={(level) => {
        plan.choose(target, level);
      }}
    />
  );
}

export const levels = ["summary", "original", "expanded"] as const;

export function PlanPanel({
  plan,
  chapter,
  chapters,
  readChapter,
  onNavigate,
  rules,
}: {
  rules: readonly Rule[];
  plan: ReadingPlan;
  chapter: Chapter;
  chapters: readonly OutlineChapter[];
  readChapter: (id: string) => Promise<Chapter>;
  onNavigate: (id: string, blockId?: string) => void;
}) {
  const t = useT();
  const { session } = plan;
  const input = useRef<HTMLTextAreaElement>(null);
  const [requestedScope, setScope] = useState<"chapter" | "document">();
  const [goal, setGoal] = useState("");
  const [lens, setLens] = useState<ReadingLens>();
  const [moving, setMoving] = useState(false);
  const [failed, setFailed] = useState(false);
  const structure = useMemo(() => sectionsOf(chapter), [chapter]);
  const current = chapters.find((entry) => entry.id === chapter.id);
  const ids = useMemo(() => {
    const title =
      structure.roots.length === 1 && chapterTitleLength(chapter) > 0
        ? structure.roots[0]?.heading.id
        : undefined;
    return (
      current?.headings.flatMap(({ blockId, nested }) =>
        nested || blockId === title ? [] : [blockId],
      ) ?? []
    );
  }, [chapter, current, structure]);
  const neighbors = useMemo(() => {
    const result = new Map<string, { up?: string; down?: string }>();
    const last = new Map<readonly Section[], string>();
    for (const id of ids) {
      const group = structure.siblings.get(id);
      if (!group) continue;
      const up = last.get(group);
      if (up) result.set(up, { ...result.get(up), down: id });
      result.set(id, up ? { up } : {});
      last.set(group, id);
    }
    return result;
  }, [ids, structure]);
  const active = session.layer.patches.findLast(
    (patch) =>
      patch.operation === "guide" &&
      patch.enabled &&
      (patch.scope === "document" || current?.blockIds.includes(patch.anchor.blockId)),
  );
  const orders = session.layer.patches.filter(
    (patch) => patch.operation === "reorder" && patch.enabled,
  );
  const target = chapterTarget(chapter);
  const currentScope = active?.operation === "guide" ? active.scope : "chapter";
  const scope = target ? (requestedScope ?? currentScope) : "document";
  const hasText = !!target || chapters.some((entry) => entry.characters > 0);
  const movable = (entry?: OutlineChapter) =>
    entry && (entry.imageStart || entry.characters > 0) ? entry.id : undefined;
  const busy = !!plan.pending || moving;
  async function move(kind: ReorderPatch["scope"], first: string, second: string) {
    setMoving(true);
    setFailed(false);
    try {
      const read = async (id: string) => {
        if (kind === "chapter") return chapterOrderAnchor(await readChapter(id));
        const heading = structure.byHeading.get(id)?.heading;
        return heading && blockAnchor(heading);
      };
      const [anchor, next] = await Promise.all([read(first), read(second)]);
      if (!anchor || !next) {
        setFailed(true);
        return;
      }
      const patch: ReorderPatch = {
        id: crypto.randomUUID(),
        createdAt: arrangementTime(session.layer, Date.now()),
        enabled: true,
        pinned: false,
        author: "reader",
        trigger: { kind: "readerAction" },
        kind: "arrangement",
        operation: "reorder",
        scope: kind,
        anchor,
        following: [next],
      };
      if (!(await session.change({ operations: [{ type: "add", patch }] }))) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setMoving(false);
    }
  }
  const arrows = (
    label: string,
    kind: ReorderPatch["scope"],
    id: string,
    up: string | undefined,
    down: string | undefined,
  ) => {
    return (
      <div className="flex shrink-0">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={!up || busy}
          aria-label={t("reading.moveUp", { title: label })}
          onClick={() => {
            if (up) void move(kind, id, up);
          }}
        >
          <ArrowUpIcon aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={!down || busy}
          aria-label={t("reading.moveDown", { title: label })}
          onClick={() => {
            if (down) void move(kind, down, id);
          }}
        >
          <ArrowDownIcon aria-hidden="true" />
        </Button>
      </div>
    );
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
              scope,
              chapterId: chapter.id,
              goal: goal.trim(),
              ...(lens && { lensId: lens.id }),
            });
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="font-semibold text-[14px]" htmlFor="reading-goal">
            {t("reading.goal")}
          </label>
          {chapters.length > 1 && (
            <SegmentedControl
              ariaLabel={t("reading.scope")}
              value={scope}
              options={[
                { value: "chapter", label: t("reading.chapter"), disabled: !target },
                { value: "document", label: t("reading.document") },
              ]}
              onValueChange={setScope}
            />
          )}
        </div>
        <textarea
          ref={input}
          id="reading-goal"
          value={goal}
          rows={2}
          maxLength={4000}
          onChange={(event) => {
            setGoal(event.target.value);
          }}
          placeholder={t("reading.goalHint")}
          className="w-full min-w-0 resize-y rounded-xl border border-line-strong bg-paper px-3 py-2 text-[15px] text-ink placeholder:text-ink3 focus-visible:outline-2 focus-visible:outline-accent"
        />
        <Lenses
          apply={
            <Button
              type="submit"
              variant="prominent"
              className="ml-auto"
              disabled={!hasText || !goal.trim() || busy}
            >
              {t(lens ? "lens.apply" : "reading.organize")}
            </Button>
          }
          goal={goal}
          selected={lens}
          rules={rules.filter((rule) => rule.scope.kind !== "block" && rule.state === "active")}
          choose={(next) => {
            setLens(next);
            if (next) setGoal(next.goal);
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
          <div className="flex flex-wrap gap-2">
            <Button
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
              disabled={busy || !!goal.trim()}
              onClick={() => {
                setScope(active.scope);
                setGoal(active.goal);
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
      {failed && (
        <p role="alert" className="m-0 text-warn">
          {t("reading.error.failed")}
        </p>
      )}
      {orders.length > 0 && (
        <Button
          className="justify-self-start"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void session.change({ operations: switchPatches(orders, false) })}
        >
          {t("reading.restore")}
        </Button>
      )}
      {ids.length > 0 && (
        <section className="grid min-w-0 gap-1">
          <h3 className="m-0 text-[13px] font-semibold">{t("reading.headingOrder")}</h3>
          {structure.byHeading.size > 1 && (
            <p className="m-0 text-xs text-ink3">{t("reading.orderNote")}</p>
          )}
          <div className="grid min-w-0 divide-y divide-line">
            {ids.map((id) => {
              const section = structure.byHeading.get(id);
              if (!section || !blockAnchor(section.heading)) return null;
              const name = blockText(section.heading);
              const sibling = neighbors.get(id);
              return (
                <div key={id} className="plan-section">
                  <button
                    type="button"
                    className="plan-jump"
                    style={{ paddingInlineStart: Math.min(3, section.heading.level - 1) * 10 }}
                    title={name}
                    onClick={() => {
                      onNavigate(chapter.id, id);
                    }}
                  >
                    <span className="line-clamp-2 [overflow-wrap:anywhere]">{name}</span>
                    <ChevronRightIcon className="size-3.5 shrink-0 text-ink3" aria-hidden="true" />
                  </button>
                  <DetailControl plan={plan} target={{ scope: "section", blockId: id }} />
                  {(sibling?.up ?? sibling?.down) &&
                    arrows(name, "section", id, sibling.up, sibling.down)}
                </div>
              );
            })}
          </div>
        </section>
      )}
      {chapters.length > 1 && (
        <section className="grid min-w-0 gap-1">
          <h3 className="m-0 text-[13px] font-semibold">{t("reading.chapterOrder")}</h3>
          {chapters.map((entry, index) => {
            const { id, title, imageStart } = entry;
            const level = entry.firstTextBlockId
              ? plan.currentLevel({ scope: "chapter", blockId: entry.firstTextBlockId })
              : "original";
            const label =
              title ||
              (imageStart
                ? t("reading.illustration")
                : t("reader.untitledChapter", { number: index + 1 }));
            return (
              <div className="flex min-w-0 items-center gap-2" key={id}>
                <button
                  className="plan-jump min-w-0 flex-1"
                  aria-current={chapter.id === id ? "location" : undefined}
                  title={label}
                  onClick={() => {
                    onNavigate(id);
                  }}
                >
                  <span className="line-clamp-2 [overflow-wrap:anywhere]">{label}</span>
                </button>
                {level !== "original" && (
                  <span className="shrink-0 text-xs text-ink3">
                    {level ? t(`reading.${level}`) : t("reading.folded")}
                  </span>
                )}
                {movable(entry) &&
                  arrows(
                    label,
                    "chapter",
                    id,
                    movable(chapters[index - 1]),
                    movable(chapters[index + 1]),
                  )}
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
}
