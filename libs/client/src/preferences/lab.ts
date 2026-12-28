import { CalendarClock, House, LayoutGrid, Library, Workflow } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { usePreferences } from "./store";
import { useHost } from "../host/host";
import { keyLabel } from "../platform/keys";

const workspaceFeatures = [
  {
    id: "home",
    setting: "labHome",
    title: "Home",
    icon: House,
    description:
      "See requests, running threads and recent work from every project, and start a new prompt. Tuki still opens your last conversation. Paired devices see Home too.",
  },
  {
    id: "apps",
    setting: "labApps",
    title: "Apps",
    icon: LayoutGrid,
    description:
      "Create personal apps and manage records on this computer. Turning this off keeps your apps and drafts.",
  },
  {
    id: "workflows",
    setting: "labWorkflows",
    title: "Workflows",
    icon: Workflow,
    description:
      "Run agents and project actions in sequence. Finish or cancel active runs before turning this off.",
  },
  {
    id: "schedules",
    setting: "labScheduledTasks",
    title: "Scheduled tasks",
    icon: CalendarClock,
    description: "Run a prompt once or on a schedule. Turning this off lets current runs finish.",
  },
  {
    id: "contexts",
    setting: "labContexts",
    title: "Contexts",
    icon: Library,
    description:
      "Explore skills, edit project instructions and link folders. Saved instructions still apply when this is off.",
  },
] as const;

export const labFeatures = [
  ...workspaceFeatures,
  {
    setting: "labThreadProfiler",
    title: "Thread profiler",
    description:
      "Show Activity in Thread details and a Timeline for each thread. Tuki keeps recording timing data when this is off.",
  },
  {
    setting: "labPinnedPhrases",
    title: "Pinned phrases",
    description:
      "Keep reusable prompts beside the message box and send them with " +
      keyLabel("Alt+1") +
      " to " +
      keyLabel("Alt+9") +
      ". Saved phrases return when you turn this back on.",
  },
] as const;

export type WorkspaceView = (typeof workspaceFeatures)[number]["id"];

export function useEnabledFeatures() {
  const host = useHost();
  return usePreferences(
    useShallow((prefs) =>
      workspaceFeatures.filter(
        // The others change automation or project files, which only the host's own viewers can do.
        ({ id, setting }) =>
          (id === "home" || host.platform.capabilities.manageHost) && prefs[setting],
      ),
    ),
  );
}
