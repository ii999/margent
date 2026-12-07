/**
 * Margent Liquid Glass primitives built on @vepando/liquid-glass-react.
 *
 * Follows Apple's Liquid Glass rules:
 * - Reserve glass strictly for the floating control/navigation plane, never the paper content plane.
 * - Never stack glass on glass: controls seated inside glass use `GlassInset` (`--lg-backdrop-override: none`).
 * - Honors reduced transparency, increased contrast, reduced motion, and forced colors via @vepando's CSS layer.
 */

import { LiquidGlass, type LiquidGlassProps } from "@vepando/liquid-glass-react";
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.js";
import { shell } from "../../shell.js";

type SurfaceProps = ComponentProps<"div"> &
  Pick<LiquidGlassProps, "radius" | "variant" | "interactive">;

/** A floating pill-shaped Liquid Glass capsule (toolbars, selection actions, toasts). */
export function GlassPill({
  className,
  radius = 999,
  variant = "regular",
  interactive = false,
  ...props
}: SurfaceProps) {
  if (shell.usesWindowsChrome) {
    return <div className={cn("fluent-flyout inline-flex items-center", className)} {...props} />;
  }
  return (
    <LiquidGlass
      radius={radius}
      variant={variant}
      interactive={interactive}
      className={cn("margent-glass-pill", className)}
      {...props}
    />
  );
}

/** A floating rounded Liquid Glass panel or popover (concentric 20px outer radius). */
export function GlassSurface({
  className,
  radius = 20,
  variant = "regular",
  interactive = false,
  ...props
}: SurfaceProps) {
  if (shell.usesWindowsChrome) {
    return <div className={cn("fluent-flyout", className)} {...props} />;
  }
  return (
    <LiquidGlass
      radius={radius}
      variant={variant}
      interactive={interactive}
      className={cn("margent-glass-surface", className)}
      {...props}
    />
  );
}

/**
 * An inset control container seated inside an existing Liquid Glass surface.
 * Carries no backdrop-filter of its own so two translucent layers never stack.
 */
export function GlassInset({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("glass-inset", className)} {...props} />;
}
