import {
  ChartNoAxesCombined,
  Files,
  FolderPlus,
  Globe,
  Play,
  Plus,
  Settings2,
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

export const threadKeys = {
  previous: "Ctrl+Tab",
  waiting: "Ctrl+Shift+.",
  find: "Ctrl+F",
  side: "Ctrl+Shift+N",
};

interface WorkspaceCommands {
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
  const { newScratch } = chatActions(workspace.host);
  const { features, navigate, setPage } = workspace.navigation;
  const actions: Action[] = [];
  function add(title: string, icon: Action["icon"], run: Action["run"], key?: string) {
    actions.push({ title, icon, run, key });
  }
  if (workspace.showActions) add("Project actions", Play, workspace.showActions);
  actions.push(...workspace.threadActions);
  add("New thread", SquarePen, () => newScratch(), "Ctrl+N");
  for (const agent of workspace.agents)
    add("New " + agent.name + " thread", SquarePen, () => newScratch(agent.id));
  if (manageHost) {
    add("Manage providers", Settings2, () => setPage("providers"));
    add("New project", FolderPlus, workspace.createProject);
    add("Open project", FolderPlus, workspace.openProject, "Ctrl+O");
    add("New browser tab", Plus, workspace.openTab, "Ctrl+T");
    add("Toggle browser", Globe, () => workspace.toggle("browser"), "Ctrl+Shift+B");
  }
  add("Open file", Files, workspace.openFile, "Ctrl+P");
  add("Toggle files", toolIcons.files, () => workspace.toggle("files"), "Ctrl+Shift+E");
  if (!workspace.scratch)
    add("Review changes", toolIcons.changes, () => workspace.toggle("changes"), "Ctrl+Shift+G");
  if (terminal) add("Toggle terminal", toolIcons.terminal, workspace.toggleTerminal, "Ctrl+`");
  add("Toggle sidebar", toolIcons.sidebar, workspace.toggleSidebar, "Ctrl+B");
  add("Thread details", toolIcons.details, () => workspace.panel.open("details"));
  if (manageHost) {
    const { update } = workspace.host.preferences.getState();
    add("Light theme", Sun, () => update({ theme: "light" }));
    add("Dark theme", Moon, () => update({ theme: "tuki" }));
    add("System theme", Monitor, () => update({ theme: "system" }));
    add("Settings", Settings2, () => setPage("settings"), "Ctrl+,");
    add("Usage", ChartNoAxesCombined, () => setPage("usage"), "Ctrl+U");
  }
  for (const { id, title, icon } of features)
    add(id === "contexts" ? "Toggle contexts" : title, icon, () => navigate(id));
  return actions.sort((a, b) => recent.indexOf(b.title) - recent.indexOf(a.title));
}
