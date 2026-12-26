export type SidebarItem = string | { label: string; collapsed?: boolean; items: SidebarItem[] };

// Every page in src/content/docs must appear here once. The repository documentation tests check this list.
export const sidebar: SidebarItem[] = [
  {
    label: "Get started",
    items: ["index", "quickstart", "nightly", "agents/setup"],
  },
  {
    label: "Guides",
    items: [
      {
        label: "Conversations",
        collapsed: true,
        items: [
          "guides/projects",
          "guides/threads",
          "guides/activity",
          "guides/messages",
          "guides/attachments",
          "guides/queue",
          "guides/side-chats",
          "guides/handoffs",
        ],
      },
      {
        label: "Working with agents",
        collapsed: true,
        items: [
          "agents/permissions",
          "agents/delegation",
          "agents/registry",
          "agents/sessions",
          "agents/context-unifier",
          "agents/tools",
          "reference/compatibility",
        ],
      },
      {
        label: "Files and tools",
        collapsed: true,
        items: [
          "guides/files-and-git",
          "guides/project-actions",
          "guides/terminal",
          "guides/browser",
          "guides/previews",
        ],
      },
      {
        label: "Git and GitHub",
        collapsed: true,
        items: ["guides/remotes", "guides/worktrees", "guides/github"],
      },
      {
        label: "Your workspace",
        collapsed: true,
        items: [
          "guides/settings",
          "guides/backups",
          "guides/scheduled-tasks",
          "guides/workflows",
          "guides/usage",
          "desktop-and-web",
          "guides/headless",
          "guides/phone",
          "reference/configuration",
        ],
      },
    ],
  },
  {
    label: "Help",
    items: ["reference/features", "reference/shortcuts", "troubleshooting"],
  },
];
