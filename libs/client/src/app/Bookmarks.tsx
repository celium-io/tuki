import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ExternalLink,
  Globe,
  House,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCw,
  Trash2,
  X,
} from "lucide-react";
import * as Dialog from "../Dialog";
import { addressUrl } from "../platform/browser";
import type { Bookmark, BookmarkHost, BookmarkPageState } from "../platform/bookmarks";
import { Modal } from "./Modal";
import { IconButton } from "./IconButton";
import type { useBookmarks } from "./useBookmarks";
import "./bookmarks.css";

type Model = ReturnType<typeof useBookmarks>;

export function BookmarkPicker({ model }: { model: Model }) {
  const { items, launch } = model.menu!;
  const [edit, setEdit] = useState<Bookmark>();
  const [remove, setRemove] = useState<Bookmark>();
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(false);
  function move(index: number, step: number) {
    const next = items.slice();
    const [item] = next.splice(index, 1);
    if (!item) return;
    next.splice(index + step, 0, item);
    model.save(next);
  }
  function close() {
    if (busy) return;
    if (remove) setRemove(undefined);
    else if (edit) setEdit(undefined);
    else model.close();
  }
  return (
    <Modal className="bookmarks" onDismiss={close}>
      <div className="row">
        <Dialog.Title>
          {remove
            ? "Remove bookmark?"
            : edit
              ? edit.id
                ? "Edit bookmark"
                : "Add bookmark"
              : "Bookmarks"}
        </Dialog.Title>
        <span className="spacer" />
        <IconButton title="Close bookmarks" icon={X} run={close} />
      </div>
      <Dialog.Description>
        {remove
          ? "This clears the saved session and site data for " + remove.name + " on this computer."
          : "Private to this desktop. Each bookmark has its own sign-in."}
      </Dialog.Description>
      {model.error && <p role="alert">{model.error}</p>}
      {remove ? (
        <div className="row">
          <button className="soft-btn" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button
            className="primary-btn"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await model.forget(remove);
              setBusy(false);
              setRemove(undefined);
            }}
          >
            Remove bookmark
          </button>
        </div>
      ) : edit ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const url = addressUrl(edit.url);
            if (!url) {
              setInvalid(true);
              return;
            }
            const saved = {
              ...edit,
              id: edit.id || crypto.randomUUID(),
              url,
              name: edit.name.trim() || new URL(url).hostname,
            };
            if (items.find((row) => row.id === saved.id)?.url !== url) delete saved.icon;
            if (
              model.save(
                edit.id
                  ? items.map((row) => (row.id === edit.id ? saved : row))
                  : [...items, saved],
              )
            ) {
              setEdit(undefined);
              if (!edit.id) launch(saved.id);
            }
          }}
        >
          <label>
            Website address
            <input
              autoFocus
              required
              maxLength={16384}
              placeholder="https://example.com"
              value={edit.url}
              onChange={(event) => {
                setEdit({ ...edit, url: event.target.value });
                setInvalid(false);
              }}
            />
          </label>
          {invalid && <p role="alert">Enter a web address without a username or password.</p>}
          <label>
            Name
            <input
              maxLength={80}
              placeholder="Use the website name"
              value={edit.name}
              onChange={(event) => setEdit({ ...edit, name: event.target.value })}
            />
          </label>
          <label className="row">
            <input
              type="checkbox"
              checked={edit.pinned}
              onChange={(event) => setEdit({ ...edit, pinned: event.target.checked })}
            />
            Pin to sidebar
          </label>
          <div className="row">
            <button type="button" className="text-action" onClick={close}>
              Cancel
            </button>
            <button className="primary-btn" type="submit">
              {edit.id ? "Save changes" : "Save and open"}
            </button>
          </div>
        </form>
      ) : (
        <>
          {items.length === 0 && (
            <p>Save a dashboard or web app here to open it in place of chat.</p>
          )}
          <div className="bookmark-list">
            {items.map((item, index) => (
              <div key={item.id} className="row">
                <button
                  className="bookmark-link"
                  onClick={() => launch(item.id)}
                  aria-label={"Open " + item.name}
                  title={item.url}
                >
                  {item.icon ? <img alt="" src={item.icon} /> : <Globe />}
                  <span>
                    <strong dir="auto">{item.name}</strong>
                    <small>{new URL(item.url).host}</small>
                  </span>
                </button>
                <IconButton
                  title={(item.pinned ? "Unpin " : "Pin ") + item.name}
                  icon={item.pinned ? PinOff : Pin}
                  active={item.pinned}
                  run={() =>
                    model.save(
                      items.map((row) =>
                        row.id === item.id ? { ...item, pinned: !item.pinned } : row,
                      ),
                    )
                  }
                />
                <button
                  className="icon"
                  aria-label={"Move " + item.name + " up"}
                  title="Move up"
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp />
                </button>
                <button
                  className="icon"
                  aria-label={"Move " + item.name + " down"}
                  title="Move down"
                  disabled={index === items.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown />
                </button>
                <IconButton
                  title={"Edit " + item.name}
                  icon={Pencil}
                  run={() => {
                    setInvalid(false);
                    setEdit(item);
                  }}
                />
                <IconButton
                  title={"Remove " + item.name}
                  icon={Trash2}
                  run={() => setRemove(item)}
                />
              </div>
            ))}
          </div>
          <button
            className="soft-btn bookmark-add"
            onClick={() => {
              setInvalid(false);
              setEdit({ id: "", name: "", url: "", pinned: false });
            }}
          >
            <Plus />
            Add bookmark
          </button>
        </>
      )}
    </Modal>
  );
}

