import { hasUnsavedEdits } from "../host/editorDrafts";
import * as Dialog from "@radix-ui/react-dialog";
import { CircleArrowDown, CircleAlert, CircleCheck, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { DesktopUpdate, Platform, UpdateAction } from "../platform/platform";

type Updates = NonNullable<Platform["updates"]>;
function useUpdate(updates: Updates) {
  const [state, set] = useState<DesktopUpdate>();
  useEffect(() => updates.watch(set), [updates]);
  return state;
}

const status = {
  checking: "Checking for updates…",
  current: "You’re up to date",
  available: "Update available",
  manual: "Update available",
  downloading: "Downloading update",
  ready: "Restart to update",
  failed: "Update failed",
  installing: "Restarting Tuki…",
};

function Controls({
  state,
  updates,
  settings = false,
}: {
  state: DesktopUpdate;
  updates: Updates;
  settings?: boolean;
}) {
  const [error, setError] = useState("");
  function run(action: UpdateAction) {
    if (action === "restart" && hasUnsavedEdits())
      return setError(
        "Save or discard your edits before restarting. For task titles, review comments and commit messages, check Unsaved edits in the sidebar.",
      );
    setError("");
    void updates.run(action, state.version).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "Unable to update Tuki.");
    });
  }
  const action =
    state.status === "ready"
      ? "restart"
      : state.status === "available"
        ? "download"
        : state.status === "failed" || state.status === "current"
          ? "check"
          : undefined;
  return (
    <>
      <p role="status">
        {status[state.status]}
        {state.percent !== undefined && " · " + state.percent + "%"}
        {state.version && " · " + state.version}
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="row update-actions">
        {action && (
          <button className="primary-btn" onClick={() => run(action)}>
            {action === "restart"
              ? "Restart to update"
              : action === "download"
                ? "Download update"
                : state.status === "failed"
                  ? "Retry"
                  : "Check for updates"}
          </button>
        )}
        {settings &&
          (action === "download" || action === "restart" || state.status === "manual") && (
            <button className="soft-btn" onClick={() => run("check")}>
              Check for updates
            </button>
          )}
        <button className="soft-btn" onClick={() => run("notes")}>
          {state.status === "manual" ? "Download from GitHub" : "Release notes"}
        </button>
        {!settings && state.version && (
          <Dialog.Close className="soft-btn" onClick={() => run("dismiss")}>
            Dismiss
          </Dialog.Close>
        )}
        {!settings && <Dialog.Close className="soft-btn">Close</Dialog.Close>}
      </div>
      {settings && state.supported && (
        <label className="prefs-field">
          Automatically download updates
          <input
            type="checkbox"
            checked={state.automatic}
            onChange={(e) => run(e.target.checked ? "enable" : "disable")}
          />
        </label>
      )}
    </>
  );
}

export function UpdateSettings({ updates }: { updates: Updates }) {
  const state = useUpdate(updates);
  if (!state) return null;
  return (
    <section className="prefs-section">
      <h2>Updates</h2>
      <p>Nightly · {state.current}</p>
      <Controls state={state} updates={updates} settings />
    </section>
  );
}

export function UpdateButton({ updates }: { updates: Updates }) {
  const state = useUpdate(updates);
  const [open, setOpen] = useState(false);
  if (!state || state.dismissed || (!open && !state.version)) return null;
  const Icon =
    state.status === "ready"
      ? RotateCw
      : state.status === "failed"
        ? CircleAlert
        : state.status === "current"
          ? CircleCheck
          : CircleArrowDown;
  const title =
    status[state.status] + (state.percent === undefined ? "" : " · " + state.percent + "%");
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className="icon update-trigger" data-tooltip={title} aria-label={title}>
        <Icon />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog" onKeyDown={(e) => e.stopPropagation()}>
          <Dialog.Title>Tuki updates</Dialog.Title>
          <Dialog.Description>Installed nightly · {state.current}</Dialog.Description>
          <Controls state={state} updates={updates} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
