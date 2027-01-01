import Papa from "papaparse";

// Keep parsed cells out of React. Only the visible block crosses the worker boundary.
let rows: string[][] = [];
let source: string[] = [];
let columns = 0;
self.onmessage = (event: MessageEvent<Uint8Array | { start: number; raw: boolean }>) => {
  if (!(event.data instanceof Uint8Array)) {
    const { start, raw } = event.data;
    const values = raw
      ? source.slice(start, start + 128).map((line) => [line])
      : rows.slice(start, start + 128);
    self.postMessage({ start, raw, values });
    return;
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(event.data);
    // Reject pathological widths before the parser allocates a huge row.
    let delimiters = 0,
      physicalLines = 1;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "," && ++delimiters > 65536)
        throw Error("CSV line exceeds the preview limits.");
      if (text[i] === "\n" || (text[i] === "\r" && text[i + 1] !== "\n")) {
        delimiters = 0;
        if (++physicalLines > 500000) throw Error("Too many source lines.");
      }
    }
    rows = [];
    columns = 0;
    let cells = 0;
    let error = "";
    Papa.parse<string[]>(text, {
      delimiter: ",",
      worker: false,
      fastMode: false,
      step({ data, errors }, parser) {
        cells += data.length;
        if (
          errors.length ||
          data.length > 512 ||
          cells > 2000000 ||
          rows.length >= 250000 ||
          data.some((value) => value.length > 65536)
        ) {
          error = errors.length
            ? "This CSV has invalid quoting."
            : "This CSV exceeds the row, column or cell limits.";
          parser.abort();
          return;
        }
        columns = Math.max(columns, data.length);
        rows.push(data);
      },
    });
    if (error) throw new Error(error);
    source = text.split(/\r\n|\n|\r/);

    self.postMessage({ count: rows.length, lines: source.length, columns, header: rows[0] ?? [] });
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : "Could not read this CSV.",
    });
  }
};
