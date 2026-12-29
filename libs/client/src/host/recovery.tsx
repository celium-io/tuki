import {
  Component,
  lazy,
  useState,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from "react";
import { canReloadWindow } from "./host";
import { hasUnsavedEdits } from "./editorDrafts";

class LoadFailure extends Error {}

type Props = { children?: ReactNode; text?: string; retry?: () => void };
class Boundary extends Component<Props> {
  state = { failure: "", blocked: false };
  static getDerivedStateFromError(error: unknown) {
    return {
      failure:
        error instanceof LoadFailure
          ? "Part of Tuki couldn’t load. Check your connection or reload after an update."
          : "Something went wrong displaying this view.",
    };
  }
  render() {
    if (!this.state.failure) return this.props.children;
    return (
      <>
        {this.props.text && (
          <span className="plain-text" dir="auto">
            {this.props.text}
          </span>
        )}
        <span className="load-failure" role="alert">
          <span>{this.state.failure}</span>
          <button
            type="button"
            className="soft-btn"
            onClick={() => {
              this.props.retry?.();
              this.setState({ failure: "", blocked: false });
            }}
          >
            Retry
          </button>
          <button
            type="button"
            className="soft-btn"
            onClick={() => {
              if (hasUnsavedEdits() || !canReloadWindow()) this.setState({ blocked: true });
              else location.reload();
            }}
          >
            Reload
          </button>
          {this.state.blocked && (
            <span>
              Save your edits and wait for drafts to sync before reloading. Copy any recovered text
              before discarding its local copy.
            </span>
          )}
        </span>
      </>
    );
  }
}

export function protect(view: ReactElement) {
  // A new pairing screen must replace even a workspace that failed to render.
  return <Boundary key={view.key}>{view}</Boundary>;
}

// React caches a lazy component's rejected promise. Keep the shared component
// stable through normal renders and replace it only on a deliberate retry.
export function recoverable<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  function attempt() {
    return lazy(async () => {
      try {
        return await load();
      } catch {
        throw new LoadFailure();
      }
    }) as ComponentType<P>;
  }
  let View = attempt();
  return function Recoverable(props: P) {
    const [Current, setCurrent] = useState(() => View);
    const retry = () => {
      if (Current === View) View = attempt();
      setCurrent(() => View);
    };
    const text = "text" in props && typeof props.text === "string" ? props.text : undefined;
    return (
      <Boundary text={text} retry={retry}>
        <Current {...props} />
      </Boundary>
    );
  };
}
