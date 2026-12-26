import { GripVerticalIcon } from "lucide-react";
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { Button } from "../components/ui/button.js";
import { useT } from "../i18n/i18n.js";

/** The handle owns touch tracking. The rest of the row remains available for ordinary scrolling. */
export function OrderHandle({
  title,
  disabled,
  move,
}: {
  title: string;
  disabled: boolean;
  move: (destination: string) => void;
}) {
  const t = useT();
  const cleanup = useRef<() => void>(undefined);
  useEffect(() => () => cleanup.current?.(), []);
  function begin(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || cleanup.current) return;
    const handle = event.currentTarget;
    const row = handle.closest<HTMLElement>("[data-order-id]");
    const panel = handle.closest<HTMLElement>(".reading-plan");
    if (!row || !panel) return;
    const peers = [...panel.querySelectorAll<HTMLElement>("[data-order-id]")].filter(
      (node) => node.dataset["peers"] === row.dataset["peers"],
    );
    if (peers.length < 2) return;
    let scroll: HTMLElement | null = panel;
    while (scroll && !/(auto|scroll)/u.test(getComputedStyle(scroll).overflowY))
      scroll = scroll.parentElement;
    const viewport = scroll;
    const pointer = event.pointerId;
    const start = event.clientY;
    const scrollTop = viewport?.scrollTop ?? 0;
    const initial = row.getBoundingClientRect();
    let y = start,
      frame = 0;
    let target: HTMLElement | undefined;
    const update = () => {
      const delta = y - start + (viewport?.scrollTop ?? 0) - scrollTop;
      row.style.transform = `translateY(${String(delta)}px)`;
      const middle = initial.top + initial.height / 2 + y - start;
      const hit = peers.find((node) => {
        if (node === row) return false;
        const rect = node.getBoundingClientRect();
        return middle >= rect.top - 2 && middle <= rect.bottom + 2;
      });
      if (hit === target) return;
      target?.removeAttribute("data-drop");
      target = hit;
      if (target)
        target.dataset["drop"] = peers.indexOf(target) > peers.indexOf(row) ? "after" : "before";
    };
    const frameStep = () => {
      frame = 0;
      if (!viewport) return;
      const bounds = viewport.getBoundingClientRect();
      const distance =
        y < bounds.top + 38
          ? y - bounds.top - 38
          : y > bounds.bottom - 38
            ? y - bounds.bottom + 38
            : 0;
      if (!distance) return;
      const before = viewport.scrollTop;
      viewport.scrollTop += Math.sign(distance) * Math.min(18, Math.ceil(Math.abs(distance) / 4));
      if (viewport.scrollTop === before) return;
      update();
      frame = requestAnimationFrame(frameStep);
    };
    const track = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      y = e.clientY;
      update();
      if (!frame) frame = requestAnimationFrame(frameStep);
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      const apply = e.type === "pointerup";
      if (apply) {
        y = e.clientY;
        update();
      }
      const id = target?.dataset["orderId"];
      release();
      if (apply && id) move(id);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        release();
      }
    };
    const release = () => {
      cleanup.current = undefined;
      cancelAnimationFrame(frame);
      row.style.transform = "";
      row.removeAttribute("data-dragging");
      target?.removeAttribute("data-drop");
      handle.removeEventListener("pointermove", track);
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const)
        handle.removeEventListener(type, end);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", release);
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
    };
    handle.setPointerCapture(pointer);
    cleanup.current = release;
    row.dataset["dragging"] = "";
    handle.addEventListener("pointermove", track);
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const)
      handle.addEventListener(type, end);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("blur", release);
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="plan-handle"
      aria-label={t("plan.drag", { title })}
      title={t("plan.dragHint")}
      disabled={disabled}
      onPointerDown={begin}
      onKeyDown={(e) => {
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
        const row = e.currentTarget.closest<HTMLElement>("[data-order-id]");
        const panel = e.currentTarget.closest(".reading-plan");
        if (!row || !panel) return;
        const rows = [...panel.querySelectorAll<HTMLElement>("[data-order-id]")].filter(
          (x) => x.dataset["peers"] === row.dataset["peers"],
        );
        const next =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? rows.length - 1
              : rows.indexOf(row) + (e.key === "ArrowUp" ? -1 : 1);
        const destination = rows[next]?.dataset["orderId"];
        e.preventDefault();
        e.stopPropagation();
        if (destination && destination !== row.dataset["orderId"]) move(destination);
      }}
    >
      <GripVerticalIcon aria-hidden="true" />
    </Button>
  );
}
