import {
  activeLayout,
  applyLayout,
  arrangementTime,
  blockAnchor,
  blockText,
  chapterOrderAnchor,
  rangeOrder,
  snapshotOrders,
  type Chapter,
  type ChapterGroup,
  type LayoutPatch,
  type OrderTarget,
  type PatchOperation,
  type ReorderPatch,
  type SectionMove,
  type Transaction,
} from "@margent/document";
import type { OutlineChapter } from "@margent/protocol";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  FolderPlusIcon,
  FolderInputIcon,
  BookmarkPlusIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "../components/ui/button.js";
import { PreferenceSelect } from "../components/ui/preference-select.js";
import { useT } from "../i18n/i18n.js";
import { indexSections, placeSections, removePlacement, sectionAnchor } from "./reading-order.js";
import { OrderHandle } from "./OrderHandle.js";
import { DetailControl } from "./DetailControl.js";
import type { ReadingPlan } from "./useReadingPlan.js";

interface PlanOrderProps {
  plan: ReadingPlan;
  chapter: Chapter;
  sources: readonly Chapter[];
  chapters: readonly OutlineChapter[];
  readChapter: (id: string) => Promise<Chapter>;
  onNavigate: (id: string, blockId?: string) => void;
}

type Editor =
  { kind: "save" } | { kind: "group"; members: ReadonlySet<string>; prior?: ChapterGroup };

