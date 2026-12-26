import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  FileText,
  Folder,
  GitPullRequest,
  Globe,
  CircleDot,
  Search,
  X,
  EyeOff,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { ProjectResource, WorkspacePage } from "@tuki/protocol";
import { useChats } from "../chat/store";
import { IconButton } from "../app/IconButton";
import { canOpenWebLinks, openWebLink } from "../WebLink";
import "./resources.css";
import { useHost } from "../host/host";

const kinds = {
  pull: ["Pull requests", GitPullRequest],
  issue: ["Issues", CircleDot],
  documentation: ["Documentation", BookOpen],
  website: ["Websites", Globe],
  file: ["Files", FileText],
  folder: ["Folders", Folder],
} as const;
const sources = {
  thread: "Linked in a thread",
  created: "Created in Tuki",
  agent: "Saved by agent",
};

export function ProjectResources({
  projectId,
  title,
  close,
}: {
  projectId: string;
  title: string;
  close: () => void;
}) {
  const host = useHost();
  const revision = useChats((s) => s.resourceRevision);
  const offline = useChats((s) => s.disconnected);
  const folders = useChats((s) => s.projectFolders);
  const [reload, setReload] = useState(0);
  const [items, setItems] = useState<ProjectResource[]>();
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [confirm, setConfirm] = useState<ProjectResource>();
  const [page, setPage] = useState<WorkspacePage>();
  useEffect(() => {
    let current = true;
    if (offline) return;
    setError("");
    async function load() {
      const rows: ProjectResource[] = [];
      while (current) {
        const batch = await host.platform.remote.request<ProjectResource[]>({
          type: "projectResources",
          projectId,
          ...(rows.length ? { offset: rows.length } : {}),
        });
        if (!current) return;
        rows.push(...batch);
        if (batch.length < 100) {
          setItems(rows);
          return;
        }
      }
    }
    void load().catch((e: unknown) => {
      if (current) setError(String(e));
    });
    return () => {
      current = false;
    };
  }, [projectId, revision, offline, reload]);
  async function act(item: ProjectResource, dismiss = false) {
    setPending(true);
    setError("");
    try {
      if (dismiss) {
        await host.platform.remote.request({
          type: "dismissResource",
          projectId,
          revision: item.revision,
        });
        setItems((rows) => rows?.filter((r) => r.revision !== item.revision));
        setConfirm(undefined);
      } else if (item.root) {
        if (!folders?.some((f) => f.id === projectId && f.root === item.root))
          throw new Error("This folder is no longer linked to the project.");
        setPage(
          await host.platform.workspace.query(item.root, {
            type: item.category === "file" ? "document" : "files",
            path: item.target,
          }),
        );
      } else {
        openWebLink(host, item.target);
        close();
      }
    } catch (e) {
      setConfirm(undefined);
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  const matches = items?.filter((r) =>
    [r.title, r.description, r.target, kinds[r.category][0]].some((s) =>
      s.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  );
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog resources">
          <div className="row">
            {page && (
              <IconButton
                title="Back to resources"
                icon={ArrowLeft}
                run={() => setPage(undefined)}
              />
            )}
            <Dialog.Title>Linked resources</Dialog.Title>
            <div className="spacer" />
            <Dialog.Close className="icon" aria-label="Close">
              <X />
            </Dialog.Close>
          </div>
          <Dialog.Description>{title}</Dialog.Description>
          {offline ? (
            <p role="status">Reconnecting…</p>
          ) : (
            error && (
              <div role="alert">
                {error}{" "}
                <button className="soft-btn" onClick={() => setReload((n) => n + 1)}>
                  Refresh
                </button>
              </div>
            )
          )}
          {confirm ? (
            <div>
              <h3>Dismiss “{confirm.title}”?</h3>
              <p>
                This hides the reference across the project. The original and thread links stay in
                place.
              </p>
              <div className="row">
                <button
                  className="soft-btn"
                  disabled={pending}
                  onClick={() => setConfirm(undefined)}
                >
                  Cancel
                </button>
                <button
                  className="primary-btn"
                  disabled={pending || offline}
                  onClick={() => void act(confirm, true)}
                >
                  Dismiss
                </button>
              </div>
            </div>
          ) : page?.type === "document" ? (
            <>
              <h3>{page.path}</h3>
              <pre>{page.text}</pre>
            </>
          ) : page?.type === "files" ? (
            <>
              <h3>{page.path}</h3>
              <div className="resource-list">
                {page.entries.length === 0 && <p>Empty folder</p>}
                {page.entries.map((e) => (
                  <div className="row" key={e.name}>
                    {e.directory ? <Folder /> : <FileText />}
                    {e.name}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <label className="row resource-search">
                <Search />
                <input
                  type="search"
                  aria-label="Search resources"
                  placeholder="Search resources"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <div className="resource-list">
                {!items && !error && !offline && <p role="status">Loading resources…</p>}
                {matches?.length === 0 && (
                  <p>
                    {items?.length
                      ? "No matching resources."
                      : "Issues and pull requests appear here automatically. Agents can save useful links, files and folders."}
                  </p>
                )}
                {Object.entries(kinds).map(([kind, [label, Icon]]) => {
                  const rows = matches?.filter((r) => r.category === kind);
                  if (!rows?.length) return null;
                  return (
                    <section key={kind}>
                      <h3>
                        {label} <span>{rows.length}</span>
                      </h3>
                      {rows.map((r) => (
                        <div className="row resource" key={r.revision}>
                          <button
                            className="resource-open"
                            disabled={pending || offline || (!r.root && !canOpenWebLinks())}
                            onClick={() => void act(r)}
                          >
                            <Icon />
                            <span>
                              <strong dir="auto">{r.title}</strong>
                              {r.description && <span dir="auto">{r.description}</span>}
                              <bdi dir="ltr">{r.root ? r.root + "/" + r.target : r.target}</bdi>
                              <small>
                                {sources[r.source]}
                                {r.status && " · " + r.status}
                              </small>
                            </span>
                            {!r.root && <ArrowUpRight />}
                          </button>
                          <button
                            className="icon"
                            disabled={pending || offline}
                            aria-label={"Dismiss " + r.title}
                            title="Dismiss from project"
                            onClick={() => setConfirm(r)}
                          >
                            <EyeOff />
                          </button>
                        </div>
                      ))}
                    </section>
                  );
                })}
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
