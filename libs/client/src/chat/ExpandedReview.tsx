import type { ReactNode, RefObject } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";

export function ExpandedReview({
  title,
  closeLabel,
  body,
  expand,
  onOpenChange,
  children,
}: {
  title: string;
  closeLabel: string;
  body: RefObject<HTMLDivElement | null>;
  expand: RefObject<HTMLButtonElement | null>;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="shade approval-shade" />
        <Dialog.Content
          className="dialog expanded-review"
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            body.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            expand.current?.focus();
          }}
        >
          <header>
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close className="soft-btn" aria-label={closeLabel}>
              <X size={16} />
            </Dialog.Close>
          </header>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
