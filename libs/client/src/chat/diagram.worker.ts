import { render, initialize } from "mermaid";

// Standalone image mode disables scripts, navigation and external SVG resources.
self.onmessage = async ({ data }: { data: string }) => {
  try {
    initialize({ startOnLoad: false, securityLevel: "strict", maxTextSize: 16384, maxEdges: 300 });
    const { svg } = await render("diagram", data);
    self.postMessage(svg.length <= 2_000_000 ? svg : undefined);
  } catch {
    self.postMessage(undefined);
  }
};
