import { useLayoutEffect, useState, useRef } from "react";
import { editorDrafts, useDiscard } from "../host/editorDrafts";
import { addressUrl, type BrowserTab } from "../platform/browser";
import { browser } from "./client";

function Address({
  tab,
  navigate,
}: {
  tab?: BrowserTab;
  navigate: (url: string, done: (opened?: string) => void) => void;
}) {
  // Identical text can be a new edit while the previous navigation is pending.
  const [draft, setDraft] = useState<{ id?: string; value: string }>();
  const id = tab?.id;
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    field.current?.setCustomValidity("");
    setDraft((current) => (current?.id && current.id !== id ? undefined : current));
  }, [id]);
  function submit(input: HTMLInputElement, completion?: "com") {
    const url = addressUrl(input.value, completion);
    if (!url) {
      input.setCustomValidity("Enter an HTTP or HTTPS address, for example localhost:3000.");
      input.reportValidity();
      return;
    }
    input.closest<HTMLElement>(".tuki-browser")?.focus();
    navigate(url, (opened) =>
      setDraft((current) => {
        if (current === draft) return undefined;
        // The first navigation creates a tab. Only transfer edits made in the empty address.
        if (opened && current && !current.id) return { ...current, id: opened };
        return current;
      }),
    );
  }
  return (
    <form
      className="bp-address"
      onSubmit={(event) => {
        event.preventDefault();
        if (field.current) submit(field.current);
      }}
    >
      <input
        name="address"
        aria-label="Browser address"
        placeholder="Enter a URL or localhost port"
        spellCheck={false}
        ref={(input) => {
          field.current = input;
          if (input && tab && browser.focusNewAddress(tab.id)) input.focus();
        }}
        autoComplete="off"
        value={draft && draft.id === id ? draft.value : (tab?.url ?? "")}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => {
          event.currentTarget.setCustomValidity("");
          setDraft({ id, value: event.currentTarget.value });
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey &&
            !event.metaKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) submit(event.currentTarget, "com");
          }
          if (event.key === "Escape") {
            event.currentTarget.setCustomValidity("");
            setDraft(undefined);
            event.currentTarget.blur();
          }
        }}
      />
    </form>
  );
}

const useSources = editorDrafts<Map<string | null, string>>();

export function useBrowserNavigation(
  tab: BrowserTab | undefined,
  report: (reason: unknown) => void,
) {
  const activeId = tab?.id ?? null;
  const preview = tab?.kind === "html";
  const [source, setSource] = useState<{ id: string | null; html: string }>();
  const [sources = new Map<string | null, string>(), writeSources, readSources] =
    useSources("tabs");
  const guard = useDiscard(false, true);
  function updateSource(id: string | null, text?: string) {
    const next = new Map(readSources());
    if (text === undefined) next.delete(id);
    else next.set(id, text);
    writeSources(next.size ? next : undefined);
  }

  const revision = useRef(0);
  useLayoutEffect(() => {
    setSource(undefined);
    return () => {
      revision.current++;
    };
  }, [activeId]);
  function toggleSource() {
    if (source?.id === activeId) return setSource(undefined);
    if (!preview) return setSource({ id: activeId, html: "" });
    const current = ++revision.current;
    void browser
      .source(tab.id)
      .then((html) => {
        if (current === revision.current) setSource({ id: tab.id, html });
      })
      .catch((reason) => {
        if (current === revision.current) report(reason);
      });
  }
  function discard(id: string) {
    if (readSources()?.get(id) === sources.get(id)) updateSource(id);
  }
  function closeTab(id: string) {
    guard.confirm(
      () =>
        void browser
          .action("close", id)
          .then(() => discard(id))
          .catch(report),
      sources.has(id),
    );
  }

  const address = preview ? (
    <span className="bp-offline">Offline preview</span>
  ) : (
    <Address
      tab={tab}
      navigate={(url, done) => {
        guard.confirm(
          () => {
            void (tab ? browser.navigate(tab.id, url) : browser.open(url))
              .then((opened) => {
                if (tab) discard(tab.id);
                done(tab ? undefined : opened);
              })
              .catch(report);
          },
          !!tab && sources.has(tab.id),
        );
      }}
    />
  );
  return {
    address,
    dialog: guard.dialog,
    closeTab,
    toggleSource,
    editing: source?.id === activeId,
    text: sources.get(activeId) ?? source?.html ?? "",
    edit: (text: string) => updateSource(activeId, text === source?.html ? undefined : text),
  };
}
