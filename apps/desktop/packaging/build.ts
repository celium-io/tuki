import { writeNotices } from "../../../libs/packaging/notices.ts";
import { verifyFFmpeg } from "./ffmpeg.ts";
import { copyModules, exe, node, npm, release, windows } from "../../../libs/packaging/index.ts";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdtempDisposableSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { sign } from "@electron/osx-sign";
import { Arch, build, Platform } from "electron-builder";
import desktop from "../package.json" with { type: "json" };

// Keep the existing ad-hoc signing permissions. The signer defaults would
// also grant Photos access and enable JIT in the plugin helper.
function macEntitlements(file: string) {
  if (file.includes("(Plugin).app")) {
    return [
      "com.apple.security.cs.allow-unsigned-executable-memory",
      "com.apple.security.cs.disable-library-validation",
    ];
  }
  const jit = "com.apple.security.cs.allow-jit";
  if (file.includes("(GPU).app") || file.includes("(Renderer).app")) return [jit];
  return [
    jit,
    "com.apple.security.device.audio-input",
    "com.apple.security.device.bluetooth",
    "com.apple.security.device.camera",
    "com.apple.security.device.print",
    "com.apple.security.device.usb",
    "com.apple.security.personal-information.location",
  ];
}

const targets = {
  win32: Platform.WINDOWS.createTarget(["nsis"], Arch.x64),
  darwin: Platform.MAC.createTarget(["dmg", "zip"], Arch.arm64),
  linux: Platform.LINUX.createTarget(["AppImage", "deb"], Arch.x64),
};
const require = createRequire(import.meta.url);
const electronDist = join(dirname(require.resolve("electron/package.json")), "dist");
const version = process.env.TUKI_VERSION || desktop.version;
const { server, program, target } = release(version);

using stage = mkdtempDisposableSync(join(tmpdir(), "tuki-package-"));
const app = join(stage.path, "app");
cpSync(resolve("out"), join(app, "out"), { recursive: true });
const { description, main, license } = desktop;
writeFileSync(
  join(app, "package.json"),
  JSON.stringify({
    name: "tuki",
    desktopName: "tuki.desktop",
    version,
    description,
    main,
    license,
    homepage: "https://tuki.run",
  }),
);

