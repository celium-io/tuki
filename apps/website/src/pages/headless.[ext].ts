import { readFileSync } from "node:fs";

export function getStaticPaths() {
  return ["sh", "ps1"].map((ext) => ({ params: { ext } }));
}

// Keep validation and download logic identical to the desktop installer.
export function GET({ params: { ext } }: { params: { ext: string } }) {
  const script = readFileSync("public/install." + ext, "utf8");
  const headless =
    ext === "sh"
      ? script.replace('install_tuki "$@"', "install_tuki --headless")
      : script.replace("} $args", "} '-Headless'");
  if (headless === script) throw Error("Missing installer entry point for " + ext);
  return new Response(headless);
}
