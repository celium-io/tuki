import { useEffect, useState } from "react";
import { Command } from "cmdk";
import { FileText, MessageSquare, Search, X } from "lucide-react";
import type { WorkspacePage } from "./platform/workspace";
import type { Thread } from "./chat/history";
import { IconButton } from "./app/IconButton";
import { usePathSearch } from "./workspace/usePathSearch";
import { useHost } from "./host/host";

interface Props {
  workspace: string;
  action: "open" | "attach";
  choose: (path: string) => void;
  sideChats?: Thread[];
  sideLabel?: (id: string) => string;
  referenceChat?: (thread: Thread) => void;
  close: () => void;
}

export function FilePicker({
  workspace,
  action,
  choose,
  close,
  sideChats,
  sideLabel,
  referenceChat,
}: Props) {
  const host = useHost();
  const [result, setResult] = useState<Extract<WorkspacePage, { type: "paths" }>>();
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState("");
  useEffect(() => {
    let active = true;
    void host.platform.workspace
      .query(workspace, { type: "paths" })
      .then((page) => {
        if (active && page.type === "paths") setResult(page);
      })
      .catch((reason) => {
        if (active) setError(String(reason));
      });
    return () => {
      active = false;
    };
  }, [workspace]);

  const needle = query.trim().replaceAll("\\", "/").toLowerCase();
  const found = usePathSearch(workspace, result, needle);
  const paths = found?.paths.filter((path) => path.toLowerCase().includes(needle)) ?? [];
  const title = (t: Thread) => sideLabel?.(t.id) ?? t.title;
  const chats = sideChats?.filter(
    (t) => title(t).toLowerCase().includes(needle) && t.answerRevision,
  );
  const label = action === "open" ? "Open file" : "Reference a project file";
  return (
    <Command.Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      label={label}
      overlayClassName="shade"
      contentClassName="dialog palette"
      shouldFilter={false}
    >
      <div className="row">
        <Search />
        <Command.Input
          dir="auto"
          autoFocus
          value={query}
          onValueChange={setQuery}
          placeholder={label + "…"}
        />
        <IconButton title="Close" icon={X} run={close} />
      </div>
      <Command.Empty>
        <span role={error ? "alert" : "status"}>
          {error ?? (result ? "No matching files" : "Reading project…")}
        </span>
      </Command.Empty>
      <Command.List>
        {!!chats?.length && referenceChat && (
          <Command.Group heading="Add the last answer from a side chat">
            {chats.map((t) => (
              <Command.Item
                key={t.id}
                disabled={t.busy}
                value={t.id}
                onSelect={() => referenceChat(t)}
              >
                <MessageSquare />
                <span dir="auto" title={title(t)}>
                  {title(t)}
                </span>
              </Command.Item>
            ))}
          </Command.Group>
        )}
        <Command.Group
          heading={found?.truncated ? "Partial list · Use Files to browse all folders" : label}
        >
          {paths.slice(0, 80).map((path) => (
            <Command.Item key={path} value={path} onSelect={() => choose(path)}>
              <FileText />
              <span title={path}>{path}</span>
            </Command.Item>
          ))}
        </Command.Group>
      </Command.List>
    </Command.Dialog>
  );
}
