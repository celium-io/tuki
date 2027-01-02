import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { Virtualizer } from "@tanstack/react-virtual";
import { useChatActions, useChats, type Conversation } from "../chat/store";
import { useHost } from "../host/host";
import type { Entry } from "../model/model";
import { subscribeVisibility } from "../preferences/ConversationVisibility";

// Two phone pages cover a prepend and new arrivals during the outage.
const automaticLimit = 200;

interface Place {
  entry: Entry;
  index: number;
  offset: number;
  mode: "page" | "offer" | "retry" | "filter";
}

// The page button is inside the virtual row. A fresh window can add or
// remove it above the very same message.
function messageTop(row: Element | undefined) {
  return row?.querySelector<HTMLElement>(".earlier + *")?.offsetTop ?? 0;
}

export function useReadingPosition(
  id: string,
  { entries, historyStart = 0 }: Conversation,
  list: Virtualizer<HTMLDivElement, Element>,
  indices: number[] | undefined,
  pinned: RefObject<boolean>,
  visible: boolean,
  loading: boolean | undefined,
  searching: boolean,
) {
  const host = useHost();
  const { loadHistory, withHistory } = useChatActions();
  const offline = useChats((s) => s.disconnected);
  const [place, setPlace] = useState<Place>();
  const cancel = useCallback(() => setPlace(undefined), []);
  const header = useRef(0);
  const measureEarlier = useCallback((button: HTMLButtonElement | null) => {
    if (button?.parentElement && button.offsetHeight)
      header.current = messageTop(button.parentElement);
  }, []);

  const currentPlace = useEffectEvent((): Place | undefined => {
    if (visible ? list.isAtEnd() : pinned.current) return;
    const top = list.scrollOffset ?? 0;
    const row = list.getVirtualItemForOffset(top);
    if (!row) return;
    const local = indices?.[row.index] ?? row.index;
    const entry = entries[local];
    if (!entry) return;
    const index = historyStart + local;
    const inset =
      !visible && !row.index && historyStart
        ? header.current
        : messageTop(list.elementsCache.get(row.key));
    const offset = top - row.start - inset;
    return { entry, index, offset, mode: "filter" };
  });
  // Find can change the visible rows, as can a shortcut while a hit is open.
  // A pixel offset alone then points at an unrelated message.
  useLayoutEffect(() => {
    if (!searching) return;
    const saved = currentPlace();
    return () => {
      if (saved) setPlace((pending) => pending ?? saved);
      else list.scrollToEnd();
    };
  }, [searching, list]);
  const rememberFilter = useEffectEvent(() => {
    if (!searching && !place) setPlace(currentPlace());
  });
  useLayoutEffect(() => subscribeVisibility(() => rememberFilter()), []);
  // Read the old layout just before React replaces the phone's window with
  // the new snapshot. A reader may have scrolled while the socket was down.
  const remember = useEffectEvent((start: number) => {
    const saved = place ?? currentPlace();
    if (!saved) return;
    if (start - saved.index > automaticLimit) setPlace({ ...saved, mode: "offer" });
    else if (saved.mode === "filter") setPlace({ ...saved, mode: "page" });
  });
  useLayoutEffect(() => {
    if (!host.platform.phone) return;
    return host.chats.subscribe((next, previous) => {
      if (previous.disconnected && !next.disconnected && next.selected === id)
        remember(next.chats[id]?.historyStart ?? 0);
    });
  }, [host, id]);

  const failed = useCallback((request: Place) => {
    setPlace((saved) => (saved === request ? { ...request, mode: "retry" } : saved));
  }, []);
  const offer = place?.mode === "offer" || place?.mode === "retry";
  useEffect(() => {
    if (!place || offline || place.mode !== "page" || place.index >= historyStart) return;
    // Advance only when the host publishes the preceding page. The command
    // reply can arrive before that view.
    let current = true;
    void loadHistory(id, historyStart).catch(() => {
      if (current) failed(place);
    });
    return () => {
      current = false;
    };
  }, [place, offline, historyStart, id, loadHistory, failed]);

  useLayoutEffect(() => {
    if (
      !place ||
      (offline && place.mode !== "filter") ||
      !visible ||
      offer ||
      place.index < historyStart
    )
      return;
    const index = place.index - historyStart;
    let row = indices?.indexOf(index) ?? index;
    const filter = place.mode === "filter";
    if (row < 0 && indices) {
      const next = indices.findIndex((value) => value > index);
      row =
        next > 0 &&
        (next === indices.length - 1 || index - indices[next - 1]! <= indices[next]! - index)
          ? next - 1
          : next;
    }
    // A rewind may reuse both the array index and the stored position.
    if (
      row < 0 ||
      (filter
        ? entries[index]?.position !== place.entry.position
        : JSON.stringify(entries[index]) !== JSON.stringify(place.entry))
    ) {
      cancel();
      pinned.current = true;
      list.scrollToEnd();
      host.report(
        new Error(
          "The conversation changed. Couldn’t restore your place. Showing the latest messages.",
        ),
      );
      return;
    }
    pinned.current = false;
    // Settle the new row measurements before applying the in-message offset.
    let current = true;
    list.scrollToIndex(row, {
      align: "start",
      onSettled: (reached) => {
        if (!current) return;
        cancel();
        if (!reached) return;
        const start = list.getOffsetForIndex(row, "start")?.[0];
        if (start !== undefined)
          list.scrollToOffset(
            start +
              messageTop(list.elementsCache.get(historyStart + (indices?.[row] ?? row))) +
              ((indices?.[row] ?? row) === index ? place.offset : 0),
          );
      },
    });
    return () => {
      current = false;
    };
  }, [place, offline, visible, offer, historyStart, entries, indices, list, pinned, cancel, host]);

  return {
    cancel,
    measureEarlier,
    recovery: place && place.mode !== "filter" && !offline && (
      <div role="status" className="reading-position">
        {place.mode === "retry" && <span role="alert">Couldn’t load earlier messages.</span>}
        {offer && !loading ? (
          <button
            className="soft-btn"
            onClick={() =>
              withHistory(id, () => {
                setPlace((saved) => (saved === place ? { ...place, mode: "page" } : saved));
              })
            }
          >
            Load history and return to my place
          </button>
        ) : (
          "Restoring your place…"
        )}
      </div>
    ),
  };
}
