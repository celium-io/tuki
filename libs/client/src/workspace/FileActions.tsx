import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  Copy,
  Download,
  Ellipsis,
  FolderOpen,
  Paperclip,
  SquareArrowOutUpRight,
} from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useHost } from "../host/host";
import { readParts } from "./parts";
import type { Platform } from "../platform/platform";

export const FileOrigin = createContext("");
type Target = {
  origin?: string;
  live?: () => boolean;
  root: string;
  path: string;
  line?: number;
  selectedLine?: () => number | undefined;
  folder?: boolean;
  deleted?: boolean;
  staged?: boolean;
};
type Editor = Awaited<ReturnType<NonNullable<Platform["localFiles"]>["editors"]>>[number];

export function withReference(input: string, path: string) {
  const draft = input.replace(/(^|\s)@$/, "$1");
  return draft + (draft && !/\s$/.test(draft) ? " " : "") + "@" + JSON.stringify(path) + " ";
}

export function FileItems({ root, path, line, folder, deleted, staged, origin, live }: Target) {
  const host = useHost();
  const native = host.platform.localFiles;
  const [editors, setEditors] = useState<Editor[]>([]);
  useEffect(() => {
    if (!native || deleted) return;
    void native
      .editors()
      .then((list) => {
        let preferred: string | null = null;
        try {
          preferred = localStorage.getItem("tuki.editor");
        } catch {
          /* Storage can be disabled. */
        }
        setEditors(list.sort((a, b) => Number(b === preferred) - Number(a === preferred)));
      })
      .catch((reason) => host.report(reason));
  }, [native, deleted, host]);
  const selected = origin || host.chats.getState().selected;
  const absolute = /^(?:[a-z]:[\\/]|\/)/i.test(path);
  const local = !host.id && !host.platform.phone;
  async function run(action: Editor | "reveal" | "copy" | "attach" | "download") {
    const api = host.platform.workspace;
    if (action === "copy" && (!local || deleted)) {
      await navigator.clipboard.writeText(path || root);
      return;
    }
    if (action === "download") {
      const first = await api.query(root, { type: "part", path, offset: 0 });
      if (first.type !== "part") throw Error("Cannot download this file.");
      const bytes = await readParts(host, root, first, host.lifetime.signal);
      const name = first.path.split("/").at(-1)!;
      if (host.platform.saveFile) return host.platform.saveFile(name, bytes);
      const file = new File([bytes], name, { type: "application/octet-stream" });
      if (host.platform.phone && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] });
        return;
      }
      const link = document.createElement("a");
      link.download = name;
      link.href = URL.createObjectURL(file);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      return;
    }
    if (action === "attach") {
      const result = await api.query(root, { type: "locate", path });
      const state = host.chats.getState();
      const thread = state.threads[selected];
      if (
        result.type !== "location" ||
        result.directory ||
        (origin ? !live?.() : state.selected !== selected) ||
        thread?.workspace !== root
      )
        throw Error("Reopen this file in the intended conversation.");
      await host.platform.remote.syncDraft(selected);
      if (origin ? !live?.() : host.chats.getState().selected !== selected)
        throw Error("Reopen the intended conversation.");
      await host.platform.remote.request({
        type: "thread",
        threadId: selected,
        handoffPosition: thread.handoffPosition,
        action: {
          type: "setDraft",
          draft: withReference(thread.draft, result.path),
          draftGeneration: thread.draftGeneration,
          reviewed: {
            draft: thread.draft,
            provider: thread.provider,
            files: thread.draftFiles ?? [],
            attachmentIds: thread.draftAttachmentIds ?? [],
          },
        },
      });
      return;
    }
    if (action === "copy") {
      const result = await api.query(root, { type: "locate", path });
      if (result.type === "location" && !host.lifetime.signal.aborted)
        await navigator.clipboard.writeText(result.absolute);
      return;
    }
    if (!native) return;
    await native.open({ root, action, path, line: folder ? undefined : line });
    if (action !== "reveal") {
      try {
        localStorage.setItem("tuki.editor", action);
      } catch {
        /* Preference is optional. */
      }
    }
  }
  const item = (action: Parameters<typeof run>[0], label: string, icon: ReactNode) => (
    <Menu.Item
      key={action}
      onSelect={() =>
        void run(action).catch((error) => {
          if (!(error instanceof DOMException && error.name === "AbortError")) host.report(error);
        })
      }
    >
      {icon}
      {label}
    </Menu.Item>
  );
  return (
    <>
      {staged && !deleted && <Menu.Label>Working copy</Menu.Label>}
      {native && !deleted && (
        <>
          {editors.map((editor) =>
            item(
              editor,
              "Open in " + editor + (line ? " at line " + line : ""),
              <SquareArrowOutUpRight />,
            ),
          )}
          {item("reveal", native.revealLabel, <FolderOpen />)}
        </>
      )}
      {(!absolute || local) && item("copy", "Copy path", <Copy />)}
      {!folder && !deleted && (
        <>
          {item("download", "Download", <Download />)}
          {item("attach", "Attach", <Paperclip />)}
        </>
      )}
    </>
  );
}

export function FileActions({ children, ...target }: Target & { children?: ReactNode }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const host = useHost();
  const origin = useContext(FileOrigin);
  const root = origin ? host.chats.getState().threads[origin]?.workspace : target.root;
  if (!host.platform.capabilities.browseProject || !root) return children;
  return (
    <span
      className="file-actions"
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setOpen(true);
      }}
    >
      {children}
      <Menu.Root open={open} onOpenChange={setOpen} modal={false}>
        <Menu.Trigger
          ref={trigger}
          className="ws-action"
          aria-label={"File actions for " + (target.path || target.root)}
        >
          <Ellipsis size={15} />
        </Menu.Trigger>
        {open && (
          <Menu.Portal>
            <Menu.Content className="popup" align="end" sideOffset={4}>
              <FileItems
                {...target}
                line={target.selectedLine?.() ?? target.line}
                root={root}
                origin={origin}
                live={() => !!trigger.current?.isConnected}
              />
            </Menu.Content>
          </Menu.Portal>
        )}
      </Menu.Root>
    </span>
  );
}
