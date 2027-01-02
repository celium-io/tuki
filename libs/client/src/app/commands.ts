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

export function actionList() {
  const actions: Action[] = [];
  function add(
    title: string,
    icon: Action["icon"],
    run: Action["run"],
    options?: Pick<Action, "key" | "disabled" | "danger">,
  ) {
    actions.push({ title, icon, run, ...options });
  }
  return { actions, add };
}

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

export function workspaceCommands(workspace: WorkspaceCommands) {
  const { manageHost, terminal } = workspace.host.platform.capabilities;
  const { newActiveThread, newScratch } = chatActions(workspace.host);
  const { features, navigate, setPage } = workspace.navigation;
  const { actions, add } = actionList();
  const { bindings } = workspace;
  if (workspace.showActions) add("Project actions", Play, workspace.showActions);
  actions.push(...workspace.threadActions);
  add("New thread", SquarePen, newActiveThread, { key: bindings.newThread });
  add("New thread in No Project", SquarePen, () => newScratch());
  for (const agent of workspace.agents)
    add("New " + agent.name + " thread", SquarePen, () => newScratch(agent.id));
  if (manageHost) {
    add("Manage providers", Settings2, () => setPage("providers"));
    add("New project", FolderPlus, workspace.createProject);
    add("Open project", FolderPlus, workspace.openProject, { key: bindings.project });
    add("New browser tab", Plus, workspace.openTab, { key: bindings.tab });
    add("Toggle browser", Globe, () => workspace.toggle("browser"), { key: bindings.browser });
  }
  add("Open file", Files, workspace.openFile, { key: bindings.open });
  add("Toggle files", toolIcons.files, () => workspace.toggle("files"), { key: bindings.files });
  if (!workspace.scratch)
    add("Review changes", toolIcons.changes, () => workspace.toggle("changes"), {
      key: bindings.changes,
    });
  if (terminal)
    add("Toggle terminal", toolIcons.terminal, workspace.toggleTerminal, {
      key: bindings.terminal,
    });
  add("Toggle sidebar", toolIcons.sidebar, workspace.toggleSidebar, { key: bindings.sidebar });
  add("Thread details", toolIcons.details, () => workspace.panel.open("details"));
  if (manageHost) {
    const { update } = workspace.host.preferences.getState();
    add("Light theme", Sun, () => update({ theme: "light" }));
    add("Dark theme", Moon, () => update({ theme: "tuki" }));
    add("System theme", Monitor, () => update({ theme: "system" }));
    add("Keyboard shortcuts", Keyboard, () => navigate("shortcuts"), { key: bindings.shortcuts });
    add("Settings", Settings2, () => setPage("settings"), { key: bindings.settings });
    add("Usage", ChartNoAxesCombined, () => setPage("usage"), { key: bindings.usage });
  }
  for (const { id, title, icon } of features)
    add(id === "contexts" ? "Toggle contexts" : title, icon, () => navigate(id));
  return actions;
}
