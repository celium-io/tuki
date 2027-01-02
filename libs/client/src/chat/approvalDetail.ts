import type { ServerMessage } from "@tuki/protocol";

type Request = Extract<ServerMessage, { type: "permission" }>;
// Some agents use the command itself as the title. Only collapse an exact
// duplicate. Never discard additional arguments or reinterpret partial input.
export function commandDetail(request: Request) {
  const { title, detail, presentation } = request;
  if (!title.trim() || request.hasInput === false) return;
  if (presentation === "command") {
    if (("\n" + detail + "\n").includes("\n" + title + "\n")) return detail;
    return;
  }
  if (presentation || !detail.startsWith("{")) return;
  // Keep escape sequences visible for control characters and retain any
  // additional fields verbatim, including numbers outside JS precision.
  if (
    detail === JSON.stringify({ command: title }) &&
    !/[\p{Cc}\p{Cf}]/u.test(title.replaceAll("\n", ""))
  )
    return title;
  try {
    if (JSON.parse(detail).command === title) return detail;
  } catch {
    // Leave malformed and truncated inputs untouched.
  }
}

const actions = new Map([
  ["mcp__tuki__html_preview", "Preview HTML"],
  ["mcp__tuki__html_render", "Publish a visual in chat"],
  ["mcp__tuki__tuki_tasks", "Manage tasks"],
  ["mcp__tuki__delegate_tasks", "Delegate tasks"],
  ["mcp__tuki__task_group_wait", "Wait for delegated tasks"],
]);

// Only summarize the host's explicit tool presentation. A command, truncated
// request, or ordinary JSON from another source must keep its original view.
export function toolDetail(request: Request) {
  if (request.presentation !== "tool" && request.presentation !== "workspaceTool") return;
  try {
    const { description, subject } = JSON.parse(
      request.detail,
      (_key, value, context?: { source: string }) => {
        if (
          typeof value === "number" &&
          !Number.isSafeInteger(value) &&
          context?.source !== String(value)
        )
          throw new Error("Show original number");
        return value;
      },
    );
    const { name, rawInput, title: callTitle, kind } = subject.toolCall;
    const missing =
      rawInput == null &&
      kind === "execute" &&
      typeof description === "string" &&
      !!description.trim();
    if (
      subject.type !== "tool_call" ||
      (name == null ? !missing : typeof name !== "string" || !name.trim()) ||
      (callTitle != null && typeof callTitle !== "string") ||
      (!missing && (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput))) ||
      (description != null && typeof description !== "string")
    )
      return;
    const title = actions.get(name);
    return {
      title: title ?? request.title,
      callTitle: callTitle !== request.title && callTitle !== title ? callTitle : undefined,
      name,
      missing,
      description,
      fields: Object.entries(rawInput ?? {}).map(([key, value]) => ({
        key,
        text: typeof value === "string" && value.trim() ? value : JSON.stringify(value, null, 2),
        source:
          (name === "mcp__tuki__html_preview" || name === "mcp__tuki__html_render") &&
          key === "html" &&
          typeof value === "string",
      })),
    };
  } catch {
    return;
  }
}

function displayPath(path: string, root: string) {
  const windows = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(root);
  const normalize = (s: string) => (windows ? s.replaceAll("\\", "/") : s);
  const prefix = normalize(root).replace(/\/+$/, "") + "/";
  const value = normalize(path);
  if (!root || !value.startsWith(prefix) || value.split("/").includes("..")) return path;
  return value.slice(prefix.length) || path;
}

export function patchSummary(text: string, root: string) {
  const lines = text.split("\n");
  const result: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const match = /^(modify|add|delete|move|copy) (.+)$/.exec(line);
    if (!match) {
      result.push(line);
      continue;
    }
    const [, operation, path] = match;
    const paths = operation === "move" || operation === "copy" ? path!.split(" -> ") : [path!];
    if (paths.length > 2 || paths.some((p) => !p)) {
      result.push(line);
      continue;
    }
    result.push(operation + " " + paths.map((p) => displayPath(p, root)).join(" -> "));
    if (paths.length !== 1) continue;
    // A Git header may disagree with the operation, contain mode changes,
    // or describe a second file. Fold only an exact redundant header.
    for (const name of [path!, JSON.stringify(path)]) {
      if (lines[i + 1] !== "diff --git " + name + " " + name) continue;
      const mode =
        operation === "add"
          ? "new file mode 100644"
          : operation === "delete"
            ? "deleted file mode 100644"
            : "";
      const offset = mode && lines[i + 2] === mode ? 1 : 0;
      const before = operation === "add" ? "/dev/null" : name;
      const after = operation === "delete" ? "/dev/null" : name;
      if (
        lines[i + 2 + offset]?.replace(/\t$/, "") === "--- " + before &&
        lines[i + 3 + offset]?.replace(/\t$/, "") === "+++ " + after &&
        lines[i + 4 + offset]?.startsWith("@@ ")
      ) {
        if (offset) result.push(mode);
        i += 3 + offset;
        break;
      }
    }
  }
  return result.join("\n");
}
