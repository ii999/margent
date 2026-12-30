/**
 * The conversations of a document in the window: those threaded into the text, the one the
 * floating chat shows, and the question the reader is writing about a passage.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Connection } from "../connection.js";
import { useConversationList } from "./Conversations.js";
import type { QuestionDraft } from "./SelectionPill.js";

export function useReaderChat({
  sourceId,
  connection,
  readOnly,
}: {
  sourceId: string;
  connection: Connection;
  readOnly: boolean;
}) {
  const [hosts, setHosts] = useState(new Map<string, HTMLElement>());
  const hostsRef = useRef(hosts);
  const [threadToOpen, openThread] = useState<string>();
  useEffect(() => {
    const details = threadToOpen && hosts.get(threadToOpen)?.closest("details");
    if (details) {
      details.open = true;
      details.scrollIntoView({ block: "nearest" });
      openThread(undefined);
    }
  }, [threadToOpen, hosts]);

  const [draft, setDraft] = useState<QuestionDraft>();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<string>();
  const [composing, setComposing] = useState(false);
  const { entries, error, remove } = useConversationList(sourceId, connection);
  const threadIds = entries
    ?.filter((entry) => entry.scope === "passage" && (readOnly || !entry.passageUnavailable))
    .map(({ id }) => id)
    .sort()
    .join(",");
  const visibleThreads = useMemo(() => new Set(threadIds?.split(",")), [threadIds]);

  /** Shows a conversation in the floating chat, which stays closed when it is closed. */
  const select = useCallback((id: string) => {
    setActive(id);
    setComposing(false);
  }, []);
  /** Opens the floating chat at a conversation. */
  const show = useCallback(
    (id: string) => {
      select(id);
      setOpen(true);
    },
    [select],
  );
  /** Opens a conversation where it is: at its passage, or else in the floating chat. */
  const reveal = useCallback(
    (id: string) => {
      const thread = hostsRef.current.get(id)?.closest("details");
      if (thread) thread.open = true;
      else show(id);
    },
    [show],
  );
  const compose = useCallback(() => {
    setComposing(true);
    setActive(undefined);
  }, []);
  const showList = useCallback(() => {
    setComposing(false);
    setActive(undefined);
  }, []);
  /** Drops a conversation that was deleted. */
  const forget = useCallback(
    (id: string) => {
      setActive((current) => (current === id ? undefined : current));
      openThread((current) => (current === id ? undefined : current));
      remove(id);
    },
    [remove],
  );
  const threadHost = useCallback((id: string) => hostsRef.current.get(id), []);
  /** Takes over the elements in the text that hold the threads on display. */
  const setThreadHosts = useCallback((next: Map<string, HTMLElement>) => {
    hostsRef.current = next;
    setHosts(next);
  }, []);

  return {
    entries,
    error,
    visibleThreads,
    threadHosts: hosts,
    threadHost,
    setThreadHosts,
    openThread,
    draft,
    setDraft,
    open,
    setOpen,
    active,
    setActive,
    composing,
    select,
    show,
    reveal,
    compose,
    showList,
    forget,
  };
}
