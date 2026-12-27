import { useState } from "react";
import { Globe } from "lucide-react";
import type { BrowserTab } from "@tuki/protocol";
import { browser } from "./client";
import "./page-dialog.css";

// Website messages stay inside the tab and never take focus from another task.
export function PageDialog({
  tab,
  onError,
}: {
  tab: BrowserTab;
  onError: (error: unknown) => void;
}) {
  const { dialog } = tab;
  const [value, setValue] = useState(dialog?.defaultPrompt ?? "");
  const [pending, setPending] = useState(false);
  if (!dialog) return null;
  const leave = dialog.kind === "beforeunload";
  const prompt = dialog.kind === "prompt";

  function answer(accept: boolean) {
    if (!dialog || pending) return;
    setPending(true);
    void browser
      .request({
        type: "answerDialog",
        id: tab.id,
        dialogId: dialog.id,
        accept,
        promptText: accept && prompt ? value : "",
      })
      .catch((error: unknown) => {
        setPending(false);
        onError(error);
      });
  }

  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-label="Website message"
      className="bp-dialog"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          answer(false);
        }
      }}
    >
      <div className="bp-dialog-site">
        <Globe size={15} /> Website message
      </div>
      <strong dir="ltr">{dialog.origin}</strong>
      <p dir="auto">
        {leave ? "Unsaved changes may be lost if you leave this page." : dialog.message}
      </p>
      {prompt && (
        <input
          aria-label="Your answer"
          value={value}
          maxLength={4096}
          readOnly={pending}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) answer(true);
          }}
        />
      )}
      <div className="bp-dialog-actions">
        {dialog.kind !== "alert" && (
          <button className="bp-render" disabled={pending} onClick={() => answer(false)}>
            {leave ? "Stay" : "Cancel"}
          </button>
        )}
        <button className="bp-render" disabled={pending} onClick={() => answer(true)}>
          {leave ? "Leave" : "OK"}
        </button>
      </div>
    </section>
  );
}
