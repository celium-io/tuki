import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import type { RepositoryTarget } from "@tuki/protocol";
import { hostKey, useHost } from "../host/host";
import type { WorkspacePage } from "../platform/workspace";
import { nextUnread, reviewKey, verifyMark, type Diff } from "./diffProgress";

export function useDiffProgress(
  root: string,
  repository: RepositoryTarget | undefined,
  files: Diff[],
  visible: Diff[],
  page: WorkspacePage | undefined,
  revision: Diff["revision"] | undefined,
  busy: boolean,
  open: (file: Diff) => void,
) {
  const host = useHost();
  const scope = hostKey(host, JSON.stringify([root, repository?.id]));
  const [verified, setVerified] = useState(new Map<string, string>());
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);

  const needsCheck = useEffectEvent((file: Diff, displayed?: string) => {
    const key = reviewKey(scope, file);
    const last = verified.get(key);
    return (
      checking ||
      (last !== undefined && last !== displayed) ||
      (localStorage.getItem(key) ?? undefined) !== last
    );
  });

  useLayoutEffect(() => {
    if (!files.length || !page) return;
    async function check() {
      const request = ++generation.current;
      const marks = new Map<string, string>();
      setVerified(new Map());
      setChecking(true);
      setError("");
      for (const file of files) {
        const key = reviewKey(scope, file);
        try {
          const saved = localStorage.getItem(key);
          if (!saved) continue;
          const result = await host.platform.workspace.query(
            root,
            { type: "diffVersion", path: file.path, revision: file.revision },
            repository,
          );
          if (request !== generation.current) return;
          if (result.type !== "diffVersion" || result.path !== file.path) throw Error();
          if (verifyMark(localStorage, key, saved, result.version)) {
            marks.set(key, saved);
          }
        } catch {
          if (request !== generation.current) return;
          setError("Could not check review progress. Refresh to try again.");
        }
      }
      setVerified(marks);
      setChecking(false);
    }
    function storage(event: StorageEvent) {
      if (!event.key || files.some((file) => reviewKey(scope, file) === event.key)) void check();
    }
    setError("");
    try {
      if (
        page.type === "changes" ||
        (page.type === "document" &&
          revision &&
          needsCheck({ path: page.path, revision }, page.version))
      )
        void check();
    } catch {
      setError("Review progress needs local storage.");
    }
    window.addEventListener("storage", storage);
    window.addEventListener("focus", check);
    return () => {
      generation.current++;
      window.removeEventListener("storage", storage);
      window.removeEventListener("focus", check);
    };
  }, [host, root, repository, scope, files, page, revision]);

  const current = page?.type === "document" && revision ? { path: page.path, revision } : undefined;
  const version = page?.type === "document" ? page.version : undefined;
  const viewed = (file: Diff) => verified.has(reviewKey(scope, file));
  const next = nextUnread(visible, current, viewed);

  async function toggle(file: Diff, displayed: string) {
    const key = reviewKey(scope, file);
    const request = ++generation.current;
    setChecking(true);
    setError("");
    try {
      const saved = localStorage.getItem(key);
      const result = await host.platform.workspace.query(
        root,
        {
          type: "diffVersion",
          path: file.path,
          revision: file.revision,
        },
        repository,
      );
      if (result.type !== "diffVersion" || result.path !== file.path) throw Error();
      // Navigation supersedes a read, but a pending click still belongs to
      // this exact diff. Never replace a newer mark from another window.
      if (localStorage.getItem(key) !== saved) return;
      const changed = result.version !== displayed;
      const remove = changed || verified.get(key) === displayed;
      if (!remove) localStorage.setItem(key, displayed);
      else if (saved === displayed) localStorage.removeItem(key);
      if (request !== generation.current) {
        // Native storage events only reach other windows.
        window.dispatchEvent(new StorageEvent("storage", { key }));
        return;
      }
      const updated = new Map(verified);
      if (remove) updated.delete(key);
      else updated.set(key, displayed);
      setVerified(updated);
      if (changed) setError("This diff changed. Refresh before marking it viewed.");
    } catch {
      if (request === generation.current)
        setError("Could not save review progress. Refresh and try again.");
    } finally {
      if (request === generation.current) setChecking(false);
    }
  }

  const controls = visible.length > 0 && (page?.type === "changes" || current) && (
    <>
      <div className="ws-progress">
        {current && version && (
          <label>
            <input
              type="checkbox"
              checked={verified.get(reviewKey(scope, current)) === version}
              disabled={busy || checking}
              onChange={() => void toggle(current, version)}
            />
            Viewed
          </label>
        )}
        <span aria-live="polite">
          {visible === files ? verified.size : visible.filter(viewed).length}/{visible.length}{" "}
          reviewed
        </span>
        <button disabled={busy || checking || !next} onClick={() => next && open(next)}>
          Next unread <ArrowRight size={14} />
        </button>
      </div>
      {error && (
        <div className="ws-feedback" role="alert">
          {error}
        </div>
      )}
    </>
  );
  return { controls, viewed, toggle, checking, invalidate: () => setChecking(true) };
}
