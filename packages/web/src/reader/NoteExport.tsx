import type { PatchLayer } from "@margent/document";
import type { DocumentResponse } from "@margent/protocol";
import { useMemo, useState } from "react";
import { Button } from "../components/ui/button.js";
import { useT } from "../i18n/i18n.js";
import { shell } from "../shell.js";
import { compileNotes } from "./reading-notes.js";

export function NoteExport({ book, layer }: { book: DocumentResponse; layer: PatchLayer }) {
  const t = useT();
  const [rewrites, setRewrites] = useState(false);
  const [highlights, setHighlights] = useState(true);
  const [status, setStatus] = useState<"saved" | "copied" | "error">();
  const [busy, setBusy] = useState(false);
  const { count, markdown } = useMemo(
    () => compileNotes(t, book, layer, rewrites, highlights),
    [t, book, layer, rewrites, highlights],
  );
  const exportNotes = async (copy: boolean) => {
    setBusy(true);
    setStatus(undefined);
    try {
      if (copy) setStatus((await shell.copyText(markdown)) ? "copied" : "error");
      else {
        const title = book.source.title
          .replace(/[\\/:*?"<>|\p{Cc}]/gu, " ")
          .trim()
          .slice(0, 100);
        if (await shell.saveFile((title || "Margent") + ".md", markdown)) setStatus("saved");
      }
    } catch {
      setStatus("error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="grid min-w-0 gap-2 text-[13px]">
      <summary className="cursor-pointer py-1 font-medium text-ink">{t("notes.export")}</summary>
      <div className="grid gap-2 py-1">
        <p className="m-0 text-xs leading-relaxed text-ink2">{t("notes.description")}</p>
        <label className="rule-option">
          <input
            type="checkbox"
            checked={highlights}
            onChange={() => {
              setHighlights(!highlights);
              setStatus(undefined);
            }}
          />
          {t("notes.highlights")}
        </label>
        <label className="rule-option">
          <input
            type="checkbox"
            checked={rewrites}
            onChange={() => {
              setRewrites(!rewrites);
              setStatus(undefined);
            }}
          />
          {t("notes.include")}
        </label>
        {count === 0 ? (
          <span className="text-ink3">{t("notes.empty")}</span>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto text-ink2">{t.plural("notes.count", count)}</span>
            <Button variant="outline" onClick={() => void exportNotes(true)} disabled={busy}>
              {t("notes.copy")}
            </Button>
            {!shell.isMobileClient && (
              <Button variant="prominent" onClick={() => void exportNotes(false)} disabled={busy}>
                {t("notes.save")}
              </Button>
            )}
          </div>
        )}
        {status && (
          <span role={status === "error" ? "alert" : "status"}>
            {t(
              status === "saved"
                ? "notes.saved"
                : status === "copied"
                  ? "notes.copied"
                  : "notes.error",
            )}
          </span>
        )}
      </div>
    </details>
  );
}
