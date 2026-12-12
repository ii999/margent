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
  NetworkIcon,
  QrCodeIcon,
  RefreshCwIcon,
  SmartphoneIcon,
  WifiIcon,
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
      return "phones.error.address";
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

function PairingIllustration({ paired }: { paired: boolean }) {
  return (
    <svg viewBox="0 0 204 144" className="w-full max-w-52 text-accent" aria-hidden="true">
      <circle cx="104" cy="72" r="70" fill="currentColor" opacity=".07" />
      <ellipse cx="101" cy="127" rx="86" ry="5" fill="currentColor" opacity=".1" />
      <g stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M76 96v20l-16 6h62l-16-6V96" fill="var(--accent-tint)" />
        <rect x="15" y="25" width="151" height="79" rx="7" fill="var(--surface)" />
        <path d="M15 93h150" />
        <path
          d="M90 49q-16-11-36-5v34q20-6 36 5 16-11 36-5V44q-20-6-36 5Z"
          fill="var(--accent-tint)"
        />
        <path
          d="M90 49v34m-28-31q10-2 20 2m-20 6q10-2 20 2m-20 6q6-1 12 0m24-14q10-4 20-2m-20 10q10-4 20-2m-20 10q6-3 12-2"
          strokeWidth="2"
        />
        <rect x="135" y="46" width="46" height="81" rx="8" fill="var(--surface)" />
        <path d="M153 52h10m-12 69h14" />
      </g>
      <circle cx="158" cy="86" r="15" fill="currentColor" />
      {paired ? (
        <CheckIcon x="148" y="76" width="20" height="20" color="var(--accent-fg)" />
      ) : (
        <WifiIcon x="148" y="76" width="20" height="20" color="var(--accent-fg)" />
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
  const problem =
    status &&
    (problemMessage(status) ??
      (!draft?.tunnel && !status.addresses.length ? "phones.error.empty" : undefined));
  const port = draft && /^\d{1,5}$/u.test(draft.port) ? Number(draft.port) : 0;
  const invalid = !!draft && (port < 1024 || port > 65535);
  const publicOrigin = draft?.publicOrigin.trim().toLowerCase().replace(/\/$/u, "") ?? "";
  const invalidOrigin = !!draft?.tunnel && !isMobilePublicOrigin(publicOrigin);
  const endpoint =
    !draft || invalid || invalidOrigin
      ? null
      : draft.tunnel
        ? { address: "127.0.0.1", port, publicOrigin }
        : draft.address && status?.addresses.includes(draft.address)
          ? { address: draft.address, port }
          : null;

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
  const time = `${String(Math.floor(remaining / 60))}:${String(remaining % 60).padStart(2, "0")}`;
  const title = paired
    ? t("phones.paired", { name: paired.name })
    : image
      ? t("phones.scan")
      : expired
        ? t("phones.expired")
        : t("phones.title");

  return (
    <>
      <section className="settings-panel flex min-w-0 items-center gap-6 px-6 py-5 max-[540px]:flex-col max-[540px]:gap-3 max-[540px]:px-4">
        <div className="flex w-[40%] max-w-60 shrink-0 justify-center max-[540px]:w-full">
          {image ? (
            <svg
              ref={qr}
              viewBox={`0 0 ${String(image.size)} ${String(image.size)}`}
              role="img"
              aria-label={t("phones.code")}
              shapeRendering="crispEdges"
              className="aspect-square w-full rounded-md border border-line bg-white forced-color-adjust-none"
            >
              <path d={image.path} fill="black" />
            </svg>
          ) : (
            <PairingIllustration paired={!!paired} />
          )}
        </div>
        <div className="grid min-w-0 flex-1 justify-items-start gap-3">
          <div className="grid gap-1.5">
            <h2 className="text-[17px] font-semibold wrap-anywhere" aria-live="polite">
              {title}
            </h2>
            <p className="text-[13px] leading-relaxed text-ink2">
              {t(paired ? "phones.success" : image ? "phones.scanHint" : "phones.description")}
            </p>
          </div>
          {image && (
            <span
              role="timer"
              className="flex items-center gap-1.5 text-[13px] font-medium text-accent tabular-nums"
            >
              <ClockIcon className="size-3.5" aria-hidden="true" />
              {t("phones.expires", { time })}
            </span>
          )}
          <div className="flex flex-wrap gap-2">
            {image && (
              <Button
                variant="prominent"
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
              disabled={disabled || !endpoint || (!online && enabled)}
              onClick={() => {
                if (online && unchanged) void run({ action: "pair" });
                else if (endpoint) void run({ action: "configure", endpoint }, true);
              }}
            >
              {image || expired ? (
                <RefreshCwIcon aria-hidden="true" />
              ) : (
                <QrCodeIcon aria-hidden="true" />
              )}
              {t(
                !enabled
                  ? "phones.enablePair"
                  : !unchanged
                    ? "phones.applyPair"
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
                        ? saved?.publicOrigin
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
            disabled={disabled || (!enabled && !endpoint)}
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
                {enabled && saved ? mobileOrigin(saved) : endpoint && mobileOrigin(endpoint)}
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
                  if (enabled && endpoint && !disabled && !(online && unchanged))
                    void run({ action: "configure", endpoint });
                }}
              >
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
                      value={draft.publicOrigin}
                      aria-invalid={invalidOrigin}
                      aria-describedby={originHintId}
                      onChange={(event) => {
                        setDraft({ ...draft, publicOrigin: event.target.value });
                      }}
                    />
                  </label>
                ) : (
                  status.addresses.length > 0 && (
                    <div className="grid min-w-0 flex-[1_1_11rem] gap-1.5">
                      <label htmlFor={addressId}>{t("phones.address")}</label>
                      <PreferenceSelect
                        id={addressId}
                        ariaLabel={t("phones.address")}
                        fullWidth
                        value={draft.address}
                        disabled={disabled}
                        options={status.addresses.map((address) => ({
                          label: address,
                          value: address,
                        }))}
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
                {enabled && (
                  <Button
                    type="submit"
                    variant="outline"
                    disabled={disabled || !endpoint || (online && unchanged)}
                  >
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
