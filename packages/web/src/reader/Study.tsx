import { rateExercise, type Anchor, type ExercisePatch } from "@margent/document";
import { useEffect, useState } from "react";
import { Button } from "../components/ui/button.js";
import { useT } from "../i18n/i18n.js";
import type { ReadingPlan } from "./useReadingPlan.js";

function Review({
  card,
  plan,
  jump,
  now,
}: {
  card: ExercisePatch;
  plan: ReadingPlan;
  jump: () => void;
  now: number;
}) {
  const t = useT();
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const due = card.dueAt <= now;
  const rate = async (remembered: boolean) => {
    setBusy(true);
    try {
      if (await plan.session.change(rateExercise(card, remembered, Date.now()))) setShow(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="grid min-w-0 gap-2 py-3 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink3">
        <span>
          {due
            ? t("study.review")
            : t("study.next", {
                date: new Date(card.dueAt).toLocaleString(t.language, {
                  dateStyle: "medium",
                  timeStyle: "short",
                }),
              })}
        </span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={jump}>
          {t("study.source")}
        </Button>
      </div>
      <p className="m-0 text-[15px] leading-relaxed font-medium">{card.question}</p>
      {show && (
        <>
          <p className="m-0 leading-relaxed text-agent">{card.answer}</p>
          <blockquote className="m-0 text-sm leading-relaxed text-ink2">
            {card.anchor.quote}
          </blockquote>
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setShow(!show);
          }}
        >
          {t(show ? "study.hide" : "study.answer")}
        </Button>
        {show && (
          <>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void rate(false)}>
              {t("study.again")}
            </Button>
            <Button size="sm" variant="prominent" disabled={busy} onClick={() => void rate(true)}>
              {t("study.remembered")}
            </Button>
          </>
        )}
      </div>
    </article>
  );
}

export function StudyPanel({
  plan,
  chapterId,
  selection: requested,
  clear,
  jump,
  detached,
}: {
  plan: ReadingPlan;
  chapterId: string;
  selection: Anchor | undefined;
  clear: () => void;
  jump: (id: string) => void;
  detached: ReadonlySet<string>;
}) {
  const t = useT();
  const [selection, setSelection] = useState(
    () =>
      requested ??
      (plan.drafts.study?.chapterId === chapterId ? plan.drafts.study.selection : undefined),
  );
  const [text, setText] = useState(() => {
    const saved = plan.drafts.study;
    return selection &&
      saved?.selection.blockId === selection.blockId &&
      saved.selection.quote === selection.quote &&
      saved.selection.prefix === selection.prefix &&
      saved.selection.suffix === selection.suffix &&
      saved.selection.transformId === selection.transformId
      ? saved.text
      : "";
  });
  const [now, setNow] = useState(Date.now);
  const cards = plan.session.layer.patches
    .filter(
      (patch): patch is ExercisePatch =>
        patch.operation === "exercise" && patch.enabled && !detached.has(patch.id),
    )
    .sort((a, b) => a.dueAt - b.dueAt);
  const next = cards.find((patch) => patch.dueAt > now)?.dueAt;
  useEffect(() => {
    if (next === undefined) return;
    const timer = window.setTimeout(
      () => {
        setNow(Date.now());
      },
      Math.max(0, Math.min(next - Date.now(), 86400000)),
    );
    return () => {
      window.clearTimeout(timer);
    };
  }, [next, now]);
  return (
    <div className="grid min-w-0 content-start gap-4 text-[13px]">
      {selection && (
        <form
          className="grid min-w-0 gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim()) void plan.run({ kind: "restate", chapterId, selection, text });
          }}
        >
          <blockquote className="m-0 max-h-28 overflow-auto rounded-lg bg-ink/4 p-2.5 font-serif text-sm text-ink2 [overflow-wrap:anywhere]">
            {selection.quote}
          </blockquote>
          <label htmlFor="restatement" className="font-semibold">
            {t("study.prompt")}
          </label>
          <textarea
            id="restatement"
            rows={3}
            maxLength={20000}
            value={text}
            onChange={(event) => {
              const text = event.target.value;
              plan.drafts.study = text ? { chapterId, selection, text } : undefined;
              setText(text);
            }}
            className="w-full min-w-0 resize-y rounded-xl border border-line-strong bg-paper px-3 py-2 text-[15px] text-ink"
          />
          <span className="text-xs leading-relaxed text-ink2">{t("study.saved")}</span>
          <div className="flex flex-wrap gap-2">
            <Button variant="prominent" type="submit" disabled={!text.trim() || !!plan.pending}>
              {t("study.check")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                plan.drafts.study = undefined;
                setSelection(undefined);
                clear();
              }}
            >
              {t("study.close")}
            </Button>
          </div>
        </form>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          disabled={!!plan.pending}
          onClick={() =>
            void plan.run({ kind: "practice", chapterId, ...(selection && { selection }) })
          }
        >
          {t(selection ? "study.select" : "study.make")}
        </Button>
        {!selection && <span className="text-xs text-ink2">{t("study.choose")}</span>}
      </div>
      <section className="grid min-w-0">
        <div className="flex flex-wrap justify-between gap-2">
          <h3 className="m-0 text-[13px] font-semibold">{t("study.queue")}</h3>
          <span className="text-xs text-ink2">
            {t.plural("study.due", cards.filter((patch) => patch.dueAt <= now).length)}
          </span>
        </div>
        {!cards.length && <p className="text-sm text-ink2">{t("study.empty")}</p>}
        <div className="divide-y divide-line">
          {cards.map((card) => (
            <Review
              key={card.id}
              card={card}
              plan={plan}
              now={now}
              jump={() => {
                jump(card.anchor.blockId);
              }}
            />
          ))}
        </div>
      </section>
    </div>
  );
}
