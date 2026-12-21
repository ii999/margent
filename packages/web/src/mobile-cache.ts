import type { Preferences } from "./shell.js";

/** The shell scopes every operation to the enrollment that owns this web view. */
export interface MobileCacheBridge {
  postMessage(
    request:
      | { operation: "read" | "discard"; key: string }
      | { operation: "write"; key: string; value: string },
  ): Promise<string | null>;
}

declare global {
  interface Window {
    __margentReadingCache?: MobileCacheBridge;
    __margentOffline?: boolean;
  }
}

export const mobileCache = typeof window === "undefined" ? undefined : window.__margentReadingCache;
export const cachedLaunch = typeof window !== "undefined" && window.__margentOffline === true;

export class OfflineError extends Error {
  constructor() {
    super("This item is not available on this device while the computer is offline.");
  }
}

let offline = cachedLaunch;
export function isOffline(): boolean {
  return offline;
}
export function setOffline(value: boolean): void {
  offline = value;
}

type CacheIssue = "save" | "chapter";
const listeners = new Set<(issue: CacheIssue) => void>();
let reportedSaveFailure = false;

export function onCacheIssue(listener: (issue: CacheIssue) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function reportCacheIssue(issue: CacheIssue) {
  if (issue === "save") {
    if (reportedSaveFailure) return;
    reportedSaveFailure = true;
  }
  for (const listener of listeners) listener(issue);
}

// Serialize changes to a single record, including acknowledgement of a pending position.
// A later read in the same web view observes the latest write even on a slow device.
const writes = new Map<string, Promise<boolean>>();

export function cacheWrite(key: string, data: unknown): Promise<boolean> {
  if (!mobileCache) return Promise.resolve(false);
  const value = JSON.stringify(data);
  const task = (writes.get(key) ?? Promise.resolve())
    .then(async () => {
      try {
        await mobileCache.postMessage({ operation: "write", key, value });
        return true;
      } catch (error) {
        console.warn("Could not save a reading cache entry", error);
        reportCacheIssue("save");
        return false;
      }
    })
    .finally(() => {
      if (writes.get(key) === task) writes.delete(key);
    });
  writes.set(key, task);
  return task;
}

/** Only this build's own JSON records are read from the native, versioned cache. */
export async function cacheRead<T>(key: string): Promise<T | undefined> {
  if (!mobileCache) return undefined;
  await writes.get(key);
  try {
    const value = await mobileCache.postMessage({ operation: "read", key });
    return value === null ? undefined : (JSON.parse(value) as T);
  } catch (error) {
    console.warn("Could not read a saved item on this device", error);
    return undefined;
  }
}

export async function discardBook(key: string): Promise<void> {
  if (!mobileCache) return;
  await Promise.all(
    [...writes].filter(([path]) => path.startsWith(key + "/")).map(([, write]) => write),
  );
  try {
    await mobileCache.postMessage({ operation: "discard", key });
  } catch (error) {
    console.warn("Could not remove a book from the reading cache", error);
  }
}

export async function savedPreferences(): Promise<Preferences> {
  return (await cacheRead<Preferences>("preferences")) ?? {};
}
