import { useState } from "react";
import type { PromptImage } from "@tuki/protocol";
import { recoverable } from "../host/recovery";
import { Csv } from "../workspace/Grid";
import { MarkdownPreview } from "../workspace/DocumentPreview";

const Pdf = recoverable(() => import("../browser/PdfPage"));

export default function AttachmentContents({ file }: { file: PromptImage }) {
  const [bytes] = useState(() => Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0)));
  const [source, setSource] = useState(false);
  const [cell, setCell] = useState("");
  if (file.mimeType === "application/pdf") return <Pdf bytes={bytes} />;
  if (file.mimeType === "text/csv")
    return (
      <>
        <Csv bytes={bytes} choose={setCell} />
        {cell && <pre className="preview-cell">{cell}</pre>}
      </>
    );
  if (bytes.length > 262144)
    return <p role="alert">Markdown preview supports 256 KiB. Save this file to view it.</p>;
  const text = new TextDecoder().decode(bytes);
  return (
    <>
      <button className="soft-btn" onClick={() => setSource(!source)}>
        {source ? "Show preview" : "View source"}
      </button>
      {source ? <pre className="preview-prose">{text}</pre> : <MarkdownPreview text={text} />}
    </>
  );
}
