import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { useHost, type Host } from "../host/host";
import { browser } from "../browser/client";

export function CopyButton({ getText }: { getText: () => string }) {
  const host = useHost();
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="icon"
      aria-label={copied ? "Copied" : "Copy"}
      title="Copy"
      onClick={() => {
        void navigator.clipboard
          .writeText(getText())
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          })
          .catch(host.report);
      }}
    >
      {copied ? <Check /> : <Copy />}
    </button>
  );
}

export function preview(host: Host, html: string, title: string, path?: string) {
  const { selected, threads } = host.chats.getState();
  const root = threads[selected]?.workspace;
  const project = path && root ? { threadId: selected, root } : undefined;
  const key = JSON.stringify(path ? [root, path] : [selected, null, title]);
  void browser.preview(key, html, title, project).catch(host.report);
}
