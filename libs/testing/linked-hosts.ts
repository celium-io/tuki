import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { TestContext } from "node:test";
import { WebSocket } from "ws";
import type { HostAction, LinkedHostPatch, HostThread } from "@tuki/protocol";
import { freePort } from "./phone-host.ts";
import { peer, serverBinary } from "./paths.ts";
import { serverEnvironment } from "./server-environment.ts";
import { createRpcProfile } from "./server.ts";
import { connectViewer, type RpcClient, type View } from "./viewer.ts";

type Invitation = Extract<HostAction, { action: "invite" | "inviteControl" | "inviteManager" }>;

type Host = Omit<LinkedHostPatch, "threads"> & {
  threads: Record<string, HostThread>;
};

/** What a viewer knows about linked hosts after every update so far. */
export function linkedHosts(views: View[]) {
  const hosts: Record<string, Host> = {};
  for (const { hosts: patch } of views)
    for (const [id, change] of Object.entries(patch?.linked ?? {})) {
      if (!change) {
        delete hosts[id];
        continue;
      }
      const { threads, ...rest } = change;
      const host = (hosts[id] = {
        ...hosts[id],
        ...rest,
        threads: { ...hosts[id]?.threads },
      });
      // A lost connection sets this. The next one leaves it out.
      if (rest.seen === undefined) delete host.seen;
      for (const [thread, summary] of Object.entries(threads ?? {}))
        if (summary) host.threads[thread] = summary;
        else delete host.threads[thread];
    }
  return hosts;
}

/** A real server with its own profile. Pass a distinct clone for each host when testing remote execution. */
export async function startHost(
  t: TestContext,
  name: string,
  project: string,
  options?: { linked?: boolean; remote?: boolean; execution?: boolean },
) {
  const host = await openLinkedHost(name, project, options);
  t.after(host.dispose);
  return host;
}

/** Playwright owns its fixture lifetime separately from node:test. */
export async function openLinkedHost(
  name: string,
  project: string,
  { linked = true, remote = true, execution = false } = {},
) {
  const profile = createRpcProfile();
  const port = remote ? await freePort() : undefined;
  mkdirSync(project, { recursive: true });
  let stop = async () => {};
  let token: string;
  const host = {
    profile: profile.path,
    remote: "http://127.0.0.1:" + port,
    owner: undefined as unknown as RpcClient,
    local: "",
    clientToken: "",
    stop: () => stop(),
    async dispose() {
      await stop();
      profile.remove();
    },
    openOwner(selected?: string) {
      return connectViewer(new WebSocket(host.local), { token, selected });
    },
    async start({ linked: link = linked, execution: execute = execution } = {}) {
      token = crypto.randomUUID();
      const server = spawn(
        serverBinary,
        ["--exit-on-stdin-eof", "--", process.execPath, peer, "--login-form"],
        {
          env: serverEnvironment({
            ...(port && {
              TUKI_REMOTE_ORIGIN: `https://${name}.example.org`,
              TUKI_REMOTE_PORT: String(port),
            }),
            ...(link && { TUKI_LINKED_HOSTS: "1" }),
            ...(execute && { TUKI_REMOTE_EXECUTION: "1" }),
            TUKI_CODEX_COMMAND: execution ? JSON.stringify([process.execPath, peer]) : undefined,
            TUKI_WORKSPACE: project,
            TUKI_MANAGED_HOME: undefined,
            TUKI_DATA_DIR: profile.path,
            TUKI_TOKEN: token,
            TUKI_PORT: "0",
            TUKI_HOST: "127.0.0.1",
          }),
          stdio: ["pipe", "pipe", "inherit"],
          windowsHide: true,
        },
      );
      const [line] = await once(createInterface({ input: server.stdout }), "line");
      host.local = "ws://127.0.0.1:" + JSON.parse(line).port + "/client";
      host.owner = await host.openOwner();
      const running = JSON.parse(readFileSync(join(profile.path, "running.json"), "utf8"));
      host.clientToken = running.clientToken;
      stop = async () => {
        stop = async () => {};
        await host.owner.close();
        const done = once(server, "exit");
        server.stdin.end();
        await done;
      };
    },
    manage: (action: HostAction) => host.owner.request({ type: "hosts", ...action }),
    /** An invitation that reaches this host without a certificate. */
    async invite(action: Invitation = { action: "invite" }) {
      const { invitation } = await host.manage(action);
      const address = `https://${name}.example.org`;
      assert.ok(invitation && invitation.startsWith(address + "/#host-link="));
      return invitation.replace(address, host.remote);
    },
  };
  await host.start();
  return host;
}

type TestHost = Awaited<ReturnType<typeof openLinkedHost>>;

/** Redeem a new invitation and identify its link even if the viewer already has others. */
export async function linkHost(viewer: TestHost, host: TestHost, action: Invitation) {
  const invitation = await host.invite(action);
  const { links } = await viewer.manage({ action: "link", invitation });
  const link = links.find((item) => item.origin === host.remote);
  assert.ok(link, "The invitation must link the requested host");
  return link;
}
