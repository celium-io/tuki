export const platforms = {
  windows: {
    label: "Windows",
    arch: "x64",
    icon: "M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM2 9h20M8 9v11M5 6.5h.5",
    format: ".exe",
    desktop: "-x64.exe",
    cli: "-win32-x64.zip",
  },
  mac: {
    label: "macOS",
    arch: "Apple silicon",
    icon: "M6 3h12q2 0 2 2v12H4V5q0-2 2-2ZM1 19h22M8 9v.5m8-1v.5M9 12q3 2 6 0",
    format: ".dmg",
    desktop: "-mac-arm64.dmg",
    cli: "-darwin-arm64.zip",
  },
  linux: {
    label: "Linux",
    arch: "x64",
    icon: "M6 17c-2-5 2-6 2-11a4 4 0 0 1 8 0c0 5 5 7 2 11M7 13c-2 8 12 8 10 0M11 6v.3m3-.3v.3M10 9l2 1 2-1M4 20l2-2 3 3H4zM15 21l3-3 2 3z",
    format: "AppImage",
    desktop: "-linux-x86_64.AppImage",
    cli: "-linux-x64.zip",
  },
};
export type Platform = keyof typeof platforms;
