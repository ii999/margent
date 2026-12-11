import type { ProfileEntry, ProfileEntryRequest } from "@margent/protocol";
import { useId, useState } from "react";
import { call, ServiceError } from "../api.js";
import type { Connection } from "../connection.js";
import { Button } from "../components/ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/ui/dialog.js";
import { Input } from "../components/ui/input.js";
import { PreferenceSelect } from "../components/ui/preference-select.js";
import { useT, type MessageKey } from "../i18n/i18n.js";
import { useCompactLayout } from "../lib/compact.js";
import { useReaderMemory } from "../reader-memory.js";
import { shell } from "../shell.js";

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
  const compact = useCompactLayout();
  const categoryId = useId();
  const [category, setCategory] = useState<ProfileEntryRequest["category"]>(
    entry?.category ?? "knowledge",
  );
  const [text, setText] = useState(entry?.text ?? "");
  const trimmed = text.trim();
  const tooLong = Array.from(trimmed).length > 500;
  const changed = entry !== undefined && (category !== entry.category || trimmed !== entry.text);
  return (
    <form
      className="settings-panel grid gap-3 rounded-[12px] border border-line bg-paper p-3.5 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        void save({ category, text: trimmed }).then((saved) => {
          if (saved) setText("");
        });
      }}
    >
      <div className="grid gap-2.5 sm:grid-cols-[170px_1fr]">
        {shell.usesWindowsChrome || compact ? (
          <div className="grid gap-1 font-medium text-ink2">
            <label htmlFor={categoryId}>{t("memory.category")}</label>
            <PreferenceSelect
              id={categoryId}
              ariaLabel={t("memory.category")}
              fullWidth
              value={category}
              disabled={busy}
              options={categories.map((value) => ({
                value,
                label: t(`memory.category.${value}`),
              }))}
              onValueChange={setCategory}
            />
          </div>
        ) : (
          <label className="grid gap-1 font-medium text-ink2">
            {t("memory.category")}
            <select
              className="preference-select h-9 w-full rounded-[9px] border border-line bg-surface px-2.5 text-[13px] text-ink"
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
        )}
        <label className="grid gap-1 font-medium text-ink2">
          {t("memory.entryText")}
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
      </div>
      {tooLong && (
        <span role="alert" className="text-warn">
          {t("memory.tooLong")}
        </span>
      )}
      {changed && <p className="m-0 text-ink2">{t("memory.editExplanations")}</p>}
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="prominent"
          className="rounded-full"
          type="submit"
          disabled={busy || !trimmed || tooLong}
        >
          {t(entry ? "memory.save" : "memory.add")}
        </Button>
        {cancel && (
          <Button size="sm" variant="ghost" className="rounded-full" type="button" onClick={cancel}>
            {t("agent.cancel")}
          </Button>
        )}
      </div>
    </form>
  );
}

type Removal = { kind: "profile" | "record"; id: string; text: string } | { kind: "clear" };

/** Prefetches and keeps reader profile and history warm while Settings is open. */
export function useMemoryData(connection: Connection, open: boolean) {
  const profile = useReaderMemory(connection, "profile", readProfile, open);
  const history = useReaderMemory(connection, "history", readHistory, open);
  return { profile, history };
}

export type MemoryData = ReturnType<typeof useMemoryData>;

export function MemorySettings({ data }: { readonly data: MemoryData }) {
  const t = useT();
  const { profile, history } = data;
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
      <Button size="sm" variant="ghost" className="rounded-full" onClick={refresh}>
        {t("memory.retry")}
      </Button>
    </p>
  );
  return (
    <>
      <section aria-label={t("memory.profile")} className="grid gap-3">
        <div className="grid gap-0.5">
          <h3 className="m-0 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
            {t("memory.profile")}
          </h3>
          <p className="m-0 text-xs text-ink2">{t("memory.intro")}</p>
        </div>
        {profile.failed && loadError(profile.refresh)}
        {categories.map((category) => {
          const entries = profile.value?.entries.filter((entry) => entry.category === category);
          if (!entries?.length) return null;
          return (
            <div key={category} className="grid gap-1.5">
              <h4 className="m-0 text-xs font-semibold text-ink2">
                {t(`memory.category.${category}`)}
              </h4>
              <ul className="settings-group m-0 list-none p-0">
                {entries.map((entry) => (
                  <li
                    key={entry.id}
                    className="settings-entry-item border-t border-line first:border-t-0"
                  >
                    {editing === entry.id ? (
                      <div className="p-2.5">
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
                      </div>
                    ) : (
                      <div className="settings-row text-xs">
                        <div className="min-w-0 flex-1 break-words text-[13px] text-ink">
                          {entry.text}
                          {entry.origin === "inferred" && (
                            <div className="mt-0.5 text-[11.5px] text-ink3">
                              {t("memory.inferred", {
                                source:
                                  profile.value?.titles.get(entry.from?.sourceId ?? "") ??
                                  t("memory.sourceNotInLibrary"),
                              })}
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 rounded-full"
                            onClick={() => {
                              setEditing(entry.id);
                            }}
                          >
                            {t("memory.edit")}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 rounded-full text-warn hover:text-warn"
                            onClick={() => {
                              setRemoval({ kind: "profile", id: entry.id, text: entry.text });
                            }}
                          >
                            {t("patch.delete")}
                          </Button>
                        </div>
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

      <section aria-label={t("memory.history")} className="grid gap-2.5">
        <h3 className="m-0 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
          {t("memory.history")}
        </h3>
        {history.failed && loadError(history.refresh)}
        {history.value && (
          <>
            <p className="m-0 text-xs text-ink2">
              {t.plural("memory.passages", history.value.passages)}
            </p>
            {history.value.explained.length > 0 && (
              <ul className="settings-group m-0 list-none p-0">
                {history.value.explained.map((record) => (
                  <li key={record.id} className="settings-row text-xs">
                    <div className="min-w-0 flex-1 break-words">
                      <span className="font-medium text-ink">{record.term}</span>
                      <div className="mt-0.5 text-[11px] text-ink3">
                        {record.sourceTitle} · {t.date(record.createdAt)}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 rounded-full"
                      onClick={() => {
                        setRemoval({ kind: "record", id: record.id, text: record.term });
                      }}
                    >
                      {t("memory.remove")}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <Button
              className="justify-self-start rounded-full"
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
                className="rounded-full"
                onClick={() => {
                  setRemoval(undefined);
                }}
                disabled={busy}
              >
                {t("agent.cancel")}
              </Button>
              <Button
                variant="destructive"
                className="rounded-full"
                onClick={() => void remove(removal)}
                disabled={busy}
              >
                {t(removal.kind === "clear" ? "memory.clear" : "patch.delete")}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
