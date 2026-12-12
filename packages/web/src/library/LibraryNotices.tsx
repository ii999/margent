import { XIcon, DownloadIcon, FileIcon, FolderIcon, GlobeIcon, KeyRoundIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { AppContext } from "../App.js";
import { Button } from "../components/ui/button.js";
import { GlassPill } from "../components/ui/glass.js";
import { actionLabel, useT } from "../i18n/i18n.js";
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

/** Import is independent of model setup. Keep it available after the setup note is dismissed. */
export function LibraryIntroduction({
  app,
  empty,
  onImport,
}: {
  app: AppContext;
  empty: boolean;
  onImport: (kind: "file" | "folder" | "address") => void;
}) {
  const t = useT();
  const model = useModelAvailable(app.connection);
  const mobile = shell.isMobileClient;
  const showSetup =
    !mobile && shell.canOpenCredentials && model === false && !app.preferences.welcomeClosed;
  if (!empty && !showSetup) return null;
  const dismiss = () => {
    app.setPreferences({ welcomeClosed: true });
  };
  const setup = showSetup && (
    <div className="shelf-setup">
      <KeyRoundIcon aria-hidden="true" className="size-4 shrink-0 text-ink2" />
      <p>{t("library.welcome.body")}</p>
      <Button
        variant="outline"
        className="rounded-full"
        onClick={() => {
          shell.openCredentials();
        }}
      >
        {t("library.welcome.addProvider")}
      </Button>
      <Button variant="ghost" size="icon" aria-label={t("library.welcome.close")} onClick={dismiss}>
        <XIcon />
      </Button>
    </div>
  );
  if (!empty) return setup;
  return (
    <section aria-labelledby="welcome-title" className="shelf-empty">
      <svg className="shelf-mark" viewBox="0 0 160 156" aria-hidden="true">
        <path fill="#15443e" d="M0 133V30L50 6l54 48 56-32v106l-56 28-54-47Z" />
        <path fill="#19645e" d="M0 127V24L50 0v104Z" />
        <path fill="#419489" d="M50 0l54 47v103l-54-46Z" />
        <path fill="#104e49" d="M104 47l56-31v105l-56 29Z" />
        <path fill="#f7efcf" d="m129 33 13-7v47l-7-2-6 10Z" />
      </svg>
      <h2 id="welcome-title">{t(showSetup ? "library.welcome.title" : "library.empty.title")}</h2>
      <p>{t(mobile ? "library.empty.mobile" : "library.empty.body")}</p>
      <div className="shelf-actions">
        {!mobile && (
          <>
            <Button
              variant="prominent"
              onClick={() => {
                onImport("file");
              }}
            >
              <FileIcon />
              {t("library.addFile")}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                onImport("folder");
              }}
            >
              <FolderIcon />
              {t("library.addFolder")}
            </Button>
          </>
        )}
        <Button
          variant={mobile ? "prominent" : "outline"}
          onClick={() => {
            onImport("address");
          }}
        >
          <GlobeIcon />
          {mobile
            ? t("import.address.title")
            : actionLabel(t("import.address"), shell.usesNativeChrome)}
        </Button>
      </div>
      {setup}
    </section>
  );
}
