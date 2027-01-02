import { Content, Overlay, Portal } from "@radix-ui/react-dialog";
import type { ComponentProps, KeyboardEvent } from "react";

export { Close, Description, Root, Title, Trigger } from "@radix-ui/react-dialog";

// Portals still bubble through the React tree. Opt out of parent shortcuts when needed.
export function containKeys(event: KeyboardEvent) {
  event.stopPropagation();
}

export function Surface({
  overlay = "shade",
  ...content
}: ComponentProps<typeof Content> & { overlay?: string }) {
  return (
    <Portal>
      <Overlay className={overlay} />
      <Content {...content} />
    </Portal>
  );
}
