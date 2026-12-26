import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import manifest from "./package.json" with { type: "json" };

const platform = process.argv[2];
if (platform !== "android" && platform !== "ios") throw new Error("Choose android or ios.");
if (platform === "ios") {
  // cap sync rewrites plugin manifests. Detach pnpm hard links before writing to them.
  for (const name of Object.keys(manifest.dependencies)) {
    const path = resolve("node_modules", name, "Package.swift");
    if (!existsSync(path) || statSync(path).nlink === 1) continue;
    copyFileSync(path, path + ".tmp");
    renameSync(path + ".tmp", path);
  }
}

const env: NodeJS.ProcessEnv = { ...process.env, CAP_TELEMETRY_DISABLED: "1" };
execFileSync(process.execPath, ["node_modules/@capacitor/cli/bin/capacitor", "sync", platform], {
  env,
  stdio: "inherit",
});
if (process.argv[3] === "--sync-only") process.exit(0);

mkdirSync("out", { recursive: true });
if (platform === "android") {
  const java = env.JAVA_HOME ? resolve(env.JAVA_HOME, "bin", "java") : "java";
  execFileSync(
    java,
    [
      "-jar",
      "gradle/wrapper/gradle-wrapper.jar",
      "--no-daemon",
      ":app:assembleDebug",
      ":wear:assembleDebug",
      ":companion:testDebugUnitTest",
      ":wear:testDebugUnitTest",
    ],
    { cwd: "android", env, stdio: "inherit" },
  );
  copyFileSync("android/app/build/outputs/apk/debug/app-debug.apk", "out/Tuki-debug.apk");
  copyFileSync("android/wear/build/outputs/apk/debug/wear-debug.apk", "out/Tuki-Wear-debug.apk");
} else {
  execFileSync(
    "xcrun",
    [
      "swiftc",
      "-parse-as-library",
      "ios/App/Shared/Companion.swift",
      "ios/Tests/CompanionTests.swift",
      "-o",
      "out/CompanionTests",
    ],
    { env, stdio: "inherit" },
  );
  execFileSync(resolve("out/CompanionTests"), { env, stdio: "inherit" });
  execFileSync(
    "xcodebuild",
    [
      "-project",
      "ios/App/App.xcodeproj",
      "-scheme",
      "App",
      "-configuration",
      "Debug",
      "-destination",
      "generic/platform=iOS Simulator",
      "-derivedDataPath",
      "out/DerivedData",
      // Local ad hoc signing lets the simulator use Keychain without a developer team.
      "CODE_SIGNING_ALLOWED=YES",
      "AD_HOC_CODE_SIGNING_ALLOWED=YES",
      "CODE_SIGN_IDENTITY=-",
      "DEVELOPMENT_TEAM=",
      "PROVISIONING_PROFILE_SPECIFIER=",
      "build",
    ],
    { env, stdio: "inherit" },
  );
  // A changed bundle hash must not leave an older client in the exported app.
  rmSync("out/Tuki.app", { recursive: true, force: true });
  cpSync("out/DerivedData/Build/Products/Debug-iphonesimulator/App.app", "out/Tuki.app", {
    recursive: true,
  });
}
