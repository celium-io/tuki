import { useState, useEffect } from "react";
import type { WorkspacePage } from "../platform/workspace";
import { useHost } from "../host/host";
type Paths = Extract<WorkspacePage, { type: "paths" }>;

// Keep small lists local. For truncated lists filter before applying the result bound.
export function usePathSearch(root: string, page: Paths | undefined, needle: string) {
  const host = useHost();
  const [result, setResult] = useState<{ page: Paths; needle: string; matches: Paths }>();
  useEffect(() => {
    if (!needle || !page?.truncated) return;
    let current = true;
    const timer = setTimeout(() => {
      void host.platform.workspace
        .query(root, { type: "paths", search: needle })
        .then((matches) => {
          if (current && matches.type === "paths") setResult({ page, needle, matches });
        })
        .catch((e: unknown) => {
          if (current) host.report(e);
        });
    }, 120);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [host, root, page, needle]);
  return result && result.page === page && result.needle === needle ? result.matches : page;
}
