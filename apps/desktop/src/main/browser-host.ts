import { defaults, readBindings, shortcutIndex } from "@tuki/client/shared/keys";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { websiteDialogs } from "./browser-dialogs";
import { session, WebContentsView, type BrowserWindow } from "electron";
import { z } from "zod";
import { browserShortcut, macMenuKey, webUrl } from "@tuki/client/shared/browser";

/**
 * Hosts the server's browser tabs as native views so the desktop app shows them
 * with no streaming delay. The server drives every tab over CDP, relayed here
 * through `webContents.debugger`. Electron only owns the views, their sessions
 * and the guards below, which hold even if the server misbehaves.
 */

const PREVIEW_SCHEME = "tuki-preview";
const PREVIEW_POLICY = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

export function htmlResponse(html: string, embedded = false) {
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": embedded
        ? PREVIEW_POLICY
        : PREVIEW_POLICY + "; frame-ancestors 'none'",
      "X-DNS-Prefetch-Control": "off",
      "Cache-Control": "no-store",
      "Permissions-Policy":
        "camera=(),microphone=(),geolocation=(),display-capture=(),clipboard-read=(),clipboard-write=()",
    },
  });
}

const relayed = z.object({
  id: z.number().int(),
  method: z.string().max(200),
  params: z.record(z.string(), z.unknown()).optional(),
  sessionId: z.string().optional(),
});
const createTab = z.object({
  tabId: z.uuid(),
  kind: z.enum(["web", "html"]),
  context: z.string().max(200),
  html: z.string().max(2_097_152).nullish(),
});
const bounds = z
  .object({
    zoom: z.number().min(0.25).max(2),
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().positive(),
    height: z.number().positive(),
  })
  .nullable();

interface Tab {
  view: WebContentsView;
  html?: string;
  dialogs?: ReturnType<typeof websiteDialogs>;
  popupReady?: boolean;
  popupLoaded?: boolean;
  popupLogin?: { id: string; start: () => void; reply: (user?: string, secret?: string) => void };
}

function privateSession(blocked?: (source: Electron.WebContents) => void) {
  const partition = session.fromPartition(randomUUID(), { cache: false });
  partition.setPermissionCheckHandler(() => false);
  partition.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  partition.setDevicePermissionHandler(() => false);
  partition.setDisplayMediaRequestHandler((_request, reply) => reply(null));
  partition.on("will-download", (event, _item, source) => {
    event.preventDefault();
    blocked?.(source);
  });
  return partition;
}

