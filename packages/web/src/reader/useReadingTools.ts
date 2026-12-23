import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { hasActiveOverlayOrPopover } from "./reader-gestures.js";
import { isEditing, shell } from "../shell.js";

/** Measure the safe canvas so a banner or the voice controls cannot change its orientation. */
export function useSpreadAvailable(container: RefObject<HTMLElement | null>) {
  const [available, setAvailable] = useState({ canSpread: false, fitsSpread: false, hingeGap: 0 });
  useLayoutEffect(() => {
    const pane = container.current;
    if (!pane) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = pane;
      const area = window.__margentReadingArea;
      const hingeGap = area?.hingeGap ?? 0;
      // A compact landscape pane still needs two legible columns after the fold and outer margins.
      const fits = (w: number, h: number) =>
        h > 0 && w >= h * 1.05 && w >= 560 && w - hingeGap >= 464;
      const fitsSpread = fits(width, height);
      setAvailable({
        canSpread: area && "width" in area ? fits(area.width, area.height) : fitsSpread,
        fitsSpread,
        hingeGap,
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    measure();
    window.addEventListener("margent-reading-area", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("margent-reading-area", measure);
    };
  }, [container]);
  return available;
}

export function useReadingTools(overlayOpen: boolean, onFullscreenError: () => void) {
  const [mode, setMode] = useState<"hidden" | "hover" | "visible">("hidden");
  const visible = mode !== "hidden";
  const edgeHover = useCallback((near: boolean) => {
    setMode((current) => (current === "visible" ? current : near ? "hover" : "hidden"));
  }, []);
  const [fullscreen, setFullscreen] = useState(false);
  const ownsFullscreen = useRef(false);
  const hide = useCallback(() => {
    if (shell.usesIOSChrome) shell.hideIOSReaderChrome();
    else setMode("hidden");
  }, []);
  const toggle = useCallback(() => {
    if (shell.usesIOSChrome) shell.toggleIOSReaderChrome();
    else setMode((current) => (current === "hidden" ? "visible" : "hidden"));
  }, []);
  useEffect(() => {
    const changed = () => {
      ownsFullscreen.current = document.fullscreenElement === document.documentElement;
      setFullscreen(ownsFullscreen.current);
    };
    document.addEventListener("fullscreenchange", changed);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      if (ownsFullscreen.current && document.fullscreenElement === document.documentElement) {
        void document.exitFullscreen().catch((error: unknown) => {
          console.warn("Unable to leave full screen", error);
        });
      }
    };
  }, []);
  useEffect(() => {
    if (overlayOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "F6" && event.key !== "F11" && event.key !== "Escape") return;
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        hasActiveOverlayOrPopover() ||
        isEditing()
      )
        return;
      if (
        shell.usesWindowsChrome &&
        (event.key === "F11" || (event.key === "Escape" && !visible))
      ) {
        event.preventDefault();
        shell.windowsFullScreen(event.key === "Escape");
      } else if (event.key === "F6") {
        event.preventDefault();
        toggle();
      } else if (event.key === "Escape" && visible && window.getSelection()?.isCollapsed) {
        hide();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [toggle, hide, overlayOpen, visible]);
  const toggleFullscreen = () => {
    const request = document.fullscreenElement
      ? document.exitFullscreen()
      : document.documentElement.requestFullscreen();
    void request.then(hide, onFullscreenError);
  };
  return { visible, edgeHover, hide, toggle, fullscreen, toggleFullscreen };
}
