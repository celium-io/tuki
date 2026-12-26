import { lazy, Suspense } from "react";
import type { WorkspacePanelProps } from "./WorkspacePanel";
import type { TerminalPanelProps } from "./TerminalPanel";
import "./workspace.css";

const Explorer = lazy(() => import("./WorkspacePanel"));
const Terminal = lazy(() => import("./TerminalPanel"));

export function WorkspacePanel(props: WorkspacePanelProps) {
  return (
    <Suspense fallback={<p className="ws-message">Opening project…</p>}>
      <Explorer key={JSON.stringify([props.root, props.tab, props.initialPath])} {...props} />
    </Suspense>
  );
}

export function TerminalPanel(props: TerminalPanelProps) {
  return (
    <Suspense fallback={<p className="ws-message">Opening terminal…</p>}>
      <Terminal key={props.root} {...props} />
    </Suspense>
  );
}
