import {
  ChartNoAxesCombined,
  Files,
  FolderPlus,
  Globe,
  Play,
  Plus,
  Settings2,
  Keyboard,
  Sun,
  Moon,
  Monitor,
  SquarePen,
} from "lucide-react";
import type { useNavigation } from "./Navigation";
import { chatActions } from "../chat/store";
import type { Host } from "../host/host";
import type { Action } from "./Palette";
import { type Side, type useSidePanel, toolIcons } from "./SidePanel";
import type { InstalledAgent } from "../platform/session";

interface WorkspaceCommands {
  bindings: import("../platform/keys").Bindings;
  host: Host;
  threadActions: Action[];
  agents: InstalledAgent[];
  navigation: ReturnType<typeof useNavigation>;
  panel: ReturnType<typeof useSidePanel>;
  scratch: boolean;
  showActions?: () => void;
  createProject: () => void;
  openProject: () => void;
  openTab: () => void;
  openFile: () => void;
  toggle: (side: Side) => void;
  toggleTerminal: () => void;
  toggleSidebar: () => void;
}

export function workspaceCommands(workspace: WorkspaceCommands, recent: string[]) {
  const { manageHost, terminal } = workspace.host.platform.capabilities;
  const { newActiveThread, newScratch } = chatActions(workspace.host);
  const { features, navigate, setPage } = workspace.navigation;
  const actions: Action[] = [];
  function add(title: string, icon: Action["icon"], run: Action["run"], key?: string) {
    actions.push({ title, icon, run, key });
  }
  if (workspace.showActions) add("Project actions", Play, workspace.showActions);
  actions.push(...workspace.threadActions);
  add("New thread", SquarePen, newActiveThread, workspace.bindings.newThread);
  add("New thread in No Project", SquarePen, () => newScratch());
  for (const agent of workspace.agents)
    add("New " + agent.name + " thread", SquarePen, () => newScratch(agent.id));
  if (manageHost) {
    add("Manage providers", Settings2, () => setPage("providers"));
    add("New project", FolderPlus, workspace.createProject);
    add("Open project", FolderPlus, workspace.openProject, workspace.bindings.project);
    add("New browser tab", Plus, workspace.openTab, workspace.bindings.tab);
    add("Toggle browser", Globe, () => workspace.toggle("browser"), workspace.bindings.browser);
  }
  add("Open file", Files, workspace.openFile, workspace.bindings.open);
  add("Toggle files", toolIcons.files, () => workspace.toggle("files"), workspace.bindings.files);
  if (!workspace.scratch)
    add(
      "Review changes",
      toolIcons.changes,
      () => workspace.toggle("changes"),
      workspace.bindings.changes,
    );
  if (terminal)
    add(
      "Toggle terminal",
      toolIcons.terminal,
      workspace.toggleTerminal,
      workspace.bindings.terminal,
    );
  add("Toggle sidebar", toolIcons.sidebar, workspace.toggleSidebar, workspace.bindings.sidebar);
  add("Thread details", toolIcons.details, () => workspace.panel.open("details"));
  if (manageHost) {
    const { update } = workspace.host.preferences.getState();
    add("Light theme", Sun, () => update({ theme: "light" }));
    add("Dark theme", Moon, () => update({ theme: "tuki" }));
    add("System theme", Monitor, () => update({ theme: "system" }));
    add("Keyboard shortcuts", Keyboard, () => navigate("shortcuts"), workspace.bindings.shortcuts);
    add("Settings", Settings2, () => setPage("settings"), workspace.bindings.settings);
    add("Usage", ChartNoAxesCombined, () => setPage("usage"), workspace.bindings.usage);
  }
  for (const { id, title, icon } of features)
    add(id === "contexts" ? "Toggle contexts" : title, icon, () => navigate(id));
  return actions.sort((a, b) => recent.indexOf(b.title) - recent.indexOf(a.title));
}
