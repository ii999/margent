import { XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "../../lib/utils.js";
import { isOverlayScrollbarTarget } from "./overlay-scrollbar.js";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

const DIALOG_WIDTHS = {
  default: "w-[min(520px,calc(100vw-32px))]",
  lg: "w-[min(680px,calc(100vw-32px))]",
  xl: "w-[min(740px,calc(100vw-32px))]",
} as const;

export function DialogContent({
  className,
  children,
  closeLabel,
  size = "default",
  hideDefaultClose = false,
  onPointerDownOutside,
  onInteractOutside,
  ...props
}: ComponentProps<typeof DialogPrimitive.Content> & {
  closeLabel: string;
  size?: keyof typeof DIALOG_WIDTHS;
  hideDefaultClose?: boolean;
  children: ReactNode;
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="margent-dialog-overlay fixed inset-0 z-50" />
      <DialogPrimitive.Content
        className={cn(
          "margent-dialog-content fixed top-1/2 left-1/2 z-50 grid max-h-[85vh] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-[20px] border border-line-strong bg-surface p-5 text-ink shadow-[var(--shadow)] outline-none",
          DIALOG_WIDTHS[size],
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
      >
        {children}
        {!hideDefaultClose && (
          <DialogPrimitive.Close
            className="absolute top-3.5 right-3.5 inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-ink3 transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] after:absolute after:-inset-1.5 hover:bg-ink/8 hover:text-ink active:scale-[0.95] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent max-[560px]:top-5 max-[560px]:right-5 max-[560px]:size-8 max-[560px]:bg-ink/[0.06] max-[560px]:text-ink2 max-[350px]:right-3.5"
            aria-label={closeLabel}
          >
            <XIcon className="size-4" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function DialogTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      className={cn(
        "margent-dialog-title pr-10 text-[15px] font-semibold tracking-[-0.01em] max-[560px]:flex max-[560px]:min-h-8 max-[560px]:items-center max-[560px]:text-[17px]",
        className,
      )}
      {...props}
    />
  );
}

export function DialogDescription({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      className={cn("text-[13px] leading-relaxed text-ink2", className)}
      {...props}
    />
  );
}
