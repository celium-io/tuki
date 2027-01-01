import {
  ArrowLeft,
  ChartNoAxesCombined,
  Files,
  FolderPlus,
  GitBranch,
  GitFork,
  Globe,
  MessagesSquare,
  Play,
  Plus,
  Search,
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
import type { Thread } from "../chat/history";
import type { InstalledAgent } from "../platform/session";

interface WorkspaceCommands {
  host: Host;
  thread: Thread;
  agents: InstalledAgent[];
  targets: InstalledAgent[];
  navigation: ReturnType<typeof useNavigation>;
  previous?: () => void;
  panel: ReturnType<typeof useSidePanel>;
  scratch: boolean;
  canCreate: boolean;
  showActions?: () => void;
  openWorktrees: () => void;
  createProject: () => void;
  openProject: () => void;
  openTab: () => void;
  openFile: () => void;
  toggle: (side: Side) => void;
  toggleTerminal: () => void;
  toggleSidebar: () => void;
  find?: () => void;
  exportChat: () => void;
}

export function workspaceCommands(workspace: WorkspaceCommands, recent: string[]) {
  const { manageHost, terminal } = workspace.host.platform.capabilities;
  const { continueThread, newActiveThread, newScratch, subthread } = chatActions(workspace.host);
  const { features, navigate, setPage } = workspace.navigation;
  const actions: Action[] = [];
  function add(title: string, icon: Action["icon"], run: Action["run"], key?: string) {
    actions.push({ title, icon, run, key });
  }
  if (workspace.showActions) add("Project actions", Play, workspace.showActions);
  if (workspace.canCreate)
    add("New side chat", MessagesSquare, () => void workspace.panel.create(), "Ctrl+Shift+N");
  add("New subthread", GitFork, () => subthread(workspace.thread));
  if (manageHost && workspace.canCreate && !workspace.scratch)
    add("Git worktrees", GitBranch, workspace.openWorktrees);
  add("New thread", SquarePen, newActiveThread, "Ctrl+N");
  add("New thread in No Project", SquarePen, () => newScratch());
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
  if (workspace.previous) add("Previous thread", ArrowLeft, workspace.previous, "Ctrl+Tab");
  add("Thread details", toolIcons.details, () => workspace.panel.open("details"));
  if (workspace.find) add("Find in thread", Search, workspace.find, "Ctrl+F");
  add("Export Markdown", toolIcons.export, workspace.exportChat);
  if (workspace.canCreate) {
    add("Continue in a new thread", GitFork, () => continueThread(workspace.thread));
    for (const agent of workspace.targets)
      add("Continue with " + agent.name, GitFork, () => continueThread(workspace.thread, agent.id));
  }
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
