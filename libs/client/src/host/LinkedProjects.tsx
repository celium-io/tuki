import { failed } from "../model/attention";
import { sideChatLabels } from "../model/chatLabels";
import { RelativeTime } from "../app/RelativeTime";
import { memo } from "react";
import { useStore } from "zustand";
import { useHost, type Host } from "./host";
import { useSwitcher } from "./HostSwitcher";
import { ChevronDown, Folder, Monitor } from "lucide-react";
import type { HostStatus, HostThread } from "@tuki/protocol";
import { useChats } from "../chat/store";
import { projectLabels } from "../model/projects";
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
  const label = projectLabels(host.projects, {});
  const folders = new Map(host.projects.map((p) => [p.root, p.id ?? ""]));
  const groups = new Map<string, { title: string; rows: [string, HostThread, string][] }>();
  for (const project of host.projects)
    if (project.primary && project.id)
      groups.set(project.id, { title: label(project.root), rows: [] });
  const labels = sideChatLabels(host.threads);
  const query = search.trim().toLowerCase();
  for (const [id, thread] of host.threads) {
    const title = labels.get(id) ?? thread.title;
    const key = folders.get(thread.workspace) ?? thread.workspace;
    const project = key ? label(thread.workspace) : "No Project";
    const group = groups.get(key) ?? { title: project, rows: [] };
    if (query && ![host.name, project, title].some((text) => text.toLowerCase().includes(query)))
      continue;
    group.rows.push([id, title === thread.title ? thread : { ...thread, title }, project]);
    groups.set(key, group);
  }
  return Array.from(groups).filter(([, group]) => !query || group.rows.length);
}

const HostProjects = memo(function HostProjects({
  host,
  hostId,
  search,
  failures,
}: {
  host: LinkedHost;
  hostId: string;
  search: string;
  failures?: ReadonlySet<string>;
}) {
  const switcher = useSwitcher();
  const groups = projectGroups(host, search);
  if (search && !groups.length) return null;
  const connected = host.status === "connected";
  const control = !hostId || !!host.control;
  const canOpen = control && connected && switcher;
  const access = hostId
    ? control
      ? "Control"
      : "View only"
    : switcher?.home.platform.capabilities.manageHost
      ? "This computer"
      : "Original host";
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
      {groups.map(([key, { title, rows }]) => {
        const count = connected
          ? rows.filter(([id, t]) => !t.archived && (t.waiting || failures?.has(id))).length
          : 0;
        return (
          <details key={key} open>
            <summary aria-description={count ? count + " need attention" : undefined}>
              <ChevronDown aria-hidden="true" />
              <Folder aria-hidden="true" />
              <bdi>{title}</bdi>
              {count > 0 && (
                <b className="workflow-count" aria-hidden="true">
                  {count}
                </b>
              )}
            </summary>
            {rows.length === 0 && <small>No threads</small>}
            {rows
              .sort(([, a], [, b]) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated)
              .map(([id, t, project]) => {
                const label = t.archived
                  ? "Archived"
                  : connected && t.waiting
                    ? "Needs attention"
                    : failures?.has(id)
                      ? "Turn failed"
                      : connected && t.busy
                        ? "Working"
                        : t.organization?.type === "settled"
                          ? "Settled"
                          : t.organization?.type === "snoozed"
                            ? "Snoozed"
                            : "";
                const time = t.updated > 0 && Number.isFinite(new Date(t.updated).getTime()) && (
                  <RelativeTime timestamp={t.updated} />
                );
                return canOpen ? (
                  <button
                    className="linked-thread"
                    aria-description={host.name + " · " + project}
                    key={id}
                    onClick={() => switcher.open(hostId, id)}
                  >
                    <bdi title={t.title}>
                      {t.sideChat && "Side chat · "}
                      {t.title || "New thread"}
                      {project !== title && <small>{project}</small>}
                    </bdi>
                    {t.unread && <i aria-label="Unread" />}
                    <small>
                      {label && <span>{label}</span>}
                      {time}
                    </small>
                  </button>
                ) : (
                  <div className="linked-thread" key={id}>
                    <bdi title={t.title}>
                      {t.sideChat && "Side chat · "}
                      {t.title || "New thread"}
                      {project !== title && <small>{project}</small>}
                    </bdi>
                    {t.unread && <i aria-label="Unread" />}
                    <small>
                      {label && <span>{label}</span>}
                      {time}
                    </small>
                  </div>
                );
              })}
          </details>
        );
      })}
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
  const failures = new Set(
    Object.values(threads)
      .filter((t) => !t.organization && failed(t))
      .map((t) => t.id),
  );
  return <HostProjects hostId="" host={host} search={search} failures={failures} />;
}

export function LinkedProjects({
  search = "",
  before = false,
}: {
  search?: string;
  before?: boolean;
}) {
  const active = useHost();
  const switcher = useSwitcher();
  const hosts = useChats((state) => state.hosts) ?? switcher?.directory;
  if (!hosts?.linked.size) return null;
  const rows = [...hosts.linked];
  const current = rows.findIndex(([id]) => id === active.id);
  if (before && current < 0) return null;
  return (
    <>
      {before && switcher && (
        <HomeProjects home={switcher.home} name={hosts.name || "This host"} search={search} />
      )}
      {Array.from(
        before ? rows.slice(0, current) : rows.slice(current + 1),
        ([id, host]) =>
          !switcher?.hidden.has(id) && (
            <HostProjects key={id} hostId={id} host={host} search={search} />
          ),
      )}
    </>
  );
}

export function LocalHostLabel({ search }: { search?: string }) {
  const active = useHost();
  const switcher = useSwitcher();
  const hosts = useChats((state) => state.hosts) ?? switcher?.directory;
  if (!hosts?.linked.size) return null;
  return (
    <>
      {active.id && switcher && (
        <div className="host-return">
          <button className="soft-btn" onClick={() => switcher.open("")}>
            Return to <bdi>{hosts.name || "this computer"}</bdi>
          </button>
          <small>
            {switcher.home.platform.capabilities.manageHost &&
              "Settings and automation stay on the original computer. "}
            Home follows each computer’s settings.
          </small>
        </div>
      )}
      {active.id && <LinkedProjects before search={search} />}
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
