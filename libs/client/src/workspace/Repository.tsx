import { useGitJob } from "./useGitJob";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowDownToLine, ArrowUpFromLine, GitBranch, X } from "lucide-react";
import { useEffect, useState } from "react";
import type {
  GitOperation,
  RepositoryAction,
  RepositoryInfo,
  RepositoryTarget,
} from "@tuki/protocol";
import { useHost } from "../host/host";

interface Props {
  target?: RepositoryTarget;
  root: string;
  busy: boolean;
  cloneOnly: boolean;
  changed: (text: string) => void;
}

const sections = ["Sync", "Branches", "Remotes", "Clone"] as const;
type Section = (typeof sections)[number];
type Review = { action: RepositoryAction; label: string; detail: string };
const outcomes: Record<GitOperation["type"], string> = {
  fetch: "Fetched remote branches.",
  pull: "Updated the branch from its upstream.",
  push: "Pushed the branch and set its upstream.",
  createBranch: "Created and switched to the new branch.",
  renameBranch: "Renamed the current branch.",
  switchBranch: "Switched branches.",
  deleteBranch: "Deleted the local branch.",
  addRemote: "Added the remote.",
  setRemote: "Updated the remote address.",
  removeRemote: "Removed the remote.",
};

export function Repository({ root, target, busy, cloneOnly, changed }: Props) {
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={(value) => !running && setOpen(value)}>
      <Dialog.Trigger className="ws-repo-trigger" disabled={busy}>
        <GitBranch size={14} /> {cloneOnly ? "Clone" : "Repository"}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="dialog ws-confirm ws-repo"
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Dialog.Title>Git repository</Dialog.Title>
          <Dialog.Close
            className="ws-action ws-repo-close"
            aria-label="Close repository"
            disabled={running}
          >
            <X size={16} />
          </Dialog.Close>
          <Dialog.Description>{root}</Dialog.Description>
          <RepositoryActions
            target={target}
            root={root}
            cloneOnly={cloneOnly}
            running={running}
            setRunning={setRunning}
            done={(text) => {
              setOpen(false);
              changed(text);
            }}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function RepositoryActions({
  target,
  root,
  cloneOnly,
  running,
  setRunning,
  done,
}: Pick<Props, "root" | "cloneOnly" | "target"> & {
  running: boolean;
  setRunning: (value: boolean) => void;
  done: (text: string) => void;
}) {
  const host = useHost();
  const job = useGitJob();
  const [section, setSection] = useState<Section>(cloneOnly ? "Clone" : "Sync");
  const [info, setInfo] = useState<RepositoryInfo>();
  const [review, setReview] = useState<Review>();
  const [error, setError] = useState("");
  const [checkout, setCheckout] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (cloneOnly) return;
    let current = true;
    void host.platform.remote
      .request<RepositoryInfo>({ type: "repository", root, target, action: { type: "inspect" } })
      .then((result) => {
        if (current) setInfo(result);
      })
      .catch((reason: Error) => {
        if (current) setError(reason.message);
      });
    return () => {
      current = false;
    };
  }, [root, target, cloneOnly, refresh]);

  async function confirm() {
    setError("");
    setRunning(true);
    try {
      if (checkout) {
        await host.platform.remote.request({ type: "addRoot", root: checkout });
        done("Opened the cloned project.");
      } else if (review) {
        const folder = await host.platform.remote.request<string | null>({
          type: "repository",
          root,
          target,
          action:
            review.action.type === "update" && review.action.operation.type === "push"
              ? { ...review.action, operation: { ...review.action.operation, job: job.start() } }
              : review.action,
        });
        if (folder) {
          setCheckout(folder);
          setReview(undefined);
        } else if (review.action.type === "update") {
          done(outcomes[review.action.operation.type]);
        }
      }
    } catch (reason) {
      if (
        review?.action.type === "update" &&
        ["push", "pull"].includes(review.action.operation.type)
      )
        setRefresh((n) => n + 1);
      setError(reason instanceof Error ? reason.message : "Git action failed.");
      setReview(undefined);
    } finally {
      job.finish();
      setRunning(false);
    }
  }

  return (
    <>
      {running && job.controls}
      {(checkout || review) && (
        <>
          <div className="ws-commit-details">
            <strong>{checkout ? "Repository cloned" : review?.label}</strong>
            <p>{checkout || review?.detail}</p>
          </div>
          {error && <p role="alert">{error}</p>}
          <div className="row">
            {checkout ? (
              <button
                className="soft-btn"
                disabled={running}
                onClick={() => done("Repository cloned.")}
              >
                Done
              </button>
            ) : (
              <button className="soft-btn" disabled={running} onClick={() => setReview(undefined)}>
                Back
              </button>
            )}
            <button className="primary-btn" disabled={running} onClick={() => void confirm()}>
              {running
                ? "Working…"
                : checkout
                  ? "Open project"
                  : "Confirm " + review?.label.toLowerCase()}
            </button>
          </div>
        </>
      )}
      <div hidden={!!checkout || !!review}>
        {!cloneOnly && (
          <nav aria-label="Repository actions">
            {sections.map((tab) => (
              <button
                key={tab}
                aria-pressed={section === tab}
                onClick={() => {
                  setSection(tab);
                  if (info) setError("");
                }}
              >
                {tab}
              </button>
            ))}
          </nav>
        )}
        {error && (
          <div role="alert">
            {error}
            {!cloneOnly && (
              <button
                className="soft-btn"
                onClick={() => {
                  setError("");
                  setInfo(undefined);
                  setRefresh(refresh + 1);
                }}
              >
                Refresh
              </button>
            )}
          </div>
        )}
        {section === "Clone" ? (
          <Clone review={setReview} />
        ) : info ? (
          <Manage
            key={section}
            section={section}
            info={info}
            change={(operation, label, detail) =>
              setReview({
                action: { type: "update", snapshot: info.snapshot, operation },
                label,
                detail,
              })
            }
          />
        ) : (
          !error && <p role="status">Reading repository…</p>
        )}
      </div>
    </>
  );
}

