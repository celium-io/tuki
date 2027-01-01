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
    description: "See requests and recent work across projects.",
    details: "Paired devices also get Home. Tuki opens your last conversation at startup.",
  },
  {
    id: "apps",
    setting: "labApps",
    title: "Apps",
    icon: LayoutGrid,
    description: "Build personal apps and manage local records.",
    details: "Turning this off keeps your apps and drafts.",
  },
  {
    id: "workflows",
    setting: "labWorkflows",
    title: "Workflows",
    icon: Workflow,
    description: "Run agents and project actions in sequence.",
    details:
      "Workflows can edit files and use agent credits unattended. Finish or cancel active runs before turning this off.",
  },
  {
    id: "schedules",
    setting: "labScheduledTasks",
    title: "Scheduled tasks",
    icon: CalendarClock,
    description: "Run a prompt once or on a schedule.",
    details:
      "Scheduled tasks can edit files and use agent credits unattended. Current runs finish even if you turn this off.",
  },
  {
    id: "contexts",
    setting: "labContexts",
    title: "Contexts",
    icon: Library,
    description: "Manage skills, project instructions and linked folders.",
    details: "Saved instructions still apply when this is off.",
  },
] as const;

export const labFeatures = [
  ...workspaceFeatures,
  {
    setting: "labThreadProfiler",
    title: "Thread profiler",
    description: "See how long each step in a thread takes.",
    details:
      "Open Activity in Thread details for the timeline. Tuki keeps recording timing data when this is off.",
  },
  {
    setting: "labPinnedPhrases",
    title: "Pinned phrases",
    description: "Save reusable prompts beside the message box.",
    details:
      "Send with " +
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
