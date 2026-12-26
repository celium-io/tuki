import { checkAgentUpdates, localHost, report } from "@tuki/client/workspace";

// Import once after the first snapshot, before displaying the restored workspace.
export async function initializeDesktop(workspace?: string) {
  const { remote, agents } = window.tuki;
  try {
    const { importDesktop } = await import("./legacy.ts");
    await importDesktop(remote.request, workspace);
  } catch (error) {
    report("Could not import the previous desktop profile. Reload to retry. " + String(error));
  }
  if (agents.automatic) {
    const check = () => void checkAgentUpdates(localHost);
    check();
    const timer = window.setInterval(check, 6 * 60 * 60 * 1000);
    window.addEventListener("pagehide", () => window.clearInterval(timer), { once: true });
  }
}
