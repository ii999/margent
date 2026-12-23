import { createContext, useContext, useEffect, useState } from "react";
import { WifiOffIcon } from "lucide-react";
import type { ConnectionState } from "./connection.js";
import { useT } from "./i18n/i18n.js";
import { onCacheIssue } from "./mobile-cache.js";

export const OfflineContext = createContext(false);
export function useOffline() {
  return useContext(OfflineContext);
}

/** A pill notice that tells the reader the service cannot be reached while the connection is down. */
export function ConnectionNotice({ state }: { state: ConnectionState }) {
  const t = useT();
  if (state === "connected") {
    return null;
  }
  return (
    <p
      role="status"
      className="mx-auto m-0 flex w-full max-w-[740px] items-center gap-2 rounded-full border border-warn/30 bg-warn-tint px-4 py-2 text-[13px] text-warn shadow-[var(--card-shadow)]"
    >
      <WifiOffIcon className="size-3.5 shrink-0" aria-hidden="true" />
      <span>{t("connection.lost")}</span>
    </p>
  );
}

/** Wait out short interruptions. Retries and page turns never restart the notice. */
export function MobileConnectionNotice({
  offline,
  reading,
}: {
  offline: boolean;
  reading: boolean;
}) {
  const t = useT();
  const [message, setMessage] = useState<
    "connection.offline" | "connection.saveFailed" | "reader.chapterOffline"
  >();
  useEffect(() => {
    let timer: number | undefined;
    const show = (key: NonNullable<typeof message>) => {
      window.clearTimeout(timer);
      setMessage(key);
      timer = window.setTimeout(() => {
        setMessage(undefined);
      }, 3200);
    };
    if (offline)
      timer = window.setTimeout(() => {
        show("connection.offline");
      }, 1000);
    else setMessage(undefined);
    const unsubscribe = onCacheIssue((issue) => {
      show(issue === "save" ? "connection.saveFailed" : "reader.chapterOffline");
    });
    return () => {
      unsubscribe();
      window.clearTimeout(timer);
    };
  }, [offline]);
  // The shell already insets #root. Keep passive status in the page margin, clear of the text.
  const inMargin = reading && message === "connection.offline";
  return (
    <div
      role="status"
      className={`pointer-events-none fixed z-50 flex justify-center ${inMargin ? "right-3 bottom-4" : "inset-x-4 bottom-20"}`}
    >
      <span
        className={`inline-flex max-w-full items-center gap-1.5 rounded-2xl text-xs text-ink2 transition-opacity duration-150 motion-reduce:transition-none ${inMargin ? "bg-paper/95 p-1.5" : "bg-surface/95 px-3 py-1.5 shadow-[var(--card-shadow)]"} ${message ? "opacity-100" : "opacity-0"}`}
      >
        {message === "connection.offline" && (
          <WifiOffIcon className="size-3.5 shrink-0" aria-hidden="true" />
        )}
        {message && <span className={inMargin ? "sr-only" : undefined}>{t(message)}</span>}
      </span>
    </div>
  );
}
