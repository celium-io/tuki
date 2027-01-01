import * as Menu from "@radix-ui/react-context-menu";
import { useChatActions } from "../chat/store";
import { focusPrompt } from "../app/focusPrompt";
import { useEffectEvent, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  Eraser,
  Minus,
  Plus,
  RotateCw,
  Search,
  SquareTerminal,
  X,
} from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { JobWaitNotice } from "../projects/ManagedJobs";
import type { ActionTab } from "../projects/ProjectActions";
import type { TerminalEvent } from "../platform/workspace";
import { browser } from "../browser/client";
import { LinkMenu, openWebLink } from "../WebLink";
import { keyLabel } from "../platform/keys";
import { webLink } from "../platform/webLink";
import { useHost } from "../host/host";

export interface TerminalPanelProps {
  root: string;
  login?: string;
  action?: ActionTab;
  onClose: () => void;
}

function TerminalSession({
  action,
  root,
  login,
  onClose,
  tabs,
  cancel,
  onTitle,
  visible,
}: TerminalPanelProps & {
  tabs: ReactNode;
  cancel?: () => void;
  visible: boolean;
  onTitle?: (title: string) => void;
}) {
  const host = useHost();
  const { setDraft } = useChatActions();
  const titleChanged = useEffectEvent((title: string) =>
    onTitle?.(
      title
        .replace(/[\p{Cc}\p{Cf}]/gu, "")
        .trim()
        .slice(0, 80),
    ),
  );
  const contextSelection = useRef<string | undefined>(undefined);
  function actions() {
    const terminal = term.current;
    const selected = contextSelection.current ?? terminal?.getSelection() ?? "";
    contextSelection.current = undefined;
    const { selected: id, threads } = host.chats.getState();
    const thread = threads[id];
    return (
      <>
        <Menu.Item
          disabled={!selected}
          onSelect={() => void navigator.clipboard.writeText(selected).catch(host.report)}
        >
          Copy
        </Menu.Item>
        <Menu.Item
          disabled={!selected || !thread || thread.archived || thread.workspace !== root}
          onSelect={() => {
            const state = host.chats.getState();
            const thread = state.threads[id];
            if (!thread || state.selected !== id || thread.workspace !== root || thread.archived)
              return host.report("The conversation changed. Select the output again.");
            setDraft(id, thread.draft + (thread.draft ? "\n" : "") + selected);
            focusPrompt();
          }}
        >
          Add selection to message
        </Menu.Item>
        <Menu.Item onSelect={() => terminal?.selectAll()}>Select all</Menu.Item>
        <Menu.Item onSelect={() => setFinding(true)}>Find in terminal</Menu.Item>
      </>
    );
  }
  const element = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal>(null);
  const search = useRef<SearchAddon>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [generation, setGeneration] = useState(0);
  const [queued, setQueued] = useState<Extract<TerminalEvent, { queued: boolean }>>();
  // Include a buffered warning in the first fit. A late resize can make
  // ConPTY redraw the old, taller screen over a short command's output.
  const [previewError, setPreviewError] = useState(() => {
    for (const event of action?.pending ?? [])
      if ("data" in event && event.previewError) return event.data.trim();
  });
  const [exited, setExited] = useState(false);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState(true);
  const [link, setLink] = useState<string>();

  const resize = useEffectEvent((terminal: Terminal, fit: FitAddon) => {
    // xterm clears its selection when the row count changes, including when
    // Find first opens. Restore only a match in the active search field.
    const range =
      query && document.activeElement === searchInput.current && terminal.getSelectionPosition();
    const cols = terminal.cols;
    const text = range && terminal.getSelection();
    fit.fit();
    if (!range || terminal.hasSelection() || cols !== terminal.cols) return;
    const { start, end } = range;
    if (end.y >= terminal.buffer.active.length) return;
    terminal.select(start.x, start.y, (end.y - start.y) * cols + end.x - start.x);
    if (terminal.getSelection() !== text) terminal.clearSelection();
  });

  useEffect(() => {
    const container = element.current!;
    const api = host.platform.workspace;
    const openLinks = !login && host.platform.capabilities?.openLinks;
    const id = action?.id ?? crypto.randomUUID();
    const fit = new FitAddon();
    const links = {
      activate: (event: MouseEvent, uri: string) => {
        if (openLinks && event.button === 0) openWebLink(host, uri);
      },
      hover: (_event: MouseEvent, uri: string) => {
        if (openLinks) setLink(webLink(uri));
      },
      leave: () => setLink(undefined),
    };
    const terminal = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      lineHeight: 1.18,
      scrollback: 5000,
      fontFamily: getComputedStyle(container).getPropertyValue("--mono") || "monospace",
      minimumContrastRatio: 4.5,
      linkHandler: links,
    });
    if (openLinks) terminal.loadAddon(new WebLinksAddon(links.activate, links));
    if (!login && !action) terminal.onTitleChange(titleChanged);
    term.current = terminal;
    search.current = new SearchAddon();
    terminal.loadAddon(search.current);
    terminal.loadAddon(fit);
    const syncTheme = () => {
      const style = getComputedStyle(container);
      terminal.options.theme = {
        background: style.backgroundColor,
        foreground: style.color,
        cursor: style.color,
        selectionBackground: "#9180d766",
      };
    };
    const theme = new MutationObserver(syncTheme);
    theme.observe(document.documentElement, { attributes: true });
    const system = matchMedia("(prefers-color-scheme: dark)");
    system.addEventListener("change", syncTheme);
    terminal.attachCustomKeyEventHandler((event) => {
      if (!event.ctrlKey && !event.metaKey) return true;
      // Let the viewer's native paste event reach xterm. Sending ^V can ask
      // a remote PowerShell prompt to read the host's clipboard instead.
      if (event.code === "KeyV" && !event.altKey) return false;
      if (event.code === "KeyF" && event.shiftKey) {
        event.preventDefault();
        if (event.type === "keydown") setFinding(true);
        return false;
      }
      if (event.code === "KeyC" && terminal.hasSelection()) {
        event.preventDefault();
        if (event.type === "keydown") void navigator.clipboard.writeText(terminal.getSelection());
        return false;
      }
      return true;
    });
    const receive = (event: TerminalEvent) => {
      if ("queued" in event) {
        terminal.options.disableStdin = event.queued;
        setQueued(event.queued ? event : undefined);
        return;
      }
      if ("preview" in event) {
        if (openLinks) void browser.open(event.preview).catch(host.report);
        return;
      }
      if ("data" in event) {
        if (event.previewError) setPreviewError(event.data.trim());
        else terminal.write(event.data);
      } else {
        terminal.options.disableStdin = true;
        terminal.writeln("\r\n" + (event.error || "Shell exited with code " + event.exitCode));
        setQueued(undefined);
        setExited(true);
      }
    };
    const unsubscribe = api.onTerminal(id, receive);
    action?.pending.splice(0).forEach(receive);
    let opened = false;
    let hidden = true;
    const observer = new ResizeObserver(() => {
      if (container.clientWidth < 40 || container.clientHeight < 20) {
        hidden = true;
        return;
      }
      if (!opened) {
        syncTheme();
        terminal.open(container);
        fit.fit();
        if (action) api.terminal({ type: "resize", id, cols: terminal.cols, rows: terminal.rows });
        else
          api.terminal({
            type: "open",
            root,
            login,
            id,
            cols: terminal.cols,
            rows: terminal.rows,
          });
        terminal.onResize(({ cols, rows }) => api.terminal({ type: "resize", id, cols, rows }));
        terminal.onData((data) => api.terminal({ type: "write", id, data }));
        opened = true;
      } else {
        resize(terminal, fit);
      }
      // Loading a shell must leave keyboard navigation in the tab strip or open menu.
      if (
        hidden &&
        !document.activeElement?.closest(
          '.panel-tab:focus-visible, [role="menu"][data-state="open"]',
        )
      )
        terminal.focus();
      hidden = false;
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
      theme.disconnect();
      system.removeEventListener("change", syncTheme);
      unsubscribe();
      if (opened && !action) api.terminal({ type: "close", id });
      terminal.dispose();
      term.current = null;
      search.current = null;
    };
  }, [root, generation, login, action]);

  function find(value: string, previous = false, incremental = false) {
    const addon = search.current;
    if (!addon) return;
    if (!value) addon.clearDecorations();
    setFound(
      !value || (previous ? addon.findPrevious(value) : addon.findNext(value, { incremental })),
    );
  }

  function toggleFind() {
    setFinding(!finding);
    if (finding) {
      search.current?.clearDecorations();
      term.current?.focus();
    }
  }

  return (
    <section hidden={!visible} className="ws-terminal" aria-label="Terminal">
      <div className="ws-toolbar">
        {tabs}
        {exited && !action && (
          <button
            className="ws-action"
            aria-label="Restart shell"
            title="Restart shell"
            onClick={() => {
              setExited(false);
              setGeneration(generation + 1);
            }}
          >
            <RotateCw size={14} />
          </button>
        )}
        <button
          className="ws-action"
          aria-label="Find in terminal"
          title={"Find in terminal (" + keyLabel("Ctrl+Shift+F") + ")"}
          aria-pressed={finding}
          onClick={toggleFind}
        >
          <Search size={14} />
        </button>
        <button
          className="ws-action"
          aria-label="Clear terminal"
          title="Clear terminal"
          onClick={() => {
            term.current?.clear();
            term.current?.focus();
          }}
        >
          <Eraser size={15} />
        </button>
        <button
          className="ws-action"
          aria-label="Close terminal panel"
          title="Hide terminal"
          onClick={onClose}
        >
          <Minus size={16} />
        </button>
      </div>
      {previewError && (
        <div className="ws-toolbar ws-preview-error" role="status">
          {previewError}
        </div>
      )}
      {queued &&
        (action && cancel ? (
          <JobWaitNotice jobId={queued.jobId} cancel={cancel} />
        ) : (
          <div className="ws-toolbar" role="status">
            Reconnecting to shell…
          </div>
        ))}
      {finding && (
        <div className="ws-toolbar ws-term-find">
          <input
            dir="auto"
            ref={searchInput}
            type="search"
            autoFocus
            value={query}
            placeholder="Find in terminal"
            aria-label="Search terminal"
            onChange={(event) => {
              setQuery(event.target.value);
              find(event.target.value, false, true);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") toggleFind();
              if (event.key === "Enter") find(query, event.shiftKey);
            }}
          />
          {!found && <span role="status">No matches</span>}
          <button
            className="ws-action"
            aria-label="Previous match"
            onClick={() => find(query, true)}
          >
            <ArrowUp size={14} />
          </button>
          <button className="ws-action" aria-label="Next match" onClick={() => find(query)}>
            <ArrowDown size={14} />
          </button>
          <button className="ws-action" aria-label="Close search" onClick={toggleFind}>
            <X size={14} />
          </button>
        </div>
      )}
      <div className="ws-term-body">
        <LinkMenu url={link} actions={login ? undefined : actions}>
          <div
            className="ws-term-host"
            ref={element}
            onPointerDownCapture={(event) => {
              contextSelection.current =
                !login && event.button === 2 ? term.current?.getSelection() : undefined;
            }}
          />
        </LinkMenu>
      </div>
    </section>
  );
}

