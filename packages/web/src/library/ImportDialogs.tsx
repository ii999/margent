import { useState, type SyntheticEvent } from "react";
import { Button } from "../components/ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/ui/dialog.js";
import { Input } from "../components/ui/input.js";
import { useOffline } from "../ConnectionNotice.js";
import { useT } from "../i18n/i18n.js";

interface Props {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** Asks for the address of a web page to import. */
export function AddressDialog({
  open,
  onOpenChange,
  onImport,
}: Props & { onImport: (url: string) => void }) {
  const t = useT();
  const offline = useOffline();
  const [url, setUrl] = useState("");
  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    const trimmed = url.trim();
    if (!offline && trimmed !== "") {
      onImport(trimmed);
      setUrl("");
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("action.close")}>
        <form onSubmit={submit} className="grid gap-4">
          <DialogTitle>{t("import.address.title")}</DialogTitle>
          <DialogDescription>{t("import.address.description")}</DialogDescription>
          <Input
            type="url"
            autoFocus
            placeholder="https://"
            value={url}
            onChange={(event) => {
              setUrl(event.target.value);
            }}
          />
          <div className="flex justify-end">
            <Button type="submit" disabled={offline || url.trim() === ""}>
              {t("import.action")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Asks for the path of a file or folder to import. The shell selects files with the system's file
 * panel; this dialog takes its place when the web core runs outside the shell.
 */
export function PathDialog({
  kind,
  open,
  onOpenChange,
  onImport,
}: Props & { kind: "file" | "folder"; onImport: (path: string) => void }) {
  const t = useT();
  const [path, setPath] = useState("");
  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    const trimmed = path.trim();
    if (trimmed !== "") {
      onImport(trimmed);
      setPath("");
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("action.close")}>
        <form onSubmit={submit} className="grid gap-4">
          <DialogTitle>
            {kind === "file" ? t("import.path.fileTitle") : t("import.path.folderTitle")}
          </DialogTitle>
          <DialogDescription>{t("import.path.description")}</DialogDescription>
          <Input
            autoFocus
            placeholder="/Users/…"
            value={path}
            onChange={(event) => {
              setPath(event.target.value);
            }}
          />
          <div className="flex justify-end">
            <Button type="submit" disabled={path.trim() === ""}>
              {t("import.action")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
