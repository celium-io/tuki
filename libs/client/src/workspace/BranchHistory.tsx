import { useEffect, useState } from "react";
import type { RepositoryInfo, RepositoryTarget, RepositoryHistory } from "@tuki/protocol";
import { useHost } from "../host/host";

export function BranchHistory({
  root,
  target,
  info,
  start,
  merge,
}: {
  root: string;
  target?: RepositoryTarget;
  info: RepositoryInfo;
  start?: string;
  merge: (source: string, label: string) => void;
}) {
  const host = useHost();
  const branches = [
    ...info.branches.filter((b) => b !== info.branch).map((b) => ["refs/heads/" + b, b] as const),
    ...info.tracking.map((b) => ["refs/remotes/" + b, b + " (remote)"] as const),
  ];
  const [source, setSource] = useState(start ?? "");
  const [incoming, setIncoming] = useState(!!start);
  const [skip, setSkip] = useState(0);
  const [path, setPath] = useState<string | null>(null);
  const [result, setResult] = useState<RepositoryHistory>();
  const [error, setError] = useState("");
  const selected = branches.find(([ref]) => ref === source);
  const current = info.branch ?? info.head?.slice(0, 10);
  useEffect(() => {
    if (!info.head) return;
    let active = true;
    setResult(undefined);
    setError("");
    void host.platform.remote
      .request<RepositoryHistory>({
        type: "repository",
        root,
        target,
        action: {
          type: "history",
          snapshot: info.snapshot,
          source: source || null,
          incoming,
          skip,
          path,
        },
      })
      .then((value) => {
        if (active) setResult(value);
      })
      .catch(() => {
        if (active)
          setError(
            "Could not compare these revisions. Refresh the repository and check for a common ancestor or a large patch.",
          );
      });
    return () => {
      active = false;
    };
  }, [root, target, info, source, incoming, skip, path, host]);
  if (!info.head) return <p>Make a commit to see branch history.</p>;
  function select(ref: string, direction: boolean) {
    if (source === ref && direction === incoming) return;
    setSource(ref);
    setIncoming(direction);
    setSkip(0);
    setPath(null);
    setResult(undefined);
  }
  return (
    <div className="ws-history">
      <strong>
        {current} · {info.head.slice(0, 10)}
      </strong>
      <label>
        Compare with
        <select value={source} onChange={(e) => select(e.target.value, false)}>
          <option value="">All commits on {current}</option>
          {branches.map(([ref, name]) => (
            <option key={ref} value={ref}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {selected && (
        <>
          <div className="row">
            {[false, true].map((direction) => (
              <button
                key={String(direction)}
                className="soft-btn"
                aria-pressed={direction === incoming}
                onClick={() => select(source, direction)}
              >
                {direction ? "Incoming" : "On this branch"}
              </button>
            ))}
          </div>
          <p>
            Changes on <strong>{incoming ? selected[1] : current}</strong> since it split from{" "}
            {incoming ? current : selected[1]}.
          </p>
        </>
      )}
      {error ? (
        <p role="alert">{error}</p>
      ) : !result ? (
        <p role="status">Reading commits…</p>
      ) : (
        <>
          {selected && incoming && !!result.commits.length && (
            <>
              <button
                className="primary-btn"
                disabled={info.dirty || !info.branch}
                onClick={() => merge(source, selected[1])}
              >
                Merge into {current}
              </button>
              {info.dirty && <p>Commit local changes or move them out of this checkout first.</p>}
            </>
          )}
          <h3>Commits</h3>
          {result.commits.length ? (
            <ol>
              {result.commits.map((line, i) => (
                <li key={i}>
                  <code>{line.split(" ")[0]}</code> {line.slice(line.indexOf(" ") + 1)}
                </li>
              ))}
            </ol>
          ) : (
            <p>No additional commits.</p>
          )}
          {(skip > 0 || result.more) && (
            <div className="row">
              <button className="soft-btn" disabled={!skip} onClick={() => setSkip(skip - 50)}>
                Newer
              </button>
              <button
                className="soft-btn"
                disabled={!result.more}
                onClick={() => setSkip(skip + 50)}
              >
                Older
              </button>
            </div>
          )}
          {!!result.files.length && (
            <>
              <label>
                Changed files ({result.files.length})
                <select onChange={(e) => setPath(e.target.value || null)} value={path ?? ""}>
                  <option value="">Choose a file to view its patch</option>
                  {result.files.map((file) => (
                    <option key={file}>{file}</option>
                  ))}
                </select>
              </label>
              {result.patch && <pre tabIndex={0}>{result.patch}</pre>}
            </>
          )}
        </>
      )}
    </div>
  );
}
