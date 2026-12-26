// A test launched in a host shell must never bind its phone port, use its relay or link to it.
const phoneSettings = new Set([
  "TUKI_REMOTE_ORIGIN",
  "TUKI_REMOTE_PORT",
  "TUKI_PUSH_RELAY_FILE",
  "TUKI_LINKED_HOSTS",
  "TUKI_REMOTE_EXECUTION",
]);

export function clearPhoneHostSettings(env: NodeJS.ProcessEnv) {
  // On Windows the case of a name survives copying process.env into a plain object.
  for (const key of Object.keys(env)) if (phoneSettings.has(key.toUpperCase())) delete env[key];
}

// The coverage runner sets NODE_V8_COVERAGE so its children report coverage.
// Scripted agents started by the server would inherit it, but the server can
// stop an agent while Node is writing that file. The empty file then fails the
// whole coverage report. These agents only run test fixtures outside the
// measured sources, so they never report coverage.
export function serverEnvironment(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...process.env };
  clearPhoneHostSettings(env);
  // The scripted Gemini peer tests both modes independently of the developer’s shell.
  for (const key of Object.keys(env))
    if (key.toUpperCase() === "GEMINI_FORCE_ENCRYPTED_FILE_STORAGE") delete env[key];
  return { ...env, ...overrides, NODE_V8_COVERAGE: undefined };
}
