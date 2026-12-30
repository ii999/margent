/** Which panels and dialogs of the reader are open, apart from those of a selection. */

import type { Anchor } from "@margent/document";
import { useCallback, useState } from "react";
import type { ComputerSettingsSection, FolioTab } from "../shell.js";

/** `onRules` is called before the Folio shows the rules. It must keep its identity. */
export function useReaderPanels(onRules: () => void) {
  const [tocOpen, setTocOpen] = useState(false);
  const [tocAnchor, setTocAnchor] = useState<"left" | "center">("left");
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [folioTab, setFolioTab] = useState<FolioTab>();
  const [requestedRoute, setRequestedRoute] = useState<string>();
  /** The selection that the study tab of the Folio works on. */
  const [studySelection, setStudySelection] = useState<Anchor>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<ComputerSettingsSection>();

  /** Closes the panels that hang from the toolbar. */
  const closeToolbarPanels = useCallback(() => {
    setTocOpen(false);
    setAppearanceOpen(false);
  }, []);
  const toggleToc = useCallback(
    (anchor: "left" | "center" = "left") => {
      setAppearanceOpen(false);
      setTocAnchor(anchor);
      if (!tocOpen || tocAnchor === anchor) setTocOpen((open) => !open);
    },
    [tocOpen, tocAnchor],
  );
  /** Opens or closes the contents from the keyboard, at their place beside the toolbar. */
  const toggleContents = useCallback(() => {
    setAppearanceOpen(false);
    setTocAnchor("left");
    setTocOpen((open) => !open);
  }, []);
  const toggleAppearance = useCallback(() => {
    setTocOpen(false);
    setAppearanceOpen((open) => !open);
  }, []);
  const toggleCommands = useCallback(() => {
    setCommandsOpen((open) => !open);
  }, []);
  const showTab = useCallback(
    (tab: FolioTab) => {
      if (tab === "rules") onRules();
      setFolioTab(tab);
    },
    [onRules],
  );
  const openFolio = useCallback(
    (tab: FolioTab) => {
      setRequestedRoute(undefined);
      closeToolbarPanels();
      showTab(tab);
    },
    [closeToolbarPanels, showTab],
  );
  const openRoute = useCallback((id: string) => {
    setRequestedRoute(id);
    setFolioTab("plan");
  }, []);
  const closeFolio = useCallback(() => {
    setStudySelection(undefined);
    setFolioTab(undefined);
  }, []);
  const openSettings = useCallback((section: ComputerSettingsSection | undefined) => {
    setSettingsSection(section);
    setSettingsOpen(true);
  }, []);

  return {
    tocOpen,
    setTocOpen,
    tocAnchor,
    toggleToc,
    toggleContents,
    appearanceOpen,
    setAppearanceOpen,
    toggleAppearance,
    closeToolbarPanels,
    commandsOpen,
    setCommandsOpen,
    toggleCommands,
    folioTab,
    setFolioTab,
    showTab,
    openFolio,
    openRoute,
    closeFolio,
    requestedRoute,
    studySelection,
    setStudySelection,
    settingsOpen,
    setSettingsOpen,
    settingsSection,
    openSettings,
  };
}