export function PlanOrder({
  chapter,
  sources,
  chapters,
  plan,
  readChapter,
  onNavigate,
}: PlanOrderProps) {
  const t = useT();
  const { session, originalChapterOf } = plan;
  const { layer } = session;
  const layout = activeLayout(layer);
  const layoutActive = layout && !plan.detached(layout.id) ? layout : undefined;
  const groups = layoutActive?.groups ?? [];
  const moves = layoutActive?.moves ?? [];
  const saved = layer.patches.filter((p): p is LayoutPatch => p.operation === "layout" && !!p.name);
  const [editor, setEditor] = useState<Editor>();
  const [name, setName] = useState("");
  const [transferring, setTransferring] = useState<string>();
  const [moving, setMoving] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = moving || !!plan.pending;
  const current = chapters.find((c) => c.id === chapter.id);
  const { sections, ids, peers, originals, fixed } = useMemo(
    () => indexSections(chapter, sources, current, layoutActive?.moves ?? []),
    [chapter, sources, current, layoutActive],
  );
  const entries = chapters.map((entry, index) => ({
    id: entry.id,
    label:
      entry.title ||
      (entry.imageStart
        ? t("reading.illustration")
        : t("reader.untitledChapter", { number: index + 1 })),
    movable: !!entry.imageStart || entry.characters > 0,
    chapter: entry,
  }));
  const chapterIds = entries.filter((e) => e.movable).map((e) => e.id);
  const orderChanged =
    !!layout || layer.patches.some((p) => p.enabled && p.operation === "reorder");
  const keyOf = (id: string) => originalChapterOf.get(id);
  const nameTaken =
    !!editor &&
    (editor.kind === "save"
      ? saved.some((p) => p.name === name.trim())
      : groups.some((g) => g !== editor.prior && g.name === name.trim()));
  const start = (next: Editor) => {
    setEditor(next);
    setName(next.kind === "group" ? (next.prior?.name ?? "") : "");
    setTransferring(undefined);
    setFailed(false);
  };
  async function change(build: () => Promise<Transaction> | Transaction) {
    if (busy) return;
    setMoving(true);
    setFailed(false);
    try {
      const transaction = await build();
      const ok = !transaction.operations.length || (await session.change(transaction));
      if (!ok) {
        setFailed(true);
        return;
      }
      setEditor(undefined);
      setTransferring(undefined);
    } catch (error) {
      console.warn("Could not update the reading order", error);
      setFailed(true);
    } finally {
      setMoving(false);
    }
  }
  const anchorOf = async (id: string): Promise<OrderTarget> => {
    const anchor = chapterOrderAnchor(await readChapter(id));
    if (!anchor) throw new Error("The destination chapter has no anchor.");
    return anchor;
  };
  const header = () => ({
    kind: "arrangement" as const,
    author: "reader" as const,
    id: crypto.randomUUID(),
    trigger: { kind: "readerAction" as const },
    pinned: false,
    enabled: true,
    createdAt: arrangementTime(layer, Date.now()),
  });
  const modifyLayout = async (
    next: { moves?: readonly SectionMove[]; groups?: readonly ChapterGroup[] },
    savedName?: string,
  ): Promise<PatchOperation[]> => {
    const first = chapterIds[0];
    if (!first) throw new Error("No chapter to arrange.");
    const sequences = savedName ? snapshotOrders(layer) : (layoutActive?.orders ?? []);
    const nextGroups = next.groups ?? groups;
    const nextMoves = next.moves ?? moves;
    const patch: LayoutPatch = {
      ...header(),
      operation: "layout",
      anchor:
        nextMoves[0]?.section ??
        nextGroups[0]?.chapters[0] ??
        sequences[0]?.anchor ??
        (await anchorOf(first)),
      groups: nextGroups,
      moves: nextMoves,
      orders: sequences,
      ...(savedName && { name: savedName, enabled: false }),
    };
    if (savedName) return [{ type: "add", patch }];
    if (layoutActive && !layoutActive.name) {
      if (!nextGroups.length && !nextMoves.length && !sequences.length)
        return [{ type: "remove", patchId: layoutActive.id, expected: layoutActive }];
      return [
        { type: "replace", patch: { ...patch, id: layoutActive.id }, expected: layoutActive },
      ];
    }
    const operations: PatchOperation[] = layout
      ? [{ type: "setEnabled", patchId: layout.id, enabled: false }]
      : [];
    return [...operations, { type: "add", patch }];
  };
  const sequence = async (
    kind: ReorderPatch["scope"],
    order: readonly string[],
  ): Promise<PatchOperation> => {
    const targets: OrderTarget[] = [];
    for (const key of order) {
      if (kind === "chapter") targets.push(await anchorOf(key));
      else targets.push(sectionAnchor(sections, key));
    }
    const [anchor, ...following] = targets;
    if (!anchor || !following.length) throw new Error("No move to apply.");
    return {
      type: "add",
      patch: { ...header(), operation: "reorder", scope: kind, anchor, following },
    };
  };
  const move = (kind: ReorderPatch["scope"], list: readonly string[], from: string, to: string) => {
    const order = rangeOrder(list, from, to);
    if (order.length < 2) return;
    void change(async () => {
      const placement = kind === "section" && placeSections(moves, sections, list, order);
      if (!placement) return { operations: [await sequence(kind, order)] };
      const operations = await modifyLayout({ moves: placement.moves });
      if (placement.order.length > 1) operations.push(await sequence(kind, placement.order));
      return { operations };
    });
  };
  const transfer = (sectionId: string, id: string) =>
    void change(async () => {
      const section = sectionAnchor(sections, sectionId);
      const next = removePlacement(moves, sections, sectionId);
      if (id !== keyOf(sectionId)) next.push({ section, destination: await anchorOf(id) });
      return { operations: await modifyLayout({ moves: next }) };
    });
  const save = () =>
    void change(async () => {
      if (!editor || !name.trim() || nameTaken) throw new Error("Missing or duplicate order name.");
      if (editor.kind === "save") return { operations: await modifyLayout({}, name.trim()) };
      const members = chapterIds.filter((id) => editor.members.has(id));
      const first = members[0];
      if (!first) throw new Error("Choose chapters to group.");
      const next = groups
        .filter((g) => g !== editor.prior)
        .flatMap((group) => {
          const left = group.chapters.filter((a) => !editor.members.has(keyOf(a.blockId) ?? ""));
          return left.length ? [{ ...group, chapters: left }] : [];
        });
      const targets: OrderTarget[] = [];
      for (const id of members) targets.push(await anchorOf(id));
      next.push({ name: name.trim(), chapters: targets });
      const operations = await modifyLayout({ groups: next });
      const span = chapterIds.slice(
        chapterIds.indexOf(first),
        chapterIds.indexOf(members.at(-1) ?? first) + 1,
      );
      if (span.length > members.length)
        operations.push(
          await sequence("chapter", [...members, ...span.filter((id) => !editor.members.has(id))]),
        );
      return { operations };
    });
  const handle = (
    title: string,
    kind: ReorderPatch["scope"],
    id: string,
    list: readonly string[],
  ) =>
    list.length > 1 ? (
      <OrderHandle
        disabled={busy}
        title={title}
        move={(to) => {
          move(kind, list, id, to);
        }}
      />
    ) : null;
  const arrows = (
    title: string,
    kind: ReorderPatch["scope"],
    id: string,
    list: readonly string[],
  ) => {
    const i = list.indexOf(id);
    return (
      <>
        {([-1, 1] as const).map((offset) => {
          const to = list[i + offset];
          return (
            <Button
              key={offset}
              type="button"
              variant="ghost"
              size="icon"
              disabled={!to || busy}
              aria-label={t(offset < 0 ? "reading.moveUp" : "reading.moveDown", { title })}
              onClick={() => {
                if (to) move(kind, list, id, to);
              }}
            >
              {offset < 0 ? (
                <ArrowUpIcon aria-hidden="true" />
              ) : (
                <ArrowDownIcon aria-hidden="true" />
              )}
            </Button>
          );
        })}
      </>
    );
  };
  return (
    <>
      {failed && (
        <p role="alert" className="m-0 text-warn">
          {t("plan.moveError")}
        </p>
      )}
      {(ids.length > 1 || chapters.length > 1 || orderChanged || saved.length > 0) && (
        <div className="grid min-w-0 grid-cols-1 gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !chapterIds.length}
              onClick={() => {
                start({ kind: "save" });
              }}
            >
              <BookmarkPlusIcon />
              {t("plan.saveOrder")}
            </Button>
            {chapterIds.length > 1 && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  start({ kind: "group", members: new Set([chapter.id]) });
                }}
              >
                <FolderPlusIcon />
                {t("plan.newGroup")}
              </Button>
            )}
            {orderChanged && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void change(() => applyLayout(layer))}
              >
                {t("reading.restore")}
              </Button>
            )}
          </div>
          {saved.length > 0 && (
            <div className="grid min-w-0 gap-1">
              <span className="text-xs text-ink3">{t("plan.saved")}</span>
              {saved.map((p) => (
                <div className="flex min-w-0 items-center gap-2" key={p.id}>
                  <button
                    type="button"
                    className="flex-1 cursor-pointer text-left text-accent [overflow-wrap:anywhere]"
                    aria-label={t("plan.applyOrder", { name: p.name ?? "" })}
                    disabled={busy || plan.detached(p.id)}
                    onClick={() => void change(() => applyLayout(layer, p))}
                  >
                    {p.name}
                    {plan.detached(p.id) && (
                      <span className="text-xs text-warn">{t("plan.savedMissing")}</span>
                    )}
                  </button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t("plan.deleteOrder", { name: p.name ?? "" })}
                    disabled={busy}
                    onClick={() =>
                      void change(() => ({
                        operations: [{ type: "remove", patchId: p.id, expected: p }],
                      }))
                    }
                  >
                    <Trash2Icon />
                  </Button>
                </div>
              ))}
            </div>
          )}
          {editor && (
            <form
              className="grid min-w-0 grid-cols-1 gap-2 border-y border-line py-3"
              onSubmit={(event) => {
                event.preventDefault();
                save();
              }}
            >
              <label className="grid min-w-0 gap-1 text-xs font-semibold">
                {t(editor.kind === "save" ? "plan.orderName" : "plan.groupName")}
                <input
                  value={name}
                  autoFocus
                  maxLength={200}
                  onChange={(e) => {
                    setName(e.target.value);
                  }}
                  className="rounded-lg border border-line-strong bg-paper px-2 py-1.5 text-base font-normal text-ink"
                />
              </label>
              {nameTaken && (
                <span role="alert" className="text-warn">
                  {t("plan.nameUsed")}
                </span>
              )}
              {editor.kind === "group" && (
                <>
                  <p className="m-0 text-xs text-ink2">{t("plan.members")}</p>
                  <div className="max-h-48 overflow-y-auto overscroll-contain">
                    {entries
                      .filter((e) => e.movable)
                      .map(({ id, label }) => (
                        <label
                          className="flex min-h-8 min-w-0 items-center gap-2 [overflow-wrap:anywhere]"
                          key={id}
                        >
                          <input
                            type="checkbox"
                            checked={editor.members.has(id)}
                            onChange={(e) => {
                              const members = new Set(editor.members);
                              if (e.target.checked) members.add(id);
                              else members.delete(id);
                              setEditor({ ...editor, members });
                            }}
                          />
                          {label}
                        </label>
                      ))}
                  </div>
                </>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="submit"
                  variant="prominent"
                  size="sm"
                  disabled={
                    busy ||
                    !name.trim() ||
                    nameTaken ||
                    (editor.kind === "group" && !editor.members.size)
                  }
                >
                  {t("plan.save")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setEditor(undefined);
                  }}
                >
                  {t("plan.cancel")}
                </Button>
                {editor.kind === "group" && editor.prior && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    className="ml-auto"
                    onClick={() =>
                      void change(async () => ({
                        operations: await modifyLayout({
                          groups: groups.filter((group) => group !== editor.prior),
                        }),
                      }))
                    }
                  >
                    {t("plan.ungroup")}
                  </Button>
                )}
              </div>
            </form>
          )}
        </div>
      )}

      {ids.length > 0 && (
        <section className="grid min-w-0 grid-cols-1 gap-1">
          <h3 className="m-0 text-[13px] font-semibold">{t("reading.headingOrder")}</h3>
          {ids.length > 1 && <p className="m-0 text-xs text-ink3">{t("reading.orderNote")}</p>}
          <div className="grid min-w-0 grid-cols-1 divide-y divide-line">
            {ids.map((id) => {
              const node = sections.get(id);
              if (!node || !blockAnchor(node.heading)) return null;
              const label = blockText(node.heading);
              const siblings = peers.get(id) ?? [];
              const origin = originals.get(id);
              const original = origin?.id !== chapter.id ? origin : undefined;
              const canMove = chapterIds.length > 1 && !fixed.has(id);
              return (
                <div
                  key={id}
                  data-order-id={id}
                  data-peers={"section:" + String(siblings[0])}
                  className="plan-section"
                >
                  <div className="flex min-w-0 items-center">
                    {handle(label, "section", id, siblings)}
                    <button
                      type="button"
                      className="plan-jump"
                      style={{ paddingInlineStart: Math.min(3, node.heading.level - 1) * 8 }}
                      title={label}
                      onClick={() => {
                        onNavigate(chapter.id, id);
                      }}
                    >
                      <span className="line-clamp-2 [overflow-wrap:anywhere]">{label}</span>
                      <ChevronRightIcon
                        className="size-3.5 shrink-0 text-ink3"
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                  <DetailControl plan={plan} target={{ scope: "section", blockId: id }} />
                  <div className="plan-row-actions flex items-center">
                    {canMove && (
                      <Button
                        size="icon"
                        variant="ghost"
                        disabled={busy}
                        aria-expanded={transferring === id}
                        title={t("plan.moveTo")}
                        aria-label={t("plan.transfer", { title: label })}
                        onClick={() => {
                          setTransferring(transferring === id ? undefined : id);
                        }}
                      >
                        <FolderInputIcon />
                      </Button>
                    )}
                    {siblings.length > 1 && arrows(label, "section", id, siblings)}
                  </div>
                  {original && (
                    <span className="col-span-full text-xs text-ink3 [overflow-wrap:anywhere]">
                      {t("plan.origin", { title: original.title })}
                    </span>
                  )}
                  {transferring === id && (
                    <div className="col-span-full flex min-w-0 items-center gap-2 pb-2">
                      <PreferenceSelect
                        fullWidth
                        disabled={busy}
                        value={undefined}
                        ariaLabel={t("plan.moveTo")}
                        placeholder={t("plan.moveTo")}
                        onValueChange={(next) => {
                          transfer(id, next);
                        }}
                        options={entries
                          .filter((e) => e.movable && e.id !== chapter.id)
                          .map((e) => ({
                            value: e.id,
                            label:
                              e.id === original?.id
                                ? t("plan.return", { title: e.label })
                                : e.label,
                          }))}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
      {entries.length > 1 && (
        <section className="grid min-w-0 grid-cols-1 gap-1">
          <h3 className="m-0 text-[13px] font-semibold">{t("reading.chapterOrder")}</h3>
          {entries.map(({ id, chapter: entry, label, movable }, i) => {
            const level = entry.firstTextBlockId
              ? plan.currentLevel({ scope: "chapter", blockId: entry.firstTextBlockId })
              : "original";
            const group =
              entry.group && entries[i - 1]?.chapter.group !== entry.group
                ? groups.find((g) => g.name === entry.group)
                : undefined;
            return (
              <div className="min-w-0" key={id}>
                {group && (
                  <div className="mt-2 flex min-w-0 items-center justify-between gap-2 border-t border-line pt-2">
                    <strong className="text-ink2 [overflow-wrap:anywhere]">{group.name}</strong>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={t("plan.editGroup", { name: group.name })}
                      onClick={() => {
                        start({
                          kind: "group",
                          prior: group,
                          members: new Set(group.chapters.flatMap((a) => keyOf(a.blockId) ?? [])),
                        });
                      }}
                    >
                      <PencilIcon />
                    </Button>
                  </div>
                )}
                <div
                  data-order-id={movable ? id : undefined}
                  data-peers="chapter"
                  className="flex min-w-0 items-center gap-1"
                >
                  {movable && handle(label, "chapter", id, chapterIds)}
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
                  {movable && (
                    <div className="plan-row-actions flex shrink-0">
                      {arrows(label, "chapter", id, chapterIds)}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}
