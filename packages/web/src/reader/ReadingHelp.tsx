import {
  assistanceLevel,
  type BudgetSettings,
  type Suggestion,
  type SuggestionIntent,
} from "@margent/protocol";
import type { Anchor, IndexedBlock } from "@margent/document";
import { LightbulbIcon, XIcon } from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { call } from "../api.js";
import { Button } from "../components/ui/button.js";
import type { Connection } from "../connection.js";
import { useT } from "../i18n/i18n.js";
import type { LayerSession } from "../layer-session.js";
import { paragraphs } from "./PatchControls.js";
import { runReadingTask } from "./reading-task.js";

type Cause = SuggestionIntent["reason"];

function visibleBox(element: HTMLElement): DOMRect | undefined {
  return Array.from(element.getClientRects()).find(
    (box) =>
      box.width > 0 &&
      box.height > 0 &&
      box.right > 0 &&
      box.left < window.innerWidth &&
      box.bottom >= 0 &&
      box.top < window.innerHeight,
  );
}

interface HelpProps {
  sourceId: string;
  versionId: string;
  index: ReadonlyMap<string, IndexedBlock>;
  session: LayerSession;
  connection: Connection;
  host: RefObject<HTMLElement | null>;
  first: string | undefined;
  selection: Anchor | undefined;
  last: () => string | undefined;
  paused: boolean;
  explain: (offer: Suggestion) => void;
}

