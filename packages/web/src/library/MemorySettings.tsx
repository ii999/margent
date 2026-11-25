import type { ProfileEntry, ProfileEntryRequest } from "@interleaf/protocol";
import { useState } from "react";
import { call, ServiceError } from "../api.js";
import type { Connection } from "../connection.js";
import { Button } from "../components/ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/ui/dialog.js";
import { Input } from "../components/ui/input.js";
import { useT, type MessageKey } from "../i18n/i18n.js";
import { useReaderMemory } from "../reader-memory.js";

const categories = ["knowledge", "style", "environment"] as const;
const readProfile = async () => {
  const [profile, library] = await Promise.all([
    call("readerProfile", {}, null),
    call("library", {}, null),
  ]);
  if (!profile || !library) throw new Error("Missing reader profile or library.");
  return {
    entries: profile.entries,
    titles: new Map(library.sources.map((source) => [source.id, source.title])),
  };
};
const readHistory = () => call("readingHistory", {}, null);

function EntryForm({
  entry,
  busy,
  save,
  cancel,
}: {
  entry?: ProfileEntry;
  busy: boolean;
  save: (draft: ProfileEntryRequest) => Promise<boolean>;
  cancel?: () => void;
}) {
  const t = useT();
  const [category, setCategory] = useState<ProfileEntryRequest["category"]>(
    entry?.category ?? "knowledge",
  );
  const [text, setText] = useState(entry?.text ?? "");
  const trimmed = text.trim();
  const tooLong = Array.from(trimmed).length > 500;
  const changed = entry !== undefined && (category !== entry.category || trimmed !== entry.text);
  return (
    <form
      className="grid gap-2 rounded-md border border-line p-2 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        void save({ category, text: trimmed }).then((saved) => {
          if (saved) setText("");
        });
      }}
    >
      <label className="grid gap-1">
        {t("memory.category")}
        <select
          className="h-8 rounded-md border border-line bg-surface px-2"
          value={category}
          disabled={busy}
          onChange={(event) => {
            setCategory(event.target.value as ProfileEntryRequest["category"]);
          }}
        >
          {categories.map((value) => (
            <option key={value} value={value}>
              {t(`memory.category.${value}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1">
        {t("memory.entryText")}
        {/*
          Entries hold names and values such as "pnpm" or "localhost:5433", which the system's
          autocorrection and writing suggestions would change. In the macOS web view a pending
          suggestion also takes the first click after typing, so the button missed it.
        */}
        <Input
          required
          disabled={busy}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          autoComplete="off"
          {...{ writingsuggestions: "false" }}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
      </label>
      {tooLong && (
        <span role="alert" className="text-warn">
          {t("memory.tooLong")}
        </span>
      )}
      {changed && <p className="m-0 text-ink2">{t("memory.editExplanations")}</p>}
      <div className="flex gap-2">
        <Button size="sm" type="submit" disabled={busy || !trimmed || tooLong}>
          {t(entry ? "memory.save" : "memory.add")}
        </Button>
        {cancel && (
          <Button size="sm" variant="ghost" type="button" onClick={cancel}>
            {t("agent.cancel")}
          </Button>
        )}
      </div>
    </form>
  );
}

type Removal = { kind: "profile" | "record"; id: string; text: string } | { kind: "clear" };

export function MemorySettings({ connection }: { connection: Connection }) {
  const t = useT();
  const profile = useReaderMemory(connection, "profile", readProfile);
  const history = useReaderMemory(connection, "history", readHistory);
  const [editing, setEditing] = useState<string>();
  const [removal, setRemoval] = useState<Removal>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey>();

  const change = async (request: () => Promise<unknown>, refresh: () => void) => {
    setBusy(true);
    setError(undefined);
    try {
      await request();
      refresh();
      return true;
    } catch (cause) {
      console.error("Could not update reader memory", cause);
      setError(
        cause instanceof ServiceError && cause.code === "profileFull"
          ? "memory.full"
          : "memory.changeFailed",
      );
      return false;
    } finally {
      setBusy(false);
    }
  };
  const remove = async (target: Removal) => {
    const ok =
      target.kind === "profile"
        ? await change(
            () => call("deleteProfileEntry", { entryId: target.id }, null),
            profile.refresh,
          )
        : await change(
            () =>
              target.kind === "clear"
                ? call("clearHistory", {}, null)
                : call("deleteHistoryRecord", { recordId: target.id }, null),
            history.refresh,
          );
    if (ok) setRemoval(undefined);
  };
  const loadError = (refresh: () => void) => (
    <p role="alert" className="m-0 text-xs text-warn">
      {t("memory.loadFailed")}{" "}
      <Button size="sm" variant="ghost" onClick={refresh}>
        {t("memory.retry")}
      </Button>
    </p>
  );
  return (
    <>
      <section aria-label={t("memory.profile")} className="grid gap-2">
        <h3 className="m-0 text-[13px] font-semibold">{t("memory.profile")}</h3>
        <p className="m-0 text-xs text-ink2">{t("memory.intro")}</p>
        {profile.failed && loadError(profile.refresh)}
        {categories.map((category) => {
          const entries = profile.value?.entries.filter((entry) => entry.category === category);
          if (!entries?.length) return null;
          return (
            <div key={category} className="grid gap-1">
              <h4 className="m-0 text-xs font-semibold">{t(`memory.category.${category}`)}</h4>
              <ul className="m-0 grid list-none gap-1 p-0">
                {entries.map((entry) => (
                  <li key={entry.id}>
                    {editing === entry.id ? (
                      <EntryForm
                        entry={entry}
                        busy={busy}
                        cancel={() => {
                          setEditing(undefined);
                        }}
                        save={async (draft) => {
                          const ok = await change(
                            () => call("updateProfileEntry", { entryId: entry.id }, draft),
                            profile.refresh,
                          );
                          if (ok) setEditing(undefined);
                          return ok;
                        }}
                      />
                    ) : (
                      <div className="flex flex-wrap items-center gap-1 rounded-md border border-line p-2 text-xs">
                        <div className="min-w-0 flex-1 break-words">
                          {entry.text}
                          {entry.origin === "inferred" && (
                            <div className="text-ink3">
                              {t("memory.inferred", {
                                source:
                                  profile.value?.titles.get(entry.from?.sourceId ?? "") ??
                                  t("memory.sourceNotInLibrary"),
                              })}
                            </div>
                          )}
                        </div>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setEditing(entry.id);
                          }}
                        >
                          {t("memory.edit")}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setRemoval({ kind: "profile", id: entry.id, text: entry.text });
                          }}
                        >
                          {t("patch.delete")}
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
        <EntryForm
          busy={busy}
          save={(draft) => change(() => call("addProfileEntry", {}, draft), profile.refresh)}
        />
      </section>
      <section aria-label={t("memory.history")} className="grid gap-2">
        <h3 className="m-0 text-[13px] font-semibold">{t("memory.history")}</h3>
        {history.failed && loadError(history.refresh)}
        {history.value && (
          <>
            <p className="m-0 text-xs text-ink2">
              {t.plural("memory.passages", history.value.passages)}
            </p>
            <ul className="m-0 grid list-none gap-1 p-0">
              {history.value.explained.map((record) => (
                <li
                  key={record.id}
                  className="flex items-center gap-2 rounded-md border border-line p-2 text-xs"
                >
                  <div className="min-w-0 flex-1 break-words">
                    {record.term}
                    <div className="text-ink3">
                      {record.sourceTitle} · {t.date(record.createdAt)}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setRemoval({ kind: "record", id: record.id, text: record.term });
                    }}
                  >
                    {t("memory.remove")}
                  </Button>
                </li>
              ))}
            </ul>
            <Button
              className="justify-self-start"
              size="sm"
              variant="outline"
              onClick={() => {
                setRemoval({ kind: "clear" });
              }}
              disabled={!history.value.explained.length && !history.value.passages}
            >
              {t("memory.clear")}
            </Button>
          </>
        )}
      </section>
      {error && !removal && (
        <p role="alert" className="text-xs text-warn">
          {t(error)}
        </p>
      )}
      {removal && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setRemoval(undefined);
          }}
        >
          <DialogContent closeLabel={t("action.close")}>
            <DialogTitle>
              {t(
                removal.kind === "clear"
                  ? "memory.clear"
                  : removal.kind === "profile"
                    ? "memory.deleteEntry"
                    : "memory.removeExplanation",
              )}
            </DialogTitle>
            <DialogDescription>
              {removal.kind === "clear"
                ? t("memory.confirmClear")
                : t(removal.kind === "profile" ? "memory.confirmDelete" : "memory.confirmRemove", {
                    text: removal.text,
                  })}{" "}
              {removal.kind === "profile" && <>{t("memory.deleteExplanations")} </>}
              {t("memory.deletionTiming")}
            </DialogDescription>
            {error && (
              <p role="alert" className="text-xs text-warn">
                {t(error)}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setRemoval(undefined);
                }}
                disabled={busy}
              >
                {t("agent.cancel")}
              </Button>
              <Button variant="destructive" onClick={() => void remove(removal)} disabled={busy}>
                {t(removal.kind === "clear" ? "memory.clear" : "patch.delete")}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
