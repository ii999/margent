import type { DiagramView } from "@margent/document";
import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ViewHeader } from "./Controls.js";
import { useControls, type ViewProps } from "./session.js";
import "./diagram.css";

/** Breadth-first ranks keep branches together. Cycles start a new walk at their first unseen node. */
function layers(view: DiagramView) {
  const outgoing = new Map(view.nodes.map(({ id }) => [id, new Set<string>()]));
  const incoming = new Set<string>();
  for (const { from, to } of view.edges) {
    outgoing.get(from)?.add(to);
    incoming.add(to);
  }
  const nodes = new Map(view.nodes.map((node, index) => [node.id, index]));
  const rows: number[][] = [];
  const visited = new Set<string>();
  const visit = (level: string[]) => {
    while (level.length) {
      const row: number[] = [];
      const next = new Set<string>();
      for (const id of level) {
        const index = nodes.get(id);
        if (index === undefined || visited.has(id)) continue;
        row.push(index);
        visited.add(id);
        for (const neighbor of outgoing.get(id) ?? [])
          if (!visited.has(neighbor)) next.add(neighbor);
      }
      if (row.length) rows.push(row);
      level = [...next];
    }
  };
  visit(view.nodes.filter(({ id }) => !incoming.has(id)).map(({ id }) => id));
  for (const { id } of view.nodes) if (!visited.has(id)) visit([id]);
  return rows;
}

function connectors(host: HTMLElement, view: DiagramView) {
  const boxes = new Map(
    Array.from(host.querySelectorAll<HTMLElement>("[data-node]"), (button) => [
      button.dataset["node"],
      {
        left: button.offsetLeft,
        top: button.offsetTop,
        width: button.offsetWidth,
        height: button.offsetHeight,
      },
    ]),
  );
  return view.edges.map(({ from, to }, i) => {
    const a = boxes.get(from);
    const b = boxes.get(to);
    if (!a || !b) return "";
    const x = a.left + a.width / 2;
    const y = a.top + a.height;
    const u = b.left + b.width / 2;
    const v = b.top;
    const gap = v - y;
    if (gap > 0 && gap < 55)
      return String.raw`M${x} ${y} C${x} ${y + gap / 2} ${u} ${v - gap / 2} ${u} ${v - 4}`;
    if (a.top === b.top && from !== to) {
      const bend = Math.min(a.top, b.top) - 16;
      return String.raw`M${x} ${a.top} C${x} ${bend} ${u} ${bend} ${u} ${b.top - 4}`;
    }
    const left = x + u < host.clientWidth;
    const track = left ? 5 + (i % 3) * 4 : host.clientWidth - 5 - (i % 3) * 4;
    const start = left ? a.left : a.left + a.width;
    const end = left ? b.left - 4 : b.left + b.width + 4;
    const ay = a.top + a.height * 0.66;
    const by = b.top + b.height * 0.33;
    return String.raw`M${start} ${ay} H${track} V${by} H${end}`;
  });
}

export function Diagram(props: ViewProps<DiagramView>) {
  const {
    view,
    links,
    session: { t },
  } = props;
  const host = useRef<HTMLDivElement>(null);
  const [state, update] = useControls(props);
  const [paths, setPaths] = useState<string[]>([]);
  const rows = useMemo(() => layers(view), [view]);
  const marker = "arrow-" + useId().replace(/[^a-z0-9-]/giu, "");
  const selected = view.nodes[state.panel ?? 0] ?? view.nodes[0];
  const related = view.edges.filter(({ from, to }) => from === selected?.id || to === selected?.id);
  const indexes = useMemo(() => new Map(view.nodes.map((node, i) => [node.id, i])), [view]);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const refresh = () => {
      setPaths(connectors(element, view));
    };
    const observer = new ResizeObserver(refresh);
    observer.observe(element);
    for (const node of element.querySelectorAll("[data-node]")) observer.observe(node);
    refresh();
    return () => {
      observer.disconnect();
    };
  }, [view]);
  if (!selected) return null;
  return (
    <>
      <ViewHeader title={view.title} />
      <div ref={host} className="diagram-map">
        <svg aria-hidden="true" className="diagram-lines" width="100%" height="100%">
          <defs>
            <marker
              id={marker}
              viewBox="0 0 8 8"
              markerWidth="7"
              markerHeight="7"
              refX="6"
              refY="4"
              orient="auto-start-reverse"
            >
              <path
                d="M1 1L7 4L1 7"
                fill="none"
                stroke="context-stroke"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
            </marker>
          </defs>
          {paths.map((path, i) => (
            <path
              key={i}
              d={path}
              fill="none"
              markerEnd={`url(#${marker})`}
              className={
                view.edges[i]?.from === selected.id || view.edges[i]?.to === selected.id
                  ? "connected"
                  : undefined
              }
            />
          ))}
        </svg>
        {rows.map((row, i) => (
          <div key={i} className="diagram-row">
            {row.map((index) => {
              const node = view.nodes[index];
              if (!node) return null;
              return (
                <button
                  type="button"
                  key={node.id}
                  data-node={node.id}
                  aria-pressed={selected.id === node.id}
                  onClick={() => {
                    update({ panel: index });
                  }}
                >
                  {node.label}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <div className="diagram-inspect" aria-live="polite">
        <strong>{selected.label}</strong>
        {selected.note && <span>{selected.note}</span>}
        {selected.source &&
          (links ? (
            <a
              className="view-source"
              data-location=""
              data-target={selected.source.blockId}
              href={`#${selected.source.blockId}`}
              data-quote={selected.source.text}
              data-offset={selected.source.offset}
            >
              {t("study.source")}
            </a>
          ) : (
            <span className="view-quote">{selected.source.text}</span>
          ))}
        {related.map(({ from, to, label }, index) => {
          const out = selected.id === from;
          const target = indexes.get(out ? to : from);
          if (target === undefined) return null;
          const Arrow = out ? ArrowRightIcon : ArrowLeftIcon;
          return (
            <button
              type="button"
              key={index}
              onClick={() => {
                update({ panel: target });
              }}
            >
              <Arrow size={15} aria-hidden="true" />
              <span className="sr-only">{t(out ? "view.to" : "view.from")}</span>
              {label && <span>{label}</span>}
              <strong>{view.nodes[target]?.label}</strong>
            </button>
          );
        })}
      </div>
    </>
  );
}
