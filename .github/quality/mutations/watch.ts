import type { MutationSuite } from "../mutation-case.ts";

const watchFiles = {
  root: "apps/mobile",
  file: "watch.ts",
  spec: "watch.test.ts",
  imports: ["status.ts"],
};

export const watch: MutationSuite = {
  name: "watch",
  node: [
    {
      ...watchFiles,
      name: "a connection lost in sleep is replaced before a message is sent",
      from: "await probe();",
      to: "",
      message: "ask the computer before sending over an old connection",
    },
    {
      ...watchFiles,
      name: "Allow is offered only beside the complete command",
      from: "canAllow: whole && ",
      to: "canAllow: ",
      message: "never allow a command that is only partly shown",
    },
    {
      ...watchFiles,
      name: "Allow is offered only beside the complete command",
      from: "end >= 0 && !visible",
      to: "false && !visible",
      message: "never allow a command that is only partly shown",
    },
    {
      ...watchFiles,
      name: "Allow is offered only beside the complete command",
      from: "request.hasInput === true &&",
      to: "",
      message: "never allow a command that is only partly shown",
    },
    {
      ...watchFiles,
      name: "the complete watch view fits without clipping an approval or a project path",
      from: "let bytes = utf8Bytes(json);",
      to: "let bytes = json.length;",
      message: "fit the entire watch reply",
    },
    {
      ...watchFiles,
      name: "a watch reply stays with the provider and handoff it was written for",
      from: 'event.destination?.split("\\n", 1)[0] !== current.destination.split("\\n", 1)[0]',
      to: "false",
      message: "a stale reply must never reach another session",
    },
  ],
  dependencies: [
    "libs/client/src/model/activity.ts",
    "libs/client/src/model/model.ts",
    "libs/client/src/model/projects.ts",
    "libs/client/src/model/snapshots.ts",
    "libs/client/src/model/state.ts",
    "libs/client/src/model/transcript.ts",
    "libs/client/src/platform/agentRegistry.ts",
    "libs/client/src/platform/session.ts",
    "libs/protocol/bindings/constants.ts",
  ],
};
