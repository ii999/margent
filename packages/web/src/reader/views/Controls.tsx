import { ChevronDownIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

export function ViewHeader({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="view-header">
      <div className="view-heading">{title}</div>
      {children && <div className="view-toolbar">{children}</div>}
    </div>
  );
}

export function ViewSelect(props: ComponentProps<"select">) {
  return (
    <span className="view-select">
      <select {...props} />
      <ChevronDownIcon aria-hidden size={15} />
    </span>
  );
}

interface RangeProps {
  label: string;
  min: number;
  max: number;
  step?: number | "any";
  value: number;
  valueText?: string;
  onChange: (value: number) => void;
}

/** Paint the fill on the input so the hit area and native keyboard behavior are unchanged. */
export function ViewRange({ min, max, value, step, label, valueText, onChange }: RangeProps) {
  const percent = ((value - min) / (max - min)) * 100;
  return (
    <input
      className="view-range"
      aria-label={label}
      aria-valuetext={valueText}
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      style={{ backgroundSize: `${String(percent)}% 4px, 100% 4px` }}
      onChange={(event) => {
        onChange(event.currentTarget.valueAsNumber);
      }}
    />
  );
}
