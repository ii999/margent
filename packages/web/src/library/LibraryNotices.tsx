import type { SourceSummary } from "@interleaf/protocol";
import { CheckIcon, FileIcon, FolderIcon, GlobeIcon, KeyRoundIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { AppContext } from "../App.js";
import { Button } from "../components/ui/button.js";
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
    <div
      role="status"
      className="flex items-center gap-2 border-b border-line bg-surface px-4 py-2.5 text-[13px]"
    >
      <p className="m-0 min-w-0 flex-1">
        {t("library.update.notice", { version: update.version, current: update.current })}
      </p>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          shell.openExternal(update.url);
        }}
      >
        {t("library.update.download")}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          shell.dismissUpdate(update.version);
          setUpdate(null);
        }}
      >
        {t("action.dismiss")}
      </Button>
    </div>
  );
}

/**
 * The first-run panel: it leads the reader to add a model provider and to import a first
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
  // Once shown, the panel stays while the library is open, so that it can say Interleaf is ready.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (needed && !closed) setShown(true);
  }, [needed, closed]);
  if (!shown || closed || sources === undefined || model === undefined) return null;
  const imported = sources.length > 0;
  const ready = imported && model;
  return (
    <section
      aria-labelledby="welcome-title"
      className="mx-auto mb-6 grid max-w-[1100px] gap-3 rounded-lg border border-line bg-surface px-5 py-4"
    >
      <div className="flex items-start gap-3">
        <div className="grid min-w-0 flex-1 gap-1">
          <h2 id="welcome-title" className="m-0 text-[15px] font-semibold">
            {t("library.welcome.title")}
          </h2>
          <p className="m-0 text-[13px] text-ink2">
            {t(ready ? "library.welcome.ready" : "library.welcome.body")}
          </p>
        </div>
        <Button
          variant={ready ? "default" : "ghost"}
          size="sm"
          onClick={() => {
            app.setPreferences({ welcomeClosed: true });
          }}
        >
          {t("library.welcome.close")}
        </Button>
      </div>
      <ol className="m-0 grid list-none gap-2 p-0">
        <WelcomeStep done={model} label={t("library.welcome.provider")}>
          {shell.canOpenCredentials && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                shell.openCredentials();
              }}
            >
              <KeyRoundIcon />
              {t("library.welcome.addProvider")}
            </Button>
          )}
        </WelcomeStep>
        <WelcomeStep done={imported} label={t("library.welcome.import")}>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              onImport("file");
            }}
          >
            <FileIcon />
            {t("import.file")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              onImport("folder");
            }}
          >
            <FolderIcon />
            {t("import.folder")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              onImport("address");
            }}
          >
            <GlobeIcon />
            {t("import.address")}
          </Button>
        </WelcomeStep>
      </ol>
    </section>
  );
}

function WelcomeStep({
  done,
  label,
  children,
}: {
  done: boolean;
  label: string;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <li className="flex flex-wrap items-center gap-2 text-[13px]">
      <span
        aria-hidden="true"
        className={
          done
            ? "grid size-5 place-items-center rounded-full bg-ink text-paper"
            : "size-5 rounded-full border border-line"
        }
      >
        {done && <CheckIcon className="size-3" />}
      </span>
      <span className="min-w-40 flex-1 font-medium">
        {label}
        {done && <span className="sr-only"> ({t("library.welcome.done")})</span>}
      </span>
      {!done && children}
    </li>
  );
}
