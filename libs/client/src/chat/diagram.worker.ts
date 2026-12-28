import { render, initialize } from "mermaid";

// Standalone image mode disables scripts, navigation and external SVG resources.
self.onmessage = async ({ data }: { data: { source: string; theme: "light" | "dark" } }) => {
  try {
    initialize({
      theme: data.theme === "dark" ? "dark" : "default",
      startOnLoad: false,
      securityLevel: "strict",
      maxTextSize: 16384,
      maxEdges: 300,
      gantt: { useMaxWidth: false },
      flowchart: { useMaxWidth: false, minNodeWidth: 64, rankSpacing: 28 },
    });
    const { svg } = await render("diagram", data.source);
    self.postMessage(
      svg.length <= 2_000_000
        ? "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg)
        : undefined,
    );
  } catch {
    self.postMessage(undefined);
  }
};
