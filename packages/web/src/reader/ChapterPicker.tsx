import type { OutlineChapter } from "@margent/protocol";
import { ChevronDownIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button.js";
import { PreferenceSelect } from "../components/ui/preference-select.js";
import { useT } from "../i18n/i18n.js";

/** Positions follow the displayed outline. Only chapter identities survive a reorder. */
export function ChapterPicker({
  chapters,
  selected,
  change,
  initiallyOpen,
}: {
  chapters: readonly OutlineChapter[];
  selected: ReadonlySet<string>;
  change: (next: Set<string>) => void;
  initiallyOpen: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(initiallyOpen);
  const [query, setQuery] = useState("");
  const [review, setReview] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const reveal = useRef(true);
  useLayoutEffect(() => {
    const box = list.current;
    if (!box || !reveal.current) return;
    const checked = box.querySelector("input:checked")?.closest("label");
    if (checked)
      box.scrollTop += checked.getBoundingClientRect().top - box.getBoundingClientRect().top;
    reveal.current = false;
  });
  const options = chapters.map(({ id, title }, i) => ({
    value: id,
    label: title.trim() || t("reader.untitledChapter", { number: i + 1 }),
  }));
  const members = options.filter(({ value }) => selected.has(value));
  const first = members[0]?.value;
  const last = members.at(-1)?.value;
  const continuous =
    members.length < 2 ||
    options.findLastIndex((o) => o.value === last) -
      options.findIndex((o) => o.value === first) +
      1 ===
      members.length;
  const names = members.map((c) => c.label).join(" · ");
  const select = (items: readonly OutlineChapter[]) => {
    reveal.current = true;
    change(new Set(items.map((c) => c.id)));
    setQuery("");
    setReview(false);
  };
  const interval = (from: string, to: string, changed: string) => {
    const start = chapters.findIndex((c) => c.id === from);
    const end = chapters.findIndex((c) => c.id === to);
    if (start >= 0 && end >= 0)
      select(
        start <= end ? chapters.slice(start, end + 1) : chapters.filter((c) => c.id === changed),
      );
  };
  const groups = new Set(chapters.flatMap((c) => c.group ?? []));
  const search = query.trim().toLocaleLowerCase();
  const visible = review
    ? members
    : options.filter((o) => o.label.toLocaleLowerCase().includes(search));
  const checked = visible.filter((o) => selected.has(o.value)).length;
  const changeVisible = (include: boolean) => {
    const next = new Set(selected);
    for (const { value } of visible) {
      if (include) next.add(value);
      else next.delete(value);
    }
    change(next);
  };
  const clearButton = (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={!checked}
      onClick={() => {
        changeVisible(false);
        if (review) setReview(false);
      }}
    >
      {t(search ? "range.clearMatches" : "range.clear")}
    </Button>
  );
  return (
    <div className="chapter-picker min-w-0 rounded-xl border border-line">
      <button
        type="button"
        className="flex min-h-10 w-full min-w-0 cursor-pointer items-center gap-2 px-3 py-1.5 text-start"
        aria-expanded={open}
        onClick={() => {
          reveal.current = true;
          setOpen(!open);
        }}
      >
        <span className="shrink-0 font-medium" aria-live="polite">
          {members.length ? t.plural("range.selected", members.length) : t("range.empty")}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs text-ink2" title={names}>
          {names}
        </span>
        <ChevronDownIcon
          className={open ? "size-4 shrink-0 rotate-180" : "size-4 shrink-0"}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div className="grid min-w-0 grid-cols-1 gap-2 border-t border-line px-3 py-2">
          {groups.size > 0 && (
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              {Array.from(groups, (name) => (
                <Button
                  key={name}
                  type="button"
                  size="sm"
                  variant="inset"
                  aria-label={t("range.group", { name })}
                  className="max-w-full"
                  onClick={() => {
                    select(chapters.filter((c) => c.group === name));
                  }}
                >
                  <span className="truncate">{name}</span>
                </Button>
              ))}
            </div>
          )}
          <div className="grid min-w-0 grid-cols-2 gap-2">
            {(["from", "to"] as const).map((which) => (
              <div key={which} className="grid min-w-0 grid-cols-1 gap-1">
                <span className="text-xs text-ink2">{t(`range.${which}`)}</span>
                <PreferenceSelect
                  ariaLabel={t(`range.${which}`)}
                  fullWidth
                  value={which === "from" ? first : continuous ? last : undefined}
                  placeholder={continuous ? t("range.choose") : t("range.individual")}
                  options={options}
                  onValueChange={(id) => {
                    if (which === "from") interval(id, last ?? id, id);
                    else interval(first ?? id, id, id);
                  }}
                />
              </div>
            ))}
          </div>
          {chapters.length > 8 && (
            <div className="flex min-w-0 items-center gap-2">
              <input
                type="search"
                aria-label={t("range.filter")}
                placeholder={t("range.filter")}
                value={query}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.preventDefault();
                }}
                onChange={(e) => {
                  setReview(false);
                  setQuery(e.target.value);
                }}
                className="h-8 min-w-0 flex-1 rounded-lg border border-line-strong bg-paper px-2 text-sm"
              />
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!members.length && !review}
                aria-pressed={review}
                onClick={() => {
                  reveal.current = true;
                  setQuery("");
                  setReview(!review);
                }}
              >
                {t("range.review")}
              </Button>
              {review && clearButton}
            </div>
          )}
          {!review && (
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              {search && (
                <span role="status" className="flex-1 text-xs text-ink2">
                  {t("range.matches", { selected: checked, total: visible.length })}
                </span>
              )}
              <Button
                type="button"
                className="ml-auto"
                size="sm"
                variant="ghost"
                disabled={checked === visible.length}
                onClick={() => {
                  changeVisible(true);
                }}
              >
                {t(search ? "range.selectMatches" : "range.all")}
              </Button>
              {clearButton}
            </div>
          )}
          <div
            ref={list}
            role="group"
            aria-label={t("range.chapters")}
            className="chapter-checklist min-w-0 overflow-y-auto overscroll-contain"
          >
            {visible.map(({ value, label }) => (
              <label
                key={value}
                className="flex min-h-10 cursor-pointer items-start gap-2 rounded-md py-2 pr-1 hover:bg-ink/4"
              >
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 shrink-0 accent-accent"
                  checked={selected.has(value)}
                  onChange={(e) => {
                    const next = new Set(selected);
                    if (e.target.checked) next.add(value);
                    else next.delete(value);
                    change(next);
                  }}
                />
                <span className="min-w-0 leading-5 [overflow-wrap:anywhere]">{label}</span>
              </label>
            ))}
            {!visible.length && (
              <p className="m-0 py-2 text-ink2">
                {t(review ? "range.emptyReview" : "range.noMatches")}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
