import { shared, type MutationSuite } from "../mutation-case.ts";

const projectsClientTest = "apps/server/tests/integration/projects/projects.test.ts";

export const projects: MutationSuite = {
  name: "projects",
  dependencies: [
    "libs/testing/peers/own-suggestions.ts",
    "apps/server/src/runtime/conversations/new_thread.rs",
  ],
  client: [
    {
      spec: projectsClientTest,
      file: "runtime/projects/removal.rs",
      from: "self.hide_project(root.to_owned(), &self.project_roots(id));",
      to: "let _ = id;",
      pattern: "^removing a project keeps",
      messages: ["Keep removed project hidden across restart"],
    },
    {
      spec: projectsClientTest,
      file: shared.sqlite,
      from: "UPDATE project_folders SET data=? WHERE root=?",
      to: "UPDATE project_folders SET data=coalesce(data, ?) WHERE root=?",
      pattern: "^scratch promotion preserves",
      messages: ["Promoted project identity persisted"],
    },
    {
      spec: projectsClientTest,
      file: shared.preferences,
      from: 'apply_override(&mut prefs, "projectIcons", root, icon);',
      to: 'apply_override(&mut prefs, "projectIcons", root, icon.or(Some(None)));',
      pattern: "^project display edits preserve",
      messages: ["Clearing a project title preserves its icon"],
    },
    {
      spec: projectsClientTest,
      file: shared.conversations,
      from: 'self.composer.is_none() || !next.fields["setup"].is_null()',
      to: "true",
      pattern: "^choosing a provider keeps a blank composer private",
      messages: ["Provider selection must stay private"],
    },
  ],
};

export const projectContext: MutationSuite = {
  name: "project-context",
  client: [
    {
      spec: "apps/server/tests/integration/projects/project-context.test.ts",
      file: shared.agent,
      from: "launch.project_instructions.take()",
      to: "launch.project_instructions.take().filter(|_| false)",
      pattern: "^v[12] sends project rules",
      messages: [
        "v1 wire prompt must include project rules",
        "v2 wire prompt must include project rules",
      ],
    },
  ],
};

const worktreesClientTest = "apps/server/tests/integration/projects/worktrees.test.ts";

export const worktrees: MutationSuite = {
  name: "worktrees",
  client: [
    {
      spec: worktreesClientTest,
      file: shared.git,
      from: "&& incomplete_status(&summary)",
      to: "&& false",
      pattern: "^an incomplete Git scan cannot authorize checkout removal$",
      messages: ["Never report an incomplete scan as clean"],
    },
    {
      spec: worktreesClientTest,
      file: shared.worktrees,
      from: 'Some("A thread still uses this checkout. Check archived threads too.")',
      to: 'Some("Checkout in use.")',
      pattern: "^checkout removal explains the live blocker before any removal request$",
      messages: ["Identify the linked thread before removal"],
    },
    {
      spec: worktreesClientTest,
      file: shared.worktrees,
      from: ".find(|row| row.target.path == path)",
      to: ".find(|_| false)",
      pattern: "^Git refusal keeps a registered checkout available for retry$",
      messages: ["Keep a registered worktree after Git refuses removal"],
    },
    {
      spec: worktreesClientTest,
      file: shared.worktrees,
      from: "let mut pending = vec![root];",
      to: "let mut pending = Vec::<PathBuf>::new();",
      pattern: "^a locked file keeps a managed checkout intact and removable after restart$",
      messages: ["A locked file must keep the Git registration"],
      windowsOnly: true,
    },
  ],
  dependencies: [
    "apps/server/src/runtime/projects/removal.rs",
    "apps/server/src/runtime/conversations/history.rs",
  ],
};

const projectActionsClientTest = "apps/server/tests/integration/projects/project-actions.test.ts";

export const projectActions: MutationSuite = {
  name: "project-actions",
  client: [
    {
      spec: projectActionsClientTest,
      file: shared.terminal,
      from: "socket.and_then(|socket| socket.bind(addr))",
      to: "socket.map(drop)",
      pattern: "^a preview never opens an occupied port",
      messages: ["Never open an existing listener"],
    },
    {
      spec: projectActionsClientTest,
      file: "runtime/projects/project_actions/verification.rs",
      from: "|| state != self.record.checkout",
      to: "",
      pattern: "^linked pull results use the trusted action",
      messages: ["a successful process cannot hide a checkout edit"],
    },
  ],
};
