import {
  MOBILE_CODE_TTL_MS,
  mobileOrigin,
  type MobileEndpoint,
  type MobileHostStatus,
} from "@margent/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MessageKey } from "../i18n/i18n.js";
import { shell, type PhoneRequest, type PhoneSettingsReply } from "../shell.js";

interface Draft {
  address: string;
  port: string;
  automatic: boolean;
  tunnel: boolean;
  publicOrigin: string;
}
type Action = PhoneRequest["action"];
type Pairing =
  | {
      kind: "code";
      image: NonNullable<PhoneSettingsReply["code"]>;
      expires: number;
      origin: string;
      ids: string[];
    }
  | { kind: "paired"; id: string }
  | { kind: "expired" };

function updateDraft(
  current: Draft | null,
  status: MobileHostStatus,
  suggested: MobileEndpoint | null,
): Draft | null {
  if (current?.address && !current.automatic && !current.tunnel) return current;
  if (current && status.addresses.includes(current.address)) return current;
  const saved = status.endpoint ?? suggested;
  const address =
    saved && !saved.publicOrigin && saved.address !== "auto" && !current
      ? saved.address
      : (status.addresses.find((value) => !value.includes(":")) ?? status.addresses[0]);
  return {
    address: address ?? "",
    port: current?.port ?? String(saved?.port ?? 48620),
    automatic: current?.automatic ?? (!status.endpoint || status.endpoint.address === "auto"),
    tunnel: current?.tunnel ?? !!saved?.publicOrigin,
    publicOrigin: current?.publicOrigin ?? saved?.publicOrigin ?? "",
  };
}

function updatePairing(
  current: Pairing | null,
  { status, code }: PhoneSettingsReply,
  requestedAt: number,
): Pairing | null {
  if (!status.online || !status.endpoint) return null;
  const local = status.localEndpoint && mobileOrigin(status.localEndpoint);
  const origin = status.domainOnline || !local ? mobileOrigin(status.endpoint) : local;
  if (code && status.pairingCodeActive) {
    return {
      kind: "code",
      image: code,
      expires: requestedAt + MOBILE_CODE_TTL_MS,
      origin,
      ids: status.devices.map((device) => device.id),
    };
  }
  if (!current || current.kind === "expired") return current;
  if (current.kind === "paired") {
    return status.devices.some((device) => device.id === current.id) ? current : null;
  }
  // An existing LAN code stays valid when the relay becomes available for new codes.
  if (current.origin !== origin && current.origin !== local) return null;
  if (status.pairingCodeActive) return current;
  const added = status.devices.find((device) => !current.ids.includes(device.id));
  return added ? { kind: "paired", id: added.id } : { kind: "expired" };
}

export function usePhoneSettings() {
  const [status, setStatus] = useState<MobileHostStatus>();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<MessageKey>();
  const [copiedUntil, setCopiedUntil] = useState(0);
  const [now, setNow] = useState(Date.now);
  const pending = useRef<Action | null>(null);
  const generation = useRef(0);
  const suggestPort = useRef(true);

  // A click can supersede a poll. Never let its older snapshot undo a change or revive a code.
  const run = useCallback(async (request: PhoneRequest, showCode = false) => {
    if (pending.current && (pending.current !== "status" || request.action === "status")) return;
    const id = ++generation.current;
    let action = request.action;
    pending.current = action;
    if (action !== "status") {
      setBusy(true);
      setError(undefined);
      setCopiedUntil(0);
      if (action === "configure") setPairing(null);
    }
    let requestedAt = Date.now();
    try {
      let reply = await shell.phoneSettings(request);
      if (id !== generation.current) return;
      if (showCode && reply?.status.online) {
        setStatus(reply.status);
        action = "pair";
        requestedAt = Date.now();
        reply = await shell.phoneSettings({ action });
        if (id !== generation.current) return;
      }
      if (!reply) throw new Error("Phone settings unavailable");
      const { status, suggested } = reply;
      suggestPort.current = !status.endpoint && status.addresses.length === 0;
      setUnavailable(false);
      setStatus(status);
      setDraft((previous) => updateDraft(previous, status, suggested));
      setPairing((previous) => updatePairing(previous, reply, requestedAt));
      if (action === "copy") {
        if (reply.copied) setCopiedUntil(Date.now() + 2000);
        else setError("phones.error.copy");
      }
      setNow(Date.now());
    } catch {
      if (id !== generation.current) return;
      if (action !== "copy") setPairing(null);
      if (action === "status") setUnavailable(true);
      else setError(`phones.error.${action}`);
    } finally {
      if (id === generation.current) {
        pending.current = null;
        setBusy(false);
      }
    }
  }, []);

  useEffect(() => {
    const refresh = () => {
      if (document.hidden) return;
      setNow(Date.now());
      void run({ action: "status", suggestPort: suggestPort.current });
    };
    refresh();
    const timer = window.setInterval(refresh, 1000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      generation.current++;
      pending.current = null;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [run]);

  const active = pairing?.kind === "code" ? pairing : null;
  const remaining = active ? Math.max(0, Math.ceil((active.expires - now) / 1000)) : 0;
  const paired =
    pairing?.kind === "paired"
      ? status?.devices.find((device) => device.id === pairing.id)
      : undefined;
  return {
    status,
    draft,
    setDraft,
    resetDraft: () => {
      if (status) setDraft(updateDraft(null, status, null));
      setError(undefined);
    },
    run,
    busy,
    unavailable,
    error,
    copied: now < copiedUntil,
    paired,
    remaining,
    image: remaining ? active?.image : undefined,
    expired: pairing?.kind === "expired" || (active !== null && !remaining),
  };
}