// Local builds must never use an ambient signing identity or publish artifacts.
delete process.env.CSC_LINK;
delete process.env.WIN_CSC_LINK;
process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
// PRs use the same keyless signature as local previews. No signing secrets are used.
if (process.platform === "darwin") process.env.CSC_FOR_PULL_REQUEST = "true";
let linuxLauncher: string | undefined;
const icon = resolve("src/main/tuki.png");
await build({
  projectDir: app,
  targets: targets[process.platform as keyof typeof targets],
  publish: "never",
  config: {
    appId: "app.tuki.desktop",
    // The Mac bundle and Linux install directory must still replace Tuki in place.
    productName: windows ? "Tuki (Beta)" : "Tuki",
    artifactName: "Tuki-${version}-${os}-${arch}.${ext}",
    directories: { output: resolve("release") },
    electronVersion: desktop.devDependencies.electron,
    electronDist,
    downloadAlternateFFmpeg: true,
    electronFuses: { runAsNode: false },
    npmRebuild: false,
    publish: null,
    files: ["out/**/*", "package.json"],
    extraResources: [
      { from: program, to: "bin/tuki" + exe },
      { from: server, to: "server/tuki-server" + exe },
      { from: resolve("../web/dist"), to: "web/dist" },
      { from: resolve("../web/host.ts"), to: "web/host.ts" },
      windows
        ? { from: node, to: "runtime", filter: ["node.exe", "npm.cmd", "npx.cmd", "LICENSE"] }
        : { from: process.execPath, to: "runtime/node" },
      ...(windows ? [] : [{ from: join(node, "../LICENSE"), to: "runtime/LICENSE" }]),
    ],
    afterPack({ appOutDir, packager }) {
      const resources = packager.getResourcesDir(appOutDir);
      verifyFFmpeg(resources);
      writeFileSync(
        join(resources, "app-update.yml"),
        "updaterCacheDirName: " + packager.appInfo.updaterCacheDirName + "\n",
      );
      writeNotices(resources, target, true);
      rmSync(join(resources, "default_app.asar"), { force: true });
      copyModules(npm, join(resources, "runtime/node_modules/npm"));
      if (windows) {
        const speech = join(resources, "speech");
        const packages = join(dirname(require.resolve("sherpa-onnx-node")), "..");
        // pnpm links the platform package beside its parent.
        for (const name of ["sherpa-onnx-node", "sherpa-onnx-win-x64"])
          copyModules(realpathSync(join(packages, name)), join(speech, "node_modules", name));
        const whisper = "@fugood/node-whisper-win32-x64-vulkan";
        copyModules(dirname(require.resolve(whisper)), join(speech, "node_modules", whisper));
        cpSync(resolve("packaging/speech-notices"), speech, { recursive: true });
      }
      if (process.platform === "linux") linuxLauncher = join(appOutDir, "tuki-desktop");
      if (!windows)
        for (const file of ["bin/tuki", "server/tuki-server", "runtime/node"])
          chmodSync(join(resources, file), 0o755);
    },
    artifactBuildStarted() {
      // electron-builder flips fuses after afterPack. Keep Electron at its original
      // path until then, and install the wrapper once before either Linux target reads it.
      if (!linuxLauncher) return;
      renameSync(linuxLauncher, join(dirname(linuxLauncher), "tuki-electron"));
      cpSync(resolve("packaging/linux-launcher.sh"), linuxLauncher);
      chmodSync(linuxLauncher, 0o755);
      linuxLauncher = undefined;
    },
    win: { icon: resolve("src/main/tuki.ico"), asarUnpack: "**/*.ico" },
    nsis: {
      artifactName: "Tuki-Setup-${version}-${arch}.${ext}",
      include: resolve("packaging/installer.nsh"),
      uninstallDisplayName: "Tuki (Beta)",
      perMachine: false,
      packElevateHelper: false,
      createStartMenuShortcut: true,
      createDesktopShortcut: false,
      deleteAppDataOnUninstall: false,
      runAfterFinish: false,
    },
    // Ad-hoc signed only: Apple Silicon requires a signature, and there is no
    // Developer ID or notarization yet.
    mac: {
      icon,
      extendInfo: { CFBundleDisplayName: "Tuki (Beta)" },
      identity: "-",
      // The unpacked Mac distribution keeps these files beside Electron.app.
      extraResources: [
        { from: join(electronDist, "LICENSE"), to: "LICENSE.electron.txt" },
        { from: join(electronDist, "LICENSES.chromium.html"), to: "LICENSES.chromium.html" },
      ],
      // A keychain name can also contain "-". Never use a discovered identity.
      async sign(options) {
        await sign({
          ...options,
          identity: "-",
          identityValidation: false,
          preAutoEntitlements: false,
          preEmbedProvisioningProfile: false,
          optionsForFile: (file) => ({
            entitlements: macEntitlements(file),
            hardenedRuntime: false,
            timestamp: "none",
          }),
        });
        const resources = join(options.app, "Contents/Resources");
        execFileSync("/usr/bin/cmp", [process.execPath, join(resources, "runtime/node")]);
      },
      signIgnore: ["/Contents/Resources/runtime/"],
      hardenedRuntime: false,
      notarize: false,
      category: "public.app-category.developer-tools",
    },
    appImage: { executableArgs: [] },
    deb: {
      // Append to the builder defaults. The depends option replaces them.
      fpm: [
        "--depends",
        "libasound2t64 | libasound2",
        "--before-install",
        resolve("packaging/upgrade-deb.sh"),
      ],
    },
    linux: {
      icon,
      executableName: "tuki-desktop",
      syncDesktopName: true,
      desktop: { entry: { Name: "Tuki (Beta)" } },
      category: "Development",
      maintainer: "Tuki contributors",
    },
  },
});
