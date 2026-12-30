import { DefaultProvider } from "./DefaultProvider";
import { editorDrafts, useDiscard } from "../host/editorDrafts";
const useName = editorDrafts<string>();
const useIcon = editorDrafts<string>();
import { RemoveProject, type ProjectRemoval } from "../projects/RemoveProject";
import { useChatActions } from "../chat/store";
import { Folder } from "lucide-react";
import { useState } from "react";
import type { ProjectFolder } from "@tuki/protocol";
import { primaryRoot, useChats } from "../chat/state";
import { usePreferences } from "./store";
import { useHost } from "../host/host";

const icons = [
  ["", "Default folder"],
  ["🚀", "Rocket"],
  ["🌱", "Seedling"],
  ["💡", "Light bulb"],
  ["🎨", "Palette"],
  ["🛠️", "Tools"],
  ["📚", "Books"],
  ["🌐", "Globe"],
  ["🎮", "Game controller"],
  ["🏠", "House"],
  ["⭐", "Star"],
  ["🦜", "Parrot"],
] as const;

type Project = ProjectFolder & { id: string };

// Older profiles still use the verbatim spelling as their preferences key.
function folderLabel(root: string) {
  if (!root.startsWith("\\\\?\\UNC\\")) return root;
  const rest = root.slice(8);
  if (rest.length + 2 >= 248 || rest.split("\\").some((name) => !name || /[. ]$|[/:?]/.test(name)))
    return root;
  return "\\\\" + rest;
}

export function ProjectSettings({ initialProject }: { initialProject?: string }) {
  const { addProject } = useChatActions();
  const removed = usePreferences((s) => s.removedProjects);
  const [error, setError] = useState("");
  const folders = useChats((s) => s.projectFolders);
  const active = useChats((s) => s.threads[s.selected]?.workspace);
  const [selected, setSelected] = useState(initialProject);
  const projects = folders?.filter((f): f is Project => f.primary && f.id !== null) ?? [];
  const root = primaryRoot(folders, active ?? "");
  const project =
    projects.find((p) => p.id === selected) ?? projects.find((p) => p.root === root) ?? projects[0];
  return (
    <section className="prefs-section" aria-label="Projects">
      <h2>Project details</h2>
      {project ? (
        <ProjectDisplay
          key={project.id}
          project={project}
          projects={projects}
          select={setSelected}
        />
      ) : (
        <p>Open a project to customize its name and icon.</p>
      )}
      {removed.length > 0 && (
        <details>
          <summary>Removed projects</summary>
          {removed.map((root) => (
            <div key={root} className="prefs-field">
              <span dir="auto" style={{ overflowWrap: "anywhere" }}>
                {folderLabel(root)}
              </span>
              <button
                className="soft-btn"
                onClick={() => {
                  setError("");
                  void addProject(root).catch((reason) =>
                    setError(
                      reason instanceof Error ? reason.message : "Could not open the folder.",
                    ),
                  );
                }}
              >
                Reopen
              </button>
            </div>
          ))}
          {error && <p role="alert">{error}</p>}
        </details>
      )}
    </section>
  );
}

