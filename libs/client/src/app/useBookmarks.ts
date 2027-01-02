import { useCallback, useMemo, useRef, useState } from "react";
import { webUrl } from "../platform/browser";
import type { Bookmark, BookmarkHost } from "../platform/bookmarks";

const key = "tuki.bookmarks";
function readBookmarks(): Bookmark[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(data))
      return data.filter(
        (item) =>
          item &&
          typeof item.id === "string" &&
          /^[a-f0-9-]{36}$/.test(item.id) &&
          typeof item.url === "string" &&
          webUrl(item.url) &&
          typeof item.name === "string" &&
          typeof item.pinned === "boolean" &&
          (item.icon === undefined ||
            (typeof item.icon === "string" && item.icon.startsWith("data:image/png;base64,"))),
      );
  } catch {
    /* Keep chat available even if local storage is disabled. */
  }
  return [];
}

export function useBookmarks(
  host: BookmarkHost | undefined,
  showing: boolean,
  navigate: (to: "bookmarks") => void,
  showChat: () => void,
) {
  const [items, setItems] = useState(() => (host ? readBookmarks() : []));
  const latest = useRef(items);
  const [last, setLast] = useState<string>();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const active = items.find((item) => item.id === last);
  const launch = useCallback(
    (id: string) => {
      setOpen(false);
      setLast(id);
      navigate("bookmarks");
    },
    [navigate],
  );
  const menu = useMemo(
    () =>
      host && {
        items,
        launch,
        active: showing ? last : undefined,
        show: () => setOpen(true),
      },
    [host, items, launch, showing, last],
  );

  function save(next: Bookmark[]) {
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      setError("Couldn’t save bookmarks. Check the available space on this device.");
      return false;
    }
    latest.current = next;
    setItems(next);
    setError("");
    return true;
  }
  function cacheIcon(id: string, icon: string) {
    const list = latest.current;
    const current = list.find((item) => item.id === id);
    if (current && current.icon !== icon)
      save(list.map((item) => (item.id === id ? { ...item, icon } : item)));
  }
  async function forget(item: Bookmark) {
    try {
      await host!.action(item.id, "forget");
      if (save(latest.current.filter((row) => row.id !== item.id)) && last === item.id) {
        setLast(undefined);
        if (showing) showChat();
      }
    } catch {
      setError("Couldn’t clear this site’s data. Try removing it again.");
    }
  }
  function toggle() {
    if (showing) showChat();
    else if (active) launch(active.id);
    else setOpen(true);
  }
  return {
    menu,
    active,
    open,
    close: () => setOpen(false),
    error,
    save,
    cacheIcon,
    forget,
    toggle,
  };
}
export type BookmarkMenu = NonNullable<ReturnType<typeof useBookmarks>["menu"]>;
