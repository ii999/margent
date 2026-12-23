import katex from "katex";
import { useLayoutEffect, useRef } from "react";

export function Equation({ formula, inline = false }: { formula: string; inline?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
    try {
      katex.render(formula, host, {
        displayMode: !inline,
        trust: false,
        maxSize: 20,
        throwOnError: false,
      });
    } catch {
      host.textContent = formula;
    }
  }, [formula, inline]);
  return <span className={inline ? "view-inline-equation" : "view-equation"} ref={ref} />;
}
