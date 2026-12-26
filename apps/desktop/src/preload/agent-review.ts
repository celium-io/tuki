import { ipcRenderer } from "electron";
import type { AgentReview } from "../main/agents";

// This window has no application bridge. Registry fields and local paths
// are text, never HTML or parts of the window's URL.
ipcRenderer.once("provider:review", (_event, review: AgentReview, scheme: string) => {
  document.documentElement.style.colorScheme = scheme;
  const { kind, name } = review;
  const automatic = kind === "automatic";
  document.querySelector("h1")!.textContent = {
    local: "Enable " + name + " on this computer?",
    adapter: "Install the adapter for " + name + "?",
    provider: "Install " + name + "?",
    automatic: "Automatically update " + name + "?",
  }[kind];
  const list = document.querySelector("dl")!;
  for (const [label, value] of review.details) {
    const key = document.createElement("dt");
    key.textContent = label;
    const text = document.createElement("dd");
    text.textContent = value;
    list.append(key, text);
  }
  if (review.missingChecksum)
    document.getElementById("warning")!.textContent = "The publisher supplied no SHA-256 checksum.";
  document.getElementById("access")!.textContent = automatic
    ? "Future versions from this package or checksummed archive location can run install scripts with your account’s file, environment and network access. Changes to the source or launch settings still require review."
    : (kind === "local"
        ? "These programs"
        : "The download may include its own runtime. Agents and install scripts") +
      " run with your account’s file, environment and network access. Only enable code you trust.";
  const cancel = document.querySelector<HTMLButtonElement>("#cancel")!;
  const approve = document.querySelector<HTMLButtonElement>("#approve")!;
  approve.textContent = automatic ? "Allow automatic updates" : "Trust and enable";
  approve.title = automatic
    ? "Allow future updates from this source"
    : "Enable this provider on this computer";
  cancel.disabled = approve.disabled = false;
  cancel.focus();
  cancel.onclick = () => ipcRenderer.send("provider:decision", false);
  approve.onclick = (event) => {
    if (event.isTrusted) ipcRenderer.send("provider:decision", true);
  };
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") ipcRenderer.send("provider:decision", false);
  });
});
