import type { MutationSuite } from "../mutation-case.ts";

export const status: MutationSuite = {
  name: "status",
  rust: [
    {
      file: "agent/work.rs",
      from: /if kind == "tool" \{\s*"pending"\s*\} else \{\s*"in_progress"\s*\}/,
      to: '"in_progress"',
      test: "preview_items_stream_and_cancel_independently",
      label: "pending status",
      message: "tool status after patch",
      spec: "apps/server/tests/websocket.rs",
    },
  ],
};

const versions = [
  ["v1", "agent/management.rs"],
  ["v2", "agent/preview/management.rs"],
] as const;
export const providers: MutationSuite = {
  name: "providers",
  dependencies: ["apps/server/tests/websocket.rs"],
  rust: versions.flatMap(([version, file]) =>
    (
      [
        ["set", /cx\.request\(request\)\s*\.await\s*\.map_err\(provider_change_failed\)\?;/],
        [
          "disable",
          /cx\.request\(\w+::DisableProviderRequest::new\([^\n;]+?\)\)\s*\.await\s*\.map_err\(provider_change_failed\)\?;/,
        ],
      ] as const
    ).map(([method, from]) => ({
      file,
      from,
      to: "",
      spec: "apps/server/tests/websocket/providers.rs",
      test: "providers::provider_changes_refresh_the_effective_route_in_both_versions",
      label: version + " providers/" + method,
      message: "https://example.org/v1",
    })),
  ),
};
export const sessions: MutationSuite = {
  name: "sessions",
  dependencies: ["apps/server/tests/websocket.rs"],
  rust: versions.flatMap(([version, file]) =>
    ["Archive", "Unarchive", "Delete"].map((request) => {
      const operation = request.toLowerCase();
      return {
        file,
        from: new RegExp(
          String.raw`cx\.request\(\w+::${request}SessionRequest::new\(\w+\.clone\(\)\)\)\s*\.await\s*\.map_err\(session_change_failed\)\?;`,
        ),
        to: "",
        spec: "apps/server/tests/websocket/sessions.rs",
        test: "sessions::session_changes_update_the_list_in_both_versions",
        label: version + " session/" + operation,
        message: "session list after " + version + " " + operation,
      };
    }),
  ),
};
