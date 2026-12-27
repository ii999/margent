/**
 * The agent's part of the settings: the model providers and the OpenAI-compatible endpoints the
 * reader added, with whether each has an API key, the model that operations use, and under a
 * privacy heading the notice about content sent to the providers, with the providers the reader
 * has agreed to.
 *
 * Keys and endpoints are added, edited, and removed in the shell's own window, which owns them;
 * the web core never receives a key and cannot change where one is sent.
 */

import { KeyRoundIcon, PlusIcon, ShieldCheckIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { call } from "../api.js";
import type { AppContext } from "../App.js";
import { Button } from "../components/ui/button.js";
import { PreferenceSelect } from "../components/ui/preference-select.js";
import { Switch } from "../components/ui/switch.js";
import { actionLabel, useT } from "../i18n/i18n.js";
import { useCompactLayout } from "../lib/compact.js";
import { cn } from "../lib/utils.js";
import { shell } from "../shell.js";
import { voiceChoice, voiceModelDescriptions, voiceModelOptions } from "../voice-preferences.js";

/** The value of `openCredentials` that opens the shell's form for a new endpoint. */
const NEW_ENDPOINT = "endpoint";

function VoiceSettings({ app }: { app: AppContext }) {
  const t = useT();
  const { status, failed, refresh } = app.agent;
  const { model, providerName, speaker, hasCredential } = voiceChoice(app.preferences, status);
  return (
    <section className="voice-settings grid gap-2.5">
      <h3 className="m-0 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
        {t("reader.voice")}
      </h3>
      <div className="settings-group">
        <div className="settings-row model-select-row">
          <span className="text-[13px] font-medium text-ink">{t("voice.model")}</span>
          <PreferenceSelect
            ariaLabel={t("voice.model")}
            value={model}
            onValueChange={(voiceModel) => {
              app.setPreferences({ voiceModel });
            }}
            options={voiceModelOptions}
          />
        </div>
        <div className="settings-row">
          <span className="text-[13px] font-medium text-ink">{t("voice.speaker")}</span>
          <Switch
            aria-label={t("voice.speaker")}
            checked={speaker}
            onCheckedChange={(voiceSpeaker) => {
              app.setPreferences({ voiceSpeaker });
            }}
          />
        </div>
      </div>
      <p className="m-0 text-xs leading-relaxed text-ink2">{t(voiceModelDescriptions[model])}</p>
      <p className="m-0 text-xs leading-relaxed text-ink">{t("voice.cost")}</p>
      {hasCredential === false && (
        <p className="m-0 text-xs leading-relaxed text-warn">
          {t("voice.missingKey", { provider: providerName })}
        </p>
      )}
      {failed && (
        <div className="flex items-center gap-2 text-xs text-warn">
          {t("voice.statusUnavailable")}
          <Button size="sm" variant="outline" onClick={refresh}>
            {t("voice.recheck")}
          </Button>
        </div>
      )}
    </section>
  );
}

export function AgentSettings({ app }: { readonly app: AppContext }) {
  const t = useT();
  const windows = shell.usesWindowsChrome;
  const compact = useCompactLayout();
  const { status, update } = app.agent;
  const signInRequired = useSyncExternalStore(
    shell.onSubscriptionWarnings,
    shell.subscriptionWarnings,
  );

  const setModel = (value: string): void => {
    const [provider, ...rest] = value.split("/");
    const id = rest.join("/");
    const model = value === "" || provider === undefined ? null : { provider, id };
    void call("setModel", {}, { model }).then(
      (value) => {
        update(value);
      },
      () => undefined,
    );
  };

  const agreed = status?.providers.filter((provider) => provider.agreed) ?? [];
  const names = agreed.map((provider) => provider.name).join(", ");
  const noticeProvider = names === "" ? t("settings.privacy.anyProvider") : names;
  const effective = status?.model;
  const modelLabel = (model: { provider: string; id: string; name?: string }) => {
    const provider = status?.providers.find((p) => p.id === model.provider);
    const name = model.name ?? model.id;
    return provider?.subscription
      ? t("settings.agent.planModel", { provider: provider.name, model: name })
      : `${provider?.name ?? model.provider} · ${name}`;
  };
  const effectiveName =
    effective === null || effective === undefined
      ? undefined
      : modelLabel(
          status?.models.find(
            (model) => model.provider === effective.provider && model.id === effective.id,
          ) ?? effective,
        );
  const saved = status?.chosen;
  const chosen =
    saved &&
    status.models.some((model) => model.provider === saved.provider && model.id === saved.id)
      ? `${saved.provider}/${saved.id}`
      : "";
  const automatic =
    chosen === "" && effectiveName
      ? t("settings.agent.defaultModel", { model: effectiveName })
      : t("settings.agent.automatic");

  const activeModel = (
    <>
      <div className="settings-group">
        <div className="settings-row model-select-row text-xs">
          <span className="text-[13px] font-medium text-ink">{t("settings.agent.model")}</span>
          {status === undefined || status.models.length === 0 ? (
            <span className="text-ink3">{t("settings.agent.noModel")}</span>
          ) : windows || compact ? (
            <PreferenceSelect
              ariaLabel={t("settings.agent.model")}
              fullWidth
              value={chosen}
              onValueChange={setModel}
              options={[
                {
                  value: "",
                  label: automatic,
                },
                ...status.models.map((model) => ({
                  value: `${model.provider}/${model.id}`,
                  label: modelLabel(model),
                })),
              ]}
            />
          ) : (
            <select
              aria-label={t("settings.agent.model")}
              className="preference-select h-8 max-w-[320px] rounded-[9px] border border-line bg-surface px-2.5 text-[13px] text-ink"
              value={chosen}
              onChange={(event) => {
                setModel(event.target.value);
              }}
            >
              <option value="">{automatic}</option>
              {status.models.map((model) => (
                <option
                  key={`${model.provider}/${model.id}`}
                  value={`${model.provider}/${model.id}`}
                >
                  {modelLabel(model)}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      {saved && chosen === "" && (
        <p role="status" className="m-0 text-xs leading-relaxed text-warn">
          {t("settings.agent.chosenUnavailable", { model: modelLabel(saved) })}
        </p>
      )}
    </>
  );
  const providers = status?.providers ?? [];
  const displayed = windows
    ? [...providers.filter((p) => p.subscription), ...providers.filter((p) => !p.subscription)]
    : providers;
  return (
    <>
      {windows ? activeModel : <VoiceSettings app={app} />}
      <section className="grid gap-2.5">
        <div className="grid gap-0.5">
          <h3 className="m-0 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
            {t("settings.agent")}
          </h3>
          <p className="m-0 text-xs text-ink2">
            {t(
              !shell.canOpenCredentials
                ? "settings.agent.remoteDescription"
                : windows
                  ? "settings.agent.windowsDescription"
                  : "settings.agent.description",
            )}
          </p>
        </div>

        {status !== undefined && status.providers.length > 0 && (
          <ul className="settings-group m-0 list-none p-0">
            {displayed.map((provider) => {
              const needsConsent = provider.endpoint !== undefined && !provider.agreed;
              const reconnect = provider.subscription && signInRequired.has(provider.id);
              const hasAccount = provider.hasCredential || reconnect;
              return (
                <li key={provider.id} className="settings-row">
                  <span className="min-w-0 flex-1 text-xs">
                    <span className="flex flex-wrap items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          reconnect
                            ? "bg-warn"
                            : needsConsent
                              ? "bg-reader-line"
                              : provider.hasCredential
                                ? "bg-accent"
                                : "bg-ink3/40",
                        )}
                      />
                      <span className="text-[13px] font-medium text-ink">{provider.name}</span>
                      <span aria-hidden="true" className="text-ink3">
                        ·
                      </span>
                      <span
                        className={cn(
                          "text-[12px]",
                          needsConsent || reconnect
                            ? "text-warn"
                            : provider.hasCredential
                              ? "font-medium text-accent"
                              : "text-ink3",
                        )}
                      >
                        {t(
                          provider.subscription
                            ? reconnect
                              ? "settings.agent.signInRequired"
                              : provider.hasCredential
                                ? "settings.agent.signedIn"
                                : "settings.agent.signedOut"
                            : provider.hasCredential
                              ? "settings.agent.hasKey"
                              : needsConsent
                                ? "settings.agent.endpointUnagreed"
                                : "settings.agent.noKey",
                        )}
                      </span>
                    </span>
                    {provider.endpoint !== undefined && (
                      <span className="mt-0.5 block truncate pl-4 font-mono text-[11.5px] text-ink3">
                        {provider.endpoint.baseUrl}
                      </span>
                    )}
                  </span>
                  {shell.canOpenCredentials && provider.endpoint !== undefined && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="rounded-full"
                      onClick={() => {
                        shell.openCredentials(provider.id);
                      }}
                    >
                      {actionLabel(t("settings.agent.editEndpoint"), windows)}
                    </Button>
                  )}
                  {shell.canOpenCredentials && provider.endpoint === undefined && hasAccount && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="rounded-full"
                      onClick={() => {
                        shell.openCredentials(provider.id);
                      }}
                    >
                      {actionLabel(
                        t(
                          provider.subscription
                            ? "settings.agent.reconnect"
                            : "settings.agent.editEndpoint",
                        ),
                        windows,
                      )}
                    </Button>
                  )}
                  {shell.canOpenCredentials && provider.endpoint === undefined && !hasAccount && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="rounded-full"
                      onClick={() => {
                        shell.openCredentials(provider.id);
                      }}
                    >
                      {actionLabel(
                        t(provider.subscription ? "settings.agent.signIn" : "settings.agent.add"),
                        windows,
                      )}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {status?.refusedEndpoints.map((refused, index) => (
          <p
            key={refused.id ?? `refused-${String(index)}`}
            role="alert"
            className="m-0 flex items-center gap-2 rounded-[12px] border border-warn/25 bg-warn-tint px-3 py-2 text-xs text-warn"
          >
            <span className="min-w-0 flex-1">
              {t("settings.agent.refused", {
                name: refused.name ?? t("settings.agent.refused.unnamed"),
                problem: t(`settings.agent.refused.${refused.problem}`),
              })}
            </span>
            {shell.canOpenCredentials && refused.id !== null && (
              <Button
                variant="ghost"
                size="sm"
                className="rounded-full"
                onClick={() => {
                  if (refused.id !== null) shell.openCredentials(refused.id);
                }}
              >
                {actionLabel(t("settings.agent.editEndpoint"), windows)}
              </Button>
            )}
          </p>
        ))}

        {shell.canOpenCredentials && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              className="rounded-full"
              onClick={() => {
                shell.openCredentials();
              }}
            >
              <KeyRoundIcon className="size-3.5" />
              {actionLabel(t("settings.agent.manage"), windows)}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="rounded-full"
              onClick={() => {
                shell.openCredentials(NEW_ENDPOINT);
              }}
            >
              <PlusIcon className="size-3.5" />
              {actionLabel(t("settings.agent.addEndpoint"), windows)}
            </Button>
          </div>
        )}

        {!windows && activeModel}
      </section>
      {windows && <VoiceSettings app={app} />}

      <section className="grid gap-2.5">
        <div className="grid gap-0.5">
          <h3 className="m-0 flex items-center gap-1.5 text-[12px] font-semibold tracking-wide text-ink2 uppercase">
            <ShieldCheckIcon className="size-3.5 text-accent" aria-hidden="true" />
            {t("settings.privacy")}
          </h3>
          <p className="m-0 text-xs text-ink2">
            {names === ""
              ? t("settings.privacy.none")
              : t("settings.privacy.agreed", { providers: names })}
          </p>
        </div>
        <div className="settings-panel grid gap-2 rounded-[13px] border border-line bg-paper p-4 text-xs leading-relaxed text-ink2">
          <strong className="text-[13px] text-ink">
            {t("notice.title", { provider: noticeProvider })}
          </strong>
          <p className="m-0">{t("notice.intro", { provider: noticeProvider })}</p>
          <p className="m-0 font-medium text-ink">{t("notice.sent")}</p>
          <ul className="m-0 grid gap-1 pl-4">
            <li>{t("notice.sent.document")}</li>
            <li>{t("notice.sent.selection")}</li>
            <li>{t("notice.sent.memory")}</li>
          </ul>
          <p className="m-0">{t("notice.terms", { provider: noticeProvider })}</p>
          <p className="m-0">{t("notice.responsibility")}</p>
        </div>
      </section>
    </>
  );
}
