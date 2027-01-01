import { useCallback, useEffect, useMemo, useState } from "react";
import type { CheckpointAction, TurnFiles, TurnComparison } from "@tuki/protocol";
import { useHost } from "../host/host";
import { DiffViewer } from "./DiffViewer";
import { turnDiffSources, turnPatch } from "./diffRows";
import { PatchExcerpt } from "./PatchExcerpt";
import { useWorkspaceRefresh } from "./useWorkspaceRefresh";

function Comparison({ file }: { file: TurnComparison }) {
  const [patch, setPatch] = useState<string | null>();
  useEffect(() => {
    if (file.binary) return;
    let active = true;
    void turnPatch(file)
      .then((result) => {
        if (active) setPatch(result ?? null);
      })
      .catch(() => {
        if (active) setPatch(null);
      });
    return () => {
      active = false;
    };
  }, [file]);

  return (
    <article>
      <strong>
        <bdi>{file.path}</bdi>
      </strong>
      <p>
        {file.beforeSize == null ? "Create" : file.afterSize == null ? "Delete" : "Replace"} ·{" "}
        {file.beforeSize ?? 0} → {file.afterSize ?? 0} bytes
      </p>
      {file.lineEndings && <p>{file.lineEndings}</p>}
      {file.beforeMode !== file.afterMode && (file.beforeMode || file.afterMode) ? (
        <p>
          Permissions {file.beforeMode?.toString(8) ?? "—"} → {file.afterMode?.toString(8) ?? "—"}
        </p>
      ) : null}
      {file.binary ? (
        <p>Binary file</p>
      ) : patch === undefined ? (
        <p role="status">Comparing…</p>
      ) : patch === null ? (
        <>
          <p>Before</p>
          <pre>{file.before}</pre>
          <p>After</p>
          <pre>{file.after}</pre>
        </>
      ) : patch ? (
        <PatchExcerpt text={patch} label={"Changes to " + file.path} />
      ) : (
        <p>No text differences.</p>
      )}
    </article>
  );
}

const PAGE = 100;

export function TurnChanges({
  id,
  root,
  threadId,
}: {
  id: string;
  root: string;
  threadId: string;
}) {
  const host = useHost();
  const [version, refresh] = useWorkspaceRefresh(root);
  const [files, setFiles] = useState<TurnFiles>();
  const [all, setAll] = useState(false);
  const request = useCallback(
    <A extends CheckpointAction>(action: A) =>
      host.platform.remote.request({ type: "codeCheckpoints", root, threadId, action }),
    [host, root, threadId],
  );
  const sources = useMemo(
    () =>
      files &&
      turnDiffSources("Last turn", files.changes, (path) => request({ type: "compare", id, path })),
    [files, request, id],
  );
  const [start, setStart] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<TurnComparison>();

  useEffect(() => {
    let active = true;
    void request({ type: "turn", id })
      .then((result) => {
        if (active) setFiles(result);
      })
      .catch((e) => {
        if (active) {
          setFiles(undefined);
          setError(String(e));
        }
      });
    return () => {
      active = false;
    };
  }, [request, id, version]);

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(String(e));
      refresh();
    } finally {
      setBusy(false);
    }
  }
  if (all && sources?.length) {
    return (
      <DiffViewer
        title="Last turn changes"
        scope="Last turn"
        turnId={id}
        root={root}
        files={sources}
        close={() => setAll(false)}
      />
    );
  }
  return (
    <div className="ws-history ws-turn">
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Checking files…</p>}
      {files ? (
        <>
          <h3>Last turn · {files.changes.length}</h3>
          {!!sources?.length && (
            <button className="soft-btn" disabled={busy} onClick={() => setAll(true)}>
              View all diffs
            </button>
          )}
          <div className="ws-revisions">
            {files.changes.slice(start, start + PAGE).map((change) => (
              <div className="ws-turn-file" key={change.path}>
                <button
                  className="ws-revision"
                  aria-pressed={file?.path === change.path}
                  disabled={busy}
                  onClick={() =>
                    void run(async () =>
                      setFile(await request({ type: "compare", id, path: change.path })),
                    )
                  }
                >
                  <bdi>{change.path}</bdi>
                  <small>
                    {change.created ? "Created" : change.deleted ? "Deleted" : "Edited"}
                  </small>
                </button>
              </div>
            ))}
          </div>
          {files.changes.length > PAGE && (
            <div className="row">
              <button
                className="soft-btn"
                disabled={busy || !start}
                onClick={() => {
                  setStart(start - PAGE);
                  setFile(undefined);
                }}
              >
                Previous files
              </button>
              <span>
                {start + 1} to {Math.min(start + PAGE, files.changes.length)} of{" "}
                {files.changes.length}
              </span>
              <button
                className="soft-btn"
                disabled={busy || start + PAGE >= files.changes.length}
                onClick={() => {
                  setStart(start + PAGE);
                  setFile(undefined);
                }}
              >
                Next files
              </button>
            </div>
          )}
          {file && <Comparison key={file.path} file={file} />}
        </>
      ) : (
        !error && <p role="status">Reading snapshot…</p>
      )}
    </div>
  );
}
