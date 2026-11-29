import { WifiOffIcon } from "lucide-react";
import type { ConnectionState } from "./connection.js";
import { useT } from "./i18n/i18n.js";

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
