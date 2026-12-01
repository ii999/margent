/**
 * The web core's root: the device's preferences, the events connection, and the two screens,
 * the library and the reader. The screen follows the address fragment, so that the shell can
 * reload the web core at a new address after a restart of the service and return to the same
 * document.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Connection, type ConnectionState } from "./connection.js";
import { defaultLanguage, translator, TranslatorProvider } from "./i18n/i18n.js";
import { LibraryScreen } from "./library/LibraryScreen.js";
import { measurements, MeasurementSession } from "./measurement.js";
import { OperationTracker } from "./reader/operations.js";
import { applyAppearanceToRoot } from "./palette.js";
import { ReaderScreen } from "./reader/ReaderScreen.js";
import { shell, margent, type Preferences } from "./shell.js";

export const DEFAULT_TEXT_SIZE = 18;
export const TEXT_SIZES = [14, 16, 18, 20, 22, 24, 28, 32] as const;
export const MIN_TEXT_SIZE = 14;
export const MAX_TEXT_SIZE = 32;

type Route =
  | { readonly screen: "library" }
  | {
      readonly screen: "reader";
      readonly sourceId: string;
      /** An earlier version, read-only, and the block to open it at. */
      readonly versionId?: string;
      readonly blockId?: string;
    };

function routeOf(hash: string): Route {
  const match = /^#\/read\/([a-z0-9]{10})(?:\/([a-z0-9]{10})(?:\/([^/]+))?)?$/u.exec(hash);
  if (match?.[1] === undefined) return { screen: "library" };
  return {
    screen: "reader",
    sourceId: match[1],
    ...(match[2] === undefined ? {} : { versionId: match[2] }),
    ...(match[3] === undefined ? {} : { blockId: decodeURIComponent(match[3]) }),
  };
}

export function navigate(route: Route): void {
  if (route.screen === "library") {
    window.location.hash = "#/";
    return;
  }
  const version =
    route.versionId === undefined
      ? ""
      : `/${route.versionId}${route.blockId === undefined ? "" : `/${encodeURIComponent(route.blockId)}`}`;
  window.location.hash = `#/read/${route.sourceId}${version}`;
}

/** What a window that moved to a new version of its source tells the reader. */
export interface VersionUpdate {
  readonly sourceId: string;
  readonly reanchored: number;
  readonly detached: number;
  readonly rulesLeft: number;
}

export interface AppContext {
  readonly connection: Connection;
  readonly connectionState: ConnectionState;
  readonly preferences: Preferences;
  readonly setPreferences: (preferences: Preferences) => void;
  /** A message that the library screen shows until the reader dismisses it or opens a source. */
  readonly notice: string | undefined;
  readonly setNotice: (notice: string | undefined) => void;
}

