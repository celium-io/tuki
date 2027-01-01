import { join } from "node:path";
import { appendFileSync, existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
const flag = process.argv[2] ?? "";
const sessionLog = process.env.TUKI_TEST_SESSION_LOG;
const importLog = process.env.TUKI_TEST_IMPORT_LOG;
const manage = flag.startsWith("--manage") || !!sessionLog;
const holdChange = flag.startsWith("--manage-pending-");
let changeDir: string | undefined;
type Session = { sessionId: string; title: string; archived?: boolean };
const neighbor: Session = { sessionId: "neighbor", title: "Neighbor" };
const sessionChanges = flag === "--manage-disabled" ? {} : { archive: {}, delete: {} };
let saved: Session | undefined = {
  sessionId: "previous",
  title: "Saved",
  archived: false,
};
let reads = 0;
const projectContext = flag === "--project-context" || flag === "--reject-project-context";
const projectCapabilities = projectContext ? { systemPrompt: { mode: { override: {} } } } : {};
const inspectFixture = flag.startsWith("--inspect-");
const inspectRoots = (cwd: string) => [join(cwd, "docs"), join(cwd, "tests")];
const inspectCapabilities = inspectFixture
  ? {
      options: flag === "--inspect-disabled" ? undefined : {},
      status: undefined,
      additionalDirectories: flag === "--inspect-roots" ? {} : undefined,
    }
  : {};
type Provider = {
  providerId: string;
  supported: string[];
  required: boolean;
  current?: { apiType: string; baseUrl: string };
  _meta?: Record<string, string>;
};
const primary: Provider = {
  providerId: "primary",
  supported: ["openai"],
  required: true,
  current: { apiType: "openai", baseUrl: "https://primary.example/v1" },
};
const local: Provider = {
  providerId: "local",
  supported: ["openai"],
  required: false,
};
let providerReads = 0;
let terminalId;
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
const send = (m: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
const reply = (id: string | number, result: unknown) => send({ id, result });
function mcp(id: string, method: string, params: object = {}, serverId = "tuki") {
  send({
    method: "mcp/message",
    id,
    params: {
      serverId,
      requestId: id,
      method,
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
        ...params,
      },
    },
  });
}
const update = (sessionId: string, sessionUpdate: string, fields: object) =>
  send({
    method: "session/update",
    params: { sessionId, update: { sessionUpdate, ...fields } },
  });
const permission = (sessionId: string, id: string) =>
  send({
    id,
    method: "session/request_permission",
    params: {
      sessionId,
      toolCall: { toolCallId: "same" },
      options: [{ optionId: "ok", name: "Allow", kind: "allow_once" }],
    },
  });
const child = (parent: string, id: string) =>
  update(parent, "subagent_update", {
    sessionId: id,
    title: id,
    state: { state: "running" },
    capabilities: { cancel: {} },
  });
const version =
  flag === "--listing-only" || (manage && flag.endsWith("-v1"))
    ? "v1"
    : (process.argv[3] ??
      process.env.TUKI_TEST_WORKFLOW_ACP ??
      process.env.TUKI_TEST_PROVIDER_ACP ??
      "v2");
const safeMode = flag === "--codex-mode" ? "read-only" : "default";
const inheritedMode = flag === "--codex-mode" ? "agent" : "auto";
const modeOptions = (currentValue: string) => [
  {
    configId: "mode",
    name: "Mode",
    type: "select",
    currentValue,
    options: (flag === "--unsafe-mode" ? ["auto"] : [inheritedMode, safeMode]).map((value) => ({
      value,
      name: value,
    })),
  },
];
let preview = false,
  pending;
let stream: ReturnType<typeof setInterval> | undefined;
let checking = false;
let waitingForStop: number | undefined;
const reportJobs = () =>
  update("root", "state_update", {
    state: "idle",
    background: [
      ...(stream ? [{ type: "terminal", terminalId: "tests" }] : []),
      ...(checking ? [{ type: "subagent", sessionId: "review" }] : []),
    ],
  });
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params: p, result } = JSON.parse(line);
  if (process.argv[4] && method) {
    appendFileSync(
      process.argv[4],
      (method === "initialize" ? "v" + p.protocolVersion : method) + "\n",
    );
  }
  if (flag.startsWith("--lost-") && method === "session/prompt") {
    const session = flag === "--lost-other" ? "other" : p.sessionId;
    const suffix = flag === "--lost-quoted" ? " private trailing text" : "";
    const message = `Session ${session} had no messages yet and was lost when the Codex app-server restarted. Start a new session.${suffix}`;
    send({
      id,
      error: { code: -32603, message, data: { secret: "private data" } },
    });
    continue;
  }
  if (
    flag === "--error-" + method &&
    (method !== "initialize" || p.protocolVersion === (version === "v1" ? 1 : 2))
  ) {
    const code = method === "session/new" ? -32000 : method === "session/resume" ? -32002 : -32602;
    send({
      id,
      error: {
        code,
        message: "private adapter error",
        data: { secret: "private data" },
      },
    });
    continue;
  }
  if (method === "initialize") {
    preview = p.protocolVersion === 2;
    if (preview) assert.equal(p.capabilities.session.tokenUsage, undefined);
    else assert.deepEqual(p.clientCapabilities.session.tokenUsage, {});
    if (preview && flag === "--init-error") {
      send({ id, error: { code: -32602, message: "Invalid client settings" } });
      continue;
    }
    if (preview && flag === "--unsupported") {
      send({
        id,
        error: {
          code: -32022,
          message: "Unsupported protocol version",
          data: { requested: 2, supported: [3] },
        },
      });
      continue;
    }
    if (preview && flag === "--bad-version") {
      reply(id, { protocolVersion: 3 });
      continue;
    }
    if (preview && version === "v1") {
      reply(id, { protocolVersion: 1, agentCapabilities: {} });
      continue;
    }
    if (preview) {
      assert.ok(p.capabilities.session.commands.skill);
      if (flag === "--account" || flag === "--login-form") {
        assert.ok(p.capabilities.auth.terminal);
        reply(id, {
          protocolVersion: 2,
          info: { name: "account", version: "1" },
          authMethods: [{ type: "agent", methodId: "test", name: "Test login" }],
          capabilities: {
            auth: { status: {} },
            quota: {},
            session: { prompt: { skill: {} } },
          },
        });
        continue;
      }
      if (flag === "--form") {
        assert.ok(p.capabilities.elicitation.form);
        assert.ok(p.capabilities.elicitation.url);
      }
      reply(id, {
        protocolVersion: 2,
        info: { name: "preview", version: "1" },
        capabilities: {
          providers: flag === "--no-providers" ? undefined : {},
          session: {
            ...sessionChanges,
            ...(flag.startsWith("--settings-") ? { fork: {} } : {}),
            ...projectCapabilities,
            status: {},
            title: {},
            options: {},
            ...inspectCapabilities,
            prompt: {
              skill: flag === "--no-skills" ? undefined : flag === "--inline" ? { inline: {} } : {},
              ...(flag === "--rich" ? { image: {}, audio: {}, embeddedContext: {} } : {}),
            },
            ...(flag === "--no-mcp" ? {} : { mcp: { acp: {} } }),
          },
        },
      });
    } else {
      assert.ok(p.clientCapabilities.session.promptSuggestions.image);
      assert.ok(p.clientCapabilities.fs.readTextFile);
      assert.ok(p.clientCapabilities.fs.writeTextFile);
      assert.ok(p.clientCapabilities.terminal);
      assert.ok(p.clientCapabilities.auth.terminal);
      reply(id, {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession:
            projectContext || ["--replay", "--load-only", "--settings-import"].includes(flag),
          sessionCapabilities: {
            list: {},
            ...(manage ? { status: {}, title: {}, ...sessionChanges } : {}),
            ...projectCapabilities,
            options: flag === "--listing-only" ? undefined : {},
            ...inspectCapabilities,
            ...(["--load-only", "--listing-only"].includes(flag) ? {} : { resume: {} }),
            fork: {},
          },
          providers: flag === "--no-providers" ? undefined : {},
          mcpCapabilities:
            flag === "--no-mcp"
              ? {}
              : {
                  http: true,
                  sse: true,
                  acp: flag === "--mcp" || flag === "--workspace",
                },
        },
      });
    }
  } else if (method === "session/close") {
    reply(id, {});
  } else if (
    method === "session/new" ||
    method === "session/load" ||
    method === "session/resume" ||
    method === "session/fork"
  ) {
    if (projectContext) {
      assert.equal(preview, version === "v2");
      const { cwd, sessionId, replayFrom, systemPrompt, additionalDirectories } = p;
      assert.ok(process.env.TUKI_TEST_CONTEXT_LOG);
      appendFileSync(
        process.env.TUKI_TEST_CONTEXT_LOG,
        JSON.stringify({
          method,
          version,
          cwd,
          sessionId,
          replayFrom,
          codexHome: process.env.CODEX_HOME,
          systemPrompt,
          additionalDirectories,
        }) + "\n",
      );
      if (flag === "--reject-project-context") {
        send({
          id,
          error: { code: -32602, message: JSON.stringify(systemPrompt) },
        });
        continue;
      }
      if (replayFrom) update(sessionId, "replay_complete", {});
    }
    if (flag === "--login-form") {
      assert.equal(method, "session/new");
      assert.equal(p.sessionId, undefined);
      assert.equal(p.systemPrompt, undefined);
    }
    if (preview && flag === "--session-error") {
      send({ id, error: { code: -32602, message: "Invalid session" } });
      continue;
    }
    if (["--negotiate", "--workspace", "--no-mcp"].includes(flag))
      assert.equal(preview, version === "v2");
    const openingLog = flag.startsWith("--manage-fork-")
      ? join(p.cwd, flag, "source.jsonl")
      : importLog;
    if (openingLog && method !== "session/new") {
      assert.equal(method, "session/resume");
      assert.equal(p.sessionId, "previous");
      assert.deepEqual(p.replayFrom, preview ? { type: "start" } : undefined);
      appendFileSync(
        openingLog,
        JSON.stringify({
          version,
          method,
          sessionId: p.sessionId,
          replayFrom: p.replayFrom,
        }) + "\n",
      );
      if (preview) {
        update(p.sessionId, "agent_message", {
          messageId: "history",
          content: [{ type: "text", text: "Recovered transcript" }],
        });
      }
      const deadline = Date.now() + 30_000;
      while (existsSync(openingLog + ".hold") && Date.now() < deadline) await delay(10);
      if (preview) {
        update(p.sessionId, "replay_complete", {});
      }
      reply(id, {
        configOptions: [
          {
            [preview ? "configId" : "id"]: "model",
            name: "Model",
            type: "select",
            currentValue: "resumed",
            options: [{ value: "resumed", name: "Resumed" }],
          },
        ],
      });
      continue;
    }
    if (flag === "--load-only") {
      assert.equal(method, "session/load");
      child("root", "child");
      update("child", "agent_message_chunk", {
        content: { type: "text", text: "old" },
      });
      reply(id, {});
      update("child", "agent_message_chunk", {
        content: { type: "text", text: "live" },
      });
      permission("child", "live");
      continue;
    }
    if (flag === "--no-mcp") {
      assert.deepEqual(p.mcpServers, preview ? undefined : []);
      pending = id;
      mcp("unsolicited", "tools/list");
      continue;
    }
    if (flag === "--mcp" || flag === "--workspace") {
      assert.equal(p.mcpServers[0].type, "acp");
      assert.equal(p.mcpServers[0].serverId, "tuki");
    }
    if (flag.startsWith("--settings-")) {
      const operation = flag.slice("--settings-".length);
      const expected: string = operation === "import" ? (preview ? "resume" : "load") : operation;
      assert.equal(method, "session/" + expected);
      if (operation !== "new") assert.equal(p.sessionId, "root");
      assert.deepEqual(p.configOptions, [
        {
          configId: "model",
          value: "plus",
          ...(preview ? { type: "id" } : {}),
          _meta: { source: "fixture" },
        },
        { configId: "fast", type: "boolean", value: false },
      ]);
      if (operation === "import" && preview) {
        assert.deepEqual(p.replayFrom, { type: "start" });
        update("root", "replay_complete", {});
      } else assert.ok(!p.replayFrom);
      // Echo effective settings, so the socket must deliver both kinds to the client.
      const key = preview ? "configId" : "id";
      reply(id, {
        ...(["fork", "new"].includes(operation) ? { sessionId: "created" } : {}),
        configOptions: [
          {
            [key]: "model",
            type: "select",
            name: "Model",
            currentValue: p.configOptions[0].value,
            options: [{ value: "plus", name: "Plus" }],
          },
          {
            [key]: "fast",
            type: "boolean",
            name: "Fast",
            currentValue: p.configOptions[1].value,
          },
        ],
      });
      continue;
    }
    if (flag === "--resume-running") {
      assert.equal(method, "session/resume");
      if (p.replayFrom) update("root", "replay_complete", {});
      update("root", "state_update", { state: "running" });
      reply(id, {});
      continue;
    }
    if (flag === "--child-replay") {
      assert.deepEqual(p.replayFrom, { type: "start" });
      child("root", "worker");
      update("worker", "agent_message", {
        messageId: "shared",
        content: [{ type: "text", text: "From history" }],
      });
      update("root", "replay_complete", {});
      reply(id, {});
      update("worker", "agent_message_chunk", {
        messageId: "shared",
        content: { type: "text", text: " and live" },
      });
      continue;
    }
    if (flag === "--v2-history") {
      assert.deepEqual(p.replayFrom, { type: "start" });
      update("root", "available_commands_update", {
        availableCommands: [{ type: "skill", name: "old", description: "Historical skill" }],
      });
      update("root", "agent_message", {
        messageId: "old",
        content: [{ type: "text", text: "Recovered" }],
      });
      update("root", "replay_complete", {});
      reply(id, {
        configOptions: [
          {
            configId: "model",
            name: "Model",
            type: "select",
            currentValue: "a",
            options: [
              {
                groupId: "local",
                name: "Local",
                options: [{ value: "a", name: "A" }],
              },
            ],
          },
        ],
      });
      continue;
    }
    if (preview && flag.endsWith("-mode")) {
      reply(id, {
        sessionId: "root",
        configOptions: modeOptions(inheritedMode),
      });
      continue;
    }
    if (flag === "--mode") {
      reply(id, {
        sessionId: "root",
        configOptions: [
          {
            id: "mode",
            name: "Mode",
            type: "select",
            currentValue: "default",
            options: ["default", "project-review"].map((value) => ({
              value,
              name: value,
            })),
          },
        ],
      });
      continue;
    }
    if (flag === "--form") {
      pending = id;
      send({
        method: "elicitation/create",
        id: "wrong",
        params: {
          requestId: "unknown",
          mode: "form",
          message: "Stale",
          requestedSchema: { type: "object", properties: {} },
        },
      });
      continue;
    }
    if (flag === "--replay") {
      assert.equal(p.configOptions[0].value, "test");
      if (method === "session/load") {
        child("root", "child");
        update("child", "agent_message_chunk", {
          content: { type: "text", text: "Historical" },
        });
        update("root", "user_message_chunk", {
          content: { type: "image", mimeType: "image/png", data: "AQ==" },
        });
      }
    } else if (p.configOptions?.length) {
      assert.equal(p.configOptions[0].configId, "model");
      assert.equal(p.configOptions[0].value, "test");
      assert.deepEqual(
        p.mcpServers.map((s: { name: string }) => s.name),
        ["docs", "stream", "local"],
      );
    }
    const privateSession =
      flag.startsWith("--manage-private-") && existsSync(join(p.cwd, flag, "prepare-listed"));
    reply(id, {
      sessionId: privateSession ? "previous" : "root",
      ...(flag === "--workspace" && process.env.TUKI_TEST_WORKSPACE_MODE === "plan"
        ? {
            configOptions: [
              {
                ...(preview ? { configId: "mode" } : { id: "mode" }),
                type: "select",
                name: "Mode",
                currentValue: "plan",
                options: [{ value: "plan", name: "Plan" }],
              },
            ],
          }
        : {}),
      ...(preview && flag !== "--omit-commands"
        ? {
            availableCommands: [
              {
                type: "skill",
                name: "review",
                description: "Review changes",
                path:
                  flag === "--contexts"
                    ? join(p.cwd, ".agents", "skills", "review", "SKILL.md")
                    : undefined,
              },
            ],
          }
        : {}),
    });
    if (flag === "--workspace") mcp("workspace-list", "tools/list");
  } else if (id === "unsolicited") {
    assert.equal(result.error?.code, -32603);
    reply(pending, { sessionId: "root" });
  } else if (id === "workspace-list") {
    assert.equal(result.result.cacheScope, "private");
    assert.ok(result.result.tools.some((t: { name: string }) => t.name === "tuki_settings_update"));
  } else if (id === "workspace-call") {
    const output = result.result;
    assert.equal(output.resultType, "complete");
    const text = output.content[0].text;
    const content = {
      type: "text",
      text: output.isError ? JSON.stringify({ error: text }) : text,
    };
    if (preview) {
      update("root", "agent_message", {
        messageId: String(pending),
        content: [content],
      });
      update("root", "state_update", { state: "idle", stopReason: "end_turn" });
    } else {
      update("root", "agent_message_chunk", { content });
      reply(pending, { stopReason: "end_turn" });
    }
  } else if (method === "session/set_config_option" && preview && flag.endsWith("-mode")) {
    assert.equal(p.sessionId, "root");
    assert.equal(p.configId, "mode");
    assert.equal(p.type, "id");
    assert.equal(p.value, safeMode);
    reply(id, {
      configOptions: modeOptions(flag === "--mismatch-mode" ? inheritedMode : safeMode),
    });
  } else if (method === "session/set_config_option" && flag === "--mode") {
    assert.equal(p.value, "project-review");
    reply(id, {
      configOptions: [
        {
          id: "mode",
          name: "Mode",
          type: "select",
          currentValue: p.value,
          options: [{ value: p.value, name: "Project review" }],
        },
      ],
    });
  } else if (
    (method === "session/status" && flag === "--manage-status-error") ||
    (method === "session/options" && flag === "--manage-options-error") ||
    (method === "session/set_title" && flag === "--manage-title-error")
  ) {
    assert.equal(p.sessionId, method === "session/set_title" ? "root" : "previous");
    send({ id, error: { code: -32603, message: "private agent error" } });
  } else if (method === "session/status" && flag === "--status") {
    assert.equal(p.sessionId, "previous");
    reply(id, {
      status: "open",
      state: {
        state: "requires_action",
        background: [{ type: "terminal", terminalId: "build" }],
      },
    });
  } else if (method === "session/status") reply(id, { status: "saved" });
  else if (method === "session/set_title") reply(id, { title: p.title.trim() });
  else if (method === "session/options" && inspectFixture) {
    assert.equal(p.sessionId, "previous");
    assert.notEqual(flag, "--inspect-disabled");
    const expected = flag === "--inspect-roots" ? inspectRoots(p.cwd) : [];
    if (JSON.stringify(p.additionalDirectories ?? []) !== JSON.stringify(expected)) {
      send({
        id,
        error: {
          code: -32602,
          message: "Wrong additionalDirectories for the selected session",
        },
      });
      continue;
    }
    reply(id, {
      configOptions: [
        {
          [preview ? "configId" : "id"]: "model",
          name: "Model",
          type: "select",
          currentValue: "local",
          options: [{ value: "local", name: "Local" }],
        },
      ],
      ...(preview
        ? {
            availableCommands: [
              { type: "command", name: "tidy", description: "Tidy code" },
              { type: "skill", name: "outline", description: "Outline files" },
              { type: "_custom", name: "other", description: "Future command" },
            ],
          }
        : {}),
    });
  } else if (method === "session/options") reply(id, { configOptions: [] });
  else if (["session/archive", "session/unarchive", "session/delete"].includes(method)) {
    assert.equal(preview, version === "v2");
    const item: Session | undefined = holdChange && p.sessionId === "neighbor" ? neighbor : saved;
    assert.ok(item && flag !== "--manage-disabled");
    assert.deepEqual(p, { sessionId: item.sessionId });
    if (holdChange) {
      assert.ok(changeDir);
      appendFileSync(
        join(changeDir, "changes.jsonl"),
        JSON.stringify({ method, params: p }) + "\n",
      );
      if (item === saved) {
        const release = join(changeDir, "release");
        const deadline = Date.now() + 15_000;
        while (!existsSync(release) && Date.now() < deadline) await delay(10);
        assert.ok(existsSync(release));
      }
    }
    if (sessionLog)
      appendFileSync(sessionLog, JSON.stringify({ version, method, params: p }) + "\n");
    if (
      flag === "--manage-denied" ||
      (changeDir && item === saved && existsSync(join(changeDir, "deny")))
    ) {
      send({ id, error: { code: -32603, message: "private session error" } });
    } else if (flag === "--manage-malformed") {
      reply(id, "private malformed response");
    } else {
      if (method === "session/delete") {
        assert.equal(item, saved);
        if (changeDir) appendFileSync(join(changeDir, "deleted"), "");
        // The provider committed the deletion but this connection lost its receipt.
        if (flag.startsWith("--manage-pending-loss-")) process.exit(1);
        if (flag.startsWith("--manage-pending-malformed-")) {
          saved = undefined;
          reply(id, "private malformed response");
          continue;
        }
        saved = undefined;
      } else item.archived = method === "session/archive";
      reply(id, {});
    }
  } else if (method === "session/list") {
    if (manage) {
      assert.equal(preview, version === "v2");
      assert.equal(p.archived, flag === "--manage-disabled" ? undefined : "include");
    }
    reads++;
    if (holdChange) {
      changeDir = join(p.cwd, flag);
      if (existsSync(join(changeDir, "deleted"))) saved = undefined;
    }
    const race = flag.startsWith("--manage-list-race-");
    if (race && reads === 2) {
      const release = join(p.cwd, "release-refresh-" + version);
      const deadline = Date.now() + 15_000;
      appendFileSync(join(p.cwd, "refresh-started-" + version), "");
      while (!existsSync(release) && Date.now() < deadline) await delay(10);
      assert.ok(existsSync(release));
    }
    if ((flag === "--manage-list-failure" && reads === 2) || (race && reads === 3)) {
      send({ id, error: { code: -32603, message: "private list error" } });
      continue;
    }
    const sessions = [];
    if (saved && !p.cursor) {
      sessions.push({
        ...saved,
        cwd: p.cwd,
        additionalDirectories: inspectFixture ? inspectRoots(p.cwd) : manage ? [] : [p.cwd],
      });
    }
    if (manage) {
      sessions.push({ ...neighbor, cwd: p.cwd });
      sessions.push({ sessionId: "foreign", cwd: join(p.cwd, "elsewhere") });
    }
    if (flag === "--manage-stale") sessions.push({ sessionId: "root", cwd: p.cwd });
    reply(id, {
      sessions,
      ...(flag === "--manage-stale" && !p.cursor ? { nextCursor: "next" } : {}),
    });
  } else if (method === "auth/login") {
    assert.equal(p.methodId, "test");
    if (flag === "--login-form") {
      pending = id;
      send({
        method: "elicitation/create",
        id: "login-form",
        params: {
          requestId: id,
          mode: "form",
          message: "Account name",
          requestedSchema: {
            type: "object",
            properties: { name: { type: "string" } },
            required: ["name"],
          },
        },
      });
      continue;
    }
    pending = "authenticated";
    reply(id, {});
  } else if (id === "login-form") {
    assert.equal(result.content.name, "Work");
    reply(pending, {});
    pending = "authenticated";
  } else if (method === "auth/logout") {
    pending = "unauthenticated";
    reply(id, {});
  } else if (method === "auth/status") {
    reply(id, {
      state: pending,
      accounts: pending === "authenticated" ? [{ label: "Work", active: true }] : [],
    });
  } else if (method === "quota/status") {
    reply(id, {
      pools: [{ poolId: "work", meters: [{ meterId: "requests", usedPercent: 89 }] }],
    });
  } else if (method === "session/prompt") {
    pending = id;
    const text = p.prompt[0].text;
    if (text === "Run live checks") {
      assert.ok(preview);
      reply(id, { messageId: "checks" });
      update("root", "state_update", { state: "running" });
      update("root", "terminal_update", {
        terminalId: "tests",
        command: "npm test",
        capabilities: { cancel: {} },
      });
      checking = true;
      child("root", "review");
      update("review", "agent_message_chunk", {
        messageId: "result",
        content: { type: "text", text: "Reviewing changes" },
      });
      let line = 0;
      stream = setInterval(() => {
        update("root", "terminal_output_chunk", {
          terminalId: "tests",
          data: Buffer.from(".".repeat(1024) + "\nTest " + ++line + " passed\n").toString("base64"),
        });
      }, 50);
      reportJobs();
      continue;
    }
    if (projectContext) {
      assert.deepEqual(p.prompt, [{ type: "text", text: "Check the outline" }]);
      const content = { type: "text", text: "Outline checked" };
      if (preview) {
        reply(id, { messageId: "user" });
        update("root", "agent_message", {
          messageId: "reply",
          content: [content],
        });
        update("root", "state_update", {
          state: "idle",
          stopReason: "end_turn",
        });
      } else {
        update("root", "agent_message_chunk", { content });
        reply(id, { stopReason: "end_turn" });
      }
      continue;
    }
    if (process.env.TUKI_TEST_WORKFLOW_ACP) {
      assert.equal(preview, version === "v2");
      assert.equal(p.sessionId, "root");
      if (preview) {
        reply(id, { messageId: "workflow-user" });
        update("root", "state_update", { state: "running" });
      }
      update("root", "agent_message_chunk", {
        ...(preview ? { messageId: "workflow-reply" } : {}),
        content: { type: "text", text: "Received: " + text },
      });
      if (preview)
        update("root", "state_update", {
          state: "idle",
          stopReason: "end_turn",
        });
      else reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (flag === "--workflow-background") {
      assert.equal(preview, true);
      assert.equal(text, "start worker");
      reply(id, { messageId: "workflow-user" });
      update("root", "state_update", { state: "running" });
      update("root", "agent_message_chunk", {
        messageId: "workflow-reply",
        content: { type: "text", text: "Work is still running" },
      });
      update("root", "state_update", {
        state: "idle",
        stopReason: "end_turn",
        background: [{ type: "terminal", terminalId: "build" }],
      });
      setTimeout(() => process.exit(0), 1250);
      continue;
    }
    if (
      flag === "--workspace" &&
      preview &&
      text.startsWith("Tuki delegation") &&
      process.env.TUKI_TEST_WAKE_LOG
    ) {
      appendFileSync(process.env.TUKI_TEST_WAKE_LOG, text + "\n");
      // The provider consumed this automatic prompt but exited before the v2 acknowledgement.
      process.exit(0);
    }
    if (flag === "--contexts") {
      reply(id, { messageId: String(id) });
      if (["replace-skills", "change-command", "clear-skills"].includes(text)) {
        update("root", "available_commands_update", {
          availableCommands:
            text === "clear-skills"
              ? []
              : [
                  {
                    type: "skill",
                    name: "outline",
                    description: "Outline files",
                  },
                  {
                    type: "command",
                    name: text === "change-command" ? "updated" : "other",
                    description: "Ordinary command",
                    input: { type: "text", hint: "Skill" },
                  },
                ],
        });
      } else {
        update("root", "agent_message", {
          messageId: "skill-" + id,
          content: [{ type: "text", text: JSON.stringify(p.prompt) }],
        });
      }
      update("root", "state_update", { state: "idle", stopReason: "end_turn" });
      continue;
    }
    if (flag === "--workspace" && text.startsWith("tuki:")) {
      if (preview) {
        reply(id, { messageId: "prompt-" + id });
        update("root", "state_update", { state: "running" });
      }
      mcp("workspace-call", "tools/call", JSON.parse(text.slice(5)));
      continue;
    }
    if (flag === "--login-form") {
      assert.equal(p.sessionId, "root");
      const body = p.prompt
        .map((b: { type: string; name?: string; text?: string }) =>
          b.type === "skill" ? "skill=" + b.name : b.text,
        )
        .join("\n");
      const messageId = String(id);
      reply(id, { messageId });
      update("root", "user_message", {
        messageId,
        content: [{ type: "text", text: body }],
      });
      update("root", "agent_message", {
        messageId: "reply-" + id,
        content: [{ type: "text", text: "Received: " + body }],
      });
      update("root", "state_update", { state: "idle", stopReason: "end_turn" });
      continue;
    }
    if (flag === "--state-held") {
      update("root", "state_update", { state: "requires_action" });
      update("root", "state_update", { state: "_waiting" });
      update("root", "agent_message_chunk", {
        messageId: "m",
        content: { type: "text", text: "Waiting" },
      });
      update("root", "tool_call_update", {
        toolCallId: "same",
        title: "Build",
        status: "in_progress",
        capabilities: { cancel: {} },
      });
      continue;
    }
    if (text === "child-settings") {
      child("root", "worker");
      update("worker", "config_option_update", {
        configOptions: [
          {
            id: "model",
            name: "Model",
            type: "select",
            currentValue: "child",
            options: [{ value: "child", name: "Child" }],
          },
        ],
      });
      update("worker", "available_commands_update", {
        availableCommands: [{ name: "analyze", description: "Analyze changes" }],
      });
      update("root", "subagent_update", {
        sessionId: "worker",
        state: null,
        _meta: { revision: 2 },
      });
      update("root", "subagent_update", {
        sessionId: "worker",
        title: "Historical worker",
      });
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (text === "child-state") {
      reply(id, { messageId: "ask" });
      child("root", "worker");
      const state = {
        state: "requires_action",
        background: [{ type: "terminal", terminalId: "build" }],
      };
      update("unlisted", "state_update", state);
      update("worker", "state_update", state);
      update("root", "subagent_update", { sessionId: "worker", state });
      update("worker", "config_option_update", {
        configOptions: modeOptions(safeMode),
      });
      update("worker", "available_commands_update", {
        availableCommands: [
          {
            type: "command",
            name: "child-only",
            description: "Child action",
            input: { type: "text", hint: "branch name" },
          },
        ],
      });
      continue;
    }
    if (text === "child-snapshots") {
      if (preview) reply(id, { messageId: "ask" });
      const image = { type: "image", mimeType: "image/png", data: "AQ==" };
      const chunk = (owner: string, role: string, content: object, messageId = "shared") =>
        update(owner, role + "_chunk", {
          messageId,
          content,
          _meta: { trace: 1 },
        });
      child("root", "one");
      child("root", "two");
      chunk("one", "agent_message", { type: "text", text: "partial" });
      chunk("two", "user_message", { type: "text", text: "separate" });
      chunk("one", "agent_message", { type: "text", text: "new message" }, "second");
      chunk("one", "agent_message", image);
      if (preview) {
        const replace = (owner: string, fields: object) =>
          update(owner, "agent_message", { messageId: "shared", ...fields });
        replace("unknown", { content: [{ type: "text", text: "injected" }] });
        replace("one", { content: [image], _meta: { revision: 1 } });
        replace("one", { _meta: { revision: 2 } });
        replace("one", { content: null, _meta: null });
        replace("one", { content: [{ type: "text", text: "final" }] });
        const skill = { type: "skill", name: "review" };
        const args = { type: "text", text: "the changes" };
        update("one", "user_message", {
          messageId: "shared",
          content: [skill, args],
        });
        update("root", "user_message", {
          messageId: "ask",
          content: [skill, args],
        });
        chunk("two", "agent_thought", skill);
        chunk("two", "agent_thought", args);
        update("root", "state_update", {
          state: "idle",
          stopReason: "end_turn",
        });
      } else reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (preview && text === "questions") {
      reply(id, { messageId: "question" });
      send({
        method: "elicitation/create",
        id: "url",
        params: {
          sessionId: "root",
          mode: "url",
          url: "https://example.org/auth",
          elicitationId: "one",
          message: "Connect account",
        },
      });
      continue;
    }
    if (flag === "--rich") {
      assert.deepEqual(
        p.prompt.map((b: { type: string }) => b.type),
        ["text", "image", "audio", "resource"],
      );
      reply(id, { messageId: "ok" });
      update("root", "state_update", { state: "idle", stopReason: "end_turn" });
      continue;
    }
    if (text === "totals") {
      if (preview) reply(id, { messageId: "q" });
      update("root", "usage_update", {
        used: 10,
        size: 500,
        cumulativeUsage: {
          totalTokens: 70,
          inputTokens: 50,
          outputTokens: 20,
          models: [{ model: "small", usage: { totalTokens: 70 } }],
        },
      });
      if (preview)
        update("root", "state_update", {
          state: "idle",
          stopReason: "end_turn",
        });
      else reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (["--inline", "--only-leading", "--no-skills"].includes(flag)) {
      const skill = { type: "skill", name: "review" };
      const expected =
        flag === "--inline"
          ? [
              { type: "text", text: "Start " },
              skill,
              { type: "text", text: " then /other " },
              skill,
              { type: "text", text: " now" },
            ]
          : [{ type: "text", text: "Start $review then /other /review now" }];
      assert.deepEqual(p.prompt, expected);
      reply(id, { messageId: "q" });
      update("root", "state_update", { state: "idle", stopReason: "end_turn" });
      continue;
    }
    if (text === "extension") {
      update("unknown", "_test/event", { value: "foreign" });
      update("root", "_test/event", { value: "known", type: "permission" });
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (text === "summaries") {
      reply(id, { messageId: "q" });
      const compact = (fields: object) =>
        update("root", "compaction_update", { compactionId: "c", ...fields });
      compact({
        status: "in_progress",
        summary: [{ type: "text", text: "First" }],
        _meta: { source: 1 },
      });
      update("root", "compaction_summary_chunk", {
        compactionId: "c",
        content: { type: "text", text: " part" },
      });
      compact({ error: "problem", status: "failed" });
      compact({ error: null, _meta: { source: null } });
      compact({ status: "completed", summary: null, _meta: null });
      update("root", "session_message", {
        messageId: "s",
        senderSessionId: "writer",
        recipientSessionId: "editor",
        senderMessageId: "source",
        recipientMessageId: "target",
        content: [
          { type: "text", text: "Review" },
          { type: "image", mimeType: "image/png", data: "AQ==" },
        ],
        _meta: { id: 1 },
      });
      update("root", "session_message", { messageId: "s", _meta: null });
      update("root", "state_update", { state: "idle", stopReason: "end_turn" });
      continue;
    }
    if (text === "patches") {
      reply(id, { messageId: "user" });
      update("root", "agent_message", {
        messageId: "m",
        content: [{ type: "text", text: "Hello" }],
        _meta: { keep: 1, remove: 2 },
      });
      update("root", "agent_message", {
        messageId: "m",
        _meta: { remove: null },
      });
      update("root", "agent_message_chunk", {
        messageId: "m",
        content: { type: "image", mimeType: "image/png", data: "AQ==" },
      });
      update("root", "agent_message", {
        messageId: "m",
        content: null,
        _meta: null,
      });
      update("root", "session_info_update", { _meta: { label: "session" } });
      update("root", "tool_call_update", {
        toolCallId: "tool",
        _meta: { label: "tool" },
      });
      update("root", "tool_call_update", { toolCallId: "tool", _meta: null });
      update("root", "usage_update", { used: null, _meta: { label: "meter" } });
      update("root", "_example/status", {
        type: "permission",
        message: "Read only",
        nested: { x: 2 },
      });
      update("unknown", "_example/status", { message: "forged" });
      update("root", "state_update", { state: "idle", stopReason: "end_turn" });
      continue;
    }
    if (text === "media") {
      reply(id, { messageId: "q" });
      update("root", "agent_message", {
        messageId: "image",
        content: [{ type: "image", mimeType: "image/png", data: "AQ==" }],
      });
      update("root", "agent_thought", {
        messageId: "audio",
        content: [
          { type: "audio", mimeType: "audio/wav", data: "Ag==" },
          {
            type: "resource",
            resource: {
              uri: "file:///note",
              mimeType: "text/plain",
              text: "abc",
            },
          },
        ],
      });
      update("root", "agent_message", {
        messageId: "image",
        content: [{ type: "text", text: "replaced" }],
      });
      update("root", "state_update", { state: "idle", stopReason: "end_turn" });
      continue;
    }
    if (text === "work") {
      reply(id, { messageId: "q" });
      update("root", "tool_call_update", {
        toolCallId: "same",
        title: "Build",
        capabilities: { cancel: {} },
      });
      for (const status of ["in_progress", null, "in_progress"])
        update("root", "tool_call_update", { toolCallId: "same", status });
      update("root", "tool_call_content_chunk", {
        toolCallId: "same",
        content: { type: "content", content: { type: "text", text: "Built" } },
      });
      update("root", "terminal_update", {
        terminalId: "same",
        command: "echo Hello",
        capabilities: { cancel: {} },
        output: { data: "SGVs" },
      });
      update("root", "terminal_output_chunk", {
        terminalId: "same",
        data: "bG8K",
      });
      update("root", "state_update", {
        state: "requires_action",
        background: [{ type: "terminal", terminalId: "same" }],
      });
      continue;
    }
    if (text === "usage" || text === "mcp") {
      if (preview) {
        reply(id, { messageId: "user" });
        update("root", "state_update", { state: "running" });
      }
      if (text === "mcp") {
        mcp("wrong-server", "server/discover", {}, "ungranted");
        continue;
      }
      for (const totalTokens of [3, 7])
        update("root", "token_usage", {
          usage: { totalTokens, thoughtTokens: 1 },
          model: "small",
        });
      // Older agents also send the count that schema 1.26 removed.
      const stopped = {
        stopReason: "end_turn",
        usage: { totalTokens: 99, inputTokens: 98, outputTokens: 1 },
      };
      if (preview) update("root", "state_update", { state: "idle", ...stopped });
      else reply(id, stopped);
    } else if (preview && ["--v2-approve", "--v2-stop"].includes(flag)) {
      if (flag !== "--v2-stop") reply(id, { messageId: "user" });
      update("root", "state_update", { state: "running" });
      send({
        method: "session/request_permission",
        id: "v2permission",
        params: {
          sessionId: "root",
          title: "Review command",
          options: [{ optionId: "ok", name: "Allow", kind: "allow_once" }],
        },
      });
    } else if (preview) {
      assert.deepEqual(p.prompt[0], { type: "skill", name: "review" });
      assert.equal(p.prompt[1].text, "changes");
      reply(id, { messageId: "user-1" });
      update("root", "state_update", { state: "running" });
      update("root", "agent_message_chunk", {
        messageId: "msg",
        content: { type: "text", text: "Reviewed" },
      });
      update("root", "state_update", { state: "idle", stopReason: "end_turn" });
    } else if (text === "child-media") {
      child("root", "worker");
      update("worker", "tool_call", {
        toolCallId: "media",
        title: "Generated",
        content: [
          {
            type: "content",
            content: { type: "image", mimeType: "image/png", data: "AQ==" },
          },
        ],
      });
      update("worker", "agent_message_chunk", {
        content: { type: "audio", mimeType: "audio/wav", data: "Ag==" },
      });
      reply(id, { stopReason: "end_turn" });
    } else if (text === "resources") {
      child("root", "child");
      send({
        id: "read",
        method: "fs/read_text_file",
        params: { sessionId: "child", path: join(process.cwd(), "Cargo.toml") },
      });
    } else if (text === "family") {
      child("root", "child");
      child("child", "nested");
      for (const owner of ["root", "child", "nested"]) {
        update(owner, "tool_call", {
          toolCallId: "same",
          title: owner + " tool",
          rawInput: { owner },
        });
        permission(owner, owner + "-approval");
      }
    } else if (text === "withdraw") {
      permission("root", "withdraw-me");
      setTimeout(
        () =>
          send({
            method: "$/cancel_request",
            params: { requestId: "withdraw-me" },
          }),
        100,
      );
    } else if (text === "questions") {
      send({
        method: "elicitation/create",
        id: "url",
        params: {
          sessionId: "root",
          mode: "url",
          url: "https://example.org/auth",
          elicitationId: "one",
          message: "Connect account",
        },
      });
    } else if (text === "rich") {
      update("root", "session_info_update", {
        title: null,
        updatedAt: "2026-01-01T12:00:00Z",
      });
      update("root", "session_message", {
        messageId: "note",
        senderSessionId: "writer",
        recipientSessionId: "editor",
        content: [{ type: "text", text: "Check" }],
      });
      update("root", "prompt_suggestions_update", {
        suggestions: [
          {
            prompt: [
              { type: "text", text: "Try again" },
              { type: "image", mimeType: "image/png", data: "AQ==" },
            ],
          },
        ],
      });
      update("root", "tool_call", {
        toolCallId: "x",
        title: "Review",
        locations: [{ path: p.cwd ?? process.cwd(), line: 42 }],
        content: [
          { type: "session", sessionId: "editor" },
          {
            type: "content",
            content: { type: "audio", mimeType: "audio/wav", data: "AQ==" },
          },
        ],
      });
      update("root", "token_usage", {
        usage: {
          inputTokens: 11,
          outputTokens: 9,
          totalTokens: 20,
          thoughtTokens: 3,
          cachedReadTokens: 4,
          cachedWriteTokens: 1,
        },
      });
      reply(id, { stopReason: "end_turn" });
    }
  } else if (method === "session/cancel" && checking) {
    assert.equal(p.sessionId, "review");
    checking = false;
    if (waitingForStop !== undefined) {
      reply(waitingForStop, {});
      waitingForStop = undefined;
    }
    update("root", "subagent_update", {
      sessionId: "review",
      state: { state: "idle", stopReason: "cancelled" },
    });
    reportJobs();
  } else if (method === "terminal/cancel" && stream) {
    assert.deepEqual(p, { sessionId: "root", terminalId: "tests" });
    clearInterval(stream);
    stream = undefined;
    if (flag === "--slow-stop") {
      // Don't acknowledge until the viewer sees more work and stops the child.
      waitingForStop = id;
      update("review", "agent_message_chunk", {
        messageId: "result",
        content: { type: "text", text: " while command stops" },
      });
    } else reply(id, {});
    update("root", "terminal_update", {
      terminalId: "tests",
      exitStatus: { exitCode: 9 },
    });
    reportJobs();
  } else if (method === "session/cancel" && flag === "--child-state") {
    assert.equal(p.sessionId, "worker");
    update("worker", "state_update", { state: "running" });
    update("worker", "state_update", {
      state: "unknown",
      background: [{ type: "tool_call", toolCallId: "stale" }],
    });
    update("worker", "available_commands_update", { availableCommands: [] });
    update("worker", "config_option_update", { configOptions: [] });
    update("worker", "state_update", {
      state: "idle",
      stopReason: "cancelled",
      background: [],
    });
    update("root", "state_update", { state: "idle", stopReason: "end_turn" });
  } else if (
    method === "session/cancel" &&
    ["--resume-running", "--state-held", "--v2-stop"].includes(flag)
  ) {
    assert.equal(p.sessionId, "root");
    update("root", "state_update", { state: "idle", stopReason: "cancelled" });
  } else if (id === "v2permission" && flag === "--v2-stop") {
    // Cancellation can also resolve an open permission request.
    continue;
  } else if (method === "session/cancel") {
    update("root", "agent_message_chunk", {
      content: { type: "text", text: "cancel:" + p.sessionId },
    });
  } else if (id === "v2permission") {
    assert.equal(result.outcome.optionId, "ok");
    update("root", "token_usage", {
      usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
    });
    update("root", "state_update", { state: "idle", stopReason: "end_turn" });
  } else if (id === "wrong-server") {
    assert.equal(result.error.code, -32603);
    mcp("wrong-version", "tools/list", {
      _meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01" },
    });
  } else if (id === "wrong-version") {
    assert.equal(result.error.code, -32022);
    mcp("discover", "server/discover");
  } else if (id === "discover") {
    assert.equal(result.result?.resultType, "complete", JSON.stringify(result));
    assert.equal(result.result.cacheScope, "private");
    assert.equal(result.result.ttlMs, 60000);
    assert.ok(result.result.supportedVersions.includes("2026-07-28"));
    assert.equal(result.result._meta["io.modelcontextprotocol/serverInfo"].name, "tuki");
    assert.ok(result.result.capabilities.tools);
    assert.ok(result.result.instructions.includes("[Providers & accounts](#settings/providers)"));
    mcp("tools", "tools/list");
  } else if (id === "tools") {
    assert.equal(result.result.resultType, "complete");
    assert.equal(result.result.cacheScope, "private");
    assert.equal(result.result.ttlMs, 60000);
    assert.ok(result.result.tools.some((tool: { name: string }) => tool.name === "delegate_task"));
    mcp("call", "tools/call", {
      name: "preview_open",
      arguments: { url: "https://example.org" },
    });
  } else if (id === "call") {
    assert.equal(result.result.resultType, "complete");
    assert.equal(result.result.isError, true);
    assert.match(result.result.content[0].text, /browser|web/i);
    if (preview) update("root", "state_update", { state: "idle", stopReason: "end_turn" });
    else reply(pending, { stopReason: "end_turn" });
  } else if (id === "live") {
    assert.equal(result.outcome.optionId, "ok");
    update("child", "agent_message_chunk", {
      content: { type: "text", text: "approved" },
    });
  } else if (method === "tool_call/cancel" || method === "terminal/cancel") {
    assert.equal(p.sessionId, "root");
    assert.equal(method === "tool_call/cancel" ? p.toolCallId : p.terminalId, "same");
    reply(id, {});
    if (method === "tool_call/cancel")
      update("root", "tool_call_update", {
        toolCallId: "same",
        status: "completed",
      });
    else {
      update("root", "terminal_update", {
        terminalId: "same",
        exitStatus: { exitCode: 0 },
      });
      update("root", "state_update", {
        state: "idle",
        stopReason: "end_turn",
        background: [{ type: "tool_call", toolCallId: "watcher" }],
      });
      update("root", "state_update", { state: "idle", background: [] });
    }
  } else if (id === "wrong") {
    assert.equal(result.action, "cancel");
    send({
      method: "elicitation/create",
      id: "form",
      params: {
        requestId: pending,
        mode: "form",
        message: "Startup",
        requestedSchema: {
          type: "object",
          properties: { ready: { type: "boolean", default: false } },
          required: ["ready"],
        },
      },
    });
  } else if (id === "form") {
    assert.equal(result.content.ready, false);
    reply(pending, { sessionId: "root" });
  } else if (id === "read") {
    assert.ok(result.content.includes("[package]"));
    send({
      id: "create",
      method: "terminal/create",
      params: {
        sessionId: "child",
        command: process.execPath,
        args: ["-e", "console.log('retained')"],
      },
    });
  } else if (id === "create") {
    terminalId = result.terminalId;
    send({
      id: "foreign",
      method: "terminal/output",
      params: { sessionId: "root", terminalId },
    });
  } else if (id === "foreign") {
    assert.equal(result, undefined);
    send({
      id: "wait",
      method: "terminal/wait_for_exit",
      params: { sessionId: "child", terminalId },
    });
  } else if (id === "wait") {
    update("child", "tool_call", {
      toolCallId: "term",
      title: "Terminal",
      content: [{ type: "terminal", terminalId }],
    });
    send({
      id: "release",
      method: "terminal/release",
      params: { sessionId: "child", terminalId },
    });
  } else if (id === "release") {
    reply(pending, { stopReason: "end_turn" });
  } else if (id === "root-approval") {
    assert.equal(result.outcome.optionId, "ok");
    reply(pending, { stopReason: "end_turn" });
  } else if (id === "nested-approval") {
    assert.equal(result.outcome.optionId, "ok");
    update("nested", "agent_message_chunk", {
      content: { type: "text", text: "background complete" },
    });
  } else if (id === "url") {
    for (const elicitationId of ["missing", "one", "one"])
      send({ method: "elicitation/complete", params: { elicitationId } });
    if (preview) update("root", "state_update", { state: "idle", stopReason: "end_turn" });
    else reply(pending, { stopReason: "end_turn" });
  } else if (method?.startsWith("providers/")) {
    if (process.env.TUKI_TEST_PROVIDER_LOG)
      appendFileSync(process.env.TUKI_TEST_PROVIDER_LOG, method + "\n");
    assert.notEqual(flag, "--no-providers");
    assert.equal(preview, version === "v2");
    if (process.env.TUKI_TEST_PROVIDER_ACP)
      primary._meta = { "test/version": preview ? "v2" : "v1" };
    if (method === "providers/list") {
      providerReads++;
      if (flag === "--provider-guard" && providerReads === 2) {
        const release = process.env.TUKI_TEST_PROVIDER_LOG + ".release";
        const deadline = Date.now() + 15000;
        while (!existsSync(release) && Date.now() < deadline) await delay(10);
        assert.ok(existsSync(release));
      }
      if (flag === "--reject-list" || (flag === "--provider-guard" && providerReads === 3)) {
        send({ id, error: { code: -32602, message: "Secret Bearer fixture" } });
        continue;
      }
      reply(id, { providers: [primary, local] });
      if (flag === "--now-required" && local.current) local.required = true;
      continue;
    }
    let current: Provider["current"];
    if (method === "providers/set") {
      assert.deepEqual(p, {
        providerId: "local",
        apiType: "openai",
        baseUrl: "https://example.org/v1",
        headers: { Authorization: "Bearer fixture", "X-Route": "team" },
        _meta: { "test/revision": 3 },
      });
      assert.equal(local.current, undefined);
      current = { apiType: p.apiType, baseUrl: p.baseUrl };
    } else {
      assert.equal(method, "providers/disable");
      assert.deepEqual(p, { providerId: "local" });
      assert.ok(local.current);
      assert.equal(local.required, false);
    }
    if (flag === "--reject-" + method.slice("providers/".length)) {
      send({ id, error: { code: -32602, message: "Rejected Bearer fixture" } });
      continue;
    }
    if (current) local.current = current;
    else delete local.current;
    reply(id, {});
  }
}
