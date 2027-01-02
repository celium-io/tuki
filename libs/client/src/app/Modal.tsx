import * as Dialog from "../Dialog";
import { useRef, type ReactNode } from "react";

// These dialogs mount already open, without a Radix trigger to restore focus to.
export function Modal({
  className,
  onDismiss,
  children,
}: {
  className?: string;
  onDismiss: (() => void) | undefined;
  children: ReactNode;
}) {
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onDismiss?.()}>
      <Dialog.Surface
        className={className ? "dialog " + className : "dialog"}
        onOpenAutoFocus={() => {
          if (document.activeElement instanceof HTMLElement)
            opener.current = document.activeElement;
        }}
        onCloseAutoFocus={() => {
          if (document.activeElement === document.body && opener.current?.isConnected)
            opener.current.focus();
        }}
      >
        {children}
      </Dialog.Surface>
    </Dialog.Root>
  );
}