export function BookmarkPage({
  item,
  host,
  cacheIcon,
}: {
  item: Bookmark;
  host: BookmarkHost;
  cacheIcon: Model["cacheIcon"];
}) {
  const { id, url } = item;
  const slot = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<BookmarkPageState>();
  const [error, setError] = useState("");
  const receive = useEffectEvent((next: BookmarkPageState) => {
    if (next.id !== id) return;
    setPage(next);
    if (next.icon) cacheIcon(id, next.icon);
  });
  useLayoutEffect(() => {
    const stop = host.watch((state) => receive(state));
    const node = slot.current!;
    function measure() {
      const { x, y, width, height } = node.getBoundingClientRect();
      void host
        .layout(id, url, width && height ? { x, y, width, height } : null)
        .catch(() => setError("Couldn’t open this bookmark."));
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      stop();
      observer.disconnect();
      window.removeEventListener("resize", measure);
      void host.layout(id, url, null).catch(() => {});
    };
  }, [id, url, host]);
  function act(command: Parameters<BookmarkHost["action"]>[1]) {
    setError("");
    void host
      .action(id, command)
      .catch(() => setError("Couldn’t complete that action. Try again."));
  }
  return (
    <>
      <div className="bookmark-tools row" role="group" aria-label="Bookmark controls">
        <button
          className="icon"
          title="Back"
          aria-label="Back"
          disabled={!page?.back}
          onClick={() => act("back")}
        >
          <ArrowLeft />
        </button>
        <button
          className="icon"
          title="Forward"
          aria-label="Forward"
          disabled={!page?.forward}
          onClick={() => act("forward")}
        >
          <ArrowRight />
        </button>
        <IconButton icon={RotateCw} title="Reload site" run={() => act("reload")} />
        <IconButton icon={House} title="Go to saved address" run={() => act("home")} />
        <span dir="ltr" title={page?.origin}>
          {page?.origin ?? new URL(url).origin}
        </span>
        {page?.loading && <span role="status">Loading…</span>}
        <IconButton
          icon={ExternalLink}
          title="Open in external browser"
          run={() => act("external")}
        />
      </div>
      {(error || page?.warning) && (
        <div role="alert" className="error-strip">
          {error || page?.warning}
        </div>
      )}
      <div className="bookmark-slot" ref={slot} />
    </>
  );
}
