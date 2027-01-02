export const platforms = {
  windows: {
    label: "Windows",
    arch: "x64",
    format: ".exe",
    desktop: "-x64.exe",
    cli: "-win32-x64.zip",
  },
  mac: {
    label: "macOS",
    arch: "Apple silicon",
    format: ".dmg",
    desktop: "-mac-arm64.dmg",
    cli: "-darwin-arm64.zip",
  },
  linux: {
    label: "Linux",
    arch: "x64",
    format: "AppImage",
    desktop: "-linux-x86_64.AppImage",
    cli: "-linux-x64.zip",
  },
};
export type Platform = keyof typeof platforms;
