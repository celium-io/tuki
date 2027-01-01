import type { MouseEvent } from "react";

export function middleClickClose(close: () => void) {
  return {
    onMouseDown(event: MouseEvent) {
      // Focus and autoscroll start on press, before the user completes the click.
      if (event.button === 1) event.preventDefault();
    },
    onAuxClick(event: MouseEvent) {
      if (event.button !== 1) return;
      event.preventDefault();
      close();
    },
  };
}
