import type { ReadingView } from "@margent/document";
import { useSyncExternalStore } from "react";
import type { Translator } from "../../i18n/i18n.js";

export interface ViewProps<V extends ReadingView = ReadingView> {
  readonly id: string;
  readonly view: V;
  readonly session: ViewSession;
  readonly links: boolean;
}

interface Controls {
  readonly values?: readonly number[];
  readonly x?: number;
  readonly editorOpen?: boolean;
  readonly style?: "bar" | "line";
  readonly row?: number;
  readonly diff?: "changes" | "original" | "revised";
  readonly panel?: number;
  readonly expanded?: readonly number[];
  readonly checked?: readonly number[];
  readonly choice?: number | null;
  readonly code?: string;
  readonly output?: {
    readonly kind: "success" | "error" | "limit" | "unavailable" | "stopped" | "size";
    readonly text: string;
    readonly inputs?: readonly number[];
  } | null;
  readonly comparison?: "together" | "separate";
  readonly sort?: string;
  readonly unit?: string;
  readonly hidden?: readonly number[];
  readonly quotationsOpen?: boolean;
}

/** Kept across reparenting, pagination and the switch from streamed to saved content. */
class LocalControls {
  #state: Controls = {};
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (notify: () => void) => {
    this.#listeners.add(notify);
    return () => {
      this.#listeners.delete(notify);
    };
  };
  readonly snapshot = () => this.#state;
  readonly update = (patch: Partial<Controls>) => {
    this.#state = { ...this.#state, ...patch };
    for (const notify of this.#listeners) notify();
  };
}

/** Scoped to a single open version of the document. No answers or slider changes go to the model. */
export class ViewSession {
  readonly #controls = new Map<string, LocalControls>();
  constructor(readonly t: Translator) {}

  controls(id: string): LocalControls {
    const current = this.#controls.get(id);
    if (current) return current;
    const controls = new LocalControls();
    this.#controls.set(id, controls);
    return controls;
  }
}

export function useControls({ session, id }: ViewProps) {
  const controls = session.controls(id);
  return [useSyncExternalStore(controls.subscribe, controls.snapshot), controls.update] as const;
}