export function installBrowserHost(win: BrowserWindow) {
  const host = win.webContents;
  const nativeKey = randomUUID();
  let bindings = defaults;
  let workspaceShortcut = shortcutIndex(bindings);
  host.ipc.on("tuki:bindings", (event, value: unknown) => {
    if (event.senderFrame !== host.mainFrame) return;
    bindings = readBindings(value);
    workspaceShortcut = shortcutIndex(bindings);
  });
  host.ipc.handle("browser:native", (event) => {
    if (event.senderFrame !== host.mainFrame) throw Error("Invalid frame");
    return nativeKey;
  });
  const tabs = new Map<string, Tab>();
  const contexts = new Map<string, Electron.Session>();
  const offline = privateSession();
  let shown: string | null = null;
  let shownZoom = 1;
  let socket: WebSocket | undefined;

  // Apply the policy as a response header so even a hostile document can't weaken it.
  offline.protocol.handle(PREVIEW_SCHEME, (request) => {
    const html = tabs.get(new URL(request.url).hostname)?.html;
    if (html === undefined) return new Response(null, { status: 404 });
    return htmlResponse(html);
  });
  offline.webRequest.onBeforeRequest(({ url }, reply) => {
    reply({ cancel: !url.startsWith(PREVIEW_SCHEME + ":") && !/^(data|blob):/.test(url) });
  });

  function emit(method: string, params: object, sessionId?: string) {
    if (socket?.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify({ method, params, sessionId }));
  }

  function webSession(context: string) {
    let partition = contexts.get(context);
    if (!partition) {
      partition = privateSession((source) => {
        for (const [id, tab] of tabs)
          if (tab.view.webContents === source) emit("Tuki.download", {}, id);
      });
      contexts.set(context, partition);
    }
    return partition;
  }

  function create(
    { tabId: id, kind, context, html }: z.infer<typeof createTab>,
    child?: Electron.WebContents,
  ) {
    if (tabs.has(id)) throw new Error("This tab already exists.");
    const preview = kind === "html";
    const webPreferences: Electron.WebPreferences = {
      session: preview ? offline : webSession(context),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      webSecurity: true,
      disableDialogs: true,
      ...(!preview && { preload: join(__dirname, "../preload/browser-dialogs.js") }),
    };
    const view = new WebContentsView({
      ...(child && { webContents: child }),
      webPreferences,
    });
    const contents = view.webContents;
    const tab: Tab = { view, html: preview ? (html ?? "") : undefined };
    if (!preview)
      tab.dialogs = websiteDialogs(contents, (params) => emit("Tuki.dialog", params, id));
    tabs.set(id, tab);
    view.setVisible(false);
    // Agents can capture a tab before the panel has ever laid it out.
    view.setBounds({ x: 0, y: 0, width: 960, height: 640 });
    win.contentView.addChildView(view);
    if (preview) contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");

    let activation = 0;
    contents.on("did-navigate", () => {
      activation = 0;
    });
    function activate() {
      activation = Date.now();
      if (shown === id) emit("Tuki.gesture", {}, id);
    }
    contents.on("before-mouse-event", (_event, input) => {
      if (input.type === "mouseDown") activate();
    });
    contents.setWindowOpenHandler(({ url, postBody }) => {
      if (preview || postBody || !webUrl(url) || tabs.size >= 24 || Date.now() - activation > 1500)
        return { action: "deny" };
      activation = 0;
      return {
        action: "allow",
        outlivesOpener: true,
        overrideBrowserWindowOptions: { webPreferences },
        createWindow: (options) => {
          const childId = randomUUID();
          const { webContents } = options as Electron.BrowserWindowConstructorOptions & {
            webContents: Electron.WebContents;
          };
          const guest = create({ tabId: childId, context, kind: "web" }, webContents);
          guest.once("did-stop-loading", () => {
            const tab = tabs.get(childId);
            if (tab) tab.popupLoaded = true;
          });
          if (context === "personal") {
            // The first response can arrive before the debugger is attached.
            // Handle only this popup navigation until Fetch takes over.
            const tab = tabs.get(childId)!;
            const login = (
              event: Electron.Event,
              details: Electron.AuthenticationResponseDetails,
              auth: Electron.AuthInfo,
              callback: (user?: string, secret?: string) => void,
            ) => {
              if (
                !details.isRequestForNavigation ||
                details.url !== url ||
                auth.isProxy ||
                auth.scheme !== "basic" ||
                tab.popupLogin
              )
                return;
              event.preventDefault();
              const request = randomUUID();
              const start = () => emit("Tuki.popupLogin", { url, request }, childId);
              const reply = (user?: string, secret?: string) => {
                if (tab.popupLogin?.id !== request) return;
                tab.popupLogin = undefined;
                clearTimeout(timeout);
                if (!guest.isDestroyed()) callback(user, secret);
              };
              const timeout = setTimeout(reply, 65000);
              tab.popupLogin = { id: request, start, reply };
              if (tab.popupReady) start();
            };
            guest.on("login", login);
            guest.once("did-navigate", () => {
              guest.off("login", login);
              tab.popupLogin?.reply();
            });
            guest.once("destroyed", () => tab.popupLogin?.reply());
          }
          setImmediate(() => {
            if (guest.isDestroyed()) return;
            // A page target shares its ID with its main frame. The server can't ask
            // the page, because Chromium holds that reply until the site responds.
            const frameId = guest.getOrCreateDevToolsTargetId();
            emit("Tuki.popup", { tabId: id, childId, frameId, url });
          });
          return guest;
        },
      };
    });
    contents.on("will-frame-navigate", (event) => {
      if (preview ? !event.url.startsWith(PREVIEW_SCHEME + "://" + id) : !webUrl(event.url))
        event.preventDefault();
    });
    contents.on("will-redirect", (event) => {
      if (preview || !webUrl(event.url)) event.preventDefault();
    });
    contents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || input.isComposing) return;
      const { key, code, meta: metaKey, control: ctrlKey, alt: altKey, shift: shiftKey } = input;
      if (macMenuKey({ key, code, metaKey, ctrlKey, altKey, shiftKey })) return;
      const workspace = workspaceShortcut(code, ctrlKey || metaKey, altKey, shiftKey);
      const action = browserShortcut(
        input.code,
        input.control || input.meta,
        input.alt,
        input.shift,
        workspace,
      );
      if (input.isAutoRepeat) {
        // The Mac menu acts on a held key unless the panel claims it.
        if (action || workspace) event.preventDefault();
        return;
      }
      if (input.key === "Enter" || input.key === " ") activate();
      if (shown !== id) return;
      if (!action) {
        if (!workspace) return;
        event.preventDefault();
        host.focus();
        host.send("tuki:workspace:shortcut", workspace, code, bindings[workspace]);
        return;
      }
      event.preventDefault();
      host.focus();
      host.send("tuki:browser:shortcut", action);
    });
    contents.on("render-process-gone", () => emit("Tuki.crashed", { tabId: id }));
    contents.once("destroyed", () => {
      if (!tabs.delete(id)) return;
      if (shown === id) shown = null;
      if (!win.isDestroyed()) win.contentView.removeChildView(view);
      emit("Tuki.tabClosed", { tabId: id });
    });
    function attach() {
      if (contents.isDestroyed()) return;
      const tap = contents.debugger;
      tap.attach("1.3");
      tap.on("message", (_event, method, params) => {
        // Native dialogs are disabled. Only the guest preload can ask for a reply.
        if (method === "Page.javascriptDialogOpening" || method === "Page.javascriptDialogClosed")
          return;
        emit(method, params, id);
      });
      tap.on("detach", () => {
        if (tabs.has(id)) close(id);
      });
    }
    // Attaching inside window.open would block the opener before Chromium returns its handle.
    if (child) setImmediate(attach);
    else attach();
    return contents;
  }

  function close(id: string) {
    const tab = tabs.get(id);
    if (!tab) return;
    tabs.delete(id);
    tab.dialogs?.dismiss();
    if (shown === id) shown = null;
    if (!win.isDestroyed()) win.contentView.removeChildView(tab.view);
    const contents = tab.view.webContents;
    // The debugger can detach during a site-approved close, after Electron
    // has already released the view's WebContents.
    if (contents && !contents.isDestroyed()) contents.close();
    emit("Tuki.tabClosed", { tabId: id });
  }

  function closeAll() {
    for (const id of tabs.keys()) close(id);
    contexts.clear();
  }

  async function relay(message: z.infer<typeof relayed>) {
    const { method, params = {}, sessionId } = message;
    if (method === "Tuki.verifyNative") return { valid: params.key === nativeKey };
    if (method === "Tuki.createTab") {
      const spec = createTab.parse(params);
      const contents = create(spec);
      if (spec.kind === "html")
        await contents.loadURL(PREVIEW_SCHEME + "://" + spec.tabId + "/").catch(() => {});
      return {};
    }
    if (method === "Tuki.closeTab") return (close(z.uuid().parse(params.tabId)), {});
    const tab = sessionId && tabs.get(sessionId);
    if (!tab) throw new Error("This tab has been closed.");
    if (method === "Fetch.enable" && !tab.popupReady) {
      tab.popupReady = true;
      tab.popupLogin?.start();
    }
    // Chromium reports the end of a load only if Page was enabled before it.
    // A quick page can already be opening another one, which it will report.
    const contents = tab.view.webContents;
    if (method === "Page.enable" && tab.popupLoaded && !contents.isLoadingMainFrame()) {
      const frameId = contents.getOrCreateDevToolsTargetId();
      emit("Page.frameStoppedLoading", { frameId }, sessionId);
    }
    if (method === "Tuki.answerPopupLogin") {
      const login = tab.popupLogin;
      if (login && params.request === login.id) {
        if (
          params.accept === true &&
          typeof params.username === "string" &&
          typeof params.password === "string"
        )
          login.reply(params.username, params.password);
        else login.reply();
      }
      return {};
    }
    if (method === "Tuki.requestClose") {
      tab.view.webContents.close({ waitForBeforeUnload: true });
      return {};
    }
    if (method === "Tuki.answerDialog") {
      if (!tab.dialogs) throw new Error("This tab has no website messages.");
      tab.dialogs.answer(params);
      return {};
    }
    if (method === "Tuki.streamViewport") {
      if (shown === sessionId) return {};
      return tab.view.webContents.debugger.sendCommand(
        "Emulation.setDeviceMetricsOverride",
        params,
      );
    }
    return tab.view.webContents.debugger.sendCommand(method, params);
  }

  function hide(id: string) {
    tabs.get(id)?.view.setVisible(false);
    if (shown === id) {
      shown = null;
      emit("Tuki.visibility", { visible: false }, id);
    }
  }

  /** Lays out the visible tab over the panel's slot. Every other tab is hidden. */
  host.ipc.handle("browser:layout", (event, id: unknown, input: unknown) => {
    if (event.senderFrame !== host.mainFrame) throw new Error("Invalid frame");
    const tabId = z.uuid().parse(id);
    const slot = bounds.parse(input);
    if (slot && shown && shown !== tabId) hide(shown);
    const tab = tabs.get(tabId);
    if (!tab || !slot) {
      hide(tabId);
      return;
    }
    const scale = host.getZoomFactor();
    const { width, height } = win.getContentBounds();
    // Fit uses the rounded panel width. Rounding a half-pixel left edge up
    // as well would push the tab past the window and clip a pixel off it.
    const slotWidth = Math.round(slot.width * scale);
    const x = Math.max(0, Math.round((slot.x + slot.width) * scale) - slotWidth);
    const y = Math.max(0, Math.round(slot.y * scale));
    const w = Math.min(width - x, slotWidth);
    const h = Math.min(height - y, Math.round(slot.height * scale));
    if (w < 1 || h < 1) return hide(tabId);
    const previous = tab.view.getBounds();
    const resize =
      shown !== tabId ||
      w !== previous.width ||
      shownZoom !== slot.zoom ||
      (slot.zoom !== 1 && h !== previous.height);
    shownZoom = slot.zoom;
    if (shown !== tabId) emit("Tuki.visibility", { visible: true }, tabId);
    tab.view.setBounds({ x, y, width: w, height: h });
    tab.view.setVisible(true);
    shown = tabId;
    if (!resize) return;
    // A normal Electron zoom would also change other tabs on this origin.
    const tap = tab.view.webContents.debugger;
    if (slot.zoom === 1) return tap.sendCommand("Emulation.clearDeviceMetricsOverride");
    return tap.sendCommand("Emulation.setDeviceMetricsOverride", {
      width: Math.round(w / slot.zoom),
      height: Math.round(h / slot.zoom),
      deviceScaleFactor: 0,
      mobile: false,
      scale: slot.zoom,
      dontSetVisibleSize: true,
    });
  });
  host.on("render-process-gone", () => {
    if (shown) hide(shown);
  });
  host.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument && shown) hide(shown);
  });

  return {
    /** Connects to a server's tab relay. The server drops old tabs when a host reconnects. */
    connect(url: string) {
      socket?.close();
      closeAll();
      const current = new WebSocket(url);
      socket = current;
      current.onmessage = (event) => {
        let message: z.infer<typeof relayed>;
        try {
          message = relayed.parse(JSON.parse(String(event.data)));
        } catch {
          return;
        }
        relay(message).then(
          (result) => current.send(JSON.stringify({ id: message.id, result: result ?? {} })),
          (error: unknown) =>
            current.send(
              JSON.stringify({
                id: message.id,
                error: { message: error instanceof Error ? error.message : String(error) },
              }),
            ),
        );
      };
      current.onclose = () => {
        if (socket !== current) return;
        socket = undefined;
        closeAll();
      };
    },
    dispose() {
      socket?.close();
      socket = undefined;
      closeAll();
      if (!host.isDestroyed()) {
        host.ipc.removeHandler("browser:layout");
        host.ipc.removeHandler("browser:native");
      }
      offline.protocol.unhandle(PREVIEW_SCHEME);
    },
  };
}
