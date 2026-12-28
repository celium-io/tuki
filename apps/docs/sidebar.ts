export type SidebarItem = string | { label: string; collapsed?: boolean; items: SidebarItem[] };

// Every page in src/content/docs must appear here once. The repository documentation tests check this list.
export const sidebar: SidebarItem[] = [
  {
    label: "Start",
    items: ["index", "nightly", "quickstart", "agents/setup"],
  },
  {
    label: "Run more at once",
    items: [
      "guides/projects",
      "guides/threads",
      "guides/queue",
      "agents/delegation",
      "guides/board",
      "guides/worktrees",
      "guides/project-actions",
      "guides/workflows",
      "guides/scheduled-tasks",
    ],
  },
  {
    label: "Talk to your agents",
    items: [
      "guides/messages",
      "guides/plans",
      "guides/dictation",
      "guides/prompts",
      "guides/attachments",
      "guides/side-chats",
      "guides/handoffs",
    ],
  },
  {
    label: "Check the work",
    items: [
      "agents/permissions",
      "guides/files-and-git",
      "guides/remotes",
      "guides/merge",
      "guides/github",
      "guides/terminal",
      "guides/browser",
      "guides/previews",
      "guides/activity",
      "guides/usage",
    ],
  },
  {
    label: "Use it anywhere",
    items: ["guides/phone", "desktop-and-web", "guides/headless"],
  },
  {
    label: "Look it up",
    collapsed: true,
    items: [
      "reference/features",
      "guides/settings",
      "reference/shortcuts",
      "agents/models",
      "agents/registry",
      "agents/sessions",
      "agents/context-unifier",
      "agents/tools",
      "reference/compatibility",
      "reference/configuration",
      "guides/backups",
      "troubleshooting",
    ],
  },
];
