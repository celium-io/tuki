import { memo } from "react";
import { useStore } from "zustand";
import { useHost, type Host } from "./host";
import { useSwitcher } from "./HostSwitcher";
import { ChevronDown, Folder, Monitor } from "lucide-react";
import type { HostStatus, HostThread } from "@tuki/protocol";
import { useChats } from "../chat/store";
import type { LinkedHost } from "../model/linkedHosts";
import "./linkedProjects.css";

export const hostStatus = {
  connected: "Connected",
  connecting: "Connecting…",
  offline: "Offline",
  ended: "Access ended",
  replaced: "Host changed",
  update: "Update required",
} satisfies Record<HostStatus, string>;

function projectGroups(host: LinkedHost, search: string) {
  const folders = new Map(host.projects.map((p) => [p.root, p.id ?? ""]));
  const groups = new Map<string, { title: string; rows: [string, HostThread][] }>();
  for (const project of host.projects)
    if (project.primary && project.id)
      groups.set(project.id, { title: project.title || project.name, rows: [] });
  const query = search.trim().toLowerCase();
  for (const [id, thread] of host.threads) {
    const key = folders.get(thread.workspace) ?? thread.workspace;
    const group = groups.get(key) ?? { title: key ? thread.workspace : "No Project", rows: [] };
    if (
      query &&
      ![host.name, group.title, thread.title].some((text) => text.toLowerCase().includes(query))
    )
      continue;
    group.rows.push([id, thread]);
    groups.set(key, group);
  }
  return Array.from(groups).filter(([, group]) => !query || group.rows.length);
}

const HostProjects = memo(function HostProjects({
  host,
  hostId,
  search,
}: {
  host: LinkedHost;
  hostId: string;
  search: string;
}) {
  const switcher = useSwitcher();
  const groups = projectGroups(host, search);
  if (search && !groups.length) return null;
  const connected = host.status === "connected";
  const control = !hostId || !!host.control;
  const canOpen = control && connected && switcher;
  const access = control ? "Control" : "View only";
  return (
    <section className="linked-projects" aria-label={host.name + " · " + access}>
      <div className="linked-heading">
        <Monitor aria-hidden="true" />
        <bdi title={host.origin}>{host.name}</bdi>
        <small>{connected ? access : hostStatus[host.status]}</small>
      </div>
      {host.seen !== undefined && (
        <small>Last connected {new Date(host.seen).toLocaleString()}</small>
      )}
      {connected && !groups.length && <small>No shared projects or threads</small>}
      {groups.map(([key, { title, rows }]) => (
        <details key={key} open>
          <summary>
            <ChevronDown aria-hidden="true" />
            <Folder aria-hidden="true" />
            <bdi>{title}</bdi>
          </summary>
          {rows.length === 0 && <small>No threads</small>}
          {rows
            .sort(([, a], [, b]) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated)
            .map(([id, t]) => {
              const label = t.archived
                ? "Archived"
                : connected && t.waiting
                  ? "Needs attention"
                  : connected && t.busy
                    ? "Working"
                    : t.organization?.type === "settled"
                      ? "Settled"
                      : t.organization?.type === "snoozed"
                        ? "Snoozed"
                        : "";
              return canOpen ? (
                <button
                  className="linked-thread"
                  key={id}
                  onClick={() => switcher.open(hostId, id)}
                >
                  <bdi title={t.title}>
                    {t.sideChat && "Side chat · "}
                    {t.title || "New thread"}
                  </bdi>
                  {label && <small>{label}</small>}
                </button>
              ) : (
                <div className="linked-thread" key={id}>
                  <bdi title={t.title}>
                    {t.sideChat && "Side chat · "}
                    {t.title || "New thread"}
                  </bdi>
                  {label && <small>{label}</small>}
                </div>
              );
            })}
        </details>
      ))}
    </section>
  );
});

function HomeProjects({ home, name, search }: { home: Host; name: string; search: string }) {
  const threads = useStore(home.chats, (s) => s.threads);
  const folders = useStore(home.chats, (s) => s.projectFolders);
  const titles = useStore(home.preferences, (s) => s.projectTitles);
  const host: LinkedHost = {
    name,
    origin: "",
    status: "connected",
    projects: (folders ?? []).map(({ root, id, name, primary }) => ({
      root,
      id: id ?? undefined,
      name,
      primary,
      title: titles[root],
    })),
    threads: new Map(
      Object.entries(threads)
        .filter(([, t]) => !t.transient)
        .map(([id, t]) => [
          id,
          {
            title: t.title,
            updated: t.updated,
            workspace: t.workspace,
            provider: t.provider,
            organization: t.organization,
            busy: !!t.busy,
            waiting: !!t.waiting,
            sideChat: !!t.sideChat,
            pinned: !!t.pinned,
            archived: !!t.archived,
            unread: !!t.unread,
          },
        ]),
    ),
  };
  return <HostProjects hostId="" host={host} search={search} />;
}

export function LinkedProjects({ search = "" }: { search?: string }) {
  const active = useHost();
  const switcher = useSwitcher();
  const hosts = useChats((state) => state.hosts) ?? switcher?.directory;
  if (!hosts?.linked.size) return null;
  return (
    <>
      {active.id && switcher && (
        <HomeProjects home={switcher.home} name={hosts.name || "This host"} search={search} />
      )}
      {Array.from(
        hosts.linked,
        ([id, host]) =>
          id !== active.id &&
          !switcher?.hidden.has(id) && (
            <HostProjects key={id} hostId={id} host={host} search={search} />
          ),
      )}
    </>
  );
}

export function LocalHostLabel() {
  const active = useHost();
  const switcher = useSwitcher();
  const hosts = useChats((state) => state.hosts) ?? switcher?.directory;
  if (!hosts?.linked.size) return null;
  return (
    <>
      <div className="linked-heading">
        <Monitor aria-hidden="true" />
        <bdi>{hosts.linked.get(active.id)?.name ?? (hosts.name || "This host")}</bdi>
        <small>Current host</small>
      </div>
      {switcher && (
        <details className="host-filter">
          <summary>Show hosts</summary>
          {Array.from(hosts.linked, ([id, row]) => (
            <label key={id}>
              <input
                type="checkbox"
                checked={active.id === id || !switcher.hidden.has(id)}
                disabled={active.id === id}
                onChange={() => switcher.hide(id)}
              />
              <bdi>{row.name}</bdi>
            </label>
          ))}
        </details>
      )}
    </>
  );
}
