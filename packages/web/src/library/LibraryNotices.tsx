import type { SourceSummary } from "@margent/protocol";
import {
  CheckIcon,
  DownloadIcon,
  FileIcon,
  FolderIcon,
  GlobeIcon,
  KeyRoundIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { AppContext } from "../App.js";
import { Button } from "../components/ui/button.js";
import { GlassPill } from "../components/ui/glass.js";
import { useT } from "../i18n/i18n.js";
import { useModelAvailable } from "../reader/RuleControls.js";
import { shell, type Update } from "../shell.js";

/**
 * The notice of a release newer than the running application, with a link to its download. The
 * shell's update check finds the release; dismissing the notice hides it until a newer one.
 */
export function ReleaseNotice({ app }: { app: AppContext }) {
  const t = useT();
  const [update, setUpdate] = useState<Update | null>(null);
  useEffect(() => {
    let current = true;
    shell.update().then(
      (found) => {
        if (current) setUpdate(found);
      },
      (error: unknown) => {
        console.error("Could not read the update check's result", error);
      },
    );
    const unsubscribe = shell.onUpdate(setUpdate);
    return () => {
      current = false;
      unsubscribe();
    };
  }, []);
  // The notice follows the switch at once, before the shell hears of the change.
  if (update === null || app.preferences.updateCheck === false) return null;
  return (
    <GlassPill className="mx-auto max-w-[min(780px,100%)] px-4 py-1.5">
      <div
        role="status"
        className="flex w-full flex-wrap items-center gap-2.5 text-[13px] text-ink"
      >
        <p className="m-0 min-w-0 flex-1">
          {t("library.update.notice", { version: update.version, current: update.current })}
        </p>
        <Button
          variant="prominent"
          size="sm"
          className="h-7 rounded-full px-3 text-[12px]"
          onClick={() => {
            shell.openExternal(update.url);
          }}
        >
          <DownloadIcon className="size-3" />
          {t("library.update.download")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 rounded-full px-2.5 text-[12px]"
          onClick={() => {
            shell.dismissUpdate(update.version);
            setUpdate(null);
          }}
        >
          {t("action.dismiss")}
        </Button>
      </div>
    </GlassPill>
  );
}

/**
 * The first-run editorial card: it leads the reader to add a model provider and to import a first
 * document, and stays until the reader closes it once both are done or earlier.
 */
export function WelcomePanel({
  app,
  sources,
  onImport,
}: {
  app: AppContext;
  sources: readonly SourceSummary[] | undefined;
  onImport: (kind: "file" | "folder" | "address") => void;
}) {
  const t = useT();
  const model = useModelAvailable(app.connection);
  const closed = app.preferences.welcomeClosed === true;
  const needed = sources !== undefined && model !== undefined && (sources.length === 0 || !model);
  // Once shown, the panel stays while the library is open, so that it can say Margent is ready.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (needed && !closed) setShown(true);
  }, [needed, closed]);
  // Setting up a provider and importing files happen on the computer, so a phone skips the card.
  if (shell.isMobileClient) return null;
  if (!shown || closed || sources === undefined || model === undefined) return null;
  const imported = sources.length > 0;
  const ready = imported && model;
  return (
    <section
      aria-labelledby="welcome-title"
      className="mx-auto mb-7 grid max-w-[1120px] gap-4 rounded-[16px] border border-line bg-surface px-6 py-5 shadow-[var(--card-shadow)]"
    >
      <div className="flex items-start gap-4">
        <div className="grid min-w-0 flex-1 gap-1">
          <h2
            id="welcome-title"
            className="m-0 font-serif text-[18px] leading-snug font-semibold text-ink"
          >
            {t("library.welcome.title")}
          </h2>
          <p className="m-0 max-w-2xl text-[13.5px] leading-relaxed text-ink2">
            {t(ready ? "library.welcome.ready" : "library.welcome.body")}
          </p>
        </div>
        <Button
          variant={ready ? "prominent" : "ghost"}
          size="sm"
          className="rounded-full"
          onClick={() => {
            app.setPreferences({ welcomeClosed: true });
          }}
        >
          {t("library.welcome.close")}
        </Button>
      </div>
      <ol className="m-0 grid list-none gap-2.5 p-0">
        <WelcomeStep done={model} step={1} label={t("library.welcome.provider")}>
          {shell.canOpenCredentials && (
            <Button
              variant="outline"
              size="sm"
              className="rounded-full"
              onClick={() => {
                shell.openCredentials();
              }}
            >
              <KeyRoundIcon className="size-3.5" />
              {t("library.welcome.addProvider")}
            </Button>
          )}
        </WelcomeStep>
        <WelcomeStep done={imported} step={2} label={t("library.welcome.import")}>
          <Button
            variant="outline"
            size="sm"
            className="rounded-full"
            onClick={() => {
              onImport("file");
            }}
          >
            <FileIcon className="size-3.5" />
            {t("import.file")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="rounded-full"
            onClick={() => {
              onImport("folder");
            }}
          >
            <FolderIcon className="size-3.5" />
            {t("import.folder")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="rounded-full"
            onClick={() => {
              onImport("address");
            }}
          >
            <GlobeIcon className="size-3.5" />
            {t("import.address")}
          </Button>
        </WelcomeStep>
      </ol>
    </section>
  );
}

function WelcomeStep({
  done,
  step,
  label,
  children,
}: {
  done: boolean;
  step: number;
  label: string;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <li className="flex flex-wrap items-center gap-2.5 rounded-[12px] border border-line bg-paper px-3.5 py-2.5 text-[13px]">
      <span
        aria-hidden="true"
        className={
          done
            ? "grid size-5 shrink-0 place-items-center rounded-full bg-accent text-accent-fg"
            : "grid size-5 shrink-0 place-items-center rounded-full border border-line-strong text-[11px] font-semibold text-ink2 tabular-nums"
        }
      >
        {done ? <CheckIcon className="size-3" /> : step}
      </span>
      <span className="min-w-40 flex-1 font-medium text-ink">
        {label}
        {done && <span className="sr-only"> ({t("library.welcome.done")})</span>}
      </span>
      {!done && <div className="flex flex-wrap gap-1.5">{children}</div>}
    </li>
  );
}
