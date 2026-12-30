import assert from "node:assert/strict";
import { test } from "node:test";
import type { InstalledAgent } from "../platform/session.ts";
import {
  availableUpdate,
  missingAgents,
  agentGroups,
  providerColor,
  providerName,
  setInstalled,
  signInStatus,
  threadAccount,
  useAgents,
} from "./agents.ts";
import { localHost } from "../host/host.ts";

const account = (agent: string, agentName: string, id: string, name: string): InstalledAgent => ({
  id,
  name: agentName + " · " + name,
  version: "Configured",
  enabled: true,
  account: { agent, agentName, name, revision: id === agent ? null : "1" },
});
const personal = account("claude", "Claude Code", "claude", "Personal");
const work = account("claude", "Claude Code", "claude~00000001", "Work");
const other: InstalledAgent = {
  id: "registry-example",
  name: "Example",
  version: "1.0.0",
  enabled: true,
};

test("the host's account names replace the default row, and older hosts still show both agents", () => {
  setInstalled(localHost, [personal, work, other], ["claude"]);
  assert.deepEqual(
    useAgents.getState().all.map(({ id, name }) => [id, name]),
    [
      ["claude", "Claude Code · Personal"],
      ["claude~00000001", "Claude Code · Work"],
      ["registry-example", "Example"],
    ],
  );
  setInstalled(localHost, [], ["claude", "codex"]);
  assert.deepEqual(
    useAgents.getState().all.map(({ name }) => name),
    ["Claude Code", "Codex"],
  );
});

test("accounts group under their agent, and an agent with one login has no accounts", () => {
  setInstalled(localHost, [personal, work, other], ["claude"]);
  assert.deepEqual(
    agentGroups(useAgents.getState().all).map(({ agent, accounts }) => [
      agent.id,
      accounts.map(({ id }) => id),
    ]),
    [
      ["claude", ["claude", "claude~00000001"]],
      ["registry-example", []],
    ],
  );
});

test("a thread names only its own account when the same agent has several", () => {
  const codex = account("codex", "Codex", "codex", "Work");
  const all = [personal, work, codex, other];
  assert.equal(threadAccount(all, personal.id)?.name, "Personal");
  assert.equal(threadAccount(all, work.id)?.name, "Work");
  assert.equal(threadAccount(all, codex.id), undefined);
  assert.equal(threadAccount(all, other.id), undefined);
  assert.equal(threadAccount(all, "claude~00000002"), undefined);
  assert.equal(threadAccount([personal, codex], personal.id), undefined);
  assert.equal(threadAccount([personal, codex], work.id), undefined);
});

test("a saved thread keeps a readable provider after its account is removed", () => {
  setInstalled(localHost, [personal, work], ["claude", "codex"]);
  assert.equal(providerName("claude~00000001", useAgents.getState().all), "Claude Code · Work");
  assert.equal(
    providerName("claude~0000000f", useAgents.getState().all),
    "Claude Code · Removed account",
  );
  assert.equal(providerName("codex~0000000f", useAgents.getState().all), "Codex · Removed account");
  assert.equal(providerName("registry-gone", useAgents.getState().all), "gone");
  setInstalled(localHost, [], []);
  assert.equal(providerName("claude", useAgents.getState().all), "Claude Code");
});

test("additional accounts keep distinct colors beyond the first three shades", () => {
  for (const [agent, base] of [
    ["claude", "var(--orange)"],
    ["codex", "var(--fg)"],
  ] as const) {
    const accounts = ["Personal", "Work", "Studio", "Research", "Team", "Demo"].map((name, i) =>
      account(agent, agent, i ? agent + "~0000000" + i : agent, name),
    );
    setInstalled(localHost, accounts, [agent]);
    const colors = accounts.map(({ id }) => providerColor(id, useAgents.getState().all));
    assert.equal(colors[0], base);
    assert.equal(new Set(colors).size, accounts.length, agent);
  }
});

test("sign-in text separates signed out, unknown and never checked", () => {
  assert.deepEqual(signInStatus(null), { signedOut: false, text: "Sign-in not checked yet" });
  assert.deepEqual(signInStatus("unauthenticated"), { signedOut: true, text: "Not signed in" });
  assert.equal(signInStatus("authenticated").text, "Signed in");
  assert.equal(
    signInStatus("authenticated / Example Max (active) - work@example.com").text,
    "Example Max · work@example.com",
  );
  assert.deepEqual(signInStatus("status_unavailable"), {
    signedOut: false,
    text: "This agent doesn’t report its sign-in",
  });
});

test("saved work names every agent that is turned off or gone, once", () => {
  const off = { ...account("codex", "Codex", "codex", "Work"), enabled: false };
  const all = [personal, off];
  assert.equal(missingAgents([personal.id], all), "");
  assert.equal(missingAgents(["codex", personal.id, "codex"], all), off.name);
  assert.equal(missingAgents(["codex", "registry-gone"], all), off.name + " and gone");
});

test("registry updates follow SemVer precedence and offer changed nonstandard labels for review", () => {
  function update(from: string, version: string) {
    const release = {
      id: "example",
      name: "Example",
      version,
      description: "",
      source: "example@" + version,
      kind: "npm",
    };
    return availableUpdate({ ...other, version: from }, [release])?.version;
  }
  assert.equal(update("1.0.0", "1.0.0-rc.1"), undefined);
  assert.equal(update("1.0.0-rc.1", "1.0.0"), "1.0.0");
  assert.equal(update("1.0.0-rc.2", "1.0.0-rc.10"), "1.0.0-rc.10");
  assert.equal(update("1.0.0+1", "1.0.0+2"), undefined);
  assert.equal(update("1.10.0", "1.9.0"), undefined);
  assert.equal(update("nightly", "nightly"), undefined);
  assert.equal(update("preview", "nightly"), "nightly");
});
