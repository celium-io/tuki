import { Menu, session, shell, type BrowserWindow, type WebContentsView } from "electron";
import { z } from "zod";
import { webUrl } from "@tuki/client/shared/browser";
import type { BookmarkPageState } from "@tuki/client/shared/bookmarks";
import { mainFrameHandler } from "./main-frame";
import {
  hideOnHostExit,
  nativePage,
  pageBounds,
  pageSlot,
  restrictSession,
  type PageShortcuts,
} from "./native-page";

const commands = z.enum(["menu", "select", "close", "forget"]);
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

interface Tab {
  view: WebContentsView;
  warning?: string;
}

export function installBookmarks(win: BrowserWindow, shortcuts: PageShortcuts) {
  const host = win.webContents;
  const handle = mainFrameHandler(host);
  const sites = new Map<string, ReturnType<typeof create>>();
  let visible: string | undefined;

  function hide(id: string) {
    if (visible !== id) return;
    visible = undefined;
    sites.get(id)?.hide();
  }

  function dispose(id: string) {
    hide(id);
    sites.get(id)?.dispose();
    sites.delete(id);
  }

  function create(id: string, url: string) {
    const profile = partition(id);
    const tabs = new Map<number, Tab>();
    let selected: number;
    let bounds: Electron.Rectangle | undefined;
    let icon: string | undefined;
    const release = restrictSession(profile, (source) => {
      const tab = tabs.get(source.id);
      if (tab) blocked(tab);
    });

    function report() {
      const active = tabs.get(selected);
      if (!bounds || !active || host.isDestroyed()) return;
      const page = active.view.webContents;
      host.send("bookmarks:state", {
        id,
        icon,
        selected,
        warning: active.warning,
        origin: URL.parse(page.getURL() || url)?.origin ?? "Unknown site",
        loading: page.isLoadingMainFrame(),
        tabs: Array.from(tabs, ([key, tab]) => ({
          key,
          title:
            tab.view.webContents.getTitle() ||
            URL.parse(tab.view.webContents.getURL())?.host ||
            "Loading…",
        })),
      } satisfies BookmarkPageState);
    }
    function blocked(tab: Tab) {
      tab.warning = "This action is blocked in Bookmarks. Try opening the site in your browser.";
      report();
    }

    function select(key: number) {
      if (!tabs.has(key)) return;
      selected = key;
      for (const [current, { view }] of tabs) {
        const show = current === key && !!bounds;
        if (show) view.setBounds(bounds!);
        view.setVisible(show);
        view.webContents.setAudioMuted(!show);
      }
      report();
    }
    function close(key: number) {
      const tab = tabs.get(key);
      if (!tab) return;
      const keys = [...tabs.keys()];
      tabs.delete(key);
      if (!win.isDestroyed()) win.contentView.removeChildView(tab.view);
      const page = tab.view.webContents;
      if (page && !page.isDestroyed()) page.close();
      if (!tabs.size) {
        // A child window can close itself after its opener was closed.
        if (bounds) select(add().id);
      } else if (key === selected) {
        const index = keys.indexOf(key);
        select(keys[index + 1] ?? keys[index - 1]!);
      } else report();
    }

    function add(child?: Electron.WebContents): Electron.WebContents {
      const view = nativePage(win, {
        session: profile,
        child,
        canOpen: () => !!bounds && selected === key && tabs.size < 8,
        blocked: () => blocked(tab),
        open(contents, _url, background) {
          const guest = add(contents);
          select(background ? selected : guest.id);
          return guest;
        },
      });
      const page = view.webContents;
      const key = page.id;
      const tab: Tab = { view };
      tabs.set(key, tab);
      page.once("destroyed", () => close(key));
      function guard(event: Electron.Event<{ url: string }>) {
        if (!webUrl(event.url)) {
          event.preventDefault();
          blocked(tab);
        }
      }
      page.on("will-navigate", guard);
      page.on("will-redirect", guard);
      page.on("before-input-event", (event, input) => {
        if (!bounds || key !== selected) return;
        const match = shortcuts(input);
        if (!match) return;
        const { action, workspace } = match;
        if (workspace === "bookmarks") {
          event.preventDefault();
          if (!input.isAutoRepeat) match.forward();
          return;
        }
        if (
          action !== "back" &&
          action !== "forward" &&
          action !== "reload" &&
          !(tabs.size > 1 && (action === "close" || action === "next" || action === "previous"))
        )
          return;
        event.preventDefault();
        if (input.isAutoRepeat) return;
        if (action === "close") return close(key);
        if (action === "next" || action === "previous") {
          const keys = [...tabs.keys()];
          return select(
            keys[(keys.indexOf(key) + (action === "next" ? 1 : -1) + keys.length) % keys.length]!,
          );
        }
        navigate(page, action);
      });
      page.on("did-start-navigation", (event) => {
        if (!event.isMainFrame) return;
        tab.warning = undefined;
        report();
      });
      page.on("page-title-updated", report);
      page.on("did-navigate-in-page", report);
      page.on("did-stop-loading", report);
      page.on("did-fail-load", (_event, code, _message, _address, main) => {
        if (main && code !== -3) {
          tab.warning = "Couldn’t load this site. Try reloading or open it in your browser.";
          report();
        }
      });
      page.on("render-process-gone", () => {
        tab.warning = "This site stopped responding. Reload to try again.";
        report();
      });
      if (!child) {
        let candidate: string | undefined;
        let iconOrigin: string | undefined;
        // Follow the initial redirect. Other tabs and later links cannot replace the pin.
        page.on("did-navigate", (_event, address) => {
          iconOrigin ??= URL.parse(address)?.origin;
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
              if (!tabs.has(key)) return;
              icon = result;
              report();
            })
            .catch(() => {
              /* A site can deny cross-origin icon access. */
            });
        });

        void page.loadURL(url).catch(() => {});
      }
      page.on("did-navigate", report);
      return page;
    }

    function navigate(page: Electron.WebContents, action: "back" | "forward" | "reload") {
      const history = page.navigationHistory;
      if (action === "back" && history.canGoBack()) history.goBack();
      if (action === "forward" && history.canGoForward()) history.goForward();
      if (action === "reload") page.reload();
    }
    function menu() {
      const tab = tabs.get(selected);
      if (!tab) return;
      const page = tab.view.webContents;
      const address = page.getURL() || url;
      const run = (fn: () => void) => () => {
        if (bounds && tabs.get(selected) === tab && page.getURL() === address) fn();
      };
      Menu.buildFromTemplate([
        { label: URL.parse(address)?.origin ?? "Unknown site", enabled: false },
        { type: "separator" },
        {
          label: "Back",
          enabled: page.navigationHistory.canGoBack(),
          click: run(() => navigate(page, "back")),
        },
        {
          label: "Forward",
          enabled: page.navigationHistory.canGoForward(),
          click: run(() => navigate(page, "forward")),
        },
        { label: "Reload site", click: run(() => navigate(page, "reload")) },
        {
          label: "Go to saved address",
          click: run(() => {
            void page.loadURL(url).catch(() => {});
          }),
        },
        { type: "separator" },
        {
          label: "Open in external browser",
          enabled: !!webUrl(address),
          click: run(() => {
            void shell.openExternal(address).catch(() => {
              tab.warning = "Couldn’t open this site in your browser.";
              report();
            });
          }),
        },
      ]).popup({ window: win });
    }
    return {
      url,
      menu,
      select,
      close(key: number) {
        if (tabs.size > 1) close(key);
      },
      show(rect: Electron.Rectangle) {
        const opening = !bounds;
        bounds = rect;
        if (opening) select(tabs.size ? selected : add().id);
        else tabs.get(selected)?.view.setBounds(rect);
      },
      hide() {
        bounds = undefined;
        select(selected);
      },
      dispose() {
        release();
        for (const key of tabs.keys()) close(key);
      },
    };
  }

  handle("bookmarks:layout", (_event, key: unknown, address: unknown, value: unknown) => {
    const id = z.uuid().parse(key);
    const slot = pageSlot.nullable().parse(value);
    const rect = slot && pageBounds(win, slot);
    if (!rect) return hide(id);
    const url = webUrl(z.string().parse(address));
    if (!url) throw new Error("Invalid bookmark");
    if (visible && visible !== id) hide(visible);
    if (sites.has(id) && sites.get(id)?.url !== url) dispose(id);
    const site = sites.get(id) ?? create(id, url);
    sites.delete(id);
    sites.set(id, site);
    if (sites.size > 3) dispose(sites.keys().next().value!);
    visible = id;
    site.show(rect);
  });
  handle("bookmarks:action", async (_event, key: unknown, input: unknown, target: unknown) => {
    const id = z.uuid().parse(key);
    const command = commands.parse(input);
    if (command === "forget") {
      dispose(id);
      await partition(id).clearData();
      return;
    }
    const site = sites.get(id);
    if (!site || id !== visible) return;
    if (command === "menu") return site.menu();
    site[command](z.number().int().parse(target));
  });
  hideOnHostExit(host, () => {
    if (visible) hide(visible);
  });
  win.once("closed", () => {
    for (const id of sites.keys()) dispose(id);
  });
}
