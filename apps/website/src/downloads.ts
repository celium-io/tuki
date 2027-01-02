import { platforms, type Platform } from "./platforms";

function detect(): Platform | undefined {
  const hints = (
    navigator as Navigator & {
      userAgentData?: { platform: string; mobile: boolean };
    }
  ).userAgentData;
  const os = hints?.platform || navigator.userAgent;
  if (hints?.mobile || /Android|iPhone|iPad|iPod|CrOS|Mobile/i.test(navigator.userAgent)) return;
  if (/Windows/i.test(os)) return "windows";
  if (/Mac/i.test(os) && navigator.maxTouchPoints < 2) return "mac";
  if (/Linux/i.test(os) && !/arm|aarch64|i686/i.test(navigator.userAgent)) return "linux";
}

type Release = {
  body?: string;
  draft: boolean;
  prerelease: boolean;
  immutable: boolean;
  tag_name: string;
  assets: { name: string; state: string }[];
};

const releases = "https://github.com/celium-io/tuki/releases";
async function resolveInstaller(platform: Platform | "deb", cli: boolean) {
  const response = await fetch("https://api.github.com/repos/celium-io/tuki/releases?per_page=10", {
    credentials: "omit",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Error("Could not read releases");
  const list: Release[] = await response.json();
  const release = list.find(
    (r) =>
      !r.draft &&
      r.prerelease &&
      r.immutable &&
      /^v\d+\.\d+\.\d+-nightly\.\d{8}\.\d+(?:\.\d+)?$/.test(r.tag_name),
  );
  if (!release) throw Error("No nightly release");
  const prefix = cli ? "Tuki-CLI-" : platform === "windows" ? "Tuki-Setup-" : "Tuki-";
  const suffix =
    platform === "deb" ? "-linux-amd64.deb" : platforms[platform][cli ? "cli" : "desktop"];
  const name = prefix + release.tag_name.slice(1) + suffix;
  const uploaded = (file: string) =>
    release.assets.some((a) => a.name === file && a.state === "uploaded");
  if (!uploaded(name) || !uploaded("SHA256SUMS")) throw Error("Incomplete release");
  return {
    url: releases + "/download/" + release.tag_name + "/" + name,
    legacy: !cli && !release.body?.includes("Desktop includes the Tuki CLI."),
  };
}

const primary = document.querySelector<HTMLAnchorElement>(".choices .primary");
let pending = false;

async function download(link: HTMLAnchorElement, platform: Platform | "deb") {
  const message = link.closest("section")!.querySelector<HTMLElement>("[role=status]")!;
  if (pending) return;
  pending = true;
  message.textContent = "Finding the latest nightly…";
  try {
    const { url, legacy } = await resolveInstaller(platform, link.classList.contains("cli"));
    location.assign(url);
    message.textContent = legacy
      ? "This earlier nightly needs a separate CLI. Choose Get headless Tuki on the download page."
      : "";
  } catch {
    const link = document.createElement("a");
    link.href = releases;
    link.textContent = "Choose a download on GitHub";
    message.replaceChildren("Couldn’t confirm the installer. ", link);
  } finally {
    pending = false;
  }
}

const detected = detect();
if (detected && !primary) {
  const row = document.getElementById(detected)!;
  row.classList.add("detected");
  row.parentElement!.prepend(row);
}
if (detected && primary) {
  primary.querySelector("span")!.textContent = "Download for " + platforms[detected].label;
  document.querySelector("#variant")!.textContent = " · " + platforms[detected].arch;
  primary.onclick = (event) => {
    event.preventDefault();
    void download(primary, detected);
  };
}
for (const option of document.querySelectorAll<HTMLAnchorElement>("a[data-platform]")) {
  option.onclick = (event) => {
    event.preventDefault();
    void download(option, option.dataset.platform as Platform | "deb");
  };
}
const cli = document.querySelector<HTMLInputElement>("#cli")!;
for (const command of document.querySelectorAll<HTMLElement>(".command")) {
  const button = command.querySelector("button")!;
  button.hidden = false;
  let reset: number;
  const label = button.querySelector("span")!;
  document.addEventListener("change", () => {
    label.textContent = "Copy";
  });
  button.onclick = async () => {
    const visible = command.querySelector(cli.checked ? "code.cli" : "code.desktop")!;
    try {
      await navigator.clipboard.writeText(visible.textContent!);
      if (!visible.getClientRects().length) return;
      label.textContent = "Copied!";
    } catch {
      if (!visible.getClientRects().length) return;
      window.getSelection()?.selectAllChildren(visible);
      label.textContent = "Selected · copy manually";
    }
    clearTimeout(reset);
    reset = window.setTimeout(() => (label.textContent = "Copy"), 2500);
  };
}
