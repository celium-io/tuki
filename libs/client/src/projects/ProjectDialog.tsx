import { useDiscard } from "../host/editorDrafts";
import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useChats } from "../chat/store";
import { useHost } from "../host/host";

export function ProjectDialog({
  threadId,
  close,
  openFolder,
}: {
  threadId?: string;
  close: () => void;
  openFolder?: () => void;
}) {
  const destination = useChats((s) => s.managedProjects);
  const host = useHost();
  const [name, setName] = useState("");
  const [git, setGit] = useState(false);
  const guard = useDiscard(!!name || git);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function create() {
    if (pending || !name.trim()) return;
    setPending(true);
    try {
      await host.platform.remote.request(
        threadId
          ? { type: "promoteScratch", threadId, name: name.trim() }
          : { type: "createProject", name: name.trim(), git },
      );
      close();
    } catch (reason) {
      setPending(false);
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !pending) guard.confirm(close);
      }}
    >
      <Dialog.Portal>
        {guard.dialog}
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog">
          <Dialog.Title>{threadId ? "Turn into project" : "New project"}</Dialog.Title>
          <Dialog.Description>
            {threadId
              ? "Keep the conversation and its files in place. Threads sharing this folder will join the project."
              : "Tuki creates a separate folder for each project."}
          </Dialog.Description>
          {!threadId && (
            <div className="project-location">
              {destination && (
                <div>
                  New folder inside <bdi dir="ltr">{destination}</bdi>
                </div>
              )}
              {openFolder && (
                <button
                  className="text-action"
                  type="button"
                  disabled={pending}
                  onClick={() => guard.confirm(openFolder)}
                >
                  Use an existing folder
                </button>
              )}
            </div>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <label>
              Project name
              <input
                dir="auto"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={120}
                disabled={pending}
                required
              />
            </label>
            {!threadId && (
              <div>
                <label className="project-init row">
                  <input
                    aria-describedby="git-help"
                    type="checkbox"
                    checked={git}
                    disabled={pending}
                    onChange={(event) => setGit(event.target.checked)}
                  />
                  Initialize Git
                </label>
                <p id="git-help">
                  {git
                    ? "Review changes and save versions locally. Nothing is published."
                    : "You can enable Git later in Changes to review edits and save versions."}
                </p>
              </div>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="row">
              <Dialog.Close type="button" className="soft-btn" disabled={pending}>
                Cancel
              </Dialog.Close>
              <button className="primary-btn" type="submit" disabled={pending || !name.trim()}>
                {pending ? "Creating…" : "Create project"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