function containsCredentials(value: string) {
  return /[?#]|^https:\/\/[^/]*@|^ssh:\/\/[^/]*:[^/]*@/i.test(value.trim());
}

function Address({ value, update }: { value: string; update: (address: string) => void }) {
  return (
    <label>
      Repository address
      <input
        autoComplete="off"
        spellCheck={false}
        placeholder="https://github.com/owner/project.git"
        value={value}
        onChange={(event) => update(event.target.value)}
      />
      {containsCredentials(value) ? (
        <small role="alert">
          Remove credentials, query parameters and fragments from this address.
        </small>
      ) : (
        <small>Use HTTPS, SSH or an absolute local path. Keep credentials in Git.</small>
      )}
    </label>
  );
}

function Clone({ review }: { review: (value: Review) => void }) {
  const [url, setUrl] = useState("");
  const [folder, setFolder] = useState("");
  return (
    <>
      <Address value={url} update={setUrl} />
      <label>
        New folder in this project
        <input
          value={folder}
          placeholder="project"
          onChange={(event) => setFolder(event.target.value)}
        />
      </label>
      <div className="row">
        <button
          className="primary-btn"
          disabled={!url.trim() || containsCredentials(url) || !folder.trim()}
          onClick={() =>
            review({
              label: "Clone",
              detail: `Clone ${url.trim()} into the new folder “${folder.trim()}” in this project.`,
              action: { type: "clone", url: url.trim(), folder: folder.trim() },
            })
          }
        >
          Clone repository
        </button>
      </div>
    </>
  );
}

function Manage({
  section,
  info,
  change,
}: {
  section: Section;
  info: RepositoryInfo;
  change: (operation: GitOperation, label: string, detail: string) => void;
}) {
  const { remotes, branch, branches, tracking, dirty, head } = info;
  const [selected, setSelected] = useState(
    remotes.find((r) => r.name === "origin")?.name ?? remotes[0]?.name ?? "",
  );
  const remote = remotes.find((r) => r.name === selected);
  const [target, setTarget] = useState(branches.find((other) => other !== branch) ?? "");
  const [from, setFrom] = useState(head ? "HEAD" : (tracking[0] ?? ""));
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const current = branch ?? "Detached HEAD";
  const remotePicker = remotes.length > 0 && (
    <label>
      Remote
      <select
        value={selected}
        onChange={(event) => {
          setSelected(event.target.value);
          setUrl("");
        }}
      >
        {remotes.map((r) => (
          <option key={r.name}>{r.name}</option>
        ))}
      </select>
    </label>
  );

  if (section === "Sync") {
    const publish = tracking.includes(selected + "/" + branch) ? "Push" : "Publish branch";
    return (
      <>
        <strong>
          {current} · {head?.slice(0, 10) ?? "No commits"}
        </strong>
        {info.upstream && (
          <p>
            {info.upstream} ·{" "}
            {info.ahead === undefined
              ? "Fetch to check status"
              : info.ahead + " ahead · " + info.behind + " behind"}
          </p>
        )}
        {remotePicker}
        {!remote ? (
          <p>Add a remote in Remotes to fetch or publish this branch.</p>
        ) : (
          <>
            <p>{remote.fetch ?? "Check the fetch address in Git."}</p>
            {remote.push !== remote.fetch && (
              <p>Push to {remote.push ?? "an unsupported address"}</p>
            )}
            {!branch || !head ? <p>Push requires a local branch with a commit.</p> : null}
            {dirty && info.upstream?.startsWith(selected + "/") && (
              <small>Commit or stash local changes before pulling.</small>
            )}
            <div className="row" style={{ flexWrap: "wrap" }}>
              {info.upstream?.startsWith(selected + "/") && (
                <button
                  className="soft-btn"
                  disabled={dirty || !remote.fetch || !branch || !head}
                  onClick={() =>
                    change(
                      { type: "pull", remote: selected },
                      "Pull",
                      "Fetch " +
                        info.upstream +
                        " and fast-forward " +
                        current +
                        ". This updates the files in this checkout and stops if the branches have diverged.",
                    )
                  }
                >
                  Pull
                </button>
              )}

              <button
                className="soft-btn"
                disabled={!remote.fetch}
                onClick={() =>
                  change(
                    { type: "fetch", remote: selected },
                    "Fetch",
                    `Fetch branches from ${selected} at ${remote.fetch}. Your working files stay unchanged.`,
                  )
                }
              >
                <ArrowDownToLine size={15} /> Fetch
              </button>
              <button
                className="primary-btn"
                disabled={!branch || !head || !remote.push}
                onClick={() =>
                  change(
                    { type: "push", remote: selected },
                    publish,
                    `Send ${branch} at ${head?.slice(0, 10)} to ${selected}/${branch} at ${remote.push} and set it as upstream. Git may run pre-push hooks.`,
                  )
                }
              >
                <ArrowUpFromLine size={15} /> {publish}
              </button>
            </div>
          </>
        )}
      </>
    );
  }

  if (section === "Branches")
    return (
      <>
        <strong>Current branch · {current}</strong>
        {dirty && (
          <p>
            Create a branch from the current commit to keep your changes. Commit or stash them
            before switching to another commit.
          </p>
        )}
        {target && (
          <>
            <label>
              Other local branches
              <select value={target} onChange={(event) => setTarget(event.target.value)}>
                {branches
                  .filter((b) => b !== branch)
                  .map((b) => (
                    <option key={b}>{b}</option>
                  ))}
              </select>
            </label>
            <div className="row">
              <button
                className="soft-btn"
                disabled={!branch}
                onClick={() =>
                  change(
                    { type: "deleteBranch", name: target },
                    "Delete branch",
                    `Delete the local branch ${target} only if merged into ${current}.`,
                  )
                }
              >
                Delete
              </button>
              <button
                className="soft-btn"
                disabled={dirty}
                onClick={() =>
                  change(
                    { type: "switchBranch", name: target },
                    "Switch branch",
                    `Switch this checkout from ${current} to ${target}. Other sessions in this folder will see the change.`,
                  )
                }
              >
                Switch
              </button>
            </div>
          </>
        )}
        <label>
          New branch name
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="feature/my-change"
          />
        </label>
        {!!tracking.length && (
          <label>
            Create from
            <select value={from} onChange={(event) => setFrom(event.target.value)}>
              {head && <option value="HEAD">{current}</option>}
              {tracking.map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          </label>
        )}
        <div className="row">
          <button
            className="soft-btn"
            disabled={!name || !branch || !head}
            onClick={() =>
              change(
                { type: "renameBranch", name },
                "Rename branch",
                `Rename local branch ${current} to ${name}. Remote branches stay unchanged.`,
              )
            }
          >
            Rename current
          </button>
          <button
            className="primary-btn"
            disabled={!name || !from || (dirty && from !== "HEAD")}
            onClick={() =>
              change(
                { type: "createBranch", name, from },
                "Create branch",
                `Create and switch this checkout to ${name} from ${from === "HEAD" ? current : from}.`,
              )
            }
          >
            Create and switch
          </button>
        </div>
      </>
    );

  return (
    <>
      {remotePicker}
      {remote && (
        <>
          <p>{remote.fetch ?? "Address hidden. Check your Git configuration."}</p>
          {remote.push !== remote.fetch && <p>Separate push address · {remote.push ?? "Hidden"}</p>}
          <div className="row">
            <button
              className="soft-btn"
              onClick={() =>
                change(
                  { type: "removeRemote", name: selected },
                  "Remove remote",
                  `Remove ${selected} and its local tracking references. This leaves the hosted repository intact.`,
                )
              }
            >
              Remove remote
            </button>
          </div>
        </>
      )}
      <Address value={url} update={setUrl} />
      <label>
        New remote name
        <input
          placeholder="origin"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <div className="row">
        {remote && (
          <button
            className="soft-btn"
            disabled={!url.trim() || containsCredentials(url) || !!name}
            onClick={() =>
              change(
                { type: "setRemote", name: selected, url: url.trim() },
                "Change address",
                `Change the address of ${selected} to ${url.trim()}. Any explicit push address stays unchanged.`,
              )
            }
          >
            Update {selected}
          </button>
        )}
        <button
          className="primary-btn"
          disabled={!name || !url.trim() || containsCredentials(url)}
          onClick={() =>
            change(
              { type: "addRemote", name, url: url.trim() },
              "Add remote",
              `Add ${name} at ${url.trim()}.`,
            )
          }
        >
          Add remote
        </button>
      </div>
    </>
  );
}
