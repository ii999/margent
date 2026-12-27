import type { ProfileEntry, ReadingLens, Rule } from "@margent/protocol";
import { BookmarkPlusIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { call } from "../api.js";
import { Button } from "../components/ui/button.js";
import { PreferenceSelect } from "../components/ui/preference-select.js";
import { useT } from "../i18n/i18n.js";
import { ruleTitle } from "./rules.js";

function toggle(ids: readonly string[], id: string) {
  return ids.includes(id) ? ids.filter((key) => key !== id) : [...ids, id];
}

export function Lenses({
  goal,
  selectedId,
  apply,
  rules,
  choose,
}: {
  apply: ReactNode;
  goal: string;
  selectedId: string | undefined;
  rules: readonly Rule[];
  choose: (lens: ReadingLens | undefined) => void;
}) {
  const t = useT();
  const [lenses, setLenses] = useState<ReadingLens[]>([]);
  const [profile, setProfile] = useState<ProfileEntry[]>([]);
  const [profileIds, setProfileIds] = useState<string[]>([]);
  const [ruleIds, setRuleIds] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError(false);
    void Promise.all([
      call("listLenses", {}, null, controller.signal),
      call("readerProfile", {}, null, controller.signal),
    ])
      .then(([result, reader]) => {
        if (!result || !reader) throw new Error("The library did not respond.");
        if (!controller.signal.aborted) {
          setLenses(result.lenses);
          setProfile(reader.entries);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => {
      controller.abort();
    };
  }, [attempt]);
  const manage = async () => {
    setBusy(true);
    setError(false);
    try {
      if (deleting && selected) {
        await call("deleteLens", { lensId: selected.id }, null);
        setLenses(lenses.filter(({ id }) => id !== selected.id));
        setDeleting(false);
        choose(undefined);
        return;
      }
      const created = await call(
        "saveLens",
        {},
        {
          name: name.trim(),
          goal: goal.trim(),
          profileIds,
          rules: rules
            .filter(({ id }) => ruleIds.includes(id))
            .map(({ parameters, wording }) => ({ parameters, wording })),
        },
      );
      if (!created) throw new Error("The library did not save the reading lens.");
      setLenses([created, ...lenses]);
      choose(created);
      setEditing(false);
      setName("");
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  const selected = lenses.find((l) => l.id === selectedId);
  const included = profile.filter(({ id }) => selected?.profileIds.includes(id));
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {lenses.length > 0 && (
          <PreferenceSelect
            ariaLabel={t("lens.title")}
            value={selected?.id ?? ""}
            disabled={busy || editing || deleting}
            options={[
              { value: "", label: t("lens.select") },
              ...lenses.map(({ id, name }) => ({ value: id, label: name })),
            ]}
            className="min-w-0 max-w-full flex-1"
            onValueChange={(id) => {
              choose(lenses.find((entry) => entry.id === id));
            }}
          />
        )}
        {!selectedId && !editing && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              setEditing(true);
              setRuleIds(rules.map(({ id }) => id));
              setProfileIds(profile.map(({ id }) => id));
            }}
          >
            <BookmarkPlusIcon aria-hidden="true" />
            {t("lens.save")}
          </Button>
        )}
        {selected && !deleting && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              setDeleting(true);
            }}
          >
            {t("lens.delete")}
          </Button>
        )}
        {!editing && !deleting && (!selectedId || selected) && apply}
      </div>
      {selectedId && !selected && !busy && !error && (
        <div role="status" className="flex flex-wrap items-center gap-1 text-xs text-ink2">
          {t("lens.missing")}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              choose(undefined);
            }}
          >
            {t("lens.clear")}
          </Button>
        </div>
      )}
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-warn">
          {t("lens.error")}
          <Button
            size="sm"
            variant="ghost"
            type="button"
            onClick={() => {
              setAttempt(attempt + 1);
            }}
          >
            {t("reading.retry")}
          </Button>
        </div>
      )}
      {selected && !deleting && (
        <div className="grid gap-1 text-xs leading-relaxed text-ink2 [overflow-wrap:anywhere]">
          {included.length < selected.profileIds.length && <span>{t("lens.unavailable")}</span>}
          {included.length + selected.rules.length === 0 && <span>{t("lens.none")}</span>}
          {included.map(({ id, text }) => (
            <span key={id}>{text}</span>
          ))}
          {selected.rules.map((rule, index) => (
            <span key={index}>{ruleTitle(t, rule)}</span>
          ))}
          {selected.rules.length > 0 && <span>{t("lens.description")}</span>}
        </div>
      )}
      {(editing || deleting) && (
        <div className="grid gap-3 rounded-xl bg-ink/4 p-3">
          {deleting && selected ? (
            <span>{t("lens.confirm", { name: selected.name })}</span>
          ) : (
            <>
              <p className="m-0 text-xs leading-relaxed text-ink2">{t("lens.description")}</p>
              <label className="grid min-w-0 gap-1.5">
                {t("lens.name")}
                <input
                  className="min-w-0 rounded-lg border border-line-strong bg-paper px-2 py-1.5"
                  value={name}
                  maxLength={150}
                  onChange={(event) => {
                    setName(event.target.value);
                  }}
                />
              </label>
              {profile.length > 0 && (
                <fieldset className="grid min-w-0 gap-1">
                  <legend className="mb-1 font-medium">{t("lens.profile")}</legend>
                  {profile.map(({ id, text }) => (
                    <label key={id} className="rule-option [overflow-wrap:anywhere]">
                      <input
                        type="checkbox"
                        checked={profileIds.includes(id)}
                        onChange={() => {
                          setProfileIds(toggle(profileIds, id));
                        }}
                      />
                      {text}
                    </label>
                  ))}
                </fieldset>
              )}
              {rules.length > 0 && (
                <fieldset className="grid min-w-0 gap-1">
                  <legend className="mb-1 font-medium">{t("lens.ruleEntries")}</legend>
                  {rules.map((rule) => (
                    <label key={rule.id} className="rule-option">
                      <input
                        type="checkbox"
                        checked={ruleIds.includes(rule.id)}
                        onChange={() => {
                          setRuleIds(toggle(ruleIds, rule.id));
                        }}
                      />
                      {ruleTitle(t, rule)}
                    </label>
                  ))}
                </fieldset>
              )}
              {!goal.trim() && <span className="text-xs text-ink2">{t("lens.missingGoal")}</span>}
            </>
          )}
          <div className="flex gap-2">
            <Button
              size="sm"
              type="button"
              variant={deleting ? "destructive" : "prominent"}
              disabled={busy || (!deleting && (!name.trim() || !goal.trim()))}
              onClick={() => void manage()}
            >
              {t(deleting ? "lens.delete" : "lens.saveNew")}
            </Button>
            <Button
              size="sm"
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setDeleting(false);
              }}
            >
              {t("reading.cancel")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
