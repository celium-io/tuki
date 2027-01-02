import { useId, useLayoutEffect, useState, useRef, useSyncExternalStore } from "react";
import { editorDrafts, useDiscard } from "../host/editorDrafts";
import { addressTarget, type BrowserTab } from "../platform/browser";
import { useHistory } from "./HistoryList";
import "./suggestions.css";
import { browser } from "./client";

const useAddress = editorDrafts<{ value: string }>({ warnOnClose: false });
export function AddressCleanup() {
  const drafts = useAddress.useAll();
  const pages = useSyncExternalStore(browser.onList, () =>
    drafts.length ? browser.state?.tabs : undefined,
  );
  useLayoutEffect(() => {
    if (pages)
      for (const draft of drafts) {
        if (
          draft.key !== "blank" &&
          draft.key !== browser.pendingPage &&
          !pages.some((t) => t.id === draft.key)
        )
          draft.discard();
      }
  }, [pages, drafts]);
  return null;
}
function Address({
  tab,
  navigate,
}: {
  tab?: BrowserTab;
  navigate: (url: string, done: (opened?: string) => void) => void;
}) {
  // Identical text can be a new edit while the previous navigation is pending.
  const id = tab?.id;
  const [draft, setDraft, readDraft, moveTo] = useAddress(id ?? "blank");
  const field = useRef<HTMLInputElement>(null);
  const list = useId();
  const [suggesting, setSuggesting] = useState(false);
  const [selection, setSelected] = useState<string>();
  const query = draft?.value.trim().toLowerCase();
  const history = useHistory(suggesting && !!query && !tab?.agentOwned);
  const matches =
    history?.visits.filter((item) => item.url.toLowerCase().includes(query!)).slice(0, 5) ?? [];
  const selected = matches.findIndex((entry) => entry.url === selection);
  useLayoutEffect(() => {
    field.current?.setCustomValidity("");
    setSuggesting(false);
    setSelected(undefined);
  }, [id]);
  function submit(input: HTMLInputElement, completion?: "com", suggestion?: string) {
    const url = suggestion ?? addressTarget(input.value, completion);
    if (!url) {
      input.setCustomValidity("Enter an HTTP or HTTPS address, for example localhost:3000.");
      input.reportValidity();
      return;
    }
    input.closest<HTMLElement>(".tuki-browser")?.focus();
    navigate(url, (opened) => {
      const current = readDraft();
      if (current === draft) setDraft(undefined, draft);
      else if (current && opened && !id) moveTo(opened, current);
    });
  }
  return (
    <form
      className="bp-address"
      onSubmit={(event) => {
        event.preventDefault();
        if (field.current) submit(field.current, undefined, matches[selected]?.url);
      }}
    >
      <input
        name="address"
        aria-label="Browser address"
        placeholder="Search, URL or localhost port"
        role="combobox"
        aria-autocomplete="list"
        aria-controls={matches.length ? list : undefined}
        aria-expanded={!!matches.length}
        aria-activedescendant={matches[selected] ? list + "-" + selected : undefined}
        spellCheck={false}
        ref={(input) => {
          field.current = input;
          if (
            input &&
            tab &&
            browser.focusNewAddress(tab.id) &&
            !document.querySelector('[role="menu"],[role="dialog"]')
          )
            input.focus();
        }}
        autoComplete="off"
        value={draft?.value ?? tab?.url ?? ""}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={() => setSuggesting(false)}
        onChange={(event) => {
          event.currentTarget.setCustomValidity("");
          setSuggesting(true);
          setSelected(undefined);
          setDraft({ value: event.currentTarget.value });
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (matches.length && ["ArrowDown", "ArrowUp", "Escape"].includes(event.key)) {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Escape") setSuggesting(false);
            else {
              const index =
                event.key === "ArrowDown"
                  ? (selected + 1) % matches.length
                  : selected <= 0
                    ? matches.length - 1
                    : selected - 1;
              setSelected(matches[index]?.url);
            }
            return;
          }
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
      {!!matches.length && (
        <div id={list} role="listbox" aria-label="Recent addresses">
          {matches.map(({ url }, index) => (
            <div
              key={url}
              id={list + "-" + index}
              role="option"
              aria-selected={index === selected}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (field.current) submit(field.current, undefined, url);
              }}
              title={url}
            >
              {url}
            </div>
          ))}
        </div>
      )}
    </form>
  );
}

const useSources = editorDrafts<Map<string | null, string>>();

export function usePageEdits(report: (reason: unknown) => void) {
  const [, clearBlank, readBlank] = useAddress("blank");
  const [sources = new Map<string | null, string>(), writeSources, readSources] =
    useSources("tabs");
  const guard = useDiscard(false, true);
  function updateSource(id: string | null, text?: string) {
    const next = new Map(readSources());
    if (text === undefined) next.delete(id);
    else next.set(id, text);
    writeSources(next.size ? next : undefined);
  }

  function discard(id: string | null) {
    if (readSources()?.get(id) === sources.get(id)) updateSource(id);
  }
  function closeTab(id: string | null, closeBlank?: () => void) {
    guard.confirm(() => {
      if (!id) {
        clearBlank(undefined);
        discard(id);
        closeBlank?.();
        return;
      }
      void browser
        .action("close", id)
        .then(() => discard(id))
        .catch(report);
    }, sources.has(id));
  }

  return { guard, sources, updateSource, discard, closeTab, readBlank };
}

export function useBrowserNavigation(
  tab: BrowserTab | undefined,
  report: (reason: unknown) => void,
) {
  const activeId = tab?.id ?? null;
  const preview = tab?.kind === "html";
  const [source, setSource] = useState<{ id: string | null; html: string }>();
  const { guard, sources, updateSource, discard } = usePageEdits(report);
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
  const address = preview ? (
    <span className="bp-offline">Offline preview</span>
  ) : (
    <Address
      tab={tab}
      navigate={(url, done) => {
        guard.confirm(
          () => {
            if (!tab) {
              void browser.openAddress(url, done).catch(report);
              return;
            }
            void browser
              .navigate(tab.id, url)
              .then(() => {
                discard(tab.id);
                done();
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
    toggleSource,
    editing: source?.id === activeId,
    text: sources.get(activeId) ?? source?.html ?? "",
    edit: (text: string) => updateSource(activeId, text === source?.html ? undefined : text),
  };
}
