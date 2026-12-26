import { useStore } from "zustand";
import { hostStore, localHost } from "../host/host";
import type { PreferenceState } from "../host/preferences";
import { primaryRoot, useChats } from "../chat/state";
import { projectLabel } from "../model/projects";

export const usePreferences = hostStore((host) => host.preferences);
/** Choices about this window, such as its theme, follow the server it signed in to. */
export const useViewerPreferences = <T>(selector: (state: PreferenceState) => T) =>
  useStore(localHost.preferences, selector);

export function useDefaultProject() {
  return useChats(({ selected, threads, projects }) => {
    const root = threads[selected]?.workspace;
    return root && projects.includes(root) ? root : projects[0];
  });
}

export function useProjectProvider() {
  const { overrides, provider } = usePreferences();
  const folders = useChats((s) => s.projectFolders);
  return (root: string) => overrides[root] ?? overrides[primaryRoot(folders, root)] ?? provider;
}

export function useProjectLabel() {
  const titles = usePreferences((s) => s.projectTitles);
  const folders = useChats((s) => s.projectFolders);
  return (root: string) => projectLabel(folders, titles, root);
}

export function useProjectIcon() {
  const icons = usePreferences((s) => s.projectIcons);
  const folders = useChats((s) => s.projectFolders);
  return (root: string) => icons[root] ?? icons[primaryRoot(folders, root)];
}
