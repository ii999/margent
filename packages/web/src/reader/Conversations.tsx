import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Block } from "@margent/document";
import { mergeViewPreviews } from "@margent/protocol";
import type {
  ConversationOutcome,
  ConversationResponse,
  ConversationSummary,
  SourcePosition,
} from "@margent/protocol";
import { ArrowUpIcon, LoaderCircleIcon } from "lucide-react";
import { shell } from "../shell.js";
import { call, ServiceError } from "../api.js";
import type { Connection } from "../connection.js";
import { renderMath } from "../surface/surface.js";
import { Button } from "../components/ui/button.js";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "../components/ui/dialog.js";
import { useT, type Translator } from "../i18n/i18n.js";
import {
  readBlockedChip,
  renderChapter,
  type RenderContext,
  type BlockedChip,
} from "../surface/render.js";
import { StreamingMarkdown } from "./streaming.js";

export function chatError(t: Translator, error: unknown) {
  const code = error instanceof ServiceError ? error.code : undefined;
  if (code === "versionMismatch") return t("gate.error.versionMismatch");
  if (
    code === "noCredential" ||
    code === "busy" ||
    code === "anchorUnresolved" ||
    code === "notFound"
  )
    return t(`chat.error.${code}`);
  return t("chat.error.unavailable");
}

/** The text that reports an answer that failed, with the provider's reason when it gave one. */
function failureText(t: Translator, outcome: Extract<ConversationOutcome, { kind: "failed" }>) {
  if (outcome.reason === "noCredential") return t("chat.error.noCredential");
  if (outcome.reason === "annotationRejected") return t("chat.error.annotationRejected");
  if (outcome.reason === "provider" && outcome.message)
    return t("chat.error.provider", { message: outcome.message });
  return t("chat.error.answer");
}

export function useConversationList(sourceId: string, connection: Connection) {
  const [entries, setEntries] = useState<ConversationSummary[]>();
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  const missing = useRef(new Set<string>());
  const generation = useRef(0);
  const remove = useCallback((id: string) => {
    generation.current++;
    missing.current.add(id);
    setEntries((previous) => previous?.filter((entry) => entry.id !== id));
    setReload((value) => value + 1);
  }, []);
  useEffect(() => {
    const refresh = async () => {
      const request = ++generation.current;
      try {
        const result = await call("listConversations", { sourceId }, null);
        if (generation.current !== request || !result) return;
        const visible = () =>
          result.conversations.filter((entry) => !missing.current.has(entry.id));
        setEntries(visible());
        setError(false);
        await Promise.all(
          result.conversations
            .filter(({ id }) => missing.current.has(id))
            .map(async ({ id }) => {
              try {
                const detail = await call(
                  "getConversation",
                  { sourceId, conversationId: id },
                  null,
                );
                if (generation.current !== request || !detail) return;
                missing.current.delete(id);
                setEntries(visible());
              } catch (cause) {
                if (
                  generation.current === request &&
                  !(cause instanceof ServiceError && cause.status === 404)
                )
                  setError(true);
              }
            }),
        );
      } catch {
        if (generation.current === request) setError(true);
      }
    };
    if (!connection.offline) void refresh();
    const events = connection.onMessage((event) => {
      if (
        (event.type === "conversationChanged" && event.sourceId === sourceId) ||
        event.type === "hello"
      )
        void refresh();
    });
    return () => {
      generation.current++;
      events();
    };
  }, [connection, sourceId, reload]);
  return { entries, error, remove };
}