export function App() {
  const connection = useMemo(() => new Connection(), []);
  const [connectionState, setConnectionState] = useState<ConnectionState>(connection.state);
  const [route, setRoute] = useState<Route>(() => routeOf(window.location.hash));
  const [preferences, setPreferenceState] = useState<Preferences | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  /** Each new version of the open source mounts the reader again, with its notice. */
  const [update, setUpdate] = useState<{ generation: number; update?: VersionUpdate }>({
    generation: 0,
  });

  useEffect(() => {
    if (route.screen === "reader") {
      setNotice(undefined);
      setUpdate((current) =>
        current.update === undefined || current.update.sourceId === route.sourceId
          ? current
          : { generation: current.generation },
      );
    } else {
      setUpdate((current) =>
        current.update === undefined ? current : { generation: current.generation },
      );
    }
  }, [route]);

  useEffect(() => {
    const unsubscribe = connection.onState(setConnectionState);
    const unfollow = measurements.follow(connection);
    connection.connect();
    return () => {
      unsubscribe();
      unfollow();
      connection.disconnect();
    };
  }, [connection]);

  useEffect(() => {
    const update = (): void => {
      setRoute(routeOf(window.location.hash));
    };
    window.addEventListener("hashchange", update);
    return () => {
      window.removeEventListener("hashchange", update);
    };
  }, []);

  useEffect(() => {
    window.margent = margent;
    margent.preferencesChanged = (changed) => {
      setPreferenceState((current) => ({ ...current, ...changed }));
    };
    shell.preferences().then(
      (loaded) => {
        setPreferenceState((current) => ({ ...loaded, ...current }));
      },
      () => {
        setPreferenceState((current) => current ?? {});
      },
    );
  }, []);

  const setPreferences = useCallback((changed: Preferences) => {
    setPreferenceState((current) => ({ ...current, ...changed }));
    void shell.setPreferences(changed);
  }, []);

  const chosen = preferences?.language;
  const language = chosen === undefined || chosen === "system" ? defaultLanguage() : chosen;
  const t = useMemo(() => translator(language), [language]);

  useEffect(() => {
    document.documentElement.lang = language;
    applyAppearanceToRoot(document.documentElement, preferences);
    document.documentElement.dataset["insertedBlockStyle"] =
      preferences?.insertedBlockStyle ?? "rule";
    document.documentElement.dataset["marginNoteStyle"] = preferences?.marginNoteStyle ?? "rule";
  }, [language, preferences]);

  if (preferences === undefined) {
    return null;
  }
  const context: AppContext = {
    connection,
    connectionState,
    preferences,
    setPreferences,
    notice,
    setNotice,
  };
  return (
    <TranslatorProvider value={t}>
      {route.screen === "library" ? (
        <LibraryScreen app={context} />
      ) : (
        <SourceReader
          key={route.sourceId}
          app={context}
          route={route}
          {...(update.update?.sourceId === route.sourceId && route.versionId === undefined
            ? { update: update.update }
            : {})}
          generation={update.generation}
          onUpdated={(next) => {
            setUpdate(({ generation }) => ({ generation: generation + 1, update: next }));
          }}
          onDismissUpdate={() => {
            setUpdate(({ generation }) => ({ generation }));
          }}
        />
      )}
    </TranslatorProvider>
  );
}

/**
 * The reader of one source. Each version shown, and each new version, mounts the reader screen
 * again, while the operations on the source stay followed, so that an operation started on one
 * version reports its outcome on the next, and the reading session lasts.
 */
function SourceReader({
  app,
  route,
  update,
  generation,
  onUpdated,
  onDismissUpdate,
}: {
  app: AppContext;
  route: Extract<Route, { screen: "reader" }>;
  update?: VersionUpdate;
  generation: number;
  onUpdated: (update: VersionUpdate) => void;
  onDismissUpdate: () => void;
}) {
  const { connection } = app;
  const tracker = useMemo(() => new OperationTracker(route.sourceId), [route.sourceId]);
  // One reading session from opening the source to leaving it, across its versions.
  const [measurement, setMeasurement] = useState<MeasurementSession>();
  useEffect(() => {
    const opened = new MeasurementSession(route.sourceId, measurements);
    setMeasurement(opened);
    return () => {
      void opened.close();
    };
  }, [route.sourceId]);
  useEffect(
    () =>
      connection.onMessage((message) => {
        tracker.receive(message);
      }),
    [connection, tracker],
  );
  return (
    <ReaderScreen
      key={`${route.versionId ?? ""}/${route.blockId ?? ""}/${String(generation)}`}
      app={app}
      sourceId={route.sourceId}
      tracker={tracker}
      {...(measurement === undefined ? {} : { measurement })}
      {...(route.versionId === undefined
        ? {}
        : {
            earlier: {
              versionId: route.versionId,
              ...(route.blockId === undefined ? {} : { blockId: route.blockId }),
            },
          })}
      {...(update === undefined ? {} : { update })}
      onUpdated={onUpdated}
      onDismissUpdate={onDismissUpdate}
    />
  );
}
