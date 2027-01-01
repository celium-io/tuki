import * as Dialog from "@radix-ui/react-dialog";
import { Database, X } from "lucide-react";
import { useState } from "react";
import type { AppSource, AppSourceAction, AppSourcePage, AppTarget, AppView } from "@tuki/protocol";
import { useHost } from "../host/host";
import { usePage, useWrite } from "./requests";
import { formatAmount } from "./values";

type Props = { target: AppTarget; view: AppView };

export function DataSource({ target, view, disabled }: Props & { disabled: boolean }) {
  return (
    <Dialog.Root>
      <Dialog.Trigger className="soft-btn" disabled={disabled}>
        <Database aria-hidden />
        Data source
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="dialog apps-editor apps-source"
          aria-describedby={undefined}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <div className="apps-bar">
            <Dialog.Title>Data source</Dialog.Title>
            <Dialog.Close className="text-action" aria-label="Close data source">
              <X aria-hidden />
            </Dialog.Close>
          </div>
          <SourcePage target={target} view={view} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function SourcePage({ target, view }: Props) {
  const { data, notice } = usePage({ type: "source", target, action: { type: "read" } });
  return (
    <>
      {notice}
      {data && (
        <SourceForm
          key={data.state.revision}
          target={target}
          view={view}
          state={data.state}
          blocked={!!notice}
        />
      )}
    </>
  );
}

function SourceForm({
  target,
  view,
  state,
  blocked,
}: Props & { state: AppSourcePage["state"]; blocked: boolean }) {
  const { source, revision } = state;
  const host = useHost();
  const write = useWrite();
  const [online, setOnline] = useState(!!source?.url);
  const [refresh, setRefresh] = useState<AppSource["refresh"]>(source?.refresh ?? "manual");
  const [preview, setPreview] = useState<{ page: AppSourcePage; label: string }>();
  const [disconnect, confirmDisconnect] = useState(false);
  const send = (action: AppSourceAction) =>
    host.platform.remote.request({ type: "apps", action: { type: "source", target, action } });
  function change(action: AppSourceAction) {
    void write.run(async () => {
      await send(action);
      setPreview(undefined);
    });
  }
  const fields = view.fields.filter((f) => f.kind.type !== "references");
  const scheduled = online && refresh !== "manual";
  const report = preview?.page.preview;
  const locked = write.busy || blocked;
  const canCreate = view.actions.some((a) => a.type === "create");
  return (
    <form
      className="apps-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (locked || disconnect) return;
        if (preview?.page.ticket) {
          change({ type: "apply", ticket: preview.page.ticket });
          return;
        }
        const form = new FormData(event.currentTarget);
        const text = (key: string) => String(form.get(key) ?? "").trim();
        void write.run(async () => {
          const file = form.get("document");
          let document = null;
          if (!online) {
            if (!(file instanceof File) || !file.size) throw Error("Choose a JSON file.");
            if (file.size > 256 * 1024) throw Error("Choose a file up to 256 KiB.");
            document = await file.text();
          }
          const columns = Object.fromEntries(
            fields
              .map((f) => [f.id, text("field-" + f.id)] as const)
              .filter(([, column]) => column),
          );
          const config: AppSource = {
            url: online ? text("url") : null,
            key: text("key"),
            columns,
            refresh: online ? refresh : "manual",
          };
          const page = await send({ type: "preview", revision, source: config, document });
          setPreview({
            page,
            label: config.url ?? (file instanceof File ? file.name : "JSON file"),
          });
        });
      }}
    >
      <p>
        Import into{" "}
        <strong>
          <bdi>{view.id}</bdi>
        </strong>
        . Each key identifies one record from this source.
      </p>
      {!report && state.status && <p role="status">{state.status}</p>}
      {!report && state.checked !== null && (
        <p>Last import {new Date(state.checked).toLocaleString()}</p>
      )}
      {!report && state.next !== null && (
        <p>Next refresh {new Date(state.next).toLocaleString()}</p>
      )}
      {!canCreate && <p>This view does not allow new records.</p>}
      {disconnect ? (
        <fieldset disabled={locked}>
          <p>
            Disconnect this source and stop refreshes? Imported records stay in the app. Importing
            them again may create duplicates.
          </p>
          <div className="apps-end">
            <button type="button" className="soft-btn" onClick={() => confirmDisconnect(false)}>
              Cancel
            </button>
            <button
              className="primary-btn"
              type="button"
              onClick={() => change({ type: "disconnect", revision })}
            >
              Confirm disconnect
            </button>
          </div>
        </fieldset>
      ) : (
        <>
          <div hidden={!!report || !canCreate}>
            <fieldset disabled={locked || !!report || !canCreate}>
              <label>
                Source
                <select
                  value={online ? "feed" : "file"}
                  disabled={!!source}
                  onChange={(event) => setOnline(event.target.value === "feed")}
                >
                  <option value="file">JSON file</option>
                  <option value="feed">Public HTTPS feed</option>
                </select>
              </label>
              {online ? (
                <>
                  <label>
                    Feed address
                    <input
                      name="url"
                      type="url"
                      placeholder="https://example.org/products.json"
                      required
                      readOnly={!!source}
                      defaultValue={source?.url ?? ""}
                    />
                  </label>
                  <small>
                    Use a public address without secrets or query parameters. Tuki contacts the site
                    on preview and scheduled refreshes.
                  </small>
                </>
              ) : (
                <label>
                  JSON file
                  <input type="file" name="document" accept=".json,application/json" required />
                </label>
              )}
              <small>
                Use an array of 1–50 objects, up to 256 KiB. Enter column names exactly as they
                appear in the JSON.
              </small>
              <label>
                Unique key column
                <input name="key" required defaultValue={source?.key ?? "id"} readOnly={!!source} />
              </label>
              <strong>Match fields to columns</strong>
              {fields.map((f) => (
                <label key={f.id}>
                  {f.label}
                  {f.kind.type === "money" ? " (" + f.kind.currency + " minor units)" : ""}
                  {f.required ? " · required" : ""}
                  <input
                    name={"field-" + f.id}
                    required={f.required}
                    readOnly={!!source}
                    placeholder={f.required ? "Column name" : "Leave blank to skip"}
                    defaultValue={
                      source?.columns[f.id] ?? (!source && f.required ? f.label.toLowerCase() : "")
                    }
                  />
                </label>
              ))}
              {online && (
                <label>
                  Refresh
                  <select
                    value={refresh}
                    onChange={(e) => setRefresh(e.currentTarget.value as AppSource["refresh"])}
                  >
                    <option value="manual">Manually</option>
                    <option value="hourly">Every hour</option>
                    <option value="daily">Every 24 hours</option>
                  </select>
                </label>
              )}
              <div className="apps-end">
                <button className="primary-btn" type="submit">
                  {write.busy ? "Working…" : "Preview changes"}
                </button>
              </div>
            </fieldset>
          </div>
          {report && (
            <fieldset disabled={locked}>
              <bdi>{preview.label}</bdi>
              <strong>
                {report.changes.length} {report.changes.length === 1 ? "change" : "changes"} ·{" "}
                {report.unchanged} unchanged · {report.skipped} skipped
              </strong>
              <small>
                Tuki skips removed records and rows with local edits to mapped fields. Missing keys
                never delete records.
              </small>
              {report.changes.map((row) => (
                <div key={row.key} className="apps-source-row">
                  <strong>
                    {row.before ? "Update" : "Add"} · <bdi>{row.key}</bdi>
                  </strong>
                  {fields.map((field) => {
                    const value = row.fields[field.id];
                    if (!Object.hasOwn(row.fields, field.id)) return null;
                    const previous = row.before?.fields[field.id];
                    const format = (item: typeof value) =>
                      field.kind.type === "money" && typeof item === "number"
                        ? field.kind.currency + " " + formatAmount(item)
                        : String(item);
                    return (
                      <div key={field.id}>
                        {field.label} ·{" "}
                        {row.before && previous !== value && (
                          <>
                            <bdi>{format(previous)}</bdi> →{" "}
                          </>
                        )}
                        <bdi>{format(value)}</bdi>
                      </div>
                    );
                  })}
                </div>
              ))}
              {scheduled && (
                <p>
                  While the host is running and Apps is on, Tuki will automatically add and update
                  mapped records {refresh === "hourly" ? "every hour" : "every 24 hours"} without
                  asking again.
                </p>
              )}
              {!scheduled && state.next !== null && (
                <p>This import will also pause automatic refreshes.</p>
              )}
              <div className="apps-end">
                <button
                  type="button"
                  className="soft-btn"
                  onClick={() => {
                    write.clear();
                    setPreview(undefined);
                  }}
                >
                  Back
                </button>
                <button type="submit" className="primary-btn">
                  {scheduled ? "Import and schedule" : "Import now"}
                </button>
              </div>
            </fieldset>
          )}
          {source && !report && (
            <div className="apps-buttons">
              {state.next !== null && (
                <button
                  type="button"
                  className="soft-btn"
                  disabled={locked}
                  onClick={() => change({ type: "pause", revision })}
                >
                  Pause schedule
                </button>
              )}
              <button
                type="button"
                className="text-action"
                disabled={locked}
                onClick={() => confirmDisconnect(true)}
              >
                Disconnect source
              </button>
            </div>
          )}
        </>
      )}
      {write.error && <p role="alert">{write.error}</p>}
    </form>
  );
}
