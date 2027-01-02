import type { McpAction, McpInventory } from "@tuki/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { useChats } from "../chat/state";
import { useHost } from "../host/host";

export function McpServers() {
  const { platform } = useHost();
  const folders = useChats((s) => s.projectFolders);
  const threads = useChats((s) => s.threads);
  const [data, setData] = useState<McpInventory>();
  const [scope, setScope] = useState("");
  const [editing, setEditing] = useState<string>();
  const [removing, setRemoving] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const serial = useRef(0);
  const project = scope || null;
  const run = useCallback(
    async (action: McpAction) => {
      const current = ++serial.current;
      setBusy(true);
      setError("");
      try {
        const inventory = await platform.remote.request({ type: "manageMcp", action });
        if (current !== serial.current) return;
        setData(inventory);
        setRemoving("");
        if (action.type === "add") setEditing(undefined);
      } catch (cause) {
        if (current === serial.current)
          setError(cause instanceof Error ? cause.message : "Could not update MCP servers.");
      } finally {
        if (current === serial.current) setBusy(false);
      }
    },
    [platform],
  );
  useEffect(() => {
    void run({ type: "list" });
    return () => {
      serial.current++;
    };
  }, [run]);
  const rows = data?.servers.filter(
    (s) =>
      !s.project ||
      s.project === project ||
      (!project && folders && !folders.some((f) => f.id === s.project)),
  );
  return (
    <section className="mcp-settings">
      <p>Connected agents can use these tools. Changes take effect when a thread reconnects.</p>
      <div className="mcp-actions">
        <select
          aria-label="MCP settings for"
          value={scope}
          disabled={busy || editing !== undefined}
          onChange={(e) => {
            setScope(e.target.value);
            setRemoving("");
          }}
        >
          <option value="">This computer</option>
          {folders?.map(
            (f) =>
              f.id &&
              f.primary && (
                <option value={f.id} key={f.id}>
                  {f.root}
                </option>
              ),
          )}
        </select>
        <button
          className="soft-btn"
          disabled={busy || editing !== undefined}
          onClick={() => setEditing("")}
        >
          Add server
        </button>
        <button className="soft-btn" disabled={busy} onClick={() => void run({ type: "list" })}>
          Refresh
        </button>
      </div>
      {editing !== undefined && (
        <form
          data-unsaved-setting=""
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const input = form.elements.namedItem("credential") as HTMLInputElement;
            const fields = new FormData(form);
            const secret = input.value || null;
            input.value = "";
            void run({
              type: "add",
              name: String(fields.get("server")).trim(),
              url: String(fields.get("endpoint")).trim(),
              secret,
              project,
            });
          }}
        >
          <label>
            Name
            <input required name="server" maxLength={64} defaultValue={editing} />
          </label>
          <label>
            Public MCP endpoint
            <input
              required
              name="endpoint"
              type="url"
              placeholder="https://example.org/mcp"
              maxLength={512}
            />
          </label>
          <label>
            Server token (optional)
            <input name="credential" type="password" autoComplete="off" maxLength={2048} />
          </label>
          <p>
            Keep keys out of the address. Tokens go in the system credential store. For sign-in,
            leave the token blank and follow the MCP server’s prompt in your agent.
          </p>
          <div className="mcp-actions">
            <button disabled={busy} className="soft-btn">
              Add
            </button>
            <button
              type="button"
              className="soft-btn"
              disabled={busy}
              onClick={() => setEditing(undefined)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {data?.tested && !error && !busy && (
        <p role="status">MCP server responded to initialization.</p>
      )}
      {rows?.length === 0 && <p>No MCP servers added.</p>}
      {rows?.map((row) => {
        const inherited = project && !row.project;
        const unavailable = row.removing || (!!row.project && !project);
        const enabled = (project ? row.overrides[project] : undefined) ?? row.enabled;
        return (
          <section key={row.id} aria-label={row.name} className="mcp-row">
            <strong>
              <bdi>{row.name}</bdi>
            </strong>
            {inherited && " · From this computer"}
            {row.credential && " · Saved token"}
            {row.removing
              ? " · Removal incomplete. Unlock the credential store and choose Remove."
              : unavailable && " · Removed project"}
            <p>
              <bdi>{row.url}</bdi>
            </p>
            <div className="mcp-actions">
              <label>
                <input
                  type="checkbox"
                  checked={enabled}
                  disabled={busy || unavailable}
                  onChange={() =>
                    void run({ type: "setEnabled", id: row.id, project, enabled: !enabled })
                  }
                />{" "}
                Enabled{project && " in this project"}
              </label>
              <button
                className="soft-btn"
                disabled={busy || unavailable}
                onClick={() => void run({ type: "test", id: row.id })}
              >
                Test
              </button>
              {!inherited &&
                (removing === row.id ? (
                  <>
                    <button
                      className="soft-btn"
                      disabled={busy}
                      onClick={() => void run({ type: "remove", id: row.id })}
                    >
                      Confirm removal
                    </button>
                    <button className="soft-btn" disabled={busy} onClick={() => setRemoving("")}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button className="soft-btn" disabled={busy} onClick={() => setRemoving(row.id)}>
                    Remove
                  </button>
                ))}
            </div>
          </section>
        );
      })}
      {!!data?.reconnect.length && (
        <>
          <h3>Reconnect these threads</h3>
          <p>Disconnect each agent when it finishes, then reopen the thread.</p>
          <ul>
            {data.reconnect.map((id) => (
              <li key={id}>{threads[id]?.title ?? id}</li>
            ))}
          </ul>
        </>
      )}
      {!!data?.discovered.length && (
        <>
          <h3>Found in your agents</h3>
          <p>Only reported names are available. Add the address and any token yourself.</p>
          {data.discovered.map((name) => (
            <div key={name} className="mcp-actions">
              <bdi>{name}</bdi>
              <button
                className="soft-btn"
                disabled={busy || editing !== undefined}
                onClick={() => setEditing(name)}
              >
                Add
              </button>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
