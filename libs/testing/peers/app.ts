// Scripted ACP peer for isolated app turns. Never imports a provider.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createInterface } from "node:readline";
import type {
  AppBuilderFocus,
  AppDesign,
  AppRow,
  AppRowKey,
} from "@tuki/protocol";

const agent = process.argv.at(-1);
let model = "Standard";
const settings = () => ({
  configOptions: [
    {
      id: "model",
      type: "select",
      name: "Model",
      currentValue: model,
      options: (agent === "Test reviewer"
        ? ["Standard"]
        : ["Standard", "Detailed"]
      ).map((value) => ({ name: value, value })),
    },
  ],
});
let builder = false;
let reviewing = false;
let server!: { name: string; url: string; headers: { value: string }[] };
const send = (value: unknown) =>
  process.stdout.write(
    JSON.stringify({ jsonrpc: "2.0", ...(value as object) }) + "\n",
  );
async function rpc(method: string, params: object = {}) {
  const response = await fetch(server.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: server.headers[0]!.value,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  assert.equal(response.status, 200);
  return (await response.json()).result;
}
const call = (name: string, args: object) =>
  rpc("tools/call", { name, arguments: args });
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const reply = (result: unknown) => send({ id, result });
  const say = (text: string) =>
    send({
      method: "session/update",
      params: {
        sessionId: "isolated",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text },
        },
      },
    });
  if (method === "initialize") {
    assert(
      !params.clientCapabilities.fs?.readTextFile &&
        !params.clientCapabilities.terminal,
    );
    reply({
      protocolVersion: 1,
      agentCapabilities: {
        mcpCapabilities: { http: true },
        sessionCapabilities: { systemPrompt: {}, _meta: { ephemeral: {} } },
      },
    });
  } else if (method === "session/new") {
    assert.equal(params.mcpServers.length, 1);
    server = params.mcpServers[0];
    reply({ sessionId: "isolated", ...settings() });
  } else if (method === "session/set_config_option") {
    assert.equal(params.sessionId, "isolated");
    assert.equal(params.configId, "model");
    assert.equal(params.value, "Detailed");
    assert.equal(agent, "Test assistant");
    model = params.value;
    reply(settings());
  } else if (method === "session/prompt") {
    const text = params.prompt[0].text;
    if (text === "/mcp") {
      const { tools } = await rpc("tools/list");
      const names = tools.map((tool: { name: string }) => tool.name);
      builder = names.includes("app_read_draft");
      reviewing = names.includes("report_finding");
      if (reviewing) {
        assert.deepEqual(names, ["report_finding"]);
        assert.equal((await call("report_finding", {})).isError, true);
      } else if (builder)
        assert.deepEqual(names, [
          "app_read_draft",
          "app_preview_draft",
          "app_propose_draft",
        ]);
      else
        assert(
          tools.every((t: { name: string }) =>
            [
              "app_describe",
              "app_query",
              "app_get",
              "app_propose_changes",
            ].includes(t.name),
          ),
        );
      say(
        "**MCP servers:** 1 (1 connected)\n**Connected**\n- `" +
          server.name +
          "`: " +
          tools.length +
          " tools",
      );
    } else if (reviewing) {
      if (process.argv[2] === "--hold-review")
        while (existsSync(process.argv[3]!)) await delay(20);
      const { lines } = JSON.parse(text);
      if (process.argv[2] === "--expect-lines")
        assert.deepEqual(lines, JSON.parse(process.argv[3]!));
      const { file, revision, side, line } = lines.find(
        (l: { side: string }) => l.side !== "context",
      );
      const finding = {
        file,
        revision,
        side,
        line,
        severity: "high",
        finding: agent + " found a missing check.",
      };
      assert.equal(
        (await call("report_finding", { ...finding, line: 0 })).isError,
        true,
      );
      assert.equal(
        (await call("report_finding", { ...finding, file: "other.txt" }))
          .isError,
        true,
      );
      assert.equal(
        (await call("report_finding", { ...finding, severity: "urgent" }))
          .isError,
        true,
      );
      assert.equal(
        (await call("report_finding", { ...finding, extra: true })).isError,
        true,
      );
      assert.equal((await call("app_describe", {})).isError, true);
      assert.equal((await call("report_finding", finding)).isError, undefined);
      say("Review complete.");
    } else {
      const { view, selected, message, history, focus } = JSON.parse(text) as {
        focus?: AppBuilderFocus;
        view: string;
        selected: AppRowKey[];
        message: string;
        history: unknown[];
      };
      if (message === "Wait") continue;
      if (builder) {
        if (message === "Make it better") {
          say("Would you prefer a list or a gallery?");
          reply({ stopReason: "end_turn" });
          continue;
        }
        const current = JSON.parse(
          (await call("app_read_draft", {})).content[0].text,
        ).definition as AppDesign | null;
        const definition: AppDesign = current ?? {
          format: 1,
          name: "Trail supplies",
          collections: [
            {
              id: "items",
              fields: [
                {
                  id: "title",
                  label: "Item",
                  required: true,
                  kind: { type: "text" },
                },
                {
                  id: "art",
                  label: "Artwork",
                  required: false,
                  kind: { type: "image" },
                },
              ],
            },
          ],
          views: [
            {
              id: "List",
              layout: "list",
              collection: "items",
              fields: ["title", "art"],
              actions: [{ type: "create" }, { type: "edit" }],
            },
          ],
        };
        if (current) {
          if (message === "Hide the artwork here") {
            assert(focus?.screen);
            const target = definition.views.find((v) => v.id === focus.view)!;
            const art = definition.collections
              .find((c) => c.id === target.collection)!
              .fields.find((f) => f.kind.type === "image")!;
            target[focus.screen] = {
              ...target[focus.screen],
              layout: "list",
              hidden: [art.id],
            };
          } else if (message === "Enlarge this artwork") {
            assert(focus?.field);
            const target = definition.views.find((v) => v.id === focus.view);
            assert(target && target.fields.includes(focus.field));
            assert.equal(focus.field, "art");
            target.appearance = {
              alignment: "start",
              spacing: "normal",
              corner: null,
              sections: [],
              ...target.appearance,
              imageSize: "large",
            };
          } else if (message === "Use a gallery")
            definition.views[0]!.layout = "gallery";
          else
            definition.name =
              message === "Preview and wait" ? "Work in progress" : message;
        }
        const preview = await call("app_preview_draft", { definition });
        assert.equal(
          JSON.parse(preview.content[0].text).sample.simulated,
          true,
        );
        if (message === "Preview and wait") continue;
        const result = await call("app_propose_draft", { definition });
        assert(!result.isError);
        if (message === "Fail") throw Error("Interrupted after proposal");
        say(
          agent +
            " / " +
            model +
            " \u00b7 " +
            (current
              ? "Updated the design after " +
                history.length +
                " previous requests."
              : "I made a list with room for artwork."),
        );
        reply({ stopReason: "end_turn" });
        continue;
      }
      const info = JSON.parse((await call("app_describe", {})).content[0].text);
      const flag = info.views
        .find((v: { id: string }) => v.id === view)
        .fields.find(
          (f: { kind: { type: string } }) => f.kind.type === "boolean",
        );
      const result = await call("app_query", { view });
      const items = JSON.parse(result.content[0].text).items as AppRow[];
      if (message === "How many items are in the kit?") {
        say("There are " + items.length + " items in the kit.");
        reply({ stopReason: "end_turn" });
        continue;
      }
      if (message !== "Count") {
        const rows =
          message === "Both"
            ? items
            : items.filter((r) => selected.some((s) => s.id === r.id));
        const changes =
          message === "Create"
            ? [
                {
                  view,
                  decision: "apply",
                  action: { type: "create", fields: { title: "New" } },
                },
              ]
            : rows.map(({ id, revision }) => ({
                view,
                decision: message === "Review" ? "review" : "apply",
                action: {
                  type: "toggle",
                  id,
                  revision,
                  field: flag.id,
                  value: true,
                },
              }));
        const proposal = await call("app_propose_changes", { changes });
        assert(!proposal.isError);
        if (message === "Both" && process.argv.length === 4) {
          while (existsSync(process.argv[2]!)) await delay(20);
        }
      }
      say(
        message === "Mark this as a favorite"
          ? "I found the trail map. Review the favorite change below."
          : agent +
              " / " +
              model +
              " · " +
              items.length +
              " records, " +
              selected.length +
              " selected, " +
              history.length +
              " previous turns.",
      );
    }
    reply({ stopReason: "end_turn" });
  }
}
