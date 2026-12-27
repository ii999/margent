import type { GuidePatch } from "@margent/document";

/** A stop belongs to one tab, edition and guide. Never persist the reader's goal or a quotation. */
export function routeProgress(sourceId: string, versionId: string | undefined) {
  const stops = new Map<string, number>();
  const key = (id: string) => "margent.route." + JSON.stringify([sourceId, versionId, id]);
  return {
    visit(guide: GuidePatch, step: number) {
      stops.set(guide.id, step);
      try {
        window.sessionStorage.setItem(key(guide.id), String(step));
      } catch (error) {
        console.warn("The reading route position is available only until this book closes.", error);
      }
    },
    last: (guide: GuidePatch) => {
      let step = stops.get(guide.id);
      if (step === undefined) {
        try {
          const stored = window.sessionStorage.getItem(key(guide.id));
          if (!stored) return;
          step = Number(stored);
        } catch (error) {
          console.warn("Could not restore the previous reading route position.", error);
          return;
        }
      }
      return Number.isSafeInteger(step) && guide.path?.steps[step] ? step : undefined;
    },
  };
}
