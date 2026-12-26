import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { test, type TestContext } from "node:test";
import { listen, providers } from "./relay.ts";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "phone-relay-"));
  const file = join(dir, "relay.json");
  let server: Server | undefined;
  t.after(async () => {
    await server?.[Symbol.asyncDispose]();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    file,
    async connect(senders: Parameters<typeof listen>[1]) {
      server = await listen(file, senders);
      return poster(file, server);
    },
  };
}

function poster(file: string, server: Server) {
  const { port, secret } = JSON.parse(readFileSync(file, "utf8"));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  assert.equal(address.address, "127.0.0.1");
  assert.match(secret, /^[a-f0-9]{64}$/);
  if (process.platform !== "win32")
    assert.equal(statSync(file).mode & 0o077, 0);
  return (event: unknown, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${port}/push`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
        ...headers,
      },
      body: typeof event === "string" ? event : JSON.stringify(event),
    });
}

const ios = {
  platform: "ios",
  token: "aAbB0011",
  threadId: "thread-a",
  approval: true,
};
const android = {
  platform: "android",
  token: "device:sample_2",
  threadId: "thread-b",
  approval: false,
};

test("direct token routing sends only a generic alert and the tapped thread to each SDK", async (t) => {
  const { file, connect } = fixture(t);
  const key = file + ".sample";
  writeFileSync(key, "synthetic");
  const calls: unknown[] = [];
  const modules = {
    apns2: {
      ApnsClient: class {
        constructor(options: Record<string, string | Buffer>) {
          assert.equal(options.host, "api.sandbox.push.apple.com");
          assert.equal(options.defaultTopic, "com.example.phone");
          assert.equal(options.team, "example-team");
          assert.equal(options.keyId, "example-key");
          assert.equal(options.signingKey?.toString(), "synthetic");
        }
        send({ token, options }: { token: string; options: unknown }) {
          calls.push({ token, options });
        }
      },
      Notification: class {
        constructor(token: string, options: unknown) {
          Object.assign(this, { token, options });
        }
      },
    },
    "firebase-admin/app": {
      applicationDefault: () => "synthetic",
      initializeApp: (options: unknown) => options,
    },
    "firebase-admin/messaging": {
      getMessaging(app: unknown) {
        assert.deepEqual(app, {
          credential: "synthetic",
          projectId: "example-project",
        });
        return { send: (message: unknown) => calls.push(message) };
      },
    },
  };
  const senders = await providers(
    {
      APNS_KEY_FILE: key,
      APNS_KEY_ID: "example-key",
      APNS_TEAM_ID: "example-team",
      APNS_TOPIC: "com.example.phone",
      APNS_ENVIRONMENT: "sandbox",
      FCM_PROJECT_ID: "example-project",
    },
    async (name) => modules[name],
  );
  const post = await connect(senders);
  const before = Date.now();
  assert.equal((await post(ios)).status, 204);
  assert.equal((await post(android)).status, 204);
  const { expiration } = (calls[0] as { options: { expiration: Date } })
    .options;
  assert.ok(
    expiration.getTime() >= before + 60_000 &&
      expiration.getTime() <= Date.now() + 60_000,
  );
  assert.deepEqual(calls, [
    {
      token: "aAbB0011",
      options: {
        alert: { title: "Tuki", body: "A thread needs your input." },
        data: { threadId: "thread-a" },
        expiration,
      },
    },
    {
      token: "device:sample_2",
      notification: { title: "Tuki", body: "A turn finished." },
      data: { threadId: "thread-b" },
      android: { priority: "high", ttl: 60_000 },
    },
  ]);
});

test("unauthorized or malformed events never reach a sender", async (t) => {
  const calls: unknown[] = [];
  const send = (...args: unknown[]) => calls.push(args);
  const post = await fixture(t).connect({ ios: send, android: send });
  for (const authorization of ["", "Bearer " + "x".repeat(64)]) {
    assert.equal((await post(ios, { authorization })).status, 401);
  }
  assert.equal((await post(ios, { "content-type": "text/plain" })).status, 415);
  assert.equal((await post("x".repeat(8193))).status, 413);
  for (const event of [
    "{",
    "null",
    { ...ios, token: "aab" },
    { ...ios, token: "" },
    { ...android, token: "/topics/example" },
    { ...android, token: "a".repeat(4097) },
    { ...android, platform: "constructor" },
    { ...android, threadId: "not a thread" },
    { ...ios, approval: "true" },
    { ...ios, action: "approve" },
    { ...android, text: "chat" },
  ]) {
    assert.equal((await post(event)).status, 400);
  }
  assert.deepEqual(calls, []);
});

test("unconfigured platforms and failed deliveries cannot fall back or expose errors", async (t) => {
  const calls: unknown[] = [];
  const post = await fixture(t).connect({
    async android(token) {
      calls.push(token);
      throw new Error("private upstream response " + token);
    },
  });
  assert.equal((await post(ios)).status, 503);
  const failed = await post(android);
  assert.equal(failed.status, 502);
  assert.equal(await failed.text(), "");
  assert.deepEqual(calls, [android.token]);
});

test("startup requires explicit configuration and preserves another relay's file", async (t) => {
  const { file } = fixture(t);
  await assert.rejects(providers({}), /No sender/);
  await assert.rejects(providers({ APNS_KEY_FILE: file }), /Incomplete/);
  await assert.rejects(listen("relative.json", {}), /absolute/);
  const first = await listen(file, {});
  const descriptor = readFileSync(file, "utf8");
  await assert.rejects(listen(file, {}), { code: "EEXIST" });
  assert.equal(readFileSync(file, "utf8"), descriptor);
  await first[Symbol.asyncDispose]();
  assert.equal(existsSync(file), false);
  const next = await listen(file, {});
  assert.notEqual(
    JSON.parse(readFileSync(file, "utf8")).secret,
    JSON.parse(descriptor).secret,
  );
  writeFileSync(file, "replacement");
  await next[Symbol.asyncDispose]();
  assert.equal(readFileSync(file, "utf8"), "replacement");
});
