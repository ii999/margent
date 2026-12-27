/**
 * The web core's root: the device's preferences, the events connection, and the two screens,
 * the library and the reader. The screen follows the address fragment, so that the shell can
 * reload the web core at a new address after a restart of the service and return to the same
 * document.
 */

import type { ReadingSearchHit } from "@margent/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { OverlayScrollbars } from "./components/ui/overlay-scrollbar.js";
import { useAgentStatus } from "./agent-status.js";
import { Connection, type ConnectionState } from "./connection.js";
import { MobileConnectionNotice, OfflineContext } from "./ConnectionNotice.js";
import { mobileCache } from "./mobile-cache.js";
import { defaultLanguage, translator, TranslatorProvider } from "./i18n/i18n.js";
import { LibraryScreen, type LibraryPlace } from "./library/LibraryScreen.js";
import { measurements, MeasurementSession } from "./measurement.js";
import { OperationTracker } from "./reader/operations.js";
import { applyAppearanceToRoot, publishThemeColor } from "./palette.js";
import { ReaderScreen } from "./reader/ReaderScreen.js";
import { ReadingFindDialog } from "./reader/ReadingFindDialog.js";
import { shell, margent, type Preferences } from "./shell.js";
import {
  applyTypographyToRoot,
  DEFAULT_TEXT_SIZE,
  MAX_TEXT_SIZE,
  MIN_TEXT_SIZE,
  TEXT_SIZES,
} from "./typography.js";

export { DEFAULT_TEXT_SIZE, MAX_TEXT_SIZE, MIN_TEXT_SIZE, TEXT_SIZES };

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
  readonly findOpen: boolean;
  readonly openFind: (query?: string) => void;
  readonly findTarget: ReadingSearchHit | undefined;
  readonly clearFindTarget: () => void;
  readonly agent: ReturnType<typeof useAgentStatus>;
  readonly connection: Connection;
  readonly connectionState: ConnectionState;
  readonly offline: boolean;
  readonly preferences: Preferences;
  readonly setPreferences: (preferences: Preferences) => void;
  /** A message that the library screen shows until the reader dismisses it or opens a source. */
  readonly notice: string | undefined;
  readonly setNotice: (notice: string | undefined) => void;
}

