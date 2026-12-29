// The test profile owns the trace and the optional gate for an in-flight reply.
import assert from "node:assert/strict";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout } from "node:timers/promises";

const preview = process.env.TUKI_TEST_PREVIEW ?? process.argv[2];
assert.ok(preview);
const [version, scenario = "", feature] = preview.split("-");
const v2 = version === "v2";
const live = [
  "live",
  "full",
  "dropmode",
  "dropnotice",
  "queued",
  "reordered",
  "recover",
  "unconfirmed",
  "rejected",
  "mismatched",
  "missing",
  "duplicate",
  "withdrawn",
  "catalog",
  "malformedmodel",
  "nullmodel",
  "brokenmodel",
  "mixedmodel",
].includes(scenario);
type Choice = { value: string; name: string };
type Group = {
  name: string;
  options: Choice[];
  group?: string;
  groupId?: string;
};
type Option = {
  name: string;
  currentValue: string | boolean;
  type: "select" | "boolean";
  options?: (Choice | Group)[];
} & ({ id: string; configId?: never } | { configId: string; id?: never });
const option = (
  id: string,
  name: string,
  currentValue: string | boolean,
  options?: Option["options"],
): Option => ({
  ...(v2 ? { configId: id } : { id }),
  name,
  currentValue,
  type: options ? "select" : "boolean",
  options,
});
const configOptions = [
  option("fast", "Fast responses", false),
  option("model", "Model", scenario === "retired" ? "old" : "basic", [
    {
      [v2 ? "groupId" : "group"]: "standard",
      name: "Standard",
      options: [
        {
          value: "basic",
          name:
            scenario === "masked"
              ? "tuki_secret_" + crypto.randomUUID()
              : "Basic",
        },
        { value: "plus", name: "Plus" },
        ...(scenario === "catalog"
          ? [{ value: "retired", name: "Retired" }]
          : []),
        ...(scenario === "picker"
          ? [
              { value: "snapshot-b", name: "GPT-7.2 Meadow" },
              { value: "snapshot-a", name: "Claude Iris 5.6" },
            ]
          : []),
      ],
    },
  ]),
  option("mode", "Approval", "plan", [
    { value: "plan", name: "Plan" },
    ...(scenario === "full"
      ? [
          {
            value: v2 ? "full-access" : "danger-full-access",
            name: "Unrestricted",
          },
          { value: "dontAsk", name: "Refuse" },
          { value: "FULL-ACCESS", name: "Unknown" },
        ]
      : [{ value: "bypassPermissions", name: "Bypass review" }]),
    ...(live
      ? [
          { value: "custom-review", name: "Project review" },
          { value: "default", name: "Default" },
        ]
      : []),
  ]),
];
const conflictingMode = option("mode", "Other approval", "auto", [
  { value: "auto", name: "Auto" },
]);
if (
  [
    "picker",
    "catalog",
    "queued",
    "reordered",
    "recover",
    "unconfirmed",
    "rejected",
  ].includes(scenario)
) {
  configOptions.push(
    option("reasoning_effort", "Reasoning effort", "low", [
      { value: "low", name: "Low" },
      { value: "high", name: "High" },
    ]),
  );
  const mode = configOptions.find(
    (item) => (item.id ?? item.configId) === "mode",
  );
  assert.ok(mode?.options);
  mode.options.push({
    value: "project-review",
    name: "Project review",
  });
}
const caps = {
  ...(scenario === "pending" ? { fork: {} } : {}),
  // Exercise remembered choices and manual startup with agents that do not
  // implement discovery, independently of the catalog and picker scenarios.
  options: ["unavailable", "startup", "legacy", "live", "queued"].includes(
    scenario,
  )
    ? undefined
    : {},
  additionalDirectories: scenario === "single" ? undefined : {},
  ...(v2 && scenario !== "nostdio"
    ? { mcp: { stdio: {}, ...(scenario === "mcplists" && { http: {} }) } }
    : {}),
};
let session:
  | undefined
  | {
      sessionId: string;
      configOptions: Option[];
      modes?: {
        currentModeId: string;
        availableModes: { id: string; name: string }[];
      };
    };