/** Interest signals are scoped to a single open book. Only a settled, visible passage can trigger a call. */
export function ReadingHelp({
  sourceId,
  versionId,
  index,
  session,
  connection,
  host,
  first,
  selection,
  last,
  paused,
  explain,
}: HelpProps) {
  const t = useT();
  const [budget, setBudget] = useState<BudgetSettings>();
  const [revision, setRevision] = useState(0);
  const [offer, setOffer] = useState<Suggestion>();
  const [failed, setFailed] = useState<"disable" | "request">();
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ top: number; left: number }>();
  const visits = useRef(new Map<string, number>());
  const lastVisit = useRef({ id: "", time: -Infinity, rapid: 0 });
  const considered = useRef(new Set<string>());
  const lastCall = useRef(-Infinity);
  const current = useRef({ index, last });
  current.current = { index, last };
  const level = budget && assistanceLevel(budget);

  useEffect(
    () =>
      connection.onMessage((event) => {
        if (event.type === "settingsChanged" || event.type === "hello")
          setRevision((value) => value + 1);
      }),
    [connection],
  );

  useEffect(() => {
    const controller = new AbortController();
    setBudget(undefined);
    setOffer(undefined);
    setOpen(false);
    setFailed(undefined);
    void call("settings", {}, null, controller.signal)
      .then((settings) => {
        if (!controller.signal.aborted && settings) setBudget(settings.budget);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          console.warn("Could not load the reading assistance settings.", error);
      });
    return () => {
      controller.abort();
    };
  }, [revision]);

  useEffect(() => {
    if (!level || level === "off" || failed || paused || !first) return;
    const seen = lastVisit.current;
    const now = Date.now();
    if (seen.id !== first) {
      lastVisit.current = {
        id: first,
        time: now,
        rapid: now - seen.time < 1600 ? seen.rapid + 1 : 0,
      };
      const count = visits.current.get(first) ?? 0;
      visits.current.set(first, count + 1);
    }
    if (selection?.transformId) return;
    const blockId = selection?.blockId ?? first;
    const reason: Cause = selection
      ? "selection"
      : (visits.current.get(first) ?? 0) > 1
        ? "reread"
        : lastVisit.current.rapid >= 3
          ? "skipping"
          : "pause";
    const delay = { selection: 8000, reread: 10000, skipping: 6500, pause: 60000 }[reason];
    let timer: number | undefined;
    let request: AbortController | undefined;
    const cancel = () => {
      window.clearTimeout(timer);
      request?.abort();
    };
    const assess = async () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      const root = host.current;
      const lastId = current.current.last() ?? first;
      const end = current.current.index.get(lastId);
      if (!root || !end) return;
      const leaf = root.querySelector<HTMLElement>(`.doc [data-block="${CSS.escape(blockId)}"]`);
      if (selection && !leaf?.matches("p[data-leaf]")) return;
      const paragraph = leaf?.matches("p[data-leaf]")
        ? leaf
        : Array.from(root.querySelectorAll<HTMLElement>(".doc p[data-leaf]")).find((element) => {
            const box = element.getBoundingClientRect();
            return (
              box.top >= 0 &&
              box.top < window.innerHeight &&
              box.height > 0 &&
              !element.closest(".inserted-block")
            );
          });
      const id = paragraph?.dataset["block"];
      if (
        !id ||
        considered.current.has(id) ||
        paragraph.closest("[hidden]") ||
        !current.current.index.has(id) ||
        !visibleBox(paragraph) ||
        session.layer.patches.some(
          (patch) => patch.enabled && patch.anchor.blockId === id && patch.author === "agent",
        )
      )
        return;
      considered.current.add(id);
      lastCall.current = Date.now();
      const controller = new AbortController();
      request = controller;
      try {
        const result = await runReadingTask(
          connection,
          sourceId,
          {
            versionId,
            transactionId: crypto.randomUUID(),
            readerLanguage: t.language,
            intent: { kind: "assist", reason, blockId: id, ...(selection && { selection }) },
            position: { chapterId: end.chapterId, blockId: lastId, offset: 0 },
          },
          controller.signal,
        );
        if (result.kind === "suggestion") {
          setOpen(false);
          setOffer(result.offer);
        } else if (result.kind === "failed" && result.reason !== "cancelled") {
          console.warn("Reading suggestion unavailable.", result.reason);
          setFailed("request");
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.warn("Could not request a reading suggestion.", error);
          setFailed("request");
        }
      }
    };
    const schedule = () => {
      cancel();
      if (document.visibilityState === "visible" && document.hasFocus()) {
        const remaining = lastCall.current + 60000 - Date.now();
        timer = window.setTimeout(() => void assess(), Math.max(delay, remaining));
      }
    };
    schedule();
    window.addEventListener("blur", cancel);
    window.addEventListener("focus", schedule);
    document.addEventListener("visibilitychange", schedule);
    return () => {
      cancel();
      window.removeEventListener("blur", cancel);
      window.removeEventListener("focus", schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [level, sourceId, versionId, session, connection, host, first, selection, paused, failed, t]);

  useLayoutEffect(() => {
    if (!offer) {
      setPlace(undefined);
      return;
    }
    const toolbar = document.querySelector<HTMLElement>(".selection-actions");
    const position = () => {
      const element = host.current?.querySelector<HTMLElement>(
        `.doc [data-block="${CSS.escape(offer.anchor.blockId)}"]`,
      );
      const rect = element && visibleBox(element);
      if (
        !rect?.height ||
        rect.bottom < 24 ||
        rect.top >= window.innerHeight - 30 ||
        element?.closest("[hidden]")
      ) {
        setPlace(undefined);
        setOpen(false);
        return;
      }
      const left = Math.min(window.innerWidth - 35, rect.right + 2);
      let top = Math.max(34, rect.top);
      const bar = toolbar?.getBoundingClientRect();
      // A long selection menu can reach into the margin reserved for the offer.
      if (
        bar &&
        left < bar.right + 6 &&
        left + 32 > bar.left - 6 &&
        top < bar.bottom + 6 &&
        top + 32 > bar.top - 6
      )
        top = bar.bottom + 38 <= window.innerHeight ? bar.bottom + 6 : Math.max(0, bar.top - 38);
      setPlace({ left, top });
    };
    position();
    const observer = new ResizeObserver(position);
    if (toolbar) observer.observe(toolbar);
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  }, [offer, host, first, index, selection, session.layer]);

  if (!level || level === "off" || paused) return null;
  if (failed)
    return (
      <div
        role="status"
        className="fixed right-3 bottom-14 z-30 flex max-w-[90vw] items-center gap-1 rounded-xl bg-paper px-3 py-2 text-xs text-ink2 shadow-sm"
      >
        {t(failed === "disable" ? "assist.disableFailed" : "assist.failed")}
        <Button
          size="icon"
          variant="ghost"
          aria-label={t("action.dismiss")}
          onClick={() => {
            if (failed === "request") setBudget(undefined);
            setFailed(undefined);
          }}
        >
          <XIcon />
        </Button>
      </div>
    );
  if (!offer || !place) return null;
  const disable = async () => {
    try {
      const latest = await call("settings", {}, null);
      if (!latest) throw new Error("The settings are unavailable.");
      const settings = await call("setBudget", {}, { ...latest.budget, proactive: false });
      if (!settings) throw new Error("The service did not confirm the setting.");
      setBudget(settings.budget);
      setOffer(undefined);
    } catch (error) {
      console.warn("Could not disable suggestions.", error);
      setFailed("disable");
    }
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button
          className="fixed z-20 size-8 bg-paper text-agent"
          size="icon"
          variant="ghost"
          style={place}
          aria-label={t("assist.marker")}
          title={t("assist.marker")}
        >
          <LightbulbIcon aria-hidden="true" />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          collisionPadding={12}
          sideOffset={6}
          aria-label={t("assist.marker")}
          className="z-50 grid max-h-[70dvh] w-[min(350px,calc(100vw-28px))] gap-2 overflow-auto rounded-2xl border border-line bg-surface p-4 text-sm text-ink shadow-[var(--shadow)] [overflow-wrap:anywhere]"
        >
          <div className="flex items-center justify-between gap-2 font-semibold text-agent">
            {t("assist.marker")}
            <Button
              size="icon"
              variant="ghost"
              aria-label={t("action.dismiss")}
              onClick={() => {
                setOffer(undefined);
              }}
            >
              <XIcon />
            </Button>
          </div>
          <blockquote className="m-0 font-serif text-ink2">{offer.anchor.quote}</blockquote>
          {offer.explanation && <p className="m-0 leading-relaxed">{offer.explanation}</p>}
          <div className="flex flex-wrap gap-1">
            {offer.explanation ? (
              <Button
                size="sm"
                onClick={() => {
                  if (!offer.explanation) return;
                  void session
                    .change({
                      operations: [
                        {
                          type: "add",
                          patch: {
                            kind: "annotation",
                            operation: "insertBlocks",
                            author: "agent",
                            trigger: { kind: "proactive" },
                            anchor: offer.anchor,
                            id: crypto.randomUUID(),
                            enabled: true,
                            pinned: true,
                            createdAt: Date.now(),
                            blocks: [
                              {
                                type: "callout",
                                id: crypto.randomUUID(),
                                blocks: paragraphs(offer.explanation),
                              },
                            ],
                          },
                        },
                      ],
                    })
                    .then((ok) => {
                      if (ok) setOffer(undefined);
                    });
                }}
              >
                {t("assist.keep")}
              </Button>
            ) : (
              <Button
                size="sm"
                onClick={() => {
                  setOffer(undefined);
                  explain(offer);
                }}
              >
                {t("agent.action.explain")}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => void disable()}>
              {t("assist.disable")}
            </Button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