function ProjectDisplay({
  project,
  projects,
  select,
}: {
  project: Project;
  projects: Project[];
  select: (id: string) => void;
}) {
  const host = useHost();
  const folders = useChats((s) => s.projectFolders);
  const children = folders?.filter((f) => f.id === project.id && !f.primary) ?? [];
  const [child, setChild] = useState("");
  const scope = children.some((f) => f.root === child) ? child : project.root;
  const revision = useChats((s) => s.resourceRevision);
  const [removal, setRemoval] = useState<ProjectRemoval>();
  const titles = usePreferences((s) => s.projectTitles);
  const savedTitle = titles[project.root] ?? "";
  const savedIcon = usePreferences((s) => s.projectIcons[project.root] ?? "");
  const offline = useChats((s) => s.disconnected);
  const [name, setName] = useName(project.id);
  const [icon, setIcon] = useIcon(project.id);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const title = (name ?? savedTitle).trim();
  const chosen = icon ?? savedIcon;
  const changed = title !== savedTitle || chosen !== savedIcon;
  const guard = useDiscard(changed, true);
  const choices =
    savedIcon && !icons.some(([value]) => value === savedIcon)
      ? [...icons, [savedIcon, "Saved icon " + savedIcon] as const]
      : icons;
  function cancel() {
    setName(undefined, name);
    setIcon(undefined, icon);
    setError("");
  }
  async function save() {
    if (!changed || saving || offline) return;
    setSaving(true);
    setError("");
    try {
      await host.platform.remote.request({
        type: "setProjectDisplay",
        projectId: project.id,
        ...(title !== savedTitle && { title: title || null }),
        ...(chosen !== savedIcon && { icon: chosen || null }),
      });
      cancel();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the project.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      {" "}
      <form
        data-setting="display"
        className="project-display"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="prefs-field">
          <label htmlFor="display-project">Project</label>
          <select
            id="display-project"
            value={project.id}
            title={folderLabel(project.root)}
            disabled={saving || changed}
            onChange={(event) => select(event.target.value)}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {titles[p.root] ?? p.name} — {folderLabel(p.root)}
              </option>
            ))}
          </select>
        </div>
        <div className="prefs-field">
          <label htmlFor="project-name">Display name</label>
          <input
            id="project-name"
            dir="auto"
            value={name ?? savedTitle}
            placeholder={project.name}
            disabled={saving}
            onChange={({ target }) =>
              setName(target.value === savedTitle ? undefined : target.value)
            }
            onBlur={() => {
              if (title === savedTitle) setName(undefined);
            }}
          />
        </div>
        <div className="prefs-field">
          <span id="project-icon-label">Project icon</span>
          <div
            className="prefs-choice project-icons"
            role="radiogroup"
            aria-labelledby="project-icon-label"
          >
            {choices.map(([value, label]) => (
              <label key={value} title={label}>
                <input
                  type="radio"
                  name="project-icon"
                  aria-label={label}
                  value={value}
                  checked={chosen === value}
                  disabled={saving}
                  onChange={() => setIcon(value === savedIcon ? undefined : value)}
                />
                {value ? <span aria-hidden="true">{value}</span> : <Folder />}
              </label>
            ))}
          </div>
        </div>
        {error && <p role="alert">{error}</p>}
        {removal && <RemoveProject project={removal} close={() => setRemoval(undefined)} />}
        {guard.dialog}
        <div className="row">
          {revision && host.platform.capabilities.manageHost && !changed && (
            <button
              className="soft-btn"
              type="button"
              disabled={saving || offline}
              onClick={() =>
                setRemoval({ ...project, revision, title: savedTitle || project.name })
              }
            >
              Remove project
            </button>
          )}
          {changed && (
            <button
              className="soft-btn"
              type="button"
              disabled={saving}
              onClick={() => guard.confirm(cancel)}
            >
              Cancel
            </button>
          )}
          <button className="primary-btn" disabled={saving || offline || !changed}>
            {saving ? "Saving…" : "Save changes"}
          </button>
        </div>
      </form>
      <section className="prefs-section">
        <h2>
          New threads <small>{titles[project.root] ?? project.name}</small>
        </h2>
        {!!children.length && (
          <div className="prefs-field">
            <label htmlFor="project-scope">Folder</label>
            <select id="project-scope" value={scope} onChange={(e) => setChild(e.target.value)}>
              <option value={project.root}>Project default</option>
              {children.map((f) => (
                <option key={f.root} value={f.root}>
                  {folderLabel(f.root)}
                </option>
              ))}
            </select>
          </div>
        )}
        <DefaultProvider scope={scope} />
      </section>
    </>
  );
}
