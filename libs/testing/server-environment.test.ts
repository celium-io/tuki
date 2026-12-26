import assert from "node:assert/strict";
import { test } from "node:test";
import { serverEnvironment } from "./server-environment.ts";

test("only the fixture selects the scripted Gemini storage mode", (t) => {
  t.mock.property(process, "env", {
    Gemini_Force_Encrypted_File_Storage: "true",
    GEMINI_FORCE_ENCRYPTED_FILE_STORAGE: "true",
  });
  const local = serverEnvironment();
  assert.equal(local.Gemini_Force_Encrypted_File_Storage, undefined);
  assert.equal(local.GEMINI_FORCE_ENCRYPTED_FILE_STORAGE, undefined);
  assert.equal(
    serverEnvironment({ GEMINI_FORCE_ENCRYPTED_FILE_STORAGE: "true" })
      .GEMINI_FORCE_ENCRYPTED_FILE_STORAGE,
    "true",
  );
});

test("test launches discard host phone settings and keep explicit fixture settings", (t) => {
  const host = {
    TUKI_REMOTE_ORIGIN: "https://host.example",
    TUKI_REMOTE_PORT: "39141",
    TUKI_PUSH_RELAY_FILE: "host-relay.json",
    Tuki_Remote_Port: "39143",
    TUKI_LINKED_HOSTS: "1",
    TUKI_REMOTE_EXECUTION: "1",
  };
  t.mock.property(process, "env", { ...process.env, ...host });
  const local = serverEnvironment();
  const phone = serverEnvironment({ TUKI_REMOTE_PORT: "39142" });
  assert.equal(phone.TUKI_REMOTE_PORT, "39142");
  assert.equal(phone.TUKI_PUSH_RELAY_FILE, undefined);
  for (const key of Object.keys(host)) {
    assert.equal(local[key], undefined, key);
  }
});
