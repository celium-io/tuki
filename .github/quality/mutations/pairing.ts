import { shared, type MutationSuite } from "../mutation-case.ts";

const phonesWorkspaceClientTest = "apps/server/tests/integration/pairing/phones-workspace.test.ts";

export const phonesWorkspace: MutationSuite = {
  name: "phones-workspace",
  client: [
    {
      spec: phonesWorkspaceClientTest,
      file: "runtime/viewers/phones/devices/web_push.rs",
      from: "if revision != current.revision {",
      to: "if false {",
      pattern: "^only a paired browser can register Web Push and change its own current settings$",
      messages: ["Reject a stale notification update"],
    },
    {
      spec: phonesWorkspaceClientTest,
      file: shared.phones,
      from: "GitAction::Stage { .. } | GitAction::Unstage { .. }",
      to: "GitAction::StageAll { .. } | GitAction::Stage { .. } | GitAction::Unstage { .. }",
      pattern: "^workspace edits require the reviewed text and Git acts on the selected project$",
      messages: ["Keep bulk staging local"],
    },
    {
      spec: phonesWorkspaceClientTest,
      file: shared.phones,
      from: /terminal\s*&& matches!\(\s*command,/,
      to: "matches!(command,",
      pattern: "^only the owner can issue a workspace grant and the terminal is a separate opt-in$",
      messages: ["Terminal access requires a separate grant"],
    },
    {
      spec: phonesWorkspaceClientTest,
      file: "runtime/workspace/document.rs",
      from: "fs::rename(&temp, &target)?;",
      to: "fs::remove_file(&temp)?;",
      pattern: "^workspace edits require the reviewed text and Git acts on the selected project$",
      messages: ["Publish the reviewed document to the selected project"],
    },
  ],
  dependencies: ["libs/testing/phone-host.ts", "apps/server/src/runtime/viewers/phones/devices.rs"],
};

const phonesClientTest = "apps/server/tests/integration/pairing/phones.test.ts";

export const phones: MutationSuite = {
  name: "phones",
  client: [
    {
      spec: phonesClientTest,
      file: shared.threadCommands,
      from: "if expected_provider != t.meta.provider {",
      to: "if false {",
      pattern: "^a delayed phone reply cannot reach a different first-turn provider$",
      messages: ["a stale phone reply must not reach the replacement provider"],
    },
    {
      spec: phonesClientTest,
      file: shared.threadCommands,
      from: "t.receive_files(self, vec![], Some(text), None).await?;",
      to: "",
      pattern: "^a phone sends beside the shared draft",
      messages: ["the message sent from the phone reaches the agent"],
    },
    {
      spec: phonesClientTest,
      file: "runtime/viewers/phones/devices.rs",
      from: "PhoneAction::Revoke { id } => reply.revoked = Some(d.revoke(&id)?),",
      to: "PhoneAction::Revoke { .. } => (),",
      pattern: "^revocation disconnects only the selected phone and persists after restart$",
      messages: ["Revocation removes only the selected phone"],
    },
  ],
  dependencies: ["libs/testing/phone-host.ts"],
};

const hostsClientTest = "apps/server/tests/integration/pairing/hosts.test.ts";

export const hosts: MutationSuite = {
  name: "hosts",
  rust: [
    {
      spec: "apps/server/src/runtime/viewers/hosts/dispatch.rs",
      file: "runtime/viewers/hosts/dispatch.rs",
      from: "|| !parent.awaits_result(result)",
      to: "",
      test: "runtime::viewers::hosts::dispatch::tests::deferred_wake_rechecks_the_remote_result",
      label: "remote result check before a deferred wake",
      message: "Reading a completed result must suppress its deferred wake",
    },
  ],
  client: [
    {
      spec: hostsClientTest,
      file: "runtime/viewers/hosts/execution.rs",
      from: "run.os.as_ref().is_none_or(|os| os == &info.os)",
      to: "true",
      pattern: "^remote execution pins a Git commit and runs once on an eligible controlled host$",
      messages: ["An incompatible OS must block remote execution"],
    },
    {
      spec: hostsClientTest,
      file: "runtime/viewers/hosts/incoming.rs",
      from: "if headers.contains_key(header::ORIGIN) {",
      to: "if false {",
      pattern: "^a link carries one request and never a command$",
      messages: ["A web page cannot use this address"],
    },
    {
      spec: hostsClientTest,
      file: "runtime/viewers/hosts/incoming.rs",
      from: 'return close(ws, 4400, "This connection only lists threads").await;',
      to: "continue;",
      pattern: "^a link carries one request and never a command$",
      messages: ["A command must end the connection"],
    },
    {
      spec: hostsClientTest,
      file: "runtime/viewers/hosts/outgoing.rs",
      from: "if hello.id != issuer {",
      to: "if false && hello.id != issuer {",
      pattern: "^a host never offers its secret to another host at the same address$",
      messages: ["A replacement host must receive no invitation code"],
    },
    {
      spec: hostsClientTest,
      file: "runtime/viewers/hosts/outgoing.rs",
      from: /if hello\.id != link\.id \{(?=\s*return Err\(HostStatus::Replaced\);\s*\}\s*let secret = link\.secret\.clone\(\);\s*let reply)/,
      to: "if false {",
      pattern: "^a host never offers its secret to another host at the same address$",
      messages: ["A replacement host must receive no secret"],
    },
    {
      spec: hostsClientTest,
      file: "runtime/viewers/hosts/incoming.rs",
      from: "if !grant.control {",
      to: "if false {",
      pattern: "^a link carries one request and never a command$",
      messages: ["A list grant must never open a control session"],
    },
    {
      spec: hostsClientTest,
      file: "runtime/viewers/hosts/relay.rs",
      from: "if role.phone().map(|grant| grant.access().id) != target.pairing {",
      to: "if role.phone().is_some() != target.pairing.is_some() {",
      pattern: "^control stays on the selected host and never exceeds the viewer grant$",
      messages: ["A replacement pairing cannot resume a linked viewer"],
    },
    {
      spec: hostsClientTest,
      file: "runtime/viewers/hosts/relay.rs",
      from: "device.as_ref().is_none_or(phones::Grant::workspace)",
      to: "true",
      pattern: "^control stays on the selected host and never exceeds the viewer grant$",
      messages: ["A phone cannot gain workspace access"],
    },
    {
      spec: hostsClientTest,
      file: "runtime/viewers/hosts/registry.rs",
      from: "if let Some(sessions) = self.sessions.remove(id) {",
      to: "if false && let Some(sessions) = self.sessions.remove(id) {",
      pattern: "^either side ends a link at once and neighbors keep working$",
      messages: ["Revocation must close the live connection"],
    },
    {
      spec: hostsClientTest,
      file: "runtime/viewers/hosts/outgoing.rs",
      from: "host.list = List::named(host.list.name.clone());",
      to: "",
      pattern: "^a host never offers its secret to another host at the same address$",
      messages: ["Reconnect must replace the old list"],
    },
    {
      spec: hostsClientTest,
      file: "runtime/viewers/hosts.rs",
      from: '.is_none_or(|value| value != "1")',
      to: '.is_some_and(|value| value == *"")',
      pattern: "^linked hosts stay off unless the server starts with the switch$",
      messages: ["Links stay hidden without the switch"],
    },
    {
      spec: hostsClientTest,
      file: shared.phones,
      from: "if self.host.is_some() && matches!(command, Cmd::Preferences { .. }) {",
      to: "if false {",
      pattern: "^a phone may arrange Home directly but never through a control link$",
      messages: ["A linked viewer must not arrange Home"],
    },
  ],
  dependencies: [
    "libs/testing/phone-host.ts",
    "libs/testing/linked-hosts.ts",
    "apps/server/src/runtime/viewers/phones/devices.rs",
    "apps/server/src/runtime/viewers/hosts/list.rs",
  ],
};

const boardsClientTest = "apps/server/tests/integration/pairing/boards.test.ts";

export const boards: MutationSuite = {
  name: "boards",
  client: [
    {
      spec: boardsClientTest,
      file: "runtime/boards.rs",
      from: "if thread.board_binding.upgrade().is_some() {",
      to: "if false {",
      pattern: "^two viewers joining one thread leave exactly one request across both owners$",
      messages: ["The losing join must not reach the other owner"],
    },
    {
      spec: boardsClientTest,
      file: "runtime/boards.rs",
      from: "return Err(EDIT.into());\n                }\n                if drawing(revision) != drawing(&self.version) {",
      to: "return Err(EDIT.into());\n                }\n                if *revision != self.version {",
      pattern: "^permission changes never refuse a drawing that is still open$",
      messages: ["A permission change must not refuse an open drawing"],
    },
    {
      spec: boardsClientTest,
      file: "runtime/boards.rs",
      from: "ended != Some(g.link.as_str())",
      to: "(ended.is_some() || g.link.is_empty())",
      pattern: "^ending a link removes its board access and requests$",
      messages: ["Ending a link must remove its access and keep another computer's request"],
    },
  ],
  dependencies: ["libs/testing/phone-host.ts", "libs/testing/linked-hosts.ts"],
};

const homeClientTest = "apps/server/tests/integration/workspace/home.test.ts";

export const home: MutationSuite = {
  name: "home",
  client: [
    {
      spec: homeClientTest,
      file: shared.phones,
      from: "Cmd::Preferences { changes } => arranges_home(changes),",
      to: "Cmd::Preferences { changes } => changes.home_layout.is_some(),",
      pattern: "^a phone arranges Home without gaining another setting",
      messages: ["A layout must not carry another setting"],
    },
    {
      spec: homeClientTest,
      file: shared.commands,
      from: "return Ok(Reply::OpenHomeDraft(v.selected.clone()));",
      to: "return Ok(Reply::OpenHomeDraft(String::new()));",
      pattern: "^a prompt from Home opens as a draft",
      messages: ["The reply identifies this draft"],
    },
    {
      spec: homeClientTest,
      file: shared.preferences,
      from: "check_home(layout)?;",
      to: "",
      pattern: "^viewers share one arrangement",
      messages: ["A repeated section must be refused"],
    },
    {
      spec: homeClientTest,
      file: shared.preferences,
      from: 'self.preferences["homeLayout"] != serde_json::to_value(expected)?',
      to: 'false && self.preferences["homeLayout"] != serde_json::to_value(expected)?',
      pattern: "^viewers share one arrangement",
      messages: ["A stale layout must reject the entire patch"],
    },
  ],
  dependencies: [
    "libs/testing/phone-host.ts",
    "apps/server/src/runtime/conversations/new_thread.rs",
  ],
};
