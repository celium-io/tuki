import { ChevronDown } from "lucide-react";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { DisclosureBody } from "./DisclosureBody";

export function SideChatGroup({
  title,
  count,
  current,
  parent,
  children,
}: {
  title: string;
  count: number;
  current?: string;
  parent: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  useLayoutEffect(() => {
    if (current) setOpen(true);
  }, [current]);
  return (
    <div className="side-chat-group">
      <div className="side-chat-parent">
        <button
          className="icon side-chat-toggle"
          aria-label={`Side chats for ${title} (${count})`}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <ChevronDown />
          {!open && <small>{count}</small>}
        </button>
        {parent}
      </div>
      <DisclosureBody open={open}>
        <div role="group" aria-label={`Side chats for ${title}`} className="side-chat-children">
          {children}
        </div>
      </DisclosureBody>
    </div>
  );
}
