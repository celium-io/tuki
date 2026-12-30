import { useLayoutEffect, useRef } from "react";
import { useHost } from "../host/host";

const overlays =
  '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],.prompt-panel';

// Keep Back on the same dismissal path as Android. History contains only
// depth, never a thread, a pairing URL or the contents of a dialog.
export function usePhoneBack(browser: boolean, depth: number, disconnecting: boolean) {
  const host = useHost();
  const screen = useRef(depth);
  const update = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    if (!host.platform.phone) return;

    let moving = false;
    const layers = () =>
      Array.from(document.querySelectorAll<HTMLElement>(overlays)).filter(
        (el) =>
          el.dataset.state !== "closed" && !el.closest("[hidden]") && el.getClientRects().length,
      );
    function sync() {
      if (moving) return;
      let level = history.state?.tukiDepth ?? 0;
      const count = screen.current + layers().length;
      if (level > count) {
        moving = true;
        history.go(count - level);
      } else while (level < count) history.pushState({ tukiDepth: ++level }, "");
    }
    function back(event: Event) {
      const top = layers().at(-1);
      // The whiteboard handles Back itself so it can protect unsaved
      // edits. Escape there only clears the canvas selection.
      if (!top || event.defaultPrevented || top.classList.contains("whiteboard")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (top.classList.contains("prompt-panel")) {
        top
          .querySelector<HTMLButtonElement>(
            'button[aria-label="Close prompt panel"],button.text-action',
          )
          ?.click();
      } else {
        const input =
          top.id &&
          document.querySelector<HTMLElement>('[aria-controls="' + CSS.escape(top.id) + '"]');
        (input || top).dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            code: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    }
    function pop() {
      if (moving || disconnecting) {
        moving = false;
        sync();
        return;
      }
      const top = layers().at(-1);
      window.dispatchEvent(new Event("tuki-back", { cancelable: true }));
      // A refused close leaves the same board mounted, so the observer never
      // restores its history entry. The next Back would leave the document.
      if (top?.classList.contains("whiteboard"))
        requestAnimationFrame(() => {
          if (top.isConnected) sync();
        });
    }
    window.addEventListener("tuki-back", back);
    const observer = new MutationObserver((records) => {
      if (
        records.some((r) =>
          [...r.addedNodes, ...r.removedNodes].some(
            (el) => el instanceof Element && (el.matches(overlays) || el.querySelector(overlays)),
          ),
        )
      )
        sync();
    });
    if (browser) {
      update.current = sync;
      observer.observe(document.body, { childList: true, subtree: true });
      window.addEventListener("popstate", pop);
      sync();
    }
    return () => {
      update.current = undefined;
      window.removeEventListener("tuki-back", back);
      window.removeEventListener("popstate", pop);
      observer.disconnect();
    };
  }, [host, browser, disconnecting]);
  useLayoutEffect(() => {
    screen.current = depth;
    update.current?.();
  }, [depth]);
}
