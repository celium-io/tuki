import { session, shell, WebContentsView, type BrowserWindow } from "electron";
import { z } from "zod";
import { webUrl } from "@tuki/client/shared/browser";
import type { BookmarkPageState } from "@tuki/client/shared/bookmarks";
import { defaults, readBindings, shortcutIndex } from "@tuki/client/shared/keys";
import { mainFrameHandler } from "./main-frame";

const slot = z
  .object({
    x: z.number(),
    y: z.number(),
    width: z.number().positive(),
    height: z.number().positive(),
  })
  .nullable();
const commands = z.enum(["back", "forward", "home", "reload", "external", "forget"]);
const partition = (id: string) => session.fromPartition("persist:bookmark-" + id);

// Decode in the sandbox, under the site's network and canvas rules. Only a small
// raster crosses into the workspace. Never fetch a page-supplied URL in the host.
async function favicon(page: Electron.WebContents, url: string) {
  if (!webUrl(url) && !(url.length < 65536 && url.startsWith("data:image/"))) return;
  const icon: unknown = await page.executeJavaScriptInIsolatedWorld(1001, [
    {
      code: `
    (async () => {
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.src = ${JSON.stringify(url)};
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 32;
      canvas.getContext("2d").drawImage(image,0,0,32,32);
      return canvas.toDataURL();
    })()
  `,
    },
  ]);
  if (typeof icon === "string" && icon.length < 16384 && icon.startsWith("data:image/png;base64,"))
    return icon;
}

