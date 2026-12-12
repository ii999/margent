import {
  isMobilePublicOrigin,
  mobileOrigin,
  type MobileDevice,
  type MobileHostStatus,
} from "@margent/protocol";
import {
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  CopyIcon,
  LoaderCircleIcon,
  NetworkIcon,
  QrCodeIcon,
  RefreshCwIcon,
  SmartphoneIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../components/ui/button.js";
import { Input } from "../components/ui/input.js";
import { PreferenceSelect } from "../components/ui/preference-select.js";
import { Switch } from "../components/ui/switch.js";
import { useT, type MessageKey } from "../i18n/i18n.js";
import { usePhoneSettings } from "./usePhoneSettings.js";

function problemMessage(status: MobileHostStatus): MessageKey | undefined {
  switch (status.problem) {
    case "Selected port is already in use.":
      return "phones.error.port";
    case "Selected address is unavailable.":
      return status.endpoint?.address === "auto" ? "phones.waiting" : "phones.error.address";
    case "Cannot inspect network addresses.":
      return "phones.error.network";
    case "Invalid desktop TLS identity.":
    case "Desktop TLS identity is unavailable.":
      return "phones.error.identity";
    case "Cannot read mobile access settings.":
    case "Cannot commit mobile access settings.":
      return "phones.error.storage";
    default:
      if (status.problem) return "phones.error.start";
      return undefined;
  }
}

function PairingIllustration({ paired, expired }: { paired: boolean; expired: boolean }) {
  return (
    <svg viewBox="0 0 172 130" className="w-full max-w-44 text-accent" aria-hidden="true">
      <circle cx="86" cy="65" r="64" fill="currentColor" opacity=".07" />
      <g stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M65 94h14v11H65z" fill="currentColor" opacity=".68" />
        <path d="M51 106h42" />
        <rect x="7" y="13" width="130" height="82" rx="9" fill="var(--paper)" />
        <path
          d="M42 43q-7-5-16-3v26q9-2 16 3 7-5 16-3V40q-9-2-16 3Zm0 0v26"
          fill="var(--accent-tint)"
        />
        <path d="M70 46h32M70 54h24M70 62h28" opacity=".48" strokeWidth="3" />
        <rect x="115" y="41" width="45" height="81" rx="10" fill="var(--paper)" />
        <path d="M132 49h11m-13 66h15" />
      </g>
      {paired ? (
        <CheckIcon x="125" y="69" width="25" height="25" />
      ) : expired ? (
        <ClockIcon x="125" y="69" width="25" height="25" />
      ) : (
        <path
          d="M138 74q-5-3-11-1v16q6-2 11 1 5-3 11-1V73q-6-2-11 1Zm0 0v16"
          stroke="currentColor"
          strokeWidth="2"
          fill="none"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

function DeviceRow({
  device,
  disabled,
  onRemove,
}: {
  device: MobileDevice;
  disabled: boolean;
  onRemove: () => void;
}) {
  const t = useT();
  const [confirm, setConfirm] = useState(false);
  const remove = useRef<HTMLButtonElement>(null);
  const promptId = useId();

  return (
    <li className="settings-row text-[13px]">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <SmartphoneIcon className="size-4 shrink-0 text-ink2" aria-hidden="true" />
        <span className="wrap-anywhere" id={promptId}>
          {confirm ? t("phones.confirm", { name: device.name }) : device.name}
        </span>
      </div>
      <div className="flex gap-2">
        <Button
          ref={remove}
          variant={confirm ? "destructive" : "outline"}
          disabled={disabled}
          aria-label={t("phones.removeName", { name: device.name })}
          onClick={() => {
            if (confirm) onRemove();
            else setConfirm(true);
          }}
        >
          {t("phones.remove")}
        </Button>
        {confirm && (
          <Button
            autoFocus
            variant="outline"
            disabled={disabled}
            aria-describedby={promptId}
            onClick={() => {
              setConfirm(false);
              remove.current?.focus();
            }}
          >
            {t("phones.cancel")}
          </Button>
        )}
      </div>
    </li>
  );
}

export function PhoneSettings() {
  const t = useT();
  const {
    status,
    draft,
    setDraft,
    resetDraft,
    run,
    busy,
    unavailable,
    error,
    copied,
    image: issuedImage,
    remaining,
    expired,
    paired: pairedDevice,
  } = usePhoneSettings();
  const details = useRef<HTMLDetailsElement>(null);
  const qr = useRef<SVGSVGElement>(null);
  const addressId = useId();
  const hintId = useId();
  const originHintId = useId();
  const missingAddress =
    !!draft && !draft.tunnel && !draft.automatic && !status?.addresses.includes(draft.address);
  const problem =
    status &&
    (problemMessage(status) ??
      (!draft?.tunnel && !status.addresses.length
        ? "phones.error.empty"
        : missingAddress
          ? "phones.error.address"
          : undefined));
  const port = draft && /^\d{1,5}$/u.test(draft.port) ? Number(draft.port) : 0;
  const invalid = !!draft && (port < 1024 || port > 65535);
  const publicOrigin = draft?.publicOrigin.trim().toLowerCase().replace(/\/$/u, "") ?? "";
  const invalidOrigin = !!draft?.tunnel && !isMobilePublicOrigin(publicOrigin);
  const address = draft?.automatic ? "auto" : draft?.tunnel ? "127.0.0.1" : draft?.address;
  const endpoint =
    !address || invalid || invalidOrigin
      ? null
      : { address, port, ...(draft?.tunnel ? { publicOrigin } : {}) };

  const saved = status?.endpoint;
  const unchanged =
    !!saved &&
    saved.address === endpoint?.address &&
    saved.port === port &&
    saved.publicOrigin === endpoint.publicOrigin;
  const image = unchanged ? issuedImage : undefined;
  const paired = unchanged ? pairedDevice : undefined;

  useEffect(() => {
    if (details.current && (problem || invalid)) details.current.open = true;
  }, [problem, invalid]);

  useEffect(() => {
    if (image) qr.current?.scrollIntoView({ block: "nearest" });
  }, [image]);

  if (!status) {
    return (
      <p role="status" className="text-[13px] text-ink2">
        {t(unavailable ? "phones.unavailable" : "phones.loading")}
      </p>
    );
  }
  const { enabled, online, devices } = status;
  const disabled = busy || unavailable;
  const canConfigure =
    !!endpoint && !missingAddress && (status.addresses.length > 0 || !!endpoint.publicOrigin);
  const time = `${String(Math.floor(remaining / 60))}:${String(remaining % 60).padStart(2, "0")}`;
  const changed = enabled && !unchanged;
  const title = paired
    ? t("phones.paired", { name: paired.name })
    : image
      ? t("phones.scan")
      : expired
        ? t("phones.expired")
        : t("phones.title");

  return (
    <>
      <section className="settings-panel mobile-pairing" data-code={!!image} aria-busy={busy}>
        <div className="mobile-pairing-visual">
          {image ? (
            <svg
              ref={qr}
              viewBox={`0 0 ${String(image.size)} ${String(image.size)}`}
              role="img"
              aria-label={t("phones.code")}
              shapeRendering="crispEdges"
              className="aspect-square w-full rounded-[10px] border border-line bg-white forced-color-adjust-none"
            >
              <path d={image.path} fill="black" />
            </svg>
          ) : (
            <PairingIllustration paired={!!paired} expired={expired} />
          )}
        </div>
        <div className="grid min-w-0 flex-1 justify-items-start gap-3">
          <div className="grid w-full min-w-0 gap-1.5">
            <h2 className="text-[17px] font-semibold wrap-anywhere" aria-live="polite">
              {title}
            </h2>
            <p className="text-[13px] leading-relaxed text-ink2">
              {t(
                paired
                  ? "phones.success"
                  : image
                    ? "phones.scanHint"
                    : expired
                      ? "phones.expiredHint"
                      : "phones.description",
              )}
            </p>
          </div>
          {image && (
            <span
              role="timer"
              className={`flex items-center gap-2 text-[13px] font-medium tabular-nums ${remaining <= 20 ? "text-warn" : "text-accent"}`}
            >
              <svg
                className="size-4 -rotate-90"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <circle cx="8" cy="8" r="6" opacity=".18" />
                <circle
                  cx="8"
                  cy="8"
                  r="6"
                  pathLength="120"
                  strokeDasharray={String(remaining) + " 120"}
                  strokeLinecap="round"
                />
              </svg>
              {t("phones.expires", { time })}
            </span>
          )}
          <div className="flex flex-wrap gap-2">
            {image && (
              <Button
                variant="outline"
                disabled={disabled}
                onClick={() => void run({ action: "copy", codeId: image.id })}
              >
                {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
                <span className="inline-grid" aria-live="polite">
                  <span
                    className="col-start-1 row-start-1"
                    style={{ visibility: copied ? "hidden" : "visible" }}
                  >
                    {t("phones.copy")}
                  </span>
                  <span
                    className="col-start-1 row-start-1"
                    style={{ visibility: copied ? "visible" : "hidden" }}
                  >
                    {t("phones.copied")}
                  </span>
                </span>
              </Button>
            )}
            <Button
              variant={image ? "outline" : "prominent"}
              disabled={disabled || !canConfigure}
              onClick={() => {
                if (online && unchanged) void run({ action: "pair" });
                else if (endpoint) void run({ action: "configure", endpoint }, true);
              }}
            >
              {busy ? (
                <LoaderCircleIcon aria-hidden="true" className="motion-safe:animate-spin" />
              ) : image || expired || (enabled && !online) ? (
                <RefreshCwIcon aria-hidden="true" />
              ) : (
                <QrCodeIcon aria-hidden="true" />
              )}
              {t(
                !enabled
                  ? "phones.enablePair"
                  : !unchanged
                    ? "phones.applyPair"
                    : !online
                      ? "phones.retryPair"
                      : paired
                        ? "phones.another"
                        : image || expired
                          ? "phones.renew"
                          : "phones.show",
              )}
            </Button>
          </div>
          {(error === "phones.error.pair" || (image && error === "phones.error.copy")) && (
            <p role="alert" className="text-[13px] text-warn">
              {t(error)}
            </p>
          )}
        </div>
      </section>

      <div className="settings-group min-w-0 text-[13px]">
        <div className="settings-row">
          <div className="grid gap-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h3>{t("phones.access")}</h3>
              <span role="status" className={online && !unavailable ? "text-accent" : "text-ink2"}>
                {t(
                  unavailable
                    ? "phones.unavailable"
                    : !enabled
                      ? "phones.off"
                      : online
                        ? (status.domainOnline ?? !!saved?.publicOrigin)
                          ? "phones.tunnelReady"
                          : "phones.online"
                        : "phones.offline",
                )}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-ink2">{t("phones.accessHint")}</p>
          </div>
          <Switch
            checked={enabled}
            aria-label={t("phones.access")}
            disabled={disabled || (!enabled && !canConfigure)}
            onCheckedChange={(checked) =>
              void run({ action: "configure", endpoint: checked ? endpoint : null })
            }
          />
        </div>
        <details ref={details} className="settings-disclosure group">
          <summary className="settings-disclosure-summary">
            <span className="flex shrink-0 items-center gap-2 font-medium">
              <NetworkIcon className="size-4 text-ink2" aria-hidden="true" />
              {t("phones.network")}
            </span>
            <span className="flex min-w-0 items-center gap-3 text-ink2">
              <span className="truncate tabular-nums">
                {!endpoint
                  ? t("phones.attention")
                  : changed
                    ? t("phones.unsaved")
                    : draft?.automatic
                      ? t(draft.tunnel ? "phones.both" : "phones.automatic")
                      : mobileOrigin(endpoint)}
              </span>
              <ChevronDownIcon
                className="size-4 shrink-0 group-open:rotate-180 motion-safe:transition-transform"
                aria-hidden="true"
              />
            </span>
          </summary>
          <div className="settings-disclosure-body">
            {problem && (
              <p role="alert" className="text-warn">
                {t(problem)}
              </p>
            )}
            {draft && (
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (enabled && endpoint && canConfigure && !disabled && !(online && unchanged))
                    void run({ action: "configure", endpoint });
                }}
              >
                <div className="flex w-full items-center justify-between gap-3">
                  <div className="grid gap-1">
                    <span>{t("phones.automatic")}</span>
                    <span className="text-xs text-ink2">{t("phones.automaticHint")}</span>
                  </div>
                  <Switch
                    checked={draft.automatic}
                    disabled={disabled}
                    aria-label={t("phones.automatic")}
                    onCheckedChange={(automatic) => {
                      setDraft({ ...draft, automatic });
                    }}
                  />
                </div>
                <div className="flex w-full items-center justify-between gap-3">
                  <span>{t("phones.tunnel")}</span>
                  <Switch
                    checked={draft.tunnel}
                    disabled={disabled}
                    aria-label={t("phones.tunnel")}
                    onCheckedChange={(tunnel) => {
                      setDraft({ ...draft, tunnel });
                    }}
                  />
                </div>
                {draft.tunnel ? (
                  <label className="grid min-w-0 flex-[1_1_11rem] gap-1.5">
                    {t("phones.publicOrigin")}
                    <Input
                      type="url"
                      placeholder="https://books.example.com"
                      maxLength={262}
                      spellCheck={false}
                      disabled={disabled}
                      autoFocus
                      value={draft.publicOrigin}
                      aria-invalid={invalidOrigin && !!draft.publicOrigin}
                      aria-describedby={originHintId}
                      onChange={(event) => {
                        setDraft({ ...draft, publicOrigin: event.target.value });
                      }}
                    />
                  </label>
                ) : (
                  !draft.automatic &&
                  draft.address && (
                    <div className="grid min-w-0 flex-[1_1_11rem] gap-1.5">
                      <label htmlFor={addressId}>{t("phones.address")}</label>
                      <PreferenceSelect
                        id={addressId}
                        ariaLabel={t("phones.address")}
                        fullWidth
                        value={draft.address}
                        disabled={disabled}
                        options={[
                          ...(missingAddress
                            ? [{ label: draft.address, value: draft.address, disabled: true }]
                            : []),
                          ...status.addresses.map((address) => ({
                            label: address,
                            value: address,
                          })),
                        ]}
                        onValueChange={(address) => {
                          setDraft({ ...draft, address });
                        }}
                      />
                    </div>
                  )
                )}
                <label className="grid w-24 gap-1.5">
                  {t("phones.port")}
                  <Input
                    inputMode="numeric"
                    maxLength={5}
                    disabled={disabled}
                    value={draft.port}
                    aria-invalid={invalid}
                    aria-describedby={invalid ? hintId : undefined}
                    onChange={(event) => {
                      setDraft({ ...draft, port: event.target.value });
                    }}
                  />
                </label>
                {changed && (
                  <Button type="button" variant="outline" disabled={disabled} onClick={resetDraft}>
                    {t("phones.reset")}
                  </Button>
                )}
                {enabled && (!online || changed) && (
                  <Button type="submit" variant="prominent" disabled={disabled || !canConfigure}>
                    {t(unchanged && !online ? "phones.retry" : "phones.apply")}
                  </Button>
                )}
                {draft.tunnel && (
                  <div
                    id={originHintId}
                    className="grid w-full gap-1 text-xs leading-relaxed text-ink2"
                  >
                    {invalidOrigin && draft.publicOrigin && (
                      <p role="alert" className="text-warn">
                        {t("phones.invalidOrigin")}
                      </p>
                    )}
                    {!invalid && (
                      <p className="select-text wrap-anywhere">
                        {t("phones.tunnelHint", { target: "http://127.0.0.1:" + String(port) })}
                      </p>
                    )}
                  </div>
                )}
              </form>
            )}
            {enabled && unchanged && draft?.automatic && status.localEndpoint && (
              <p className="flex min-w-0 items-center gap-2 text-xs text-ink2">
                <NetworkIcon className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="select-text tabular-nums wrap-anywhere">
                  {mobileOrigin(status.localEndpoint)}
                </span>
              </p>
            )}
            {invalid && (
              <p role="alert" id={hintId} className="text-warn">
                {t("phones.invalidPort")}
              </p>
            )}
          </div>
        </details>
        {error === "phones.error.configure" && (
          <p role="alert" className="px-4 pb-3 text-warn">
            {t(error)}
          </p>
        )}
      </div>

      <section className="grid min-w-0 gap-2">
        <h3 className="px-1">{t("phones.devices")}</h3>
        {devices.length ? (
          <ul className="settings-group">
            {devices.map((device) => (
              <DeviceRow
                key={device.id}
                device={device}
                disabled={disabled}
                onRemove={() => void run({ action: "revoke", deviceId: device.id })}
              />
            ))}
          </ul>
        ) : (
          <p className="flex items-center gap-2 px-1 text-[13px] text-ink2">
            <SmartphoneIcon className="size-4" aria-hidden="true" />
            {t("phones.empty")}
          </p>
        )}
        {error === "phones.error.revoke" && (
          <p role="alert" className="text-[13px] text-warn">
            {t(error)}
          </p>
        )}
      </section>
    </>
  );
}
