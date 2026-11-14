import type { ConnectionState } from "./connection.js";
import { useT } from "./i18n/i18n.js";

/** A line that tells the reader the service cannot be reached while the connection is down. */
export function ConnectionNotice({ state }: { state: ConnectionState }) {
  const t = useT();
  if (state === "connected") {
    return null;
  }
  return (
    <p
      role="status"
      className="m-0 border-b border-line bg-warn-tint px-4 py-2 text-[13px] text-warn"
    >
      {t("connection.lost")}
    </p>
  );
}
