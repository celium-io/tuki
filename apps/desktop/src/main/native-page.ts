import { WebContentsView, type BrowserWindow } from "electron";
import { websiteHeaders } from "./website-headers";
import { z } from "zod";
import { defaults, readBindings, shortcutIndex } from "@tuki/client/shared/keys";
import { browserShortcut, macMenuKey, webUrl } from "@tuki/client/shared/browser";

export const pageSlot = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive(),
  height: z.number().positive(),
});

export function pageBounds(win: BrowserWindow, slot: z.infer<typeof pageSlot>) {
  const scale = win.webContents.getZoomFactor();
  const { width, height } = win.getContentBounds();
  // Fit uses the rounded panel width. Rounding a half-pixel left edge up
  // as well would push the tab past the window and clip a pixel off it.
  const slotWidth = Math.round(slot.width * scale);
  const x = Math.max(0, Math.round((slot.x + slot.width) * scale) - slotWidth);
  const y = Math.max(0, Math.round(slot.y * scale));
  const w = Math.min(width - x, slotWidth);
  const h = Math.min(height - y, Math.round(slot.height * scale));
  if (w > 0 && h > 0) return { x, y, width: w, height: h };
}

export function restrictSession(
  partition: Electron.Session,
  blocked?: (source: Electron.WebContents) => void,
) {
  partition.webRequest.onBeforeSendHeaders(
    { urls: ["https://web.whatsapp.com/*"] },
    (details, reply) => {
      reply({ requestHeaders: websiteHeaders(details) });
    },
  );
  partition.setPermissionCheckHandler(() => false);
  partition.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  partition.setDevicePermissionHandler(() => false);
  partition.setDisplayMediaRequestHandler((_request, reply) => reply(null));
  function download(
    event: Electron.Event,
    _item: Electron.DownloadItem,
    source: Electron.WebContents,
  ) {
    event.preventDefault();
    blocked?.(source);
  }
  partition.on("will-download", download);
  return () => partition.off("will-download", download);
}

export function pageShortcuts(host: Electron.WebContents) {
  let bindings = defaults;
  let resolve = shortcutIndex(bindings);
  host.ipc.on("tuki:bindings", (event, value: unknown) => {
    if (event.senderFrame !== host.mainFrame) return;
    bindings = readBindings(value);
    resolve = shortcutIndex(bindings);
  });
  return (input: Electron.Input) => {
    if (input.type !== "keyDown" || input.isComposing) return;
    const { key, code, meta: metaKey, control: ctrlKey, alt: altKey, shift: shiftKey } = input;
    if (macMenuKey({ key, code, metaKey, ctrlKey, altKey, shiftKey })) return;
    const workspace = resolve(code, ctrlKey || metaKey, altKey, shiftKey);
    return {
      workspace,
      action: browserShortcut(code, ctrlKey || metaKey, altKey, shiftKey, workspace),
      forward() {
        if (!workspace) return;
        host.focus();
        host.send("tuki:workspace:shortcut", workspace, code, bindings[workspace]);
      },
    };
  };
}

export type PageShortcuts = ReturnType<typeof pageShortcuts>;

export function hideOnHostExit(host: Electron.WebContents, hide: () => void) {
  host.on("render-process-gone", hide);
  host.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) hide();
  });
}

// The owner chooses the session and registers children in its own tab list.
// Only the shared Browser attaches a debugger or installs a dialog preload.
export function nativePage(
  win: BrowserWindow,
  options: {
    session: Electron.Session;
    child?: Electron.WebContents;
    preload?: string;
    gesture?: () => void;
    canOpen: () => boolean;
    blocked?: () => void;
    open: (child: Electron.WebContents, url: string, background: boolean) => Electron.WebContents;
  },
) {
  const webPreferences: Electron.WebPreferences = {
    session: options.session,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webviewTag: false,
    webSecurity: true,
    disableDialogs: true,
    ...(options.preload && { preload: options.preload }),
  };
  const view = new WebContentsView({
    ...(options.child && { webContents: options.child }),
    webPreferences,
  });
  view.setVisible(false);
  // A background tab needs a viewport before Electron attaches it to the window.
  // Agents may inspect it before the panel has ever been shown.
  view.setBounds({ x: 0, y: 0, width: 960, height: 640 });
  win.contentView.addChildView(view);
  const page = view.webContents;
  let activation = 0;
  page.on("did-navigate", () => {
    activation = 0;
  });
  function activate() {
    activation = Date.now();
    options.gesture?.();
  }
  page.on("before-mouse-event", (_event, input) => {
    if (input.type === "mouseDown") activate();
  });
  page.on("before-input-event", (_event, input) => {
    if (
      input.type === "keyDown" &&
      !input.isComposing &&
      !input.isAutoRepeat &&
      (input.key === "Enter" || input.key === " ")
    )
      activate();
  });
  page.setWindowOpenHandler(({ url, postBody, disposition }) => {
    if (postBody || !webUrl(url) || Date.now() - activation > 1500 || !options.canOpen()) {
      options.blocked?.();
      return { action: "deny" };
    }
    activation = 0;
    return {
      action: "allow",
      outlivesOpener: true,
      overrideBrowserWindowOptions: { webPreferences },
      createWindow: (settings) => {
        const { webContents } = settings as Electron.BrowserWindowConstructorOptions & {
          webContents: Electron.WebContents;
        };
        return options.open(webContents, url, disposition === "background-tab");
      },
    };
  });
  return view;
}
