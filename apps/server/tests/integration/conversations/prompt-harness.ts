import assert from "node:assert/strict";
import type { Snapshot } from "@tuki/testing/workspace-rpc";
import type { ThreadAction, WorkspaceCommand } from "@tuki/protocol";
import type { Entry } from "@tuki/client/core/model";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { spawn } from "node:child_process";
import { on, once } from "node:events";
import {
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { createInterface } from "node:readline";
import { peersDir, promptPeer, serverBinary } from "@tuki/testing/paths";
import { serverEnvironment } from "@tuki/testing/server-environment";

type Socket = EventTarget & Pick<WebSocket, "send">;
type PromptEntry = Entry & { text?: string; id?: string };
export type Harness = Awaited<ReturnType<typeof start>>;

export const answers = (entries: PromptEntry[]) =>
  entries.filter((e) => ["c", "later"].includes(e.messageId ?? "")).map((e) => e.text);

export async function sendCommand<C extends WorkspaceCommand>(
  client: Socket,
  id: number,
  command: C,
) {
  // Keep listening while skipping patches. A new once() loses later frames
  // when the socket dispatches multiple messages before our next await.
  const messages = on(client, "message", {
    signal: AbortSignal.timeout(5000),
    close: ["close"],
  });
  client.send(JSON.stringify({ id, command }));
  for await (const [event] of messages) {
    const reply = JSON.parse(event.data);
    if (reply.id !== id) continue;
    if (typeof reply.error === "string") {
      const error = new Error(reply.error);
      if (typeof reply.code === "string") Object.assign(error, { code: reply.code });
      throw error;
    }
    return reply.value as import("@tuki/client/shared/platform").Reply<C>;
  }
  throw new Error("Socket closed before the workspace command reply");
}

export async function start(
  t: TestContext,
  {
    workspace,
    adapter = "prompt.ts",
    attachmentQuotaMiB,
  }: { workspace?: string; adapter?: string; attachmentQuotaMiB?: number } = {},
) {
  const profile = mkdtempDisposableSync(join(tmpdir(), "tuki-prompt-"));
  const log = join(profile.path, "requests");
  const token = crypto.randomUUID();
  let server: ChildProcessByStdio<Writable, Readable, null> | undefined;
  let socket: WebSocket, view: Snapshot, entries: PromptEntry[];
  let sequence = 0;
  async function stop() {
    socket?.close();
    if (server?.exitCode === null) {
      const done = once(server, "exit");
      server.stdin.end();
      await done;
    }
  }
  t.after(async () => {
    await stop();
    profile.remove();
  });
  async function open(selected?: string) {
    await stop();
    server = spawn(
      serverBinary,
      ["--exit-on-stdin-eof", "--", process.execPath, join(peersDir, adapter), log],
      {
        env: serverEnvironment({
          TUKI_CODEX_COMMAND: JSON.stringify([process.execPath, promptPeer, log + ".codex"]),
          TUKI_WORKSPACE: workspace ?? profile.path,
          TUKI_DATA_DIR: profile.path,
          TUKI_ATTACHMENT_QUOTA_MIB: attachmentQuotaMiB?.toString(),
          TUKI_TOKEN: token,
          TUKI_PORT: "0",
          TUKI_HOST: "127.0.0.1",
        }),
        windowsHide: true,
        stdio: ["pipe", "pipe", "inherit"],
      },
    );
    const [line] = await once(createInterface({ input: server.stdout }), "line");
    socket = new WebSocket("ws://127.0.0.1:" + JSON.parse(line).port + "/client");
    entries = [];
    let initial = true;
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (!message.view) return;
      if (initial) {
        view = message.view;
        initial = false;
      } else Object.assign(view, message.view);
      if (!message.view.entries) return;
      entries.length = view.entries.length;
      for (const [i, e] of view.entries.changed) entries[i] = e;
    };
    await once(socket, "open");
    socket.send(JSON.stringify({ token, selected }));
    await once(socket, "message");
  }
  await open();
  function request(action: ThreadAction, client = socket, snapshot = view) {
    const threadId = snapshot.selected;
    const thread = snapshot.threads?.[threadId];
    if (action.type === "setDraft" && !action.reviewed && action.draftRevision === undefined)
      action = { ...action, draftRevision: thread?.draftRevision };
    return command(
      { type: "thread", threadId, action, handoffPosition: thread?.handoffPosition },
      client,
    );
  }
  const command = <C extends WorkspaceCommand>(payload: C, client = socket) =>
    sendCommand(client, ++sequence, payload);
  return {
    async crash() {
      assert.ok(server);
      const exited = once(server, "exit");
      const closed = once(socket, "close");
      server.kill("SIGKILL");
      await Promise.all([exited, closed]);
      server = undefined;
    },
    timingRows() {
      const db = new DatabaseSync(join(profile.path, "tuki.sqlite3"));
      try {
        return db.prepare("SELECT COUNT(*) AS n FROM profile_turns").get()?.n;
      } finally {
        db.close();
      }
    },
    sql(statement: string) {
      const db = new DatabaseSync(join(profile.path, "tuki.sqlite3"));
      try {
        db.exec(statement);
      } finally {
        db.close();
      }
    },
    // Choose what the scripted agent does next.
    set: (name: string, value: string) => writeFileSync(log + "." + name, value),
    hold(method: string) {
      writeFileSync(log + "." + method, "");
      return () => unlinkSync(log + "." + method);
    },
    async otherViewer(selected = view.selected) {
      const other = new WebSocket(socket.url);
      await once(other, "open");
      other.send(JSON.stringify({ token, selected }));
      const [event] = await once(other, "message");
      const initial: Snapshot = JSON.parse(event.data).view;
      return {
        initial,
        ticket: initial.chat.uncertainPrompt,
        close: () => other.close(),
        request: (action: ThreadAction) => request(action, other, initial),
        send: (threadId: string, action: ThreadAction) =>
          command({ type: "thread", threadId, action }, other),
      };
    },
    request,
    resume: () => request({ type: "resumeQueue", revision: view.outbox.queueRevision! }),
    command,
    enableProfiler: () => command({ type: "preferences", changes: { labThreadProfiler: true } }),
    profile: (turn?: string) =>
      command({
        type: "loadProfile",
        threadId: view.selected,
        limit: 50,
        turn,
      }),
    workspace: workspace ?? profile.path,
    attachments: join(profile.path, "attachments"),
    provider: () => view.threads[view.selected]?.provider,
    open,
    submit: (
      text: string,
      extra: Omit<Extract<ThreadAction, { type: "submit" }>, "type" | "text"> = {},
    ) => request({ type: "submit", text, ...extra }),
    wait: async (check: (chat: Snapshot["chat"] & Snapshot["outbox"]) => unknown) => {
      const signal = AbortSignal.timeout(15000);
      while (!check({ ...view.chat, ...view.outbox })) await once(socket, "message", { signal });
      return { ...view.chat, ...view.outbox };
    },
    selected: () => view.selected,
    thread: () => view.threads[view.selected],
    pause: () => view.threads[view.selected]?.quotaPause,
    waiting: () => view.threads[view.selected]?.waiting,
    metadata: () => entries.filter((e) => e.type === "user").map((e) => e.metadata),
    entries: () => entries,
    users: () => entries.filter((e) => e.type === "user").map((e) => [e.messageId, e.text]),
    requests: (suffix = "") =>
      existsSync(log + suffix)
        ? readFileSync(log + suffix, "utf8")
            .trim()
            .split("\n")
            .map((row) => JSON.parse(row))
        : [],
  };
}

export async function waitForPrompts(t: TestContext, w: Harness, expected: string[]) {
  // The submit reply can precede adapter startup. Wait for the peer's actual requests.
  await t.waitFor(() => assert.ok(w.requests().length >= expected.length), {
    timeout: 15000,
  });
  assert.deepEqual(
    w.requests().map((r) => r.prompt[0].text),
    expected,
    "The adapter must receive the submitted prompts in order",
  );
}
