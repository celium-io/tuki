import { useState } from "react";
import type { SidebarLayout, SidebarFilter, SidebarView, SidebarChange } from "@tuki/protocol";
import { useChats } from "../chat/store";
import { useHost } from "../host/host";
import { usePreferences, useProjectLabel } from "../preferences/store";
import { savedFilter } from "../model/savedFilter";
import * as Dialog from "../Dialog";
import { Modal } from "./Modal";
import "./savedViews.css";

export function useSavedView() {
  const layout = useChats((s) => s.sidebar);
  const labels = usePreferences((s) => s.threadLabels);
  const [id, select] = useState("");
  const active = layout?.views?.find((v) => v.id === id);
  const matches = active && layout && savedFilter(active.filter, layout, labels);
  return { id, select, active, layout, matches };
}

type Saved = ReturnType<typeof useSavedView>;

export function ViewSelect({ saved }: { saved: Saved }) {
  if (!saved.layout?.views?.length && !saved.id) return null;
  return (
    <select
      className="saved-choice"
      aria-label="Sidebar view"
      value={saved.id}
      onChange={(e) => saved.select(e.target.value)}
    >
      <option value="">All projects</option>
      {saved.id && !saved.active && <option value={saved.id}>View unavailable</option>}
      {saved.layout?.views?.map((v) => (
        <option key={v.id} value={v.id}>
          {v.filter.name}
        </option>
      ))}
    </select>
  );
}

const blank: SidebarFilter = {
  name: "",
  projects: [],
  groups: [],
  labels: [],
  matchAny: false,
  pinnedOnly: false,
  status: "active",
};

export function SavedViews({
  layout,
  close,
  select,
}: {
  layout: SidebarLayout;
  close: () => void;
  select: (id: string) => void;
}) {
  const host = useHost();
  const folders = useChats((s) => s.projectFolders);
  const offline = useChats((s) => s.disconnected);
  const labels = usePreferences((s) => s.threadLabels);
  const title = useProjectLabel("distinct");
  const [editing, edit] = useState<{
    id: string | null;
    filter: SidebarFilter;
    revision: string;
  }>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const busy = pending || !!offline;
  const projects = layout.projects.flatMap((id) => {
    const f = folders?.find((f) => f.primary && f.id === id);
    return f ? [{ id, name: title(f.root) }] : [];
  });
  const lists = { projects, groups: layout.groups, labels };
  function start(view?: SidebarView) {
    setError("");
    edit({ revision: layout.revision, id: view?.id ?? null, filter: view?.filter ?? blank });
  }
  async function save(change: SidebarChange) {
    if (!editing || busy) return;
    setPending(true);
    setError("");
    try {
      await host.platform.remote.request({
        type: "changeSidebar",
        revision: editing.revision,
        change,
      });
      edit(undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save this view.");
    } finally {
      setPending(false);
    }
  }
  const filter = editing?.filter;
  function update(changes: Partial<SidebarFilter>) {
    if (editing) edit({ ...editing, filter: { ...editing.filter, ...changes } });
  }
  return (
    <Modal className="saved-views" onDismiss={busy ? undefined : close}>
      <div className="row">
        <Dialog.Title>Saved views</Dialog.Title>
        <button className="soft-btn" disabled={pending} onClick={close}>
          Done
        </button>
      </div>
      <Dialog.Description>
        Save filters on this host. Each window chooses its own view.
      </Dialog.Description>
      {editing && filter ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save({ type: "saveView", id: editing.id, filter });
          }}
        >
          <fieldset disabled={busy}>
            <label>
              View name
              <input
                required
                maxLength={64}
                value={filter.name}
                onChange={(e) => update({ name: e.target.value })}
              />
            </label>
            <label>
              Status
              <select
                value={filter.status}
                onChange={(e) => update({ status: e.target.value as SidebarFilter["status"] })}
              >
                <option value="active">Active</option>
                <option value="snoozed">Snoozed</option>
                <option value="settled">Settled</option>
                <option value="all">All except archived</option>
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                checked={filter.pinnedOnly}
                onChange={(e) => update({ pinnedOnly: e.target.checked })}
              />
              Pinned only
            </label>
            {(["projects", "groups", "labels"] as const).map((key) => {
              const selected = filter[key];
              const options = lists[key];
              if (!options.length && !selected.length) return null;
              const missing = selected.filter((id) => !options.some((o) => o.id === id));
              return (
                <fieldset key={key}>
                  <legend>
                    {key === "projects"
                      ? "Projects"
                      : key === "groups"
                        ? "Project groups"
                        : "Labels"}
                  </legend>
                  {missing.length > 0 && (
                    <p role="alert">
                      A filter is unavailable.{" "}
                      <button
                        type="button"
                        className="text-action"
                        onClick={() =>
                          update({ [key]: selected.filter((id) => !missing.includes(id)) })
                        }
                      >
                        Remove missing filters
                      </button>
                    </p>
                  )}
                  {options.map((o) => (
                    <label key={o.id}>
                      <input
                        type="checkbox"
                        checked={selected.includes(o.id)}
                        onChange={(e) =>
                          update({
                            [key]: e.target.checked
                              ? [...selected, o.id]
                              : selected.filter((id) => id !== o.id),
                          })
                        }
                      />
                      {o.name}
                    </label>
                  ))}
                  {key === "labels" && selected.length > 1 && (
                    <label>
                      <input
                        type="checkbox"
                        checked={filter.matchAny}
                        onChange={(e) => update({ matchAny: e.target.checked })}
                      />
                      Match any label
                    </label>
                  )}
                </fieldset>
              );
            })}
            <div className="row">
              {editing.id && (
                <button
                  type="button"
                  className="text-action"
                  onClick={() => editing.id && void save({ type: "deleteView", id: editing.id })}
                >
                  Delete view
                </button>
              )}
              <button
                className="soft-btn"
                type="button"
                onClick={() => {
                  edit(undefined);
                  setError("");
                }}
              >
                Cancel
              </button>
              <button
                className="soft-btn"
                disabled={!filter.name.trim() || !savedFilter(filter, layout, labels)}
              >
                Save view
              </button>
            </div>
          </fieldset>
        </form>
      ) : (
        <>
          {layout.views.map((view) => (
            <div className="row" key={view.id}>
              <button
                className="view-name"
                onClick={() => {
                  select(view.id);
                  close();
                }}
              >
                {view.filter.name}
              </button>
              <button
                className="soft-btn"
                aria-label={"Edit " + view.filter.name}
                onClick={() => start(view)}
              >
                Edit
              </button>
            </div>
          ))}
          <button className="soft-btn" onClick={() => start()}>
            New view
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </Modal>
  );
}
