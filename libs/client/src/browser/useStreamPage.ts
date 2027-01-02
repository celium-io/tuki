import { useRef, useLayoutEffect, useState } from "react";
import { browserShortcut, macMenuKey } from "../platform/browser";
import { workspaceShortcut } from "../app/bindings";
import { browser, type Frame } from "./client";
/** Alt 1, Ctrl 2, Meta 4, Shift 8, as CDP expects. */
function modifiers(event: {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}) {
  return (
    (event.altKey ? 1 : 0) |
    (event.ctrlKey ? 2 : 0) |
    (event.metaKey ? 4 : 0) |
    (event.shiftKey ? 8 : 0)
  );
}
const BUTTONS = ["left", "middle", "right"] as const;
export function useStreamPage({
  locked,
  desktopUrl,
  loading,
  id,
  zoom,
  phone,
  onError,
}: {
  locked: boolean;
  desktopUrl?: string;
  loading: boolean;
  zoom: number;
  id: string;
  phone: boolean;
  onError: (error: unknown) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef({ width: 0, height: 0 });
  const [waiting, setWaiting] = useState(true);
  const [menu, setMenu] = useState<{ x: number; y: number; link?: string; image?: string }>();
  useLayoutEffect(() => setMenu(undefined), [id, loading]);

  // A newly mounted stream can miss its first resize while a popup is pending.
  // Later headless navigations keep their size. Resizing on every load start
  // can block the viewer behind a site that hasn't answered yet.
  const [initialLoad, setInitialLoad] = useState(loading);
  if (initialLoad && !loading) setInitialLoad(false);
  const resizeOnLoad = desktopUrl === undefined ? initialLoad : loading;

  // Electron can also defer a resize until a different address commits.
  useLayoutEffect(() => {
    const element = canvas.current!;
    if (locked) return;
    let sized = "";
    let refresh: number;
    function measure() {
      // Fit uses clientWidth. Round the split before dividing by the zoom
      // so the page gets its full CSS width at fractional panel sizes.
      const { clientWidth: width, clientHeight: height } = element;
      if (width < 1 || height < 1) return;
      const scale = window.devicePixelRatio || 1;
      const key = [width, height, scale, phone].join();
      if (key === sized) return;
      sized = key;
      window.clearTimeout(refresh);
      // Use the stream limits for both the request and the stale-frame check.
      const pageWidth = Math.min(3840, Math.round(width / zoom));
      const pageHeight = Math.min(2160, Math.round(height / zoom));
      void browser
        .request({
          type: "viewport",
          id,
          width: pageWidth,
          height: pageHeight,
          scale: scale * zoom,
          mobile: phone,
        })
        .then(() => {
          if (sized !== key || phone) return;
          // Chromium can omit the final repaint after consecutive resizes.
          // Ask once for the settled frame if the canvas still has the old size.
          refresh = window.setTimeout(() => {
            const last = viewport.current;
            if (last.width !== pageWidth || last.height !== pageHeight) browser.refreshFrame(id);
          }, 250);
        })
        .catch((reason) => {
          if (sized === key) onError(reason);
        });
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => {
      sized = "";
      window.clearTimeout(refresh);
      observer.disconnect();
    };
  }, [id, phone, onError, locked, zoom, desktopUrl, resizeOnLoad]);

  // Restarting a watch requests a first frame under the screenshot lock.
  // A width change only needs the viewport command above.
  useLayoutEffect(() => {
    const element = canvas.current!;
    const context = element.getContext("2d")!;
    // Draw only the newest frame. Older ones are skipped while a decode runs.
    let latest: Frame | undefined;
    let drawing = false;
    let active = true;
    async function draw() {
      drawing = true;
      while (latest) {
        const frame = latest;
        latest = undefined;
        const bitmap = await createImageBitmap(frame.image).catch(() => undefined);
        if (!bitmap) continue;
        if (!active) {
          bitmap.close();
          return;
        }
        viewport.current = frame.header;
        if (element.width !== bitmap.width) element.width = bitmap.width;
        if (element.height !== bitmap.height) element.height = bitmap.height;
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        setWaiting(false);
      }
      drawing = false;
    }
    const stop = browser.watch(id, (frame) => {
      if (frame.header.id !== id) return;
      latest = frame;
      if (!drawing) void draw();
    });

    const unbind = bindInput(element, id, viewport, onError, setMenu);
    return () => {
      active = false;
      latest = undefined;
      stop();
      unbind();
    };
  }, [id, onError]);
  return { canvas, waiting, menu, setMenu };
}

function bindInput(
  element: HTMLCanvasElement,
  id: string,
  viewport: React.RefObject<{ width: number; height: number }>,
  onError: (error: unknown) => void,
  show: (menu?: { x: number; y: number; link?: string; image?: string }) => void,
) {
  function point(event: MouseEvent) {
    const rect = element.getBoundingClientRect();
    const { width, height } = viewport.current;
    if (!width || !height) return { x: 0, y: 0 };
    // The canvas letterboxes the frame with object-fit: contain.
    const scale = Math.min(rect.width / width, rect.height / height);
    const left = rect.left + (rect.width - width * scale) / 2;
    const top = rect.top + (rect.height - height * scale) / 2;
    return { x: (event.clientX - left) / scale, y: (event.clientY - top) / scale };
  }
  function mouse(event: MouseEvent, action: "down" | "up" | "move", count = 0) {
    browser.input({
      type: "mouse",
      id,
      action,
      ...point(event),
      button:
        action === "move"
          ? event.buttons & 1
            ? "left"
            : event.buttons & 2
              ? "right"
              : event.buttons & 4
                ? "middle"
                : "none"
          : (BUTTONS[event.button] ?? "none"),
      buttons: event.buttons,
      clickCount: count,
      modifiers: modifiers(event),
      deltaX: 0,
      deltaY: 0,
    });
  }
  let moved: MouseEvent | undefined;
  let held: MouseEvent | undefined;
  function flush() {
    if (moved) mouse(moved, "move");
    moved = undefined;
  }
  const capture = (event: PointerEvent) => element.setPointerCapture(event.pointerId);
  // Compatibility mouse events carry the platform click count. Pointer events do not.
  const onDown = (event: MouseEvent) => {
    flush();
    element.focus();
    held = event;
    mouse(event, "down", event.detail || 1);
    event.preventDefault();
  };
  const onUp = (event: MouseEvent) => {
    flush();
    held = undefined;
    mouse(event, "up", event.detail || 1);
  };
  const cancel = (event: PointerEvent) => {
    if (held)
      onUp(
        new MouseEvent("mouseup", {
          button: held.button,
          clientX: event.clientX,
          clientY: event.clientY,
        }),
      );
  };
  const onMove = (event: MouseEvent) => {
    if (!moved) requestAnimationFrame(flush);
    moved = event;
  };
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
    browser.input({
      type: "mouse",
      id,
      action: "wheel",
      ...point(event),
      button: "none",
      buttons: event.buttons,
      clickCount: 0,
      modifiers: modifiers(event),
      deltaX: event.deltaX * unit,
      deltaY: event.deltaY * unit,
    });
  };
  const onKey = (event: KeyboardEvent) => {
    // A page streamed from another computer must not hold the Mac menu's keys.
    if (event.isComposing || macMenuKey(event)) return;
    const shortcut = browserShortcut(
      event.code,
      event.ctrlKey || event.metaKey,
      event.altKey,
      event.shiftKey,
    );
    // Panel shortcuts bubble up. Paste arrives as its own event.
    if (workspaceShortcut(event.code, event.ctrlKey || event.metaKey, event.altKey, event.shiftKey))
      return;
    if (
      (event.ctrlKey || event.metaKey) &&
      event.code === "KeyC" &&
      !event.altKey &&
      !event.shiftKey
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (event.type === "keydown" && !event.repeat) {
        void browser
          .request({ type: "selection", id })
          .then((text) => {
            if (text && element.isConnected && document.activeElement === element)
              return navigator.clipboard.writeText(text);
          })
          .catch((reason) => {
            if (element.isConnected) onError(reason);
          });
      }
      return;
    }
    if (shortcut || ((event.ctrlKey || event.metaKey) && event.code === "KeyV")) return;
    event.preventDefault();
    event.stopPropagation();
    const printable = event.key.length === 1 && !event.ctrlKey && !event.metaKey;
    browser.input({
      type: "key",
      id,
      action: event.type === "keydown" ? "down" : "up",
      key: event.key,
      code: event.code,
      keyCode: event.keyCode,
      modifiers: modifiers(event),
      text:
        event.type === "keydown"
          ? printable
            ? event.key
            : event.key === "Enter"
              ? "\r"
              : undefined
          : undefined,
    });
  };
  const onPaste = (event: ClipboardEvent) => {
    const text = event.clipboardData?.getData("text/plain");
    event.preventDefault();
    if (text) browser.input({ type: "insertText", id, text });
  };
  const onCompose = (event: CompositionEvent) => {
    if (event.data) browser.input({ type: "insertText", id, text: event.data });
  };
  let generation = 0;
  function invalidate() {
    generation++;
  }
  const stopWatching = browser.onList(() => {
    const tab = browser.state?.tabs.find((tab) => tab.id === id);
    if (!tab || tab.loading) invalidate();
  });
  async function context(event: MouseEvent) {
    event.preventDefault();
    const current = ++generation;
    show();
    const page = browser.state?.tabs.find((tab) => tab.id === id);
    if (!page || page.loading || page.agentOwned || page.kind !== "web") return;
    const { x, y } = point(event);
    if (x < 0 || y < 0 || x >= viewport.current.width || y >= viewport.current.height) return;
    try {
      const { link, image } = await browser.linkAt(id, x, y);
      const latest = browser.state?.tabs.find((tab) => tab.id === id);
      if (
        current === generation &&
        latest?.url === page.url &&
        !latest.loading &&
        document.activeElement === element &&
        (link || image)
      )
        show({
          x: event.clientX,
          y: event.clientY,
          link: link ?? undefined,
          image: image ?? undefined,
        });
    } catch (error) {
      if (current === generation) onError(error);
    }
  }
  const listeners: [string, EventListener][] = [
    ["pointerdown", invalidate],
    ["keydown", invalidate],
    ["blur", invalidate],
    ["wheel", invalidate],
    ["pointerdown", capture as EventListener],
    ["mousedown", onDown as EventListener],
    ["mouseup", onUp as EventListener],
    ["mousemove", onMove as EventListener],
    ["pointercancel", cancel as EventListener],
    ["wheel", onWheel as EventListener],
    ["keydown", onKey as EventListener],
    ["keyup", onKey as EventListener],
    ["paste", onPaste as EventListener],
    ["compositionend", onCompose as EventListener],
    [
      "contextmenu",
      (event) => {
        if (event instanceof MouseEvent) void context(event);
      },
    ],
  ];
  for (const [type, listener] of listeners)
    element.addEventListener(type, listener, { passive: false });
  return () => {
    generation++;
    stopWatching();
    moved = undefined;

    for (const [type, listener] of listeners) element.removeEventListener(type, listener);
  };
}
