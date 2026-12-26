import { ArrowLeft, ChartNoAxesColumn, Settings2, ShieldCheck } from "lucide-react";
import { AgentIcon } from "../agents/AgentIcon";
import { AgentAccess } from "./AgentAccess";
import { Agents } from "./Agents";
import type { Page } from "../app/Navigation";
import { useEffect, useRef, useState } from "react";
import type { UsageRecord } from "../chat/history";
import { useChats, useChatActions } from "../chat/store";
import { Settings } from "./Settings";
import { Usage } from "./Usage";
import "./preferences.css";
import { useHost } from "../host/host";

type Props = {
  page: Page;
  onPage: (page: Page) => void;
  onClose: () => void;
  returnTo?: string;
  onChat?: () => void;
};

function UsageHistory({ onClose, onChat }: Pick<Props, "onClose" | "onChat">) {
  const host = useHost();
  const { selectThread } = useChatActions();
  const threads = useChats((state) => state.threads);
  const [records, setRecords] = useState<UsageRecord[]>();
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    // Use the time index so opening Usage never reads transcripts or media.
    const start = new Date();
    start.setDate(start.getDate() - 89);
    start.setHours(0, 0, 0, 0);
    let active = true;
    void host.platform.remote
      .usage(+start)
      .then((result) => {
        if (active) setRecords(result);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [refresh]);
  return (
    <Usage
      records={records ?? []}
      loading={loading}
      error={error}
      onRefresh={() => {
        setLoading(true);
        setError(false);
        setRefresh((n) => n + 1);
      }}
      onClose={onClose}
      threads={threads}
      onThread={(id) => {
        onClose();
        onChat?.();
        void selectThread(id);
      }}
    />
  );
}

export function PreferencesPage({ page, onPage, onClose, returnTo, onChat }: Props) {
  const projects = useChats((state) => state.projects);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [page]);
  useEffect(() => {
    if (page === "usage") return;
    function close(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
    }
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose, page]);

  if (page === "usage") return <UsageHistory onClose={onClose} onChat={onChat} />;
  return (
    <div className="prefs">
      <nav aria-label="Preferences">
        <button onClick={onClose}>
          <ArrowLeft />
          Back to {returnTo ?? "chat"}
          <kbd>Esc</kbd>
        </button>
        <button
          aria-current={page === "settings" ? "page" : undefined}
          onClick={() => onPage("settings")}
        >
          <Settings2 />
          Settings
        </button>
        <button
          aria-current={page === "agents" ? "page" : undefined}
          onClick={() => onPage("agents")}
        >
          <AgentIcon />
          Agent Providers
        </button>
        <button
          aria-current={page === "access" ? "page" : undefined}
          onClick={() => onPage("access")}
        >
          <ShieldCheck /> Agent access
        </button>
        <button onClick={() => onPage("usage")}>
          <ChartNoAxesColumn />
          Usage
        </button>
      </nav>
      <main key={page} className="prefs-scroll">
        <div className="prefs-body">
          <h1 ref={heading} tabIndex={-1}>
            {page === "settings"
              ? "Settings"
              : page === "agents"
                ? "Agent Providers"
                : "Agent access"}
          </h1>
          {page === "access" ? (
            <AgentAccess />
          ) : page === "agents" ? (
            <Agents onClose={onClose} />
          ) : (
            <Settings projects={projects} />
          )}
        </div>
      </main>
    </div>
  );
}