let workspace: string | undefined;
let receipt = 0;
async function waitForRelease(cwd: string, gate = "hold") {
  while (existsSync(join(cwd, gate))) await setTimeout(15);
}
function update(sessionId: string, update: object) {
  console.log(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId, update },
    }),
  );
}
// This notification follows the tentative mode on the same pipe. Seeing
// the command in another viewer proves it has processed the earlier event.
function reportPending() {
  assert.ok(session);
  update(session.sessionId, {
    sessionUpdate: "available_commands_update",
    availableCommands: [
      { name: "holding", description: "Waiting for the reply" },
    ],
  });
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const send = (data: object) =>
    console.log(JSON.stringify({ jsonrpc: "2.0", id, ...data }));
  const reply = (result: unknown) => send({ result });
  if (method === "initialize") {
    reply(
      v2
        ? {
            protocolVersion: 2,
            info: { name: "settings", version: "1" },
            capabilities: {
              session: { ...caps, prompt: feature === "plans" ? { embeddedContext: {} } : {} },
            },
          }
        : {
            protocolVersion: 1,
            agentCapabilities: {
              ...(scenario === "mcplists" && { mcpCapabilities: { http: true } }),
              ...(feature === "plans" ? { promptCapabilities: { embeddedContext: true } } : {}),
              sessionCapabilities: caps,
              loadSession: scenario === "pending" || scenario === "legacy",
            },
          },
    );
    continue;
  }
  if (
    method === "session/options" ||
    method === "session/new" ||
    method === "session/fork" ||
    method === "session/load" ||
    method === "session/resume"
  ) {
    const {
      cwd,
      sessionId,
      additionalDirectories,
      configOptions: initial,
    } = params;
    appendFileSync(
      join(cwd, "requests.jsonl"),
      JSON.stringify({
        method,
        cwd,
        sessionId,
        cursorId: params.cursorId,
        replayFrom: params.replayFrom,
        additionalDirectories,
        servers: params.mcpServers?.map(
          ({
            type,
            name,
            headers,
            command,
            args,
            env,
            _meta,
          }: Record<string, unknown>) => ({
            type,
            name,
            ...(type === "http" && {
              headerCount: Array.isArray(headers) ? headers.length : undefined,
            }),
            command,
            args,
            env,
            _meta,
          }),
        ),
        initial,
      }) + "\n",
    );
  }
  if (method === "session/options") {
    if (scenario === "private") {
      send({ error: { code: -32603, message: "sensitive preview details" } });
      continue;
    }
    await waitForRelease(params.cwd);
    reply({
      configOptions,
      ...(v2
        ? {
            availableCommands: [
              { type: "command", name: "tidy", description: "Tidy code" },
              { type: "skill", name: "outline", description: "Outline files" },
            ],
          }
        : {
            modes: {
              currentModeId: "plan",
              availableModes: [{ id: "plan", name: "Plan" }],
            },
          }),
    });
  } else if (
    method === "session/new" ||
    (scenario === "legacy" && method === "session/load")
  ) {
    workspace = params.cwd;
    const initial = new Map<string, string | boolean>(
      (params.configOptions ?? []).map(
        ({
          configId,
          value,
        }: {
          configId: string;
          value: string | boolean;
        }) => [configId, value],
      ),
    );
    session = {
      sessionId: "fixture",
      configOptions: configOptions.map((option) => ({
        ...option,
        currentValue:
          initial.get(option.configId ?? option.id) ?? option.currentValue,
      })),
    };
    if (scenario === "conflicting") {
      session.configOptions.push(conflictingMode);
    } else if (scenario === "legacy") {
      session.configOptions = session.configOptions.filter(
        (item) => item.id !== "mode",
      );
      session.modes = {
        currentModeId: method === "session/load" ? "agent-full-access" : "auto",
        availableModes: [
          "auto",
          "plan",
          "project-review",
          "agent-full-access",
        ].map((id) => ({
          id,
          name: id,
        })),
      };
    }
    const reportStartup =
      scenario === "startup" && existsSync(join(params.cwd, "hold"));
    if (scenario === "catalog") await waitForRelease(params.cwd, "hold-start");
    if (method === "session/load") {
      reply({ configOptions: session.configOptions, modes: session.modes });
    } else reply(session);
    if (reportStartup) {
      await waitForRelease(params.cwd);
      update(session.sessionId, {
        sessionUpdate: "notice",
        severity: "info",
        title: "Remote Control connected",
        description:
          "Continue this session at https://example.invalid/private-session",
      });
      update(session.sessionId, {
        sessionUpdate: "notice",
        severity: "warning",
        title: "Could not start Remote Control",
        description: "Disabled by policy",
      });
    }
  } else if (scenario === "legacy" && method === "session/prompt") {
    assert.ok(session?.modes);
    session.modes.currentModeId = "plan";
    update(session.sessionId, {
      sessionUpdate: "current_mode_update",
      currentModeId: "plan",
    });
    const model: Option | undefined = session.configOptions.find(
      (item) => item.id === "model",
    );
    assert.ok(model);
    model.currentValue = "plus";
    update(session.sessionId, {
      sessionUpdate: "config_option_update",
      configOptions: session.configOptions,
    });
    reply({ stopReason: "end_turn" });
  } else if (scenario === "legacy" && method === "session/set_mode") {
    assert.ok(session && workspace);
    if (params.modeId === "project-review") {
      update(session.sessionId, {
        sessionUpdate: "current_mode_update",
        currentModeId: params.modeId,
      });
      reportPending();
    }
    appendFileSync(
      join(workspace, "requests.jsonl"),
      JSON.stringify({ method, params }) + "\n",
    );
    await waitForRelease(workspace);
    assert.ok(session?.modes);
    session.modes.currentModeId = params.modeId;
    reply({});
  } else if (scenario === "conflicting") {
    assert.ok(workspace);
    appendFileSync(
      join(workspace, "requests.jsonl"),
      JSON.stringify({ method, params }) + "\n",
    );
    send({
      error: {
        code: -32602,
        message: "Unexpected request after conflicting modes",
      },
    });
  } else if (scenario === "unsolicited" && method === "session/prompt") {
    assert.ok(session && workspace);
    appendFileSync(
      join(workspace, "requests.jsonl"),
      JSON.stringify({ method, params }) + "\n",
    );
    if (v2) reply({ messageId: "first" });
    await waitForRelease(workspace);
    update(session.sessionId, {
      sessionUpdate: "config_option_update",
      configOptions: [...session.configOptions, conflictingMode],
    });
  } else if (
    [
      "live",
      "queued",
      "reordered",
      "recover",
      "unconfirmed",
      "rejected",
      "dropmodel",
      "catalog",
      "pending",
      "picker",
    ].includes(scenario) &&
    method === "session/prompt"
  ) {
    assert.ok(session && workspace);
    // The third argument tells apart two agents that share this script.
    appendFileSync(
      join(workspace, "requests.jsonl"),
      JSON.stringify({ method, params, agent: process.argv[3] }) + "\n",
    );
    if (v2) reply({ messageId: `review-${++receipt}` });
    await waitForRelease(workspace);
    const prompt = params.prompt[0]?.text;
    if (
      feature === "plans" &&
      ["Plan review", "Finish step", "Reorder plan", "Replace plan"].includes(prompt)
    ) {
      const entries = [
        {
          content: "Test routes",
          status: prompt === "Plan review" ? "pending" : "completed",
          priority: "high",
        },
        { content: "Update map", status: "pending", priority: "medium" },
        { content: "Test routes", status: "pending", priority: "high" },
      ];
      if (prompt === "Reorder plan") entries.push(entries.splice(1, 1)[0]!);
      update(session.sessionId, {
        sessionUpdate: "plan_update",
        plan: prompt === "Replace plan"
          ? { planId: "routes", type: "markdown", content: "Check the map" }
          : { planId: "routes", type: "items", entries },
      });
    }
    if (params.prompt[0]?.text === "Verify task model") {
      update(session.sessionId, {
        sessionUpdate: "plan_update",
        plan: {
          type: "items",
          planId: "verification",
          entries: [
            { content: "Check model", status: "completed", priority: "high" },
            { content: "Review report", status: "in_progress", priority: "medium" },
          ],
        },
      });
      const model = session.configOptions.find(
        (item) => (item.configId ?? item.id) === "model",
      );
      update(session.sessionId, {
        sessionUpdate: "agent_message_chunk",
        ...(v2 ? { messageId: "review-answer" } : {}),
        content: { type: "text", text: "Running " + model?.currentValue },
      });
    }
    if (scenario === "dropmodel") {
      session.configOptions = session.configOptions.filter(
        (o) => (o.configId ?? o.id) !== "model",
      );
      update(session.sessionId, {
        sessionUpdate: "config_option_update",
        configOptions: session.configOptions,
      });
    }
    if (v2) {
      update(session.sessionId, {
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: "end_turn",
      });
    } else reply({ stopReason: "end_turn" });
  } else if (
    (live ||
      scenario === "picker" ||
      scenario === "legacy" ||
      scenario === "startup") &&
    method === "session/set_config_option"
  ) {
    assert.ok(session && workspace);
    appendFileSync(
      join(workspace, "requests.jsonl"),
      JSON.stringify({ method, params }) + "\n",
    );
    if (!v2 && scenario === "mismatched") {
      update(session.sessionId, {
        sessionUpdate: "config_option_update",
        configOptions: session.configOptions.map((item) =>
          item.id === "mode" ? { ...item, currentValue: params.value } : item,
        ),
      });
      reportPending();
    }
    await waitForRelease(workspace);
    if (
      scenario === "catalog" &&
      params.configId === "model" &&
      params.value === "retired"
    ) {
      send({
        error: {
          code: -32603,
          message: "Internal error",
          data: { detail: "private diagnostic" },
        },
      });
      continue;
    }
    if (scenario === "malformedmodel" && params.configId === "model") {
      reply({ configOptions: "private diagnostic" });
      continue;
    }
    if (scenario === "nullmodel" && params.configId === "model") {
      reply({ configOptions: [null] });
      continue;
    }
    if (scenario === "brokenmodel" && params.configId === "model") {
      reply({
        configOptions: session.configOptions.map((item) =>
          (item.configId ?? item.id) === "model"
            ? { ...item, options: null }
            : item,
        ),
      });
      continue;
    }
    const setting: Option | undefined = session.configOptions.find(
      (item) => (item.configId ?? item.id) === params.configId,
    );
    if (!setting || params.value === "default" || scenario === "rejected") {
      send({
        error: {
          code: -32602,
          message: "private setting rejection",
          data: "private diagnostic",
        },
      });
    } else if (scenario === "missing") {
      reply({
        configOptions: session.configOptions.filter((item) => item !== setting),
      });
    } else {
      setting.currentValue =
        scenario === "mismatched"
          ? "default"
          : scenario === "unconfirmed"
            ? "basic"
            : params.value;
      if (scenario === "mixedmodel") {
        reply({
          configOptions: [
            ...session.configOptions,
            {
              [v2 ? "configId" : "id"]: "extension",
              name: "Extension",
              type: "future-type",
            },
          ],
        });
        continue;
      }
      if (scenario === "duplicate") {
        session.configOptions.push({ ...setting, currentValue: "default" });
      } else if (scenario === "withdrawn") {
        assert.ok(setting.options);
        setting.options = setting.options.filter(
          (choice) => !("value" in choice) || choice.value !== params.value,
        );
      }
      if (
        params.configId === "model" &&
        (scenario === "dropmode" || scenario === "dropnotice")
      ) {
        const replacement = session.configOptions.filter(
          (item) => (item.configId ?? item.id) !== "mode",
        );
        if (scenario === "dropmode") reply({ configOptions: replacement });
        else {
          reply({ configOptions: session.configOptions });
          update(session.sessionId, {
            sessionUpdate: "config_option_update",
            configOptions: replacement,
          });
        }
      } else reply({ configOptions: session.configOptions });
    }
  } else if (scenario === "pending" && method === "session/fork") {
    workspace = params.cwd;
    session = { sessionId: "forked", configOptions };
    reply(session);
  } else if (
    scenario === "pending" &&
    method === (v2 ? "session/resume" : "session/load")
  ) {
    workspace = params.cwd;
    session = { sessionId: params.sessionId, configOptions };
    if (v2) update(params.sessionId, { sessionUpdate: "replay_complete" });
    reply({ configOptions });
  } else {
    send({ error: { code: -32601, message: "Unexpected request" } });
  }
}
