import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import { useHost } from "../host/host";
import { useChats } from "../chat/state";

export interface ProjectRemoval {
  id: string;
  root: string;
  title: string;
  revision: string;
}

export function RemoveProject({ project, close }: { project: ProjectRemoval; close: () => void }) {
  const host = useHost();
  const revision = useChats((s) => s.resourceRevision);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const stale = revision !== project.revision;
  async function remove() {
    setSaving(true);
    try {
      await host.platform.remote.request({
        type: "removeProject",
        projectId: project.id,
        revision: project.revision,
      });
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not remove the project.");
      setSaving(false);
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog">
          <Dialog.Title>Remove project?</Dialog.Title>
          <Dialog.Description>
            Remove “{project.title}” from the list on all devices? Files and worktrees stay on disk.
          </Dialog.Description>
          <p dir="auto" style={{ overflowWrap: "anywhere" }}>
            {project.root}
          </p>
          <p>
            Reopen the folder to see your threads and settings again. Schedules and workflows stay
            paused until you enable them.
          </p>
          {(error || stale) && (
            <p role="alert">{stale ? "Project changed. Open the menu again." : error}</p>
          )}
          <div className="row">
            <Dialog.Close disabled={saving} className="soft-btn">
              Cancel
            </Dialog.Close>
            <button
              className="primary-btn"
              disabled={saving || stale}
              onClick={() => void remove()}
            >
              Remove project
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
