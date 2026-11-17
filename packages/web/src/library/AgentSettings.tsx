/**
 * The agent's part of the settings: the model providers and the OpenAI-compatible endpoints the
 * reader added, with whether each has an API key, the model that operations use, and under a
 * privacy heading the notice about content sent to the providers, with the providers the reader
 * has agreed to.
 *
 * Keys and endpoints are added, edited, and removed in the shell's own window, which owns them;
 * the web core never receives a key and cannot change where one is sent.
 */

import type { AgentStatus } from "@interleaf/protocol";
import { KeyRoundIcon, PlusIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { call } from "../api.js";
import type { AppContext } from "../App.js";
import { Button } from "../components/ui/button.js";
import { useT } from "../i18n/i18n.js";
import { shell } from "../shell.js";

/** The value of `openCredentials` that opens the shell's form for a new endpoint. */
const NEW_ENDPOINT = "endpoint";

export function AgentSettings({ app, open }: { app: AppContext; open: boolean }) {
  const t = useT();
  const [status, setStatus] = useState<AgentStatus | undefined>();
  const load = useCallback(() => {
    void call("agent", {}, null).then(
      (value) => {
        setStatus(value ?? undefined);
      },
      () => undefined,
    );
  }, []);
  useEffect(() => {
    if (open) load();
  }, [open, load]);
  useEffect(
    () =>
      app.connection.onMessage((message) => {
        if (message.type === "agentChanged") load();
      }),
    [app.connection, load],
  );

  const setModel = (value: string): void => {
    const [provider, ...rest] = value.split("/");
    const id = rest.join("/");
    const model = value === "" || provider === undefined ? null : { provider, id };
    void call("setModel", {}, { model }).then(
      (value) => {
        setStatus(value ?? undefined);
      },
      () => undefined,
    );
  };

  const agreed = status?.providers.filter((provider) => provider.agreed) ?? [];
  const names = agreed.map((provider) => provider.name).join(", ");
  const noticeProvider = names === "" ? t("settings.privacy.anyProvider") : names;
  const effective = status?.model;
  const effectiveName =
    effective === null || effective === undefined
      ? undefined
      : (status?.models.find(
          (model) => model.provider === effective.provider && model.id === effective.id,
        )?.name ?? effective.id);
  const chosen =
    status?.chosen === null || status?.chosen === undefined
      ? ""
      : `${status.chosen.provider}/${status.chosen.id}`;

  return (
    <>
      <section className="grid gap-2">
        <h3 className="m-0 text-[13px] font-semibold">{t("settings.agent")}</h3>
        <p className="m-0 text-xs text-ink2">{t("settings.agent.description")}</p>
        <ul className="m-0 grid list-none gap-1 p-0">
          {status?.providers.map((provider) => (
            <li
              key={provider.id}
              className="flex items-center gap-2 rounded-md border border-line px-2 py-1"
            >
              <span className="min-w-0 flex-1 text-xs">
                {provider.name}
                <span className="ml-2 text-ink3">
                  {t(
                    provider.hasCredential
                      ? "settings.agent.hasKey"
                      : provider.endpoint !== undefined && !provider.agreed
                        ? "settings.agent.endpointUnagreed"
                        : "settings.agent.noKey",
                  )}
                </span>
                {provider.endpoint !== undefined && (
                  <span className="block truncate text-ink3">{provider.endpoint.baseUrl}</span>
                )}
              </span>
              {shell.canOpenCredentials && provider.endpoint !== undefined && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    shell.openCredentials(provider.id);
                  }}
                >
                  {t("settings.agent.editEndpoint")}
                </Button>
              )}
              {shell.canOpenCredentials &&
                provider.endpoint === undefined &&
                !provider.hasCredential && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      shell.openCredentials(provider.id);
                    }}
                  >
                    {t("settings.agent.add")}
                  </Button>
                )}
            </li>
          ))}
        </ul>
        {status?.refusedEndpoints.map((refused, index) => (
          <p
            key={refused.id ?? `refused-${String(index)}`}
            role="alert"
            className="m-0 flex items-center gap-2 rounded-md border border-line bg-warn-tint px-2 py-1 text-xs text-warn"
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
                onClick={() => {
                  if (refused.id !== null) shell.openCredentials(refused.id);
                }}
              >
                {t("settings.agent.editEndpoint")}
              </Button>
            )}
          </p>
        ))}
        {shell.canOpenCredentials ? (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                shell.openCredentials();
              }}
            >
              <KeyRoundIcon />
              {t("settings.agent.manage")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                shell.openCredentials(NEW_ENDPOINT);
              }}
            >
              <PlusIcon />
              {t("settings.agent.addEndpoint")}
            </Button>
          </div>
        ) : (
          <p className="m-0 text-xs text-ink3">{t("settings.agent.unavailable")}</p>
        )}
        <label className="grid gap-1 text-xs">
          <span className="font-semibold">{t("settings.agent.model")}</span>
          {status === undefined || status.models.length === 0 ? (
            <span className="text-ink3">{t("settings.agent.noModel")}</span>
          ) : (
            <select
              className="h-8 rounded-md border border-line bg-surface px-2 text-[13px]"
              value={chosen}
              onChange={(event) => {
                setModel(event.target.value);
              }}
            >
              <option value="">
                {t("settings.agent.defaultModel", { model: effectiveName ?? "" })}
              </option>
              {status.models.map((model) => (
                <option
                  key={`${model.provider}/${model.id}`}
                  value={`${model.provider}/${model.id}`}
                >
                  {status.providers.find((provider) => provider.id === model.provider)?.name ??
                    model.provider}{" "}
                  · {model.name}
                </option>
              ))}
            </select>
          )}
        </label>
      </section>

      <section className="grid gap-2">
        <h3 className="m-0 text-[13px] font-semibold">{t("settings.privacy")}</h3>
        <p className="m-0 text-xs text-ink2">
          {names === ""
            ? t("settings.privacy.none")
            : t("settings.privacy.agreed", { providers: names })}
        </p>
        <div className="grid gap-2 rounded-md border border-line p-3 text-xs text-ink2">
          <strong className="text-ink">{t("notice.title", { provider: noticeProvider })}</strong>
          <p className="m-0">{t("notice.intro", { provider: noticeProvider })}</p>
          <p className="m-0">{t("notice.sent")}</p>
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