export default function TerminalPanel({ root, onClose, login, action }: TerminalPanelProps) {
  const host = useHost();
  type Tab = { id: number; title?: string; action?: ActionTab };
  const [sessions, setSessions] = useState<Tab[]>([{ id: 1, action }]);
  const [active, setActive] = useState(1);
  const previous = useRef(action);
  useEffect(() => {
    if (!action || previous.current === action) return;
    previous.current = action;
    const id = next.current++;
    setSessions((tabs) => [...tabs, { id, action }]);
    setActive(id);
  }, [action]);
  const next = useRef(2);
  if (login)
    return (
      <TerminalSession
        root={root}
        login={login}
        onClose={onClose}
        tabs={<strong>Agent sign-in</strong>}
        visible
      />
    );

  function add() {
    const id = next.current++;
    setSessions([...sessions, { id }]);
    setActive(id);
  }

  function remove(id: number) {
    const tab = sessions.find((item) => item.id === id);
    if (tab?.action) host.platform.workspace.terminal({ type: "close", id: tab.action.id });
    const remaining = sessions.filter((item) => item.id !== id);
    if (!remaining.length) {
      // A fresh shell starts only when the user reopens the hidden panel.
      onClose();
      remaining.push({ id: next.current++ });
    }
    setSessions(remaining);
    if (active === id) setActive(remaining.at(-1)!.id);
  }

  const tabs = (
    <>
      <div className="ws-shells">
        {sessions.map(({ id, action, title }) => (
          <div key={id} className="ws-shell" data-active={id === active}>
            <button
              aria-label={"Terminal " + (action?.label ?? id) + (title ? ", " + title : "")}
              title={title || undefined}
              aria-pressed={active === id}
              onClick={() => setActive(id)}
            >
              <SquareTerminal size={14} />
              <span className="ws-shell-label">{action?.label ?? (title || id)}</span>
            </button>
            <button
              aria-label={"Kill terminal " + id}
              title="Kill terminal"
              onClick={() => remove(id)}
            >
              <X size={12} />
            </button>
          </div>
        ))}
      </div>
      <button className="ws-action" aria-label="New terminal" title="New terminal" onClick={add}>
        <Plus size={16} />
      </button>
      <div className="ws-spacer" />
    </>
  );
  return sessions.map(({ id, action }) => (
    <TerminalSession
      key={id}
      onTitle={(title) =>
        setSessions((current) =>
          current.map((item) =>
            item.id === id && item.title !== title ? { ...item, title } : item,
          ),
        )
      }
      action={action}
      root={root}
      onClose={onClose}
      visible={id === active}
      tabs={id === active && tabs}
      cancel={() => remove(id)}
    />
  ));
}
