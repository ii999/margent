import type { DetailTarget, IndexedBlock } from "@margent/document";
import { ListCollapseIcon, CheckIcon } from "lucide-react";
import { useEffect, useState, type RefObject } from "react";
import { Button } from "../components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.js";
import { useT } from "../i18n/i18n.js";
import { levels } from "./DetailControl.js";
import type { ReadingPlan } from "./useReadingPlan.js";

export interface PassageControl {
  readonly plan: ReadingPlan;
  readonly target: DetailTarget;
}

export function DetailOptions({ control: { plan, target } }: { control: PassageControl }) {
  const t = useT();
  const value = plan.currentLevel(target);
  return (
    <>
      <DropdownMenuLabel>{t(`reading.${target.scope}`)}</DropdownMenuLabel>
      {levels.map((level) => (
        <DropdownMenuItem
          key={level}
          disabled={!!plan.pending}
          onSelect={() => {
            plan.choose(target, level);
          }}
        >
          <span className="flex-1">{t(`reading.${level}`)}</span>
          {level === value && <CheckIcon aria-hidden="true" />}
        </DropdownMenuItem>
      ))}
      {value && value !== "original" && (
        <DropdownMenuItem
          disabled={!!plan.pending}
          onSelect={() => void plan.run({ kind: "detail", ...target, level: value })}
        >
          {t("plan.regenerate", { level: t(`reading.${value}`) })}
        </DropdownMenuItem>
      )}
    </>
  );
}

export function DetailMenu({
  control,
  open,
  onOpenChange,
}: {
  control: PassageControl;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const t = useT();
  const label = t("reading.target", { scope: t(`reading.${control.target.scope}`) });
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          title={label}
          aria-label={label}
          className="size-8 text-ink2"
        >
          <ListCollapseIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-40" aria-label={label}>
        <DetailOptions control={control} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface AtPassage {
  target: DetailTarget;
  top: number;
  left: number;
}

/** One control for the visible gutter, outside the measured text and browser selection. */
export function DetailGutter({
  host,
  index,
  plan,
}: {
  host: RefObject<HTMLElement | null>;
  index: ReadonlyMap<string, IndexedBlock>;
  plan: ReadingPlan;
}) {
  const { headings } = plan;
  const [at, setAt] = useState<AtPassage>();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const container = host.current;
    if (!container || open) return;
    const clear = () => {
      setAt(undefined);
    };
    const show = (event: PointerEvent) => {
      if (event.buttons || event.pointerType === "touch") return;
      if (!(event.target instanceof Element) || event.target.closest(".detail-gutter")) return;
      const element = event.target.closest<HTMLElement>("[data-leaf]");
      const id = element?.dataset["block"];
      const block = id && index.get(id)?.block;
      if (
        !element ||
        !id ||
        !block ||
        !container.contains(element) ||
        (block.type !== "paragraph" && !headings.has(id))
      ) {
        if (element || !container.contains(event.target)) clear();
        return;
      }
      const rect = element.getBoundingClientRect();
      if (rect.left < 34) {
        clear();
        return;
      }
      const top = Math.max(4, rect.top);
      if (top > window.innerHeight - 34) {
        clear();
        return;
      }
      const scope = block.type === "heading" ? "section" : "paragraph";
      setAt((previous) =>
        previous?.target.blockId === id && previous.top === top
          ? previous
          : { target: { scope, blockId: id }, left: rect.left - 34, top },
      );
    };
    let press: PointerEvent | undefined;
    const start = (event: PointerEvent) => {
      press =
        event.pointerType === "touch" &&
        event.isPrimary &&
        event.target instanceof Element &&
        container.contains(event.target) &&
        !event.target.closest("button,a,input,[role=button],.inserted-block")
          ? event
          : undefined;
    };
    const tap = (event: PointerEvent) => {
      const touch = press;
      press = undefined;
      if (
        event.pointerId !== touch?.pointerId ||
        event.timeStamp - touch.timeStamp > 320 ||
        Math.hypot(event.clientX - touch.clientX, event.clientY - touch.clientY) > 7
      )
        return;
      // Chromium can retarget a margin tap to nearby text. Use the actual pointer coordinates.
      if (document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-leaf]")) return;
      for (const dx of [28, -28, 44, -44]) {
        const leaf = document
          .elementFromPoint(event.clientX + dx, event.clientY)
          ?.closest<HTMLElement>("[data-leaf]");
        const id = leaf?.dataset["block"];
        const block = id && index.get(id)?.block;
        if (
          !leaf ||
          !id ||
          !block ||
          !container.contains(leaf) ||
          (block.type !== "paragraph" && !headings.has(id))
        )
          continue;
        const hit = Array.from(leaf.getClientRects()).some(
          (box) =>
            event.clientY >= box.top &&
            event.clientY <= box.bottom &&
            (dx > 0
              ? event.clientX < box.left && box.left - event.clientX <= dx
              : event.clientX > box.right && event.clientX - box.right <= -dx),
        );
        if (!hit) continue;
        setAt({
          top: Math.max(4, event.clientY - 16),
          left: Math.max(4, Math.min(window.innerWidth - 36, event.clientX - 16)),
          target: { scope: block.type === "heading" ? "section" : "paragraph", blockId: id },
        });
        setOpen(true);
        return;
      }
    };
    window.addEventListener("pointerdown", start);
    window.addEventListener("pointerup", tap);
    window.addEventListener("pointermove", show);
    window.addEventListener("scroll", clear, true);
    window.addEventListener("resize", clear);
    return () => {
      window.removeEventListener("pointerdown", start);
      window.removeEventListener("pointerup", tap);
      window.removeEventListener("pointermove", show);
      window.removeEventListener("scroll", clear, true);
      window.removeEventListener("resize", clear);
    };
  }, [host, index, open, headings]);
  if (!at) return null;
  return (
    <div className="detail-gutter fixed z-20" style={{ left: at.left, top: at.top }}>
      <DetailMenu
        control={{ target: at.target, plan }}
        open={open}
        onOpenChange={(value) => {
          setOpen(value);
          if (!value) setAt(undefined);
        }}
      />
    </div>
  );
}
