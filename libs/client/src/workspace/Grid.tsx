import { useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import CsvWorker from "./csv.worker?worker";

type Block = { start: number; raw: boolean; values: string[][] };
type Sheet = { count: number; lines: number; columns: number; header: string[] };

export function Csv({ bytes, choose }: { bytes: Uint8Array; choose: (text: string) => void }) {
  const [sheet, setSheet] = useState<Sheet>();
  const [block, setBlock] = useState<Block>();
  const [error, setError] = useState("");
  const [raw, setRaw] = useState(false);
  const [start, setStart] = useState(0);
  const worker = useRef<Worker>(null);
  useEffect(() => {
    const parser = new CsvWorker();
    worker.current = parser;
    parser.onmessage = ({ data }: MessageEvent<Sheet | Block | { error: string }>) => {
      if ("error" in data) setError(data.error);
      else if ("values" in data) setBlock(data);
      else setSheet(data);
    };
    parser.onerror = () => setError("Could not read this CSV.");
    const timeout = setTimeout(() => {
      parser.terminate();
      setError("CSV took too long to read.");
    }, 15000);
    parser.addEventListener("message", () => clearTimeout(timeout), { once: true });
    parser.postMessage(bytes);
    return () => {
      clearTimeout(timeout);
      parser.terminate();
    };
  }, [bytes]);
  useEffect(() => {
    if (sheet) worker.current?.postMessage({ start, raw });
  }, [start, raw, sheet]);
  if (error) return <p role="alert">{error}</p>;
  if (!sheet) return <p role="status">Reading CSV…</p>;
  return (
    <>
      <div className="preview-tools">
        <button
          className="soft-btn"
          onClick={() => {
            setStart(0);
            setRaw(!raw);
          }}
        >
          {raw ? "Show preview" : "View source"}
        </button>
        <span>
          {sheet.count} rows · {sheet.columns} columns
        </span>
      </div>
      <Grid
        key={String(raw)}
        count={raw ? sheet.lines : sheet.count}
        label={raw ? "Source" : "CSV"}
        choose={choose}
        request={setStart}
        header={raw ? undefined : sheet.header}
        row={(index) => (block?.raw === raw ? block.values[index - block.start] : undefined)}
      />
    </>
  );
}

export function Grid({
  count,
  row,
  label,
  request,
  header,
  choose,
}: {
  count: number;
  row: (index: number) => string[] | undefined;
  label: string;
  request?: (start: number) => void;
  header?: string[];
  choose: (text: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count,
    getScrollElement: () => ref.current,
    estimateSize: () => 36,
    overscan: 5,
  });
  const visible = virtual.getVirtualItems();
  const start = Math.floor((visible[0]?.index ?? 0) / 32) * 32;
  useEffect(() => {
    request?.(start);
  }, [request, start]);
  return (
    <div className="preview-grid" ref={ref} tabIndex={0} role="region" aria-label={label}>
      <div style={{ height: virtual.getTotalSize(), position: "relative" }}>
        {header && (
          <div className="preview-row preview-header">
            <span>1</span>
            {header.map((value, i) => (
              <button
                key={i}
                title={value}
                onClick={() => choose("CSV · row 1, column " + (i + 1) + "\n" + value)}
              >
                {value}
              </button>
            ))}
          </div>
        )}
        {visible
          .filter((item) => !header || item.index !== 0)
          .map((item) => (
            <div className="preview-row" key={item.key} style={{ top: item.start }}>
              <span>{item.index + 1}</span>
              {row(item.index)?.map((value, column) => (
                <button
                  key={column}
                  title={value}
                  onClick={() =>
                    choose(
                      label +
                        " · row " +
                        (item.index + 1) +
                        ", column " +
                        (column + 1) +
                        "\n" +
                        value,
                    )
                  }
                >
                  {value}
                </button>
              ))}
            </div>
          ))}
      </div>
    </div>
  );
}
