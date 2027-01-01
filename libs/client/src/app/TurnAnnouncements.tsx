import { useEffect, useRef, useState } from "react";
import { useHost } from "../host/host";
import { announcementText, statusText } from "../model/announcements";
import type { Conversation, TurnAnnouncement } from "../model/state";
import type { Thread } from "../model/model";
import { preferenceChange, readOption, titleKey } from "../preferences/notificationOptions";

export function TurnAnnouncements({
  thread,
  chat,
  secondary,
}: {
  thread: Thread;
  chat: Conversation;
  secondary: boolean;
}) {
  const host = useHost();
  const region = useRef<HTMLDivElement>(null);
  const [titles, setTitles] = useState(() => readOption(titleKey) === "true");
  const [spoken, setSpoken] = useState<{ text: string; number: number }>();
  const [outcome, setOutcome] = useState("");
  const status = statusText(chat);
  useEffect(() => {
    const change = () => setTitles(readOption(titleKey) === "true");
    window.addEventListener(preferenceChange, change);
    window.addEventListener("storage", change);
    return () => {
      window.removeEventListener(preferenceChange, change);
      window.removeEventListener("storage", change);
    };
  }, []);
  useEffect(() => {
    if (status) setOutcome("");
  }, [status]);
  useEffect(() => {
    let frame = 0;
    const pending: TurnAnnouncement[] = [];
    const stop = host.chats.subscribe((state, old) => {
      const update = state.announcements?.[thread.id];
      if (!update || update === old.announcements?.[thread.id]) return;
      if (update.outcome) setOutcome(update.outcome === "failure" ? "Failed" : "Done");
      const activeChat = document.activeElement?.closest("main.chat");
      if (
        !document.hasFocus() ||
        document.hidden ||
        (activeChat && !activeChat.contains(region.current))
      )
        return;
      pending.push(update);
      // Several socket patches can share a React commit. Announce them together.
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          const text = announcementText(pending.splice(0));
          if (document.hasFocus() && !document.hidden)
            setSpoken((last) => ({ text, number: (last?.number ?? 0) + 1 }));
        });
    });
    return () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }, [host, thread.id]);
  const title = [
    thread.title,
    status || outcome || (thread.agentFailure ? "Failed" : "Idle"),
    "Tuki",
  ]
    .filter(Boolean)
    .join(" · ");
  useEffect(() => {
    if (!titles || secondary) return;
    const original = document.title;
    document.title = title;
    return () => {
      document.title = original;
    };
  }, [titles, title, secondary]);
  return (
    <div ref={region} className="turn-announcements" aria-live="polite" aria-atomic="true">
      {spoken && <span key={spoken.number}>{spoken.text}</span>}
    </div>
  );
}