export function App() {
  const connection = useMemo(() => new Connection(), []);
  const agent = useAgentStatus(connection, connection.offline);
  const [connectionState, setConnectionState] = useState<ConnectionState>(connection.state);
  const [route, setRoute] = useState<Route>(() => routeOf(window.location.hash));
  const libraryPlace = useRef<LibraryPlace>({ filter: "all", search: "", top: 0 });
  const [preferences, setPreferenceState] = useState<Preferences | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [initialFindQuery, setInitialFindQuery] = useState<string>();
  const lastFindQuery = useRef("");
  const findInput = useRef<HTMLInputElement>(null);
  const [findTarget, setFindTarget] = useState<ReadingSearchHit>();
  const clearFindTarget = useCallback(() => {
    setFindTarget(undefined);
  }, []);
  const openFind = useCallback((query?: string) => {
    findInput.current?.focus();
    findInput.current?.select();
    setInitialFindQuery(query ?? lastFindQuery.current);
  }, []);

  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (shell.usesWindowsChrome && event.ctrlKey && !event.shiftKey && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === "n" || key === "w" || key === "q") {
          event.preventDefault();
          if (!event.repeat)
            shell.windowsCommand(key === "n" ? "newWindow" : key === "w" ? "closeWindow" : "quit");
          return;
        }
        if (key === "," && !document.querySelector('[aria-modal="true"], dialog:modal')) {
          event.preventDefault();
          if (!event.repeat) margent.dispatchAction({ type: "openLibrarySettings" });
          return;
        }
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "f"
      ) {
        if (document.querySelector('[aria-modal="true"], dialog:modal')) return;
        event.preventDefault();
        openFind();
      }
    };
    window.addEventListener("keydown", keyDown);
    const unsubscribe = shell.onAction((action) => {
      if (action.type === "dismissLibraryPane") {
        // Use the topmost dialog's Escape handler, including its busy/dismissal guards.
        (document.activeElement ?? document).dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      }
      if (
        action.type === "openFind" &&
        !document.querySelector('[aria-modal="true"], dialog:modal')
      )
        openFind(action.query);
    });
    return () => {
      window.removeEventListener("keydown", keyDown);
      unsubscribe();
    };
  }, [openFind]);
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
    const visibilityChanged = () => {
      connection.disconnect();
      if (!document.hidden) connection.connect();
    };
    const online = () => {
      if (!document.hidden && connection.offline) connection.resume();
    };
    if (connection.mobileHost) {
      document.addEventListener("visibilitychange", visibilityChanged);
      window.addEventListener("online", online);
    }
    connection.connect();
    return () => {
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("online", online);
      unsubscribe();
      unfollow();
      connection.stop();
    };
  }, [connection]);

  useEffect(() => {
    const update = (): void => {
      const next = routeOf(window.location.hash);
      setInitialFindQuery(undefined);
      setFindTarget((current) =>
        next.screen === "reader" && next.sourceId === current?.sourceId ? current : undefined,
      );
      setRoute(next);
    };
    window.addEventListener("hashchange", update);
    return () => {
      window.removeEventListener("hashchange", update);
    };
  }, []);

  useEffect(() => {
    if (mobileCache && preferences !== undefined) void connection.mobileHost?.postMessage("cached");
  }, [connection, preferences !== undefined]);

  useEffect(() => {
    window.margent = margent;
    margent.preferencesChanged = (changed) => {
      // The shell can dispatch the first gesture immediately after changing the turn style.
      const apply = () => {
        setPreferenceState((current) => ({ ...current, ...changed }));
      };
      if (changed.pageTurnAnimation !== undefined) flushSync(apply);
      else apply();
    };
    margent.applyPreferences = (changed) => {
      margent.preferencesChanged(changed);
      void shell.setPreferences(changed);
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
    publishThemeColor(document);
    if (shell.usesWindowsChrome) document.documentElement.dataset["windowsReader"] = "";
    if (shell.isMobileClient) document.documentElement.dataset["mobileClient"] = "";
    if (shell.usesNativeChrome) document.documentElement.dataset["macChrome"] = "";
    if (shell.usesIOSChrome) document.documentElement.dataset["iosChrome"] = "";
    if (shell.usesAndroidChrome) document.documentElement.dataset["androidClient"] = "";
    applyTypographyToRoot(document.documentElement, preferences, shell);
    document.documentElement.dataset["insertedBlockStyle"] =
      preferences?.insertedBlockStyle ?? "rule";
    document.documentElement.dataset["marginNoteStyle"] = preferences?.marginNoteStyle ?? "rule";
    if (preferences !== undefined) shell.readerReady();
  }, [language, preferences]);

  if (preferences === undefined) {
    return null;
  }
  const context: AppContext = {
    agent,
    findOpen: initialFindQuery !== undefined,
    openFind,
    findTarget,
    clearFindTarget,
    connection,
    connectionState,
    offline: connection.offline,
    preferences,
    setPreferences,
    notice,
    setNotice,
  };
  return (
    <TranslatorProvider value={t}>
      <OfflineContext value={context.offline}>
        {connection.mobileHost && (
          <MobileConnectionNotice offline={context.offline} reading={route.screen === "reader"} />
        )}
        {shell.usesWindowsChrome && <OverlayScrollbars />}
        {route.screen === "library" ? (
          <LibraryScreen app={context} place={libraryPlace} />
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
        {initialFindQuery !== undefined && (
          <ReadingFindDialog
            connection={connection}
            scope={
              route.screen === "reader"
                ? {
                    sourceId: route.sourceId,
                    ...(route.versionId === undefined ? {} : { versionId: route.versionId }),
                  }
                : {}
            }
            input={findInput}
            initialQuery={initialFindQuery}
            onQuery={(value) => {
              lastFindQuery.current = value;
            }}
            onClose={() => {
              setInitialFindQuery(undefined);
            }}
            onChoose={(hit) => {
              setInitialFindQuery(undefined);
              setFindTarget(hit);
              if (route.screen === "library")
                navigate({ screen: "reader", sourceId: hit.sourceId });
            }}
          />
        )}
      </OfflineContext>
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
