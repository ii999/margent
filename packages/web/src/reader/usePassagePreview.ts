/** The passage shown beside a link, a search match or a citation, and how it closes. */

import { useCallback, useEffect, useState } from "react";
import { linkedPassage, placePreview, type OpenPreview } from "./LocationPreview.js";

export function usePassagePreview() {
  const [preview, setPreview] = useState<OpenPreview>();
  const origin = preview?.origin;
  useEffect(
    () => () => {
      origin?.remove();
    },
    [origin],
  );
  useEffect(() => {
    if (!preview) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPreview(undefined);
    };
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("keydown", close);
    };
  }, [preview]);

  /** Closes the preview when it was opened from inside an element that matches `selector`. */
  const closeWithin = useCallback((selector: string) => {
    setPreview((current) => (current?.origin?.closest(selector) ? undefined : current));
  }, []);

  /**
   * Shows the passage a link leads to. A link inside the open preview replaces its passage in
   * place. `besidePage` is called before a preview takes the space beside the page.
   */
  const previewLink = (blockId: string, link: HTMLAnchorElement, besidePage: () => void) => {
    const passage = linkedPassage(blockId, link);
    if (link.closest(".location-preview")) {
      setPreview(
        (current) =>
          current && {
            ...passage,
            ...(current.origin && { origin: current.origin }),
            ...(current.pageSide && { pageSide: current.pageSide }),
            ...(current.conversationId && { conversationId: current.conversationId }),
            ...(current.messageId && { messageId: current.messageId }),
          },
      );
      return;
    }
    const place = placePreview(link);
    if (place === undefined) return;
    if ("pageSide" in place) besidePage();
    setPreview({ ...passage, ...place });
  };

  return { preview, setPreview, closeWithin, previewLink };
}
