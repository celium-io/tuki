import { hostStore } from "../host/host";
export const useChats = hostStore((host) => host.chats);
export function useFolder(root?: string) {
  return useChats((s) => s.projectFolders?.find((folder) => folder.root === root));
}
export { primaryRoot } from "../model/projects";
export { progressText } from "../model/state";
