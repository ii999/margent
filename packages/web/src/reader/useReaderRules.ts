/**
 * The standing rules of the document in the window: their session, the view reported to the
 * scheduler, the glosses in view, and the dialogs that create a rule or edit its wording.
 */

import type { IndexedBlock } from "@margent/document";
import { isRuleCandidate, type Rule } from "@margent/protocol";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Connection } from "../connection.js";
import type { Translator } from "../i18n/i18n.js";
import type { DocumentSurface, ReadingView } from "../surface/surface.js";
import { GlossTracker } from "./glosses.js";
import { describeRuleError, RuleSession, type KindOptions } from "./rules.js";

export function useReaderRules({
  sourceId,
  connection,
  readOnly,
  readingSession,
  shownVersion,
  versionRef,
  surfaceRef,
  containerRef,
  t,
}: {
  sourceId: string;
  connection: Connection;
  readOnly: boolean;
  readingSession: string | undefined;
  /** The version whose text is loaded. */
  shownVersion: string | undefined;
  /** The version on the surface. */
  versionRef: RefObject<string | undefined>;
  surfaceRef: RefObject<DocumentSurface | undefined>;
  containerRef: RefObject<HTMLElement | null>;
  t: Translator;
}) {
  const session = useMemo(() => new RuleSession(sourceId), [sourceId]);
  const [revision, setRevision] = useState(0);
  const [draft, setDraft] = useState<{ blockId: string; options: KindOptions }>();
  const [wordingRule, setWordingRule] = useState<string>();
  const [notice, setNotice] = useState<string>();
  /** The reading view when the Folio opened, for restricting a rule to a block in view. */
  const [listView, setListView] = useState<ReadingView>();
  const readingView = useRef<ReadingView | undefined>(undefined);
  const glossRef = useRef<GlossTracker | undefined>(undefined);

  useEffect(() => {
    session.readingSession = readingSession;
  }, [session, readingSession]);

  const reportView = useCallback(
    (view: ReadingView): void => {
      readingView.current = view;
      const versionId = versionRef.current;
      if (versionId === undefined || readOnly) return;
      session.viewing(versionId);
      connection.send({
        type: "readingWindow",
        sourceId,
        versionId,
        view: { first: view.first, last: view.last },
        ahead: view.ahead,
      });
    },
    [connection, session, sourceId, readOnly, versionRef],
  );

  useEffect(() => {
    if (readOnly) return;
    const unsubscribe = session.onChange(() => {
      setRevision((value) => value + 1);
    });
    const unlisten = connection.onMessage((message) => {
      session.receive(message);
      // The service's reading session of a new connection starts without a reading view.
      const view = readingView.current;
      if (message.type === "hello" && view !== undefined) reportView(view);
    });
    void session.load();
    if (connection.mobileHost && readingView.current) reportView(readingView.current);
    return () => {
      unsubscribe();
      unlisten();
    };
  }, [connection, session, readOnly, reportView]);

  useEffect(() => {
    surfaceRef.current?.setApplying(session.applyingBlocks);
  }, [session, revision, surfaceRef]);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const tracker = new GlossTracker(sourceId, container);
    glossRef.current = tracker;
    const unfollow = tracker.follow(connection);
    return () => {
      unfollow();
      tracker.destroy();
      glossRef.current = undefined;
    };
  }, [connection, sourceId, containerRef]);

  useEffect(() => {
    glossRef.current?.setVersion(shownVersion);
  }, [connection, sourceId, shownVersion]);

  const glosses = useMemo(
    () => ({
      observe: (patchId: string, block: Element) =>
        glossRef.current?.observe(patchId, block) ?? (() => undefined),
      opened: (patchId: string) => {
        glossRef.current?.opened(patchId);
      },
    }),
    [],
  );

  const reportError = (error: unknown): void => {
    setNotice(describeRuleError(t, error));
  };
  /** Keeps the view as it is now, for `blockInView` while the rule list covers the document. */
  const holdView = useCallback(() => {
    setListView(readingView.current);
  }, []);
  /** The first block of the held view that a rule can apply to. */
  const blockInView = (
    rule: Rule,
    blocks: ReadonlyMap<string, IndexedBlock> | undefined,
  ): string | undefined => {
    if (listView === undefined || blocks === undefined) return undefined;
    let inside = false;
    for (const [id, entry] of blocks) {
      if (id === listView.first) inside = true;
      if (inside && isRuleCandidate(entry.block, rule.parameters)) return id;
      if (id === listView.last) break;
    }
    return undefined;
  };

  return {
    session,
    readingView,
    reportView,
    glosses,
    draft,
    setDraft,
    /** The rule whose wording the reader is editing. */
    edited: session.rules?.find((rule) => rule.id === wordingRule),
    editing: wordingRule !== undefined,
    editWording: setWordingRule,
    notice,
    setNotice,
    reportError,
    holdView,
    blockInView,
  };
}