export function installBookmarks(win: BrowserWindow) {
  const host = win.webContents;
  const handle = mainFrameHandler(host);
  const pages = new Map<string, ReturnType<typeof create>>();
  let visible: string | undefined;
  let bindings = defaults;
  let resolveShortcut = shortcutIndex(bindings);
  host.ipc.on("tuki:bindings", (event, value: unknown) => {
    if (event.senderFrame !== host.mainFrame) return;
    bindings = readBindings(value);
    resolveShortcut = shortcutIndex(bindings);
  });

  function hide(id: string) {
    if (visible !== id) return;
    visible = undefined;
    const view = pages.get(id)?.view;
    if (!view) return;
    view.setVisible(false);
    if (!view.webContents.isDestroyed()) view.webContents.setAudioMuted(true);
  }

  function close(id: string) {
    const tab = pages.get(id);
    if (!tab) return;
    hide(id);
    pages.delete(id);
    if (!win.isDestroyed()) win.contentView.removeChildView(tab.view);
    tab.view.webContents.close();
  }

  function create(id: string, url: string) {
    const profile = partition(id);
    profile.setPermissionCheckHandler(() => false);
    profile.setPermissionRequestHandler((_page, _permission, reply) => reply(false));
    profile.setDevicePermissionHandler(() => false);
    profile.setDisplayMediaRequestHandler((_request, reply) => reply(null));
    const view = new WebContentsView({
      webPreferences: {
        session: profile,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        webSecurity: true,
        disableDialogs: true,
      },
    });
    const page = view.webContents;
    const history = page.navigationHistory;
    let warning: string | undefined;
    let icon: string | undefined;
    let candidate: string | undefined;
    let iconOrigin: string | undefined;
    function report() {
      if (host.isDestroyed() || page.isDestroyed() || pages.get(id)?.view !== view) return;
      host.send("bookmarks:state", {
        id,
        origin: URL.parse(page.getURL() || url)?.origin ?? "Unknown site",
        back: history.canGoBack(),
        forward: history.canGoForward(),
        loading: page.isLoadingMainFrame(),
        warning,
        icon,
      } satisfies BookmarkPageState);
    }
    function blocked() {
      warning = "This action is blocked in Bookmarks. Try opening the site in your browser.";
      report();
    }
    const download = (event: Electron.Event) => {
      event.preventDefault();
      blocked();
    };
    profile.on("will-download", download);
    page.once("destroyed", () => profile.off("will-download", download));
    page.setWindowOpenHandler(() => {
      blocked();
      return { action: "deny" };
    });
    function guard(event: Electron.Event<{ url: string }>) {
      if (!webUrl(event.url)) {
        event.preventDefault();
        blocked();
      }
    }
    page.on("will-navigate", guard);
    page.on("will-redirect", guard);
    page.on("before-input-event", (event, input) => {
      if (visible !== id || input.type !== "keyDown" || input.isComposing) return;
      if (
        resolveShortcut(input.code, input.control || input.meta, input.alt, input.shift) !==
        "bookmarks"
      )
        return;
      event.preventDefault();
      if (input.isAutoRepeat) return;
      host.focus();
      host.send("tuki:workspace:shortcut", "bookmarks", input.code, bindings.bookmarks);
    });
    page.on("did-start-navigation", (event) => {
      if (!event.isMainFrame) return;
      warning = undefined;
      report();
    });
    page.on("did-navigate", (_event, address) => {
      // Follow initial redirects, then keep unrelated links from replacing the saved icon.
      iconOrigin ??= URL.parse(address)?.origin;
      report();
    });
    page.on("did-navigate-in-page", report);
    page.on("did-stop-loading", report);
    page.on("did-fail-load", (_event, code, _message, _address, main) => {
      if (main && code !== -3) {
        warning = "Couldn’t load this site. Try reloading or open it in your browser.";
        report();
      }
    });
    page.on("render-process-gone", () => {
      warning = "This site stopped responding. Reload to try again.";
      report();
    });
    page.on("page-favicon-updated", (_event, urls) => {
      const source = urls[0];
      if (
        !source ||
        candidate === source ||
        !iconOrigin ||
        URL.parse(page.getURL())?.origin !== iconOrigin
      )
        return;
      candidate = source;
      void favicon(page, source)
        .then((result) => {
          if (candidate !== source || !result) return;
          icon = result;
          report();
        })
        .catch(() => {
          /* A site can deny cross-origin icon access. */
        });
    });
    win.contentView.addChildView(view);
    function home() {
      void page.loadURL(url).catch(() => {});
    }
    home();
    return { view, url, report, home };
  }

  handle("bookmarks:layout", (_event, key: unknown, address: unknown, value: unknown) => {
    const id = z.uuid().parse(key);
    const rect = slot.parse(value);
    if (!rect) return hide(id);
    const url = webUrl(z.string().parse(address));
    if (!url) throw new Error("Invalid bookmark");
    const scale = host.getZoomFactor();
    const size = win.getContentBounds();
    const x = Math.max(0, Math.round(rect.x * scale));
    const y = Math.max(0, Math.round(rect.y * scale));
    const width = Math.min(size.width - x, Math.round(rect.width * scale));
    const height = Math.min(size.height - y, Math.round(rect.height * scale));
    if (width < 1 || height < 1) return hide(id);
    if (visible && visible !== id) hide(visible);
    if (pages.has(id) && pages.get(id)?.url !== url) close(id);
    const tab = pages.get(id) ?? create(id, url);
    pages.delete(id);
    pages.set(id, tab);
    if (pages.size > 3) close(pages.keys().next().value!);
    tab.view.setBounds({ x, y, width, height });
    if (visible !== id) {
      visible = id;
      tab.view.setVisible(true);
      tab.view.webContents.setAudioMuted(false);
      tab.report();
    }
  });
  handle("bookmarks:action", async (_event, key: unknown, input: unknown) => {
    const id = z.uuid().parse(key);
    const command = commands.parse(input);
    if (command === "forget") {
      close(id);
      await partition(id).clearData();
      return;
    }
    const tab = pages.get(id);
    if (!tab || id !== visible) return;
    const page = tab.view.webContents;
    const history = page.navigationHistory;
    switch (command) {
      case "home":
        return tab.home();
      case "back":
        if (history.canGoBack()) history.goBack();
        return;
      case "forward":
        if (history.canGoForward()) history.goForward();
        return;
      case "reload":
        return page.reload();
      case "external": {
        const address = webUrl(page.getURL() || tab.url);
        if (!address) throw new Error("Cannot open this address externally.");
        return shell.openExternal(address);
      }
    }
  });
  host.on("render-process-gone", () => {
    if (visible) hide(visible);
  });
  host.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument && visible) hide(visible);
  });
  win.once("closed", () => {
    for (const id of pages.keys()) close(id);
  });
}
