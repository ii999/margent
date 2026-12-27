import type { DetailTarget } from "@margent/document";
import type { DetailChoice } from "@margent/protocol";
import { RefreshCwIcon, ListTreeIcon } from "lucide-react";
import { useT } from "../i18n/i18n.js";
import { Button } from "../components/ui/button.js";
import { SegmentedControl } from "../components/ui/segmented.js";
import type { ReadingPlan } from "./useReadingPlan.js";

export const levels = ["summary", "original", "expanded"] as const;

export function DetailControl({ plan, target }: { plan: ReadingPlan; target: DetailTarget }) {
  const t = useT();
  const value = plan.currentLevel(target);
  const { scope } = target;
  const refresh =
    value && value !== "original"
      ? t("plan.regenerate", { level: t(`reading.${value}`) })
      : undefined;
  return (
    <div className="plan-detail flex min-w-0 flex-wrap items-center gap-1">
      <SegmentedControl<DetailChoice>
        ariaLabel={t("reading.target", { scope: t(`reading.${scope}`) })}
        disabled={!!plan.pending}
        value={value}
        options={levels.map((level) => ({ value: level, label: t(`reading.${level}`) }))}
        onValueChange={(level) => {
          plan.choose(target, level);
        }}
      />
      {scope !== "paragraph" && (
        <Button
          size={scope === "chapter" ? "sm" : "icon"}
          variant="ghost"
          disabled={!!plan.pending}
          title={t(`argument.action.${scope}`)}
          aria-label={t(`argument.action.${scope}`)}
          onClick={() => {
            void plan.run({ kind: "argument", scope, blockId: target.blockId });
          }}
        >
          <ListTreeIcon aria-hidden="true" />
          {scope === "chapter" && t("argument.action")}
        </Button>
      )}
      {value && value !== "original" && (
        <Button
          variant="ghost"
          size="icon"
          title={refresh}
          aria-label={refresh}
          disabled={!!plan.pending}
          onClick={() => void plan.run({ kind: "detail", ...target, level: value })}
        >
          <RefreshCwIcon aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
