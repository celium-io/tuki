import type { SettingsPage } from "../preferences/settingsPages";
import { conversationTitle } from "../model/chatLabels";
import { Fragment, useEffect, useCallback, useRef, useState } from "react";
import { ChevronRight, Ellipsis, GitBranch } from "lucide-react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { useEnabledFeatures, type WorkspaceView } from "../preferences/lab";
import type { Thread } from "../chat/history";
import { useChats, useChatActions } from "../chat/store";
import { useHost } from "../host/host";
import { isWaiting, type WorkflowGate } from "../model/attention";
import { focusPrompt } from "./focusPrompt";

export type Page = "settings" | "usage" | SettingsPage;

const bookmarkView = { id: "bookmarks", title: "Bookmarks" } as const;
const activityView = { id: "activity", title: "Project activity" } as const;
export function useNavigation(selected: string, manageHost: boolean) {
  const host = useHost();
  const { selectThread, onNavigate } = useChatActions();
  const [page, showPage] = useState<Page | undefined>(() =>
    manageHost && location.hash === "#review-contexts" ? "sharing" : undefined,
  );
  const [shortcutVisit, setShortcutVisit] = useState(0);
  const beforePageChange = useRef<((proceed: () => void) => void) | null>(null);
  const setPage = useCallback((target: Page | undefined, reopen = false) => {
    const proceed = () => {
      // A command reopens the shortcut editor even when search results are visible.
      if (reopen && target === "shortcuts") setShortcutVisit((visit) => visit + 1);
      showPage(target);
    };
    if (beforePageChange.current) beforePageChange.current(proceed);
    else proceed();
  }, []);
  const features = useEnabledFeatures();
  const [destination, setView] = useState<WorkspaceView | WorkflowGate | "bookmarks">();
  const gate = typeof destination === "object" ? destination : undefined;
  const requestedView = typeof destination === "object" ? "workflows" : destination;
  const openWorkflow = useChats((s) => s.openWorkflow);
  const [activity, setActivity] = useState<string>();
  const view =
    activity === selected && manageHost
      ? activityView
      : requestedView === "bookmarks" && host.platform?.bookmarks
        ? bookmarkView
        : features.find(({ id }) => id === requestedView);
  const heading = useRef<HTMLHeadingElement>(null);
  const [showProjects, setShowProjects] = useState(false);
  const showChat = useCallback(() => {
    setShowProjects(false);
    setActivity(undefined);
    setView(undefined);
  }, []);
  useEffect(() => {
    // HostSwitcher handles workflow alerts, including when another host is active.
    if (host.id) return;
    function open(id: string | WorkflowGate) {
      if (typeof id !== "string") return;
      const state = host.chats.getState();
      const target = state.threads[id];
      if (!target || state.disconnected || target.archived || target.transient) return;
      setPage(undefined);
      showChat();
      void selectThread(id);
    }
    if (host.platform?.notifications) return host.platform.notifications.onOpen(open);
    const click = (event: Event) => open((event as CustomEvent<string>).detail);
    window.addEventListener("tuki:notification", click);
    return () => window.removeEventListener("tuki:notification", click);
  }, [host, selectThread, showChat, setPage]);
  const navigate = useCallback(
    (target: Page | WorkspaceView | "bookmarks") => {
      setShowProjects(false);
      if (
        target === "bookmarks" ||
        target === "home" ||
        target === "contexts" ||
        target === "workflows" ||
        target === "schedules"
      ) {
        setActivity(undefined);
        setView((current) => (target === current && target === "contexts" ? undefined : target));
      } else {
        setPage(target, true);
      }
    },
    [setPage],
  );
  useEffect(() => {
    if (requestedView && !view) setView(undefined);
    else if (heading.current) {
      if (!gate) heading.current.focus();
    }
    // Closing a view removes its focused control. The composer was hidden until now.
    else if (document.activeElement === document.body) focusPrompt();
  }, [requestedView, view, gate]);
  useEffect(() => {
    setView((current) => (current === "home" || typeof current === "object" ? current : undefined));
  }, [selected]);
  useEffect(() => {
    if (!openWorkflow) return;
    host.chats.setState({ openWorkflow: undefined });
    const state = host.chats.getState();
    if (!manageHost || state.disconnected || !isWaiting(state.workflows, openWorkflow)) return;
    setPage(undefined);
    setShowProjects(false);
    setActivity(undefined);
    setView({ ...openWorkflow });
  }, [host, openWorkflow, manageHost, setPage]);
  useEffect(() => {
    // An earlier click can deliver its snapshot after activity opens.
    // Dismiss on the next navigation, not on an intermediate selection.
    const stop = onNavigate(() => {
      setActivity(undefined);
      setView((current) => (typeof current === "object" ? undefined : current));
    });
    return () => {
      stop();
    };
  }, [onNavigate]);
  const openActivity = useCallback(
    (id: string) => {
      setShowProjects(false);
      setView(undefined);
      // A previous switch can still arrive while this row looks selected.
      void selectThread(id);
      setActivity(id);
    },
    [selectThread],
  );
  return {
    page,
    shortcutVisit,
    beforePageChange,
    setPage,
    features,
    view,
    gate,
    heading,
    showProjects,
    setShowProjects,
    showChat,
    navigate,
    openActivity,
  };
}

export function Breadcrumbs({ thread, project }: { thread: Thread; project: string }) {
  const { selectThread } = useChatActions();
  const threads = useChats((s) => s.threads);
  const path: Thread[] = [];
  const seen = new Set([thread.id]);
  let id = thread.parentId;
  while (id && !seen.has(id)) {
    const ancestor = threads[id];
    if (!ancestor) break;
    seen.add(id);
    path.push(ancestor);
    id = ancestor.parentId;
  }
  path.reverse();
  const title = conversationTitle(threads, thread);
  const trail = [project, ...path.map((t) => t.title), title].join(" › ");
  return (
    <nav className="crumb" aria-label="Thread path" title={trail}>
      <span dir="auto" title={thread.workspace}>
        {project}
      </span>
      {thread.worktreeBranch && (
        <span className="crumb-branch" title={thread.worktreeBranch}>
          <GitBranch aria-label="Git worktree" />
          {thread.worktreeBranch}
        </span>
      )}
      <ChevronRight />
      {path.length > 3 && (
        <Menu.Root modal={false}>
          <Menu.Trigger className="icon" aria-label="Earlier threads" title={trail}>
            <Ellipsis />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content className="popup" sideOffset={6}>
              {path.slice(0, -3).map((t) => (
                <Menu.Item key={t.id} onSelect={() => void selectThread(t.id)}>
                  <bdi>{t.title}</bdi>
                </Menu.Item>
              ))}
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      )}
      {path.slice(-3).map((t) => (
        <Fragment key={t.id}>
          <button
            className="text-action"
            aria-label={(t.id === thread.parentId ? "Open parent thread, " : "Open ") + t.title}
            dir="auto"
            title={t.title}
            onClick={() => void selectThread(t.id)}
          >
            {t.title}
          </button>
          <ChevronRight />
        </Fragment>
      ))}
      <strong dir="auto" aria-current="page" title={trail}>
        {title}
      </strong>
    </nav>
  );
}
