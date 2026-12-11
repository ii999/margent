import { CheckIcon } from "lucide-react";
import { DropdownMenu as MenuPrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.js";
import { isOverlayScrollbarTarget } from "./overlay-scrollbar.js";
import { portalCollisionPadding } from "./preference-select.js";

export const DropdownMenu = MenuPrimitive.Root;
export const DropdownMenuTrigger = MenuPrimitive.Trigger;

export function DropdownMenuContent({
  className,
  sideOffset = 6,
  collisionPadding,
  onPointerDownOutside,
  onInteractOutside,
  ...props
}: ComponentProps<typeof MenuPrimitive.Content>) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Content
        sideOffset={sideOffset}
        collisionPadding={collisionPadding ?? portalCollisionPadding(10)}
        className={cn(
          "margent-menu-content z-[70] min-w-48 max-w-[calc(100vw-24px)] max-h-[var(--radix-dropdown-menu-content-available-height,calc(100dvh-24px))] overflow-y-auto overscroll-contain rounded-[14px] border border-[var(--glass-border)] p-1.5 text-[13px] text-ink shadow-[var(--glass-shadow)]",
          className,
        )}
        onPointerDownOutside={(event) => {
          if (isOverlayScrollbarTarget(event.detail.originalEvent.target)) {
            event.preventDefault();
            return;
          }
          onPointerDownOutside?.(event);
        }}
        onInteractOutside={(event) => {
          if (isOverlayScrollbarTarget(event.target)) {
            event.preventDefault();
            return;
          }
          onInteractOutside?.(event);
        }}
        {...props}
      />
    </MenuPrimitive.Portal>
  );
}

export function DropdownMenuLabel({
  className,
  ...props
}: ComponentProps<typeof MenuPrimitive.Label>) {
  return (
    <MenuPrimitive.Label
      className={cn("px-2.5 py-1.5 text-[11.5px] leading-snug text-ink3 select-none", className)}
      {...props}
    />
  );
}

export function DropdownMenuItem({
  className,
  ...props
}: ComponentProps<typeof MenuPrimitive.Item>) {
  return (
    <MenuPrimitive.Item
      className={cn(
        "flex cursor-default items-center gap-2 rounded-[9px] px-2.5 py-1.5 transition-colors duration-100 outline-none select-none data-[disabled]:opacity-45 data-[highlighted]:bg-ink/8 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-ink2",
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuCheckboxItem({
  className,
  children,
  ...props
}: ComponentProps<typeof MenuPrimitive.CheckboxItem>) {
  return (
    <MenuPrimitive.CheckboxItem
      className={cn(
        "flex cursor-default items-center gap-2 rounded-[9px] px-2.5 py-1.5 transition-colors duration-100 outline-none select-none data-[disabled]:opacity-45 data-[highlighted]:bg-ink/8",
        className,
      )}
      {...props}
    >
      <span
        className="flex size-4 shrink-0 items-center justify-center text-ink"
        aria-hidden="true"
      >
        <MenuPrimitive.ItemIndicator>
          <CheckIcon className="size-3.5" />
        </MenuPrimitive.ItemIndicator>
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </MenuPrimitive.CheckboxItem>
  );
}

export function DropdownMenuSeparator({
  className,
  ...props
}: ComponentProps<typeof MenuPrimitive.Separator>) {
  return <MenuPrimitive.Separator className={cn("my-1 h-px bg-line", className)} {...props} />;
}
