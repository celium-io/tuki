import { patchHosts } from "../src/model/linkedHosts";

export function sampleHosts(id: string, root: string) {
  const project = { id: "trail", name: "Trails", primary: true, root };
  const thread = {
    workspace: root,
    provider: "agent",
    title: "Survey the east trail",
    updated: Date.now() - 5 * 60_000,
    waiting: true,
    busy: true,
    unread: false,
    pinned: false,
    archived: false,
    sideChat: false,
  };
  return patchHosts(undefined, {
    name: "Desk",
    linked: {
      studio: {
        origin: "https://studio.example",
        name: "Studio",
        status: "connected",
        projects: [project],
        threads: {
          [id]: thread,
          detour: {
            ...thread,
            title: "Detour options",
            parentId: id,
            sideChat: true,
            waiting: false,
            busy: false,
          },
        },
      },
      cabin: {
        origin: "https://cabin.example",
        name: "Cabin",
        status: "offline",
        projects: [project],
        threads: { [id]: { ...thread, title: "Winter route" } },
      },
    },
  });
}