export function Composer({
  label,
  placeholder,
  send,
  focus = false,
  closesOnSend = false,
  disabled = false,
}: {
  label: string;
  placeholder?: string;
  send: (text: string) => Promise<void>;
  focus?: boolean;
  closesOnSend?: boolean;
  disabled?: boolean;
}) {
  const t = useT();
  const id = useId();
  const [text, setText] = useState("");
  const edits = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="chat-compose"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || busy || !text.trim()) return;
        setBusy(true);
        setError("");
        const submitted = edits.current;
        void send(text.trim())
          .then(
            () => {
              if (edits.current === submitted) setText("");
            },
            (cause: unknown) => {
              setError(chatError(t, cause));
            },
          )
          .finally(() => {
            setBusy(false);
          });
      }}
    >
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <div className="chat-compose-box">
        <textarea
          id={id}
          name="message"
          placeholder={placeholder ?? label}
          autoFocus={focus}
          rows={1}
          onKeyDown={(event) => {
            const modifier = shell.usesWindowsChrome ? event.ctrlKey : event.metaKey;
            if (event.key !== "Enter" || !modifier || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
          maxLength={8000}
          value={text}
          disabled={disabled}
          readOnly={busy && closesOnSend}
          onChange={(event) => {
            edits.current++;
            setText(event.target.value);
          }}
        />
        <button
          type="submit"
          className="chat-send-button"
          aria-label={t("chat.send")}
          title={
            t("chat.send") +
            (shell.usesWindowsChrome ? " (Ctrl+Enter)" : shell.usesNativeChrome ? " (⌘↩)" : "")
          }
          aria-keyshortcuts={shell.usesWindowsChrome ? "Control+Enter" : "Meta+Enter"}
          aria-busy={busy}
          disabled={disabled || busy || !text.trim()}
        >
          {busy ? (
            <LoaderCircleIcon className="size-4 motion-safe:animate-spin" aria-hidden="true" />
          ) : (
            <ArrowUpIcon className="size-4" strokeWidth={2.25} aria-hidden="true" />
          )}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

export function Blocks({
  blocks,
  context,
  onLink,
  onBlocked,
}: {
  blocks: readonly Block[];
  context: RenderContext;
  onLink: ((link: HTMLAnchorElement) => void) | undefined;
  onBlocked?: (chip: BlockedChip) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const linksEnabled = onLink !== undefined;
  useLayoutEffect(() => {
    const rendered = renderChapter(
      { id: "", title: "", blocks },
      { ...context, viewLinks: linksEnabled },
    ).element;
    for (const node of rendered.querySelectorAll("[data-block], [data-leaf]")) {
      node.removeAttribute("data-block");
      node.removeAttribute("data-leaf");
    }
    for (const element of rendered.querySelectorAll<HTMLElement>(".math")) renderMath(element);
    if (!linksEnabled) {
      for (const link of rendered.querySelectorAll("a")) link.replaceWith(...link.childNodes);
    }
    ref.current?.replaceChildren(...rendered.childNodes);
  }, [context, blocks, linksEnabled]);
  return (
    <div
      className="patch-content"
      ref={ref}
      onClick={(event) => {
        if (!(event.target instanceof Element)) return;
        const chip = readBlockedChip(event.target);
        const link = event.target.closest("a");
        if (!chip && !link) return;
        event.preventDefault();
        event.stopPropagation();
        if (chip) onBlocked?.(chip);
        else if (link) onLink?.(link);
      }}
    />
  );
}

export interface ChatReader {
  sourceId: string;
  versionId: string;
  connection: Connection;
  context: RenderContext;
  position: () => SourcePosition | undefined;
  /** The reading session that a question counts in, for measurement. */
  readingSession: string | undefined;
  /** Whether a link to the block can be followed from a conversation. */
  hasLocation: (blockId: string) => boolean;
  onLink: (link: HTMLAnchorElement) => void;
  onBlocked: (chip: BlockedChip, conversationId: string, messageId: string) => void;
}
export function Conversation({
  id,
  reader,
  thread = false,
  readOnly = false,
  replyDisabled,
  onClose,
  preview,
}: {
  id: string;
  reader: ChatReader;
  thread?: boolean;
  readOnly?: boolean;
  replyDisabled: boolean;
  onClose: (id: string) => void;
  preview?: { messageId: string; card: ReactNode } | undefined;
}) {
  const t = useT();
  const { sourceId, connection } = reader;
  const [data, setData] = useState<ConversationResponse>();
  const [stream, setStream] = useState<ConversationResponse["running"]>();
  const [expanded, setExpanded] = useState(false);
  const [since, setSince] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  useEffect(() => {
    let generation = 0;
    let streamRevision = 0;
    let missing = false;
    const refresh = async () => {
      const request = ++generation;
      const revision = streamRevision;
      try {
        const response = await call("getConversation", { sourceId, conversationId: id }, null);
        if (generation === request && response) {
          setData(response);
          setRefreshError("");
          if (revision === streamRevision) setStream(response.running);
        }
      } catch (cause) {
        if (request !== generation) return;
        if (cause instanceof ServiceError && cause.status === 404) {
          missing = true;
          setData(undefined);
          setStream(undefined);
          onClose(id);
        } else {
          setRefreshError(chatError(t, cause));
        }
      }
    };
    if (!connection.offline) void refresh();
    const stop = connection.onMessage((event) => {
      if (missing) return;
      if (event.type === "hello") {
        void refresh();
        return;
      }
      if (!("conversationId" in event) || event.conversationId !== id) return;
      if (event.type === "conversationChanged") void refresh();
      if (event.type === "conversationOutput") {
        streamRevision++;
        // An answer under way supersedes the failure of an earlier one.
        setError("");
        setStream((previous) => {
          const current = previous?.messageId === event.messageId ? previous : undefined;
          const views = mergeViewPreviews(current?.views, event);
          return {
            messageId: event.messageId,
            ...(views && { views }),
            text: (current?.text ?? "").slice(0, event.offset) + event.text,
          };
        });
      }
      if (event.type === "conversationEnded") {
        streamRevision++;
        setStream(undefined);
        setError(event.outcome.kind === "failed" ? failureText(t, event.outcome) : "");
        void refresh();
      }
    });
    return () => {
      generation++;
      stop();
    };
  }, [connection, sourceId, id, onClose, t]);
  const perform = (action: () => Promise<unknown>) => {
    setError("");
    void action().catch((cause: unknown) => {
      setError(chatError(t, cause));
    });
  };
  const messages = data?.messages ?? [];
  const streamingReader =
    stream &&
    messages.find((message) => message.role === "reader" && message.answerId === stream.messageId);
  // A collapsed thread shows the latest exchange when it opens. Messages that arrive while it is
  // open are added below what it shows, so that the part the reader is looking at never moves out
  // from under them; collapsing the thread again starts from the latest exchange.
  const latest = messages.at(-2)?.id ?? messages[0]?.id;
  if (since === undefined && latest !== undefined) setSince(latest);
  const sinceIndex = messages.findIndex((message) => message.id === since);
  const start = sinceIndex >= 0 ? sinceIndex : Math.max(0, messages.length - 2);
  const shown =
    thread && !expanded
      ? messages.filter((message, index) => index >= start || message === streamingReader)
      : messages;
  const streamingAnswer = stream && (
    <>
      <div className="chat-message" data-author="agent" aria-live="polite">
        <strong>{t("patch.author.agent")}</strong>
        {stream.text ? (
          <StreamingMarkdown
            text={stream.text}
            views={stream.views}
            session={reader.context.views}
            hasLocation={reader.hasLocation}
            onLink={reader.onLink}
          />
        ) : (
          <p>{t("agent.waiting")}</p>
        )}
      </div>
      {preview?.messageId === stream.messageId && preview.card}
    </>
  );
  return (
    <section className="conversation" aria-label={t("patch.conversation")}>
      {thread && (expanded || start > 0) && (
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          onClick={() => {
            if (expanded) setSince(latest);
            setExpanded(!expanded);
          }}
        >
          {t(expanded ? "chat.collapse" : "chat.expand")}
        </Button>
      )}
      {shown.map((message) => (
        <Fragment key={message.id}>
          <div className="chat-message" data-author={message.role}>
            <strong>{t(`patch.author.${message.role}`)}</strong>
            {message.role === "reader" ? (
              <p>{message.text}</p>
            ) : (
              <Blocks
                blocks={message.body}
                context={reader.context}
                onLink={reader.onLink}
                onBlocked={(chip) => {
                  reader.onBlocked(chip, id, message.id);
                }}
              />
            )}
            {message.id === preview?.messageId && preview.card}
          </div>
          {message === streamingReader && streamingAnswer}
        </Fragment>
      ))}
      {streamingReader === undefined && streamingAnswer}
      {preview &&
        stream?.messageId !== preview.messageId &&
        !shown.some((m) => m.id === preview.messageId) &&
        preview.card}
      {!readOnly && stream && (
        <Button
          disabled={connection.offline}
          size="sm"
          onClick={() => {
            perform(() => call("cancelConversation", { conversationId: id }, null));
          }}
        >
          {t("chat.stop")}
        </Button>
      )}
      {!readOnly && (
        <Composer
          label={t("chat.reply")}
          placeholder={t("chat.replyPlaceholder")}
          disabled={replyDisabled}
          send={async (message) => {
            const position = reader.position();
            await call(
              "sendConversationMessage",
              { sourceId, conversationId: id },
              {
                versionId: reader.versionId,
                message,
                readerLanguage: t.language,
                ...(position && { position }),
                ...(reader.readingSession && { readingSession: reader.readingSession }),
              },
            );
            setError("");
          }}
        />
      )}
      {(error || refreshError) && <p role="alert">{error || refreshError}</p>}
      {!readOnly && (
        <>
          <Button
            size="sm"
            variant="ghost"
            disabled={connection.offline}
            onClick={() => {
              setConfirm(true);
            }}
          >
            {t("chat.delete")}
          </Button>
          <Dialog open={confirm} onOpenChange={setConfirm}>
            <DialogContent closeLabel={t("action.close")}>
              <DialogTitle>{t("chat.delete")}</DialogTitle>
              <DialogDescription>{t("chat.confirm")}</DialogDescription>
              <Button
                disabled={connection.offline}
                onClick={() => {
                  perform(async () => {
                    await call("deleteConversation", { sourceId, conversationId: id }, null);
                    setConfirm(false);
                    onClose(id);
                  });
                }}
              >
                {t("chat.delete")}
              </Button>
            </DialogContent>
          </Dialog>
        </>
      )}
    </section>
  );
}
