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
  const names = members.map((c) => c.label).join(" · ");
  const select = (items: readonly OutlineChapter[]) => {
    reveal.current = true;
    change(new Set(items.map((c) => c.id)));
    setQuery("");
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
  const visible = options.filter((o) => o.label.toLocaleLowerCase().includes(search));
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
                  value={which === "from" ? first : last}
                  options={options}
                  onValueChange={(id) => {
                    if (which === "from") interval(id, last ?? id, id);
                    else interval(first ?? id, id, id);
                  }}
                />
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {chapters.length > 8 && (
              <input
                type="search"
                aria-label={t("range.filter")}
                placeholder={t("range.filter")}
                value={query}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.preventDefault();
                }}
                onChange={(e) => {
                  setQuery(e.target.value);
                }}
                className="h-8 min-w-0 flex-[1_1_6rem] rounded-lg border border-line-strong bg-paper px-2 text-sm"
              />
            )}
            <Button
              type="button"
              className="ml-auto"
              size="sm"
              variant="ghost"
              onClick={() => {
                select(chapters);
              }}
            >
              {t("range.all")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={!members.length}
              onClick={() => {
                change(new Set());
              }}
            >
              {t("range.clear")}
            </Button>
          </div>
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
            {!visible.length && <p className="m-0 py-2 text-ink2">{t("range.noMatches")}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
